// What a shell command would install: its simple commands (lexers.mjs), what each one runs (wrappers, nested shells, pipes into
// a shell, scripts and package.json files the same command writes), and each package manager's own rules (managers.mjs).
// Nothing is run or expanded. Two rules: a wrong block is worse than a miss, so a word that can't be read for sure is never
// treated as a package name; and a command that plainly installs something that can't be read is never silent: what couldn't
// be read comes back in `unread`, and the person is asked.
import { homedir } from 'node:os';
import { cmdCommands, commands, psCommands } from './lexers.mjs';
import { configCall, envRegs, installVerb, managerCall, managerOf, runsScript } from './managers.mjs';
import { isPublicName } from './public-names.mjs';
import { isPip, isPyFile, isPyTool, isPython, pyCall } from './python.mjs';

export { commands } from './lexers.mjs';
export { isRemote, PUBLIC_NPM, specOf } from './managers.mjs';
import { PUBLIC_NPM } from './managers.mjs';

const words = (s) => new Set(s.trim().split(/\s+/));
const RESERVED = words('{ } ! if then elif else while until do');
/** Words after which the order commands are written in isn't the order, or the certainty, they run in. */
const BRANCH = words('if while until for select case function foreach switch');
const LOOP = words('while until for select function foreach');
const ASSIGN = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/;
/** Commands that run the command after them, each with its options that take a value. */
const WRAPPERS = { sudo: words('-u -g -h -p -C -D -R -T -r -t -U --user --group --host --prompt --close-from --chdir --chroot --command-timeout --role --type --other-user'), doas: words('-u -C'), nohup: words('-'), nice: words('-n'), ionice: words('-c -n -p'), exec: words('-a'), builtin: words('-'), command: words('-'),
  timeout: words('-k -s --signal --kill-after'), gtimeout: words('-k -s --signal --kill-after'), stdbuf: words('-i -o -e'), caffeinate: words('-t -w'), winpty: words('-'), setsid: words('-'), env: words('-u -C --unset --chdir'), corepack: words('-'),
  time: words('-f -o --format --output'), wsl: words('-d --distribution -u --user --cd'), call: words('-') };
/** The option that names the folder the command runs in. */
const IN_DIR = { sudo: words('-D --chdir'), env: words('-C --chdir'), wsl: words('--cd') };
/** Wrappers and runners that change whose settings, which Node or which variables the command gets: which registry it asks can't be
 *  learnt by asking here. */
const ELSEWHERE = words('sudo doas wsl nvm fnm volta mise asdf n nodenv proto dotenv dotenv-cli dotenvx env-cmd doppler op infisical direnv lando ddev');
/** Commands known to change nothing a later install's registry depends on. Any other step before an install, a project script
 *  included, may have, and then the names after it aren't sent. */
const INERT = words(`{ } [ [[ : true false test echo printf ls dir cat pwd which where type command node date sleep git grep rg find head tail wc sort uniq jq awk sed kill rm touch read clear uname cp mv chmod
  stat file diff du df ps lsof pgrep pkill killall seq tr cut md5sum shasum sha256sum basename dirname realpath readlink curl wget python python3 less more tee whoami exit return trap wait fi done esac case
  enable local declare readonly unset set shift let export get-content gc get-childitem gci test-path write-host write-output start-sleep select-object out-null out-host out-string where-object remove-item
  ri get-command get-location gl cls ver rem pause`);
/** Tools that run a command given somewhere in their arguments (`nvm exec 20 npm i x`, `op run -- npm i x`). */
const RUNNERS = words('nvm fnm volta mise asdf n nodenv proto cross-env cross-env-shell dotenv dotenv-cli dotenvx env-cmd doppler op infisical direnv xvfb-run firejail strace chronic unbuffer retry watch script turbo lando ddev start if');
const SHELLS = words('bash sh zsh dash ksh');
const lower = (t) => t.toLowerCase();
const progName = (t) => lower(t.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat|ps1)$/i, ''));
const baseName = (t) => t.replace(/^.*[\\/]/, '');
const isManifest = (t) => baseName(t) === 'package.json';
/** A tool that installs packages, npm's kind or Python's. */
const isTool = (t) => !!managerOf(progName(t)) || isPyTool(progName(t));
/** pip's and uv's own settings files, and a virtual environment's activate script. */
const PY_CONFIG = /(?:^|[\\/])(?:pip\.(?:conf|ini)|uv\.toml|pyproject\.toml|\.envrc)$/i;
const ACTIVATE = /^(.*)[\\/](?:bin|Scripts)[\\/]activate(?:\.\w+)?$/i;
/** Text that plainly installs something, for a script whose own words couldn't be told apart. */
const PLAIN = /(?:^|[\s;&|("'`{])(?:c?npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+(?:-\S+\s+)*(?:i|in|ins|install|add|a|it|update|up|dlx|exec|x|create)\s+\S|(?:^|[\s;&|("'`{])(?:npx|pnpx|bunx)(?:\.cmd|\.exe)?\s+\S|(?:^|[\s;&|("'`{/\\])(?:pip[\d.]*|uv)(?:\.exe)?\s+(?:-\S+\s+)*(?:install|add|pip\s+install|tool\s+(?:install|run))\s+\S|(?:^|[\s;&|("'`{/\\])uvx(?:\.exe)?\s+\S|(?:^|[\s;&|("'`{/\\])pipx(?:\.exe)?\s+(?:-\S+\s+)*(?:install|run|inject|runpip)\s+\S/i;
/** Commands that rewrite a file in a way that can't be read here. */
const REWRITERS = words('sed perl awk mv cp move copy rsync node python python3 ruby jq yq sponge dasel json patch curl wget tee new-item copy-item move-item');
const MAX_DEPTH = 3;

/** Every install in a shell command, in order. Each: specs, updates, remote and unread (managers.mjs), plus
 *    dir      the folder it runs in: undefined where the command starts, a path (absolute, or from there; GIT_ROOT for the top of the
 *             repo), null when it can't be told
 *    visited  every folder the script had moved to by then (a private scope mapped in one of them stays private)
 *    unsure   it may run in one of those instead: the move depends on something only known when it runs
 *    fresh    folders this script itself made (mkdir, a well-known scaffolder), which hold no registry settings of their own
 *    cloned   folders it filled with, or emptied of, something that may hold settings; made: a step before it can't be read, and may have
 *             made any folder or changed any setting
 *    regs     the registries the command itself names, on the line or before it; wrote: config files it wrote, as text
 *    changes  somewhere the command changes which registry is asked, or logs in
 *    foreign  it runs as someone else, or with a Node or variables that aren't this process's
 *    from     the folder the script stands in, when a flag names another; vars: the variables the command sets, '' when one can't be told
 *    run, bin a package downloaded to be run once; bare: an install of what package.json says; select: a workspace is chosen
 *    py       a pip, uv or pipx install (python.mjs pyCall), alone in its entry; seen: as `made`, but for the steps that only make or enter a
 *             virtual environment, which hold no settings; exe: the pip or python it names by path
 *    file     a package.json this command writes ({ path, text }), or patch: an apply_patch body
 *  `shell`: 'bash' (and sh, zsh), 'ps' (PowerShell) or 'cmd'. `exists` says whether a path it names is there: a move to a folder
 *  that isn't, and that nothing made, fails and leaves the script where it was. */
export function installs(command, shell = 'bash', exists = () => true) {
  const out = [];
  const states = new Map();
  /** What the script did to the disk, whichever subshell did it. */
  let steps = 0, venvs = 0;
  const disk = { regs: [], wrote: [], fresh: [], cloned: [], get made() { return steps > 0; }, set made(v) { if (v) steps++; }, get seen() { return steps > venvs; }, venv() { steps++; venvs++; } };
  /** Every folder and registry setting of the whole script, for one whose commands don't run in the order they're written. */
  const whole = { branchy: false, loops: false, unsure: false, changes: false, py: false, visited: [], regs: [], steps: new Set(), fns: new Set() };
  /** A subshell starts from its parent's folder and settings, and what it changes stays inside it. */
  const stateOf = (scope) => {
    const k = scope.join('.');
    if (!states.has(k)) {
      const p = scope.length ? stateOf(scope.slice(0, -1)) : { env: {}, dir: undefined, prev: null, before: undefined, stack: [], visited: [], files: {}, touched: false, foreign: false, unsure: false, moved: false, maybe: [], lost: {} };
      states.set(k, { ...p, env: { ...p.env }, stack: [...p.stack], visited: [...p.visited], maybe: [...p.maybe], files: { ...p.files }, lost: { ...p.lost } });
    }
    return states.get(k);
  };
  let ids = 0;
  const push = (cx, r) => {
    if (r.specs?.length || r.updates?.length || r.remote?.length || r.unread?.length || r.bare || r.file || r.patch || r.py) {
      const { at, ...rest } = r;
      out.push({ specs: [], updates: [], remote: [], unread: [], vars: { ...cx.env }, ...rest, regs: [...disk.regs, ...(r.regs ?? [])], dir: at ? full(cx, at) : cx.dir, from: cx.dir, visited: [...cx.visited], unsure: cx.unsure,
        foreign: cx.foreign, fresh: [...disk.fresh], cloned: [...disk.cloned], made: disk.made, seen: disk.seen, wrote: [...disk.wrote] });
    }
  };
  const unread = (cx, what) => push(cx, { unread: [what] });
  const lex = (src, how) => (how === 'ps' ? psCommands(src) : how === 'cmd' ? cmdCommands(src) : commands(src));
  const walk = (src, how, base, depth) => {
    const cx = stateOf(base);
    const list = depth > MAX_DEPTH ? null : lex(src, how);
    if (!list) { if (PLAIN.test(src)) unread(cx, depth > MAX_DEPTH ? 'a command inside several others' : 'the command'); return; }
    const tag = `${++ids}:`;
    for (const c of list) one(c, how, [...base, ...c.scope.map((n) => tag + n)], depth);
  };
  /** The home folder the shell's `~` means: the person's, or one the script names. */
  const homeOf = (cx) => { const h = cx.env.HOME ?? cx.env.USERPROFILE; return h === undefined ? homedir() : ROOTED.test(h) ? h : null; };
  /** The path a word names, from where the script stands, or null: `~`, `$HOME`, `%USERPROFILE%`, `$PWD`, the top of the repo
   *  and a variable the script itself set are known; nothing else that is only known when it runs is. */
  const full = (cx, w, how = cx.how, n = 0) => {
    if (!w || w.t === '' || n > 4 || (!w.q && how !== 'cmd' && /[*?[]/.test(w.t))) return null; // a pattern: whatever matches
    let t = w.t;
    const from = (base, rest) => (base === null || /[$`%!]/.test(rest) ? null : rest === '' ? base ?? '.' : base === undefined ? rest.replace(/^[\\/]+/, '') || '.' : `${base}${/^[\\/]/.test(rest) ? '' : '/'}${rest}`);
    if (!w.ok) {
      const is = (re) => { const m = re.exec(t); if (m) t = t.slice(m[0].length); return m; };
      const END = '(?=[\\\\/]|$)';
      if (is(new RegExp(how === 'cmd' ? `^(?:%USERPROFILE%|%HOMEDRIVE%%HOMEPATH%)${END}` : how === 'ps' ? `^\\$(?:HOME|\\{HOME\\}|env:(?:USERPROFILE|HOME))${END}` : `^\\$(?:HOME|\\{HOME\\}|USERPROFILE|\\{USERPROFILE\\})${END}`, how === 'bash' ? '' : 'i'))) return from(homeOf(cx), t);
      if (is(new RegExp(how === 'cmd' ? `^%CD%${END}` : `^\\$(?:PWD|\\{PWD\\}|\\(pwd\\))${END}`, how === 'bash' ? '' : 'i'))) return from(cx.dir, t);
      if (is(/^\$\(git rev-parse --show-toplevel\)(?=[\\/]|$)/)) return cx.dir === null ? null : from(`${GIT_ROOT}${cx.dir ?? '.'}${GIT_ROOT}`, t);
      const v = is(how === 'cmd' ? /^%(\w+)%/ : /^\$(?:env:)?\{?(\w+)\}?/);
      const set = v && !whole.branchy ? cx.env[how === 'ps' && !/^\$env:/i.test(v[0]) ? `$${lower(v[1])}` : v[1]] : undefined;
      return !set || /[$`%!]/.test(t) ? null : full(cx, { t: set + t, ok: true }, how, n + 1);
    }
    if (/^~(?=[\\/]|$)/.test(t)) return from(homeOf(cx), t.slice(1));
    if (t.startsWith('~')) return null;
    return ROOTED.test(t) ? t : cx.dir === null ? null : cx.dir === undefined ? t : `${cx.dir}/${t}`;
  };
  const moveTo = (cx, next, op, step) => {
    if (step) whole.steps.add(step);
    // `x && cd web; npm i y`: whether it moved depends on x, once something runs that didn't.
    if (op === '&&') cx.moved = true;
    if (op === '||') whole.branchy = true;
    if (next !== null && !exists(next ?? '.') && !disk.made && !under(next, disk.fresh) && !under(next, disk.cloned)) return;
    cx.prev = cx.dir;
    cx.dir = next;
    if (next !== null) { cx.visited.push(next ?? '.'); whole.visited.push(next ?? '.'); }
  };
  const under = (p, list) => { const n = (x) => `${x}/`.replace(/^(?:\.\/+)+/, '').replace(/\/(?:\.?\/)+/g, '/'); return list.some((x) => n(p).startsWith(n(x))); };
  const key = (cx, t) => `${cx.dir ?? ''}/${t}`.replace(/\\/g, '/').replace(/\/(?:\.\/)+/g, '/');

  /** What a command prints, when that is plain from its own words: echo, printf, a heredoc through cat, a quoted string. */
  const printed = (c, how, n = 0) => {
    if (!c || n > 3) return null;
    if (how === 'ps' && c.length === 1 && c[0].q) return { t: c[0].t, ok: c[0].ok };
    const name = c[0]?.ok ? progName(c[0].t) : '';
    const args = c.slice(1);
    if (/^(?:echo|write-output|write-host)$/.test(name)) { const a = args.filter((w, i) => !(i === 0 && /^-[neE]+$/.test(w.t))); return { t: a.map((w) => w.t).join(' '), ok: a.every((w) => w.ok) }; }
    if (name === 'printf') return { t: args.length > 1 && /^%s(?:\\n)?$/.test(args[0].t) ? args.slice(1).map((w) => w.t).join('\n') : (args[0]?.t ?? '').replace(/\\n/g, '\n'), ok: args.every((w) => w.ok) };
    if ((name === 'cat' || name === 'tee') && (name === 'tee' || !args.some((w) => !w.t.startsWith('-')))) return c.stdin ?? printed(c.from, how, n + 1);
    return null;
  };

  const one = (cmd, how, scope, depth) => {
    const cx = stateOf(scope);
    let w = [...cmd];
    const env = {};
    cx.how = how;
    if (cmd.op === '&') cx.dir = cx.before; // what went before ran in the background, in a shell of its own
    if (cmd.op !== '&&' && cmd.op !== '|' && cmd.op !== '||') cx.before = cx.dir;
    if (cmd.op !== '&&' && cmd.op !== '|') { if (cx.moved) cx.unsure = whole.unsure = true; cx.moved = false; for (const k of cx.maybe) cx.env[k] = ''; cx.maybe = []; }
    if (cmd.op === '||') whole.branchy = true;
    if (cmd.fn) { whole.fns.add(progName(w[0]?.t ?? '')); whole.branchy = whole.loops = true; if (managerOf(progName(w[0]?.t ?? ''))) whole.changes = true; return; }
    if (w[0]?.ok && !w[0].q && BRANCH.has(lower(w[0].t))) { whole.branchy = true; if (LOOP.has(lower(w[0].t))) whole.loops = true; }
    /** Variables set: kept as what they hold, a path resolved, '' when it can't be told; and what they say about registries. */
    const setVars = (vars) => { Object.assign(cx.env, vars); if (cmd.op === '&&') cx.maybe.push(...Object.keys(vars)); whole.regs.push(...envRegs(vars)); };
    const valueOf = (t, ok) => (whole.branchy ? '' : ok ? t : full(cx, { t, ok }) ?? '');
    /** One command run somewhere else or as someone else: in a scope of its own. */
    const elsewhere = (rest, { dir, foreign }) => {
      const at = [...scope, `w${++ids}`], st = stateOf(at);
      if (dir) moveTo(st, full(cx, dir), '');
      if (foreign) st.foreign = true;
      st.env = { ...st.env, ...env };
      one(Object.assign([...rest], { scope: [], to: [], stdin: cmd.stdin, from: cmd.from, op: cmd.op }), how, at, depth);
    };
    // Files this command writes: a script run later in the same command, or package.json itself.
    const wrote = (path, content, append) => {
      if (CONFIG.test(path.t)) { whole.changes = true; if (content) disk.wrote.push(content.t); }
      if (PY_CONFIG.test(path.t) && !(content?.ok && !/index|source|find-links/i.test(content.t))) whole.py = true;
      if (!path.ok) return;
      if (isPyFile(path.t)) { const k = key(cx, path.t); cx.lost[k] = !content?.ok || cx.lost[k] === true && append ? true : append && !Object.hasOwn(cx.files, k) ? 'more' : append ? cx.lost[k] : false; }
      if (isManifest(path.t)) { if (content?.ok && !append) push(cx, { file: { path: path.t, text: content.t } }); else if (content && !append && PLAIN_DEPS.test(content.t)) unread(cx, 'the package.json it writes'); else cx.touched = true; }
      else if (content) cx.files[key(cx, path.t)] = append ? { t: `${cx.files[key(cx, path.t)]?.t ?? ''}${content.t}\n`, ok: true } : content;
      else delete cx.files[key(cx, path.t)];
    };
    for (const t of cmd.to) wrote(t, printed(cmd, how), t.append);
    if (how === 'ps') {
      if (w[0] && /^\$/.test(w[0].t) && w[1]?.t === '=') {
        const m = /^\$env:(\w+)$/i.exec(w[0].t);
        const v = w[2] && w.length < 4 ? valueOf(w[2].t, w[2].ok) : '';
        setVars({ [m ? m[1] : lower(w[0].t)]: v });
        if (w.length < 4) return;
        w = w.slice(2); // `$x = npm i y`
      }
      if (w[0] && /^\$/.test(w[0].t) && w[1]?.t === 'in') { cx.env[lower(w[0].t)] = ''; return; }
    }
    for (;;) {
      // cmd's `if exist x npm i y`: the condition is in the same command.
      if (how === 'cmd' && lower(w[0]?.t ?? '') === 'if') { const at = w.findIndex((x) => x.ok && isTool(x.t)); w = at > 0 ? w.slice(at) : w.slice(1); continue; }
      if (how === 'bash' && w[0]?.t === 'function' && w[2]?.t === '{') { whole.fns.add(progName(w[1].t)); w = w.slice(3); }
      while (w[0]?.ok && RESERVED.has(lower(w[0].t))) w.shift();
      const a = how === 'bash' && w[0] && ASSIGN.exec(w[0].t);
      if (a) { env[a[1]] = valueOf(a[2], w[0].ok); w.shift(); continue; }
      // `$SUDO npm i x`: whatever the variable holds, what follows is an install.
      if (w[0] && !w[0].ok && w[1]?.ok && isTool(w[1].t)) { w.shift(); continue; }
      if (!w[0]?.ok) break;
      const name = progName(w[0].t);
      const opts = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
      if (!opts) break;
      w.shift();
      let dir;
      while (w[0]?.ok && w[0].t.startsWith('-')) {
        const { t: o } = w.shift();
        if (name === 'command' && /^-[vV]/.test(o)) return;
        if (name === 'env' && /^(?:-S|--split-string)/.test(o)) { const src = [o.replace(/^(?:-S|--split-string=?)/, ''), ...w.map((x) => x.t)].join(' '); walk(src, 'bash', scope, depth + 1); return; }
        if (o === '--') break;
        // The option and its value: `-u bob`, `-ubob`, `-Eu bob`, `--user=bob`, `--user bob`.
        const eq = /^(--[\w-]+)=([\s\S]*)$/.exec(o);
        let k = eq ? eq[1] : o, v = eq ? { t: eq[2], ok: true } : null;
        if (!eq && opts.has(o)) v = w.shift();
        else if (/^-[A-Za-z]{2}/.test(o)) { const i = [...o].findIndex((c, n) => n && opts.has(`-${c}`)); if (i > 0) { k = `-${o[i]}`; v = o.length > i + 1 ? { t: o.slice(i + 1), ok: true } : w.shift(); } }
        if (IN_DIR[name]?.has(k)) dir = v;
      }
      if (/^g?timeout$/.test(name)) w.shift(); // the duration
      // `env` also sets names a shell can't: npm_config_@acme:registry=...
      if (name === 'env') while (w[0] && /^[^=\s-][^=\s]*=/.test(w[0].t)) { const x = w.shift(); const e = x.t.indexOf('='); env[x.t.slice(0, e)] = x.ok ? x.t.slice(e + 1) : ''; }
      if (dir || ELSEWHERE.has(name)) return w.length ? elsewhere(w, { dir, foreign: ELSEWHERE.has(name) }) : undefined;
      if (name === 'corepack' && w[0]?.ok) w[0] = { ...w[0], t: w[0].t.replace(/^(@?[^@]+)@.*$/, '$1') };
    }
    if (!w.length) { setVars(env); return; } // set for the rest of the script
    if (!w[0].ok) {
      // `$VENV/bin/pip install x`, `$PYTHON -m pip install x`: which Python it is can't be told, so neither can its settings.
      const pip = /[\\/]pip[\d.]*(?:\.exe)?$/i.test(w[0].t) || /^\$\{?PIP\d?\}?$/i.test(w[0].t) ? w.slice(1) : w[1]?.t === '-m' && w[2]?.t === 'pip' ? w.slice(3) : null;
      if (pip) { python(pyCall('pip', pip), null, true); return; }
      // `$HOME/.local/bin/uvx ruff`, `$DIR/uv add x`: which copy it is may not be known, but what it installs is.
      const tool = /[\\/](uvx?|pipx)(?:\.exe)?$/i.exec(w[0].t);
      if (tool && (how !== 'ps' || cmd.call) && pythonTool(lower(tool[1]), w.slice(1), full(cx, w[0]) === null)) return;
      // `$PM add x`: a package manager by its variable's name.
      if (/npm|yarn|bun|pkg|pm\b|manager/i.test(w[0].t) && /^(?:i|install|add)$/.test(w[1]?.t ?? '') && w.length > 2) unread(cx, w[0].t.slice(0, 40));
      if (how !== 'ps' || cmd.call) disk.made = true; // in PowerShell `$x` is a value, `& $x` a command
      return;
    }
    if (how === 'ps' && (w[0].q || w[0].t.startsWith('$')) && !cmd.call) return; // a value, not a command
    let name = progName(w[0].t), args = w.slice(1);
    const vars = { ...cx.env, ...env };
    /** A child shell starts from this one's folder and settings and leaves them alone; `eval`, `source` and iex run in this one. */
    const nested = (src, as, here = false) => {
      const at = here ? scope : [...scope, `c${++ids}`];
      const st = stateOf(at), keep = st.env;
      st.env = { ...st.env, ...env };
      walk(src, as, at, depth + 1);
      st.env = here ? { ...keep, ...Object.fromEntries(Object.entries(st.env).filter(([k]) => !(k in env))) } : st.env;
    };
    const manager = (n, a) => {
      const r = managerCall(n, a, vars);
      const after = () => {
        if (r.script) nested(r.script.t, 'bash');
        if (r.then) { const at = [...scope, `w${++ids}`]; const st = stateOf(at); st.env = { ...st.env, ...env }; one(Object.assign([...r.then], { scope: [], to: [], op: cmd.op }), how, at, depth); }
      };
      if (r.bare && cx.touched) { unread(cx, 'the changes this command makes to package.json'); return; }
      // A well-known scaffolder makes the folder it is given and writes no registry of its own; any other tool may.
      if (r.run) {
        const scaffold = r.specs.length > 0 && r.specs.every((x) => /(?:^|\/)create(?:-|$)/.test(x.name) && isPublicName(x.name));
        for (const x of a) { const p = x.ok && !x.t.startsWith('-') ? full(cx, x) : null; if (p && scaffold) disk.fresh.push(p); else if (p && r.specs.some((y) => /create|degit|tiged|giget/.test(y.name))) disk.cloned.push(p); }
        push(cx, { ...r, vars });
        after();
        if (!scaffold && !r.then) disk.made = true;
        return;
      }
      if (runsScript(a) && !r.specs.length && !r.updates.length && !r.remote.length && !r.bare) disk.made = true; // `npm run setup`, `yarn build`
      push(cx, { ...r, vars });
    };

    if (/^(?:cd|chdir|pushd|sl|set-location|push-location)$/.test(name)) {
      if (/^push/.test(name)) cx.stack.push(cx.dir);
      const to = args.find((x) => !/^(?:--|-Path|-LiteralPath|-P|-L|\/d)$/i.test(x.t));
      // After `||`, from where the line began: what came before it failed.
      if (cmd.op === '||') cx.dir = cx.before;
      const paths = String(cx.env.CDPATH ?? process.env.CDPATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
      const step = to && to.t !== '-' ? full({ ...cx, dir: undefined }, to) : null;
      moveTo(cx, !to ? (how === 'cmd' ? cx.dir : /^push/.test(name) ? null : homeOf(cx)) : to.t === '-' ? cx.prev : step && paths.some((p) => exists(`${p}/${step}`)) ? null : full(cx, to), cmd.op, step && !ROOTED.test(step) ? step : null);
      return;
    }
    if (/^(?:popd|pop-location)$/.test(name)) { moveTo(cx, cx.stack.length ? cx.stack.pop() : null, cmd.op); return; }
    if (name === 'mkdir' || name === 'md') { for (const x of args) { const p = x.t.startsWith('-') ? null : full(cx, x); if (p) disk.fresh.push(p); } return; }
    if (name === 'git' || (name === 'gh' && args[0]?.t === 'repo')) { cloned(cx, name === 'gh' ? args.slice(1) : args, name === 'gh'); return; }
    if (name === 'read' || name === 'for' || name === 'select' || name === 'unset' || name === 'mapfile' || name === 'readarray') { for (const x of args) if (/^\w+$/.test(x.t)) cx.env[x.t] = ''; return; }
    if (/^(?:export|local|declare|readonly|typeset)$/.test(name) || (name === 'set' && how === 'cmd')) {
      for (const x of args) { const m = /^([^=\s]+)=([\s\S]*)$/.exec(x.t); if (m) setVars({ [m[1]]: valueOf(m[2], x.ok) }); }
      return;
    }
    // A registry or a config file set earlier in the same command holds for what follows.
    const set = managerOf(name) ? configCall(name, args, vars) : null;
    if (set) { disk.regs.push(...set.regs); whole.regs.push(...set.regs); if (set.changes) whole.changes = true; return; }
    if (managerOf(name)) return manager(name, args);
    if (isPyTool(name) && pythonTool(name, args)) return;
    // Another tool's environment: pip there has settings of its own.
    if (/^(?:poetry|pipenv|pdm|rye|hatch|conda|mamba|micromamba)$/.test(name) && args[0]?.t === 'run') {
      const i = args.findIndex((x, n) => x.ok && (isPip(progName(x.t)) || (isPython(progName(x.t)) && /^-[A-Za-z]*m$/.test(args[n + 1]?.t ?? '') && args[n + 2]?.t === 'pip')));
      if (i > 0) return elsewhere(args.slice(i), { foreign: true });
    }
    if (/^(?:virtualenv|pyvenv)$/.test(name)) { for (const x of args) { const p = x.t.startsWith('-') ? null : full(cx, x); if (p) disk.fresh.push(p); } disk.venv(); return; }
    // Entering a virtual environment: what follows installs into it.
    const act = ACTIVATE.exec((/^(?:source|\.)$/.test(name) ? args[0] : w[0])?.t ?? '');
    if (act) { cx.env.VIRTUAL_ENV = full(cx, { t: act[1], ok: !/\$/.test(act[1]) }) ?? ''; disk.venv(); return; }
    if (name === 'expo' && args[0]?.t === 'install') return manager('npx', w);

    if (name === 'su') {
      const i = args.findIndex((x) => /^(?:-c|--command)$/.test(x.t));
      if (i >= 0 && args[i + 1]) elsewhere([{ t: 'sh', ok: true }, { t: '-c', ok: true }, args[i + 1]], { foreign: true, ...(args.some((x) => /^(?:-|-l|--login)$/.test(x.t)) ? { dir: { t: '', ok: false } } : {}) });
      return;
    }
    if (SHELLS.has(name)) {
      const src = shellScript(args);
      if (src?.file && !(src.ok && cx.files[key(cx, src.t)])) disk.made = true;
      if (src) return src.file === undefined ? nested(src.t, 'bash') : ranFile(src);
      const body = cmd.stdin ?? printed(cmd.from, how);
      if (body) nested(body.t, 'bash'); else disk.made = true;
      return;
    }
    if (name === 'eval') return nested(args.map((x) => x.t).join(' '), 'bash', true);
    if (name === 'cmd') {
      const at = args.findIndex((x) => /^\/{1,2}[ck]/i.test(x.t));
      if (at >= 0) { const glued = args[at].t.replace(/^\/{1,2}[ck]/i, ''); const rest = args.slice(at + 1); nested([glued, ...(rest.length === 1 ? [rest[0].t] : rest.map((x) => (/\s/.test(x.t) ? `"${x.t}"` : x.t)))].filter(Boolean).join(' '), 'cmd'); }
      return;
    }
    if (name === 'powershell' || name === 'pwsh') {
      const src = psScript(args, cmd.stdin ?? printed(cmd.from, how));
      if (src) nested(src, 'ps'); else disk.made = true;
      return;
    }
    if (name === 'iex' || name === 'invoke-expression') { const a = args.filter((x) => !/^-Command$/i.test(x.t)); const src = a.length ? { t: a.map((x) => x.t).join(' ') } : printed(cmd.from, how); if (src) nested(src.t, 'ps', true); else disk.made = true; return; }
    if (/^(?:start-process|saps)$/.test(name) || (name === 'start' && how === 'ps')) {
      const opt = {}, pos = [];
      let cur = null;
      for (const x of args) {
        if (/^-\w/.test(x.t) && !x.q && (cur !== 'args' || /^-(?:FilePath|ArgumentList|Args|WorkingDirectory|Wait|NoNewWindow|PassThru|WindowStyle|Verb|RedirectStandard\w+)$/i.test(x.t))) { cur = /^-(?:a|args|arg\w*)$/i.test(x.t) ? 'args' : /^-(?:f|filepath)$/i.test(x.t) ? 'file' : /^-wo\w*$/i.test(x.t) ? 'dir' : /^-(?:wait|nonewwindow|passthru)$/i.test(x.t) ? null : 'other'; continue; }
        if (cur) { (opt[cur] ??= []).push(x); if (cur !== 'args') cur = null; } else pos.push(x);
      }
      const file = opt.file?.[0] ?? pos.shift();
      const list = (opt.args ?? pos).flatMap((x) => (x.ok && /\s/.test(x.t) ? x.t.trim().split(/\s+/).map((t) => ({ t: t.replace(/^"(.*)"$/, '$1'), ok: true })) : [x]));
      if (!file?.ok) return;
      if (opt.dir) elsewhere([file, ...list], { dir: opt.dir[0] });
      else one(Object.assign([file, ...list], { scope: [], to: [], op: cmd.op }), how, scope, depth);
      return;
    }
    if (/^(?:set-content|sc|out-file|add-content|ac|new-item|ni)$/.test(name)) {
      const pos = [], opt = {};
      for (let i = 0; i < args.length; i++) { const m = /^-(\w+)$/.exec(args[i].q ? '' : args[i].t); if (!m) pos.push(args[i]); else if (!/^(?:NoNewline|Force|Append|NoClobber|PassThru)$/i.test(m[1])) opt[lower(m[1])] = args[++i]; else opt[lower(m[1])] = true; }
      const path = opt.path ?? opt.literalpath ?? opt.filepath ?? pos.shift();
      if (path && path !== true && /^dir/i.test(opt.itemtype?.t ?? opt.type?.t ?? '')) { const p = full(cx, path); if (p) disk.fresh.push(p); return; }
      if (path) wrote(path, opt.value ?? opt.inputobject ?? pos.shift() ?? printed(cmd.from, how), /^(?:add-content|ac)$/.test(name) || opt.append === true);
      return;
    }
    if (name === 'apply_patch' || name === 'applypatch') { const p = cmd.stdin ?? args[0]; if (p) push(cx, { patch: p.t }); if (!p?.ok || /npmrc|yarnrc|bunfig|pnpm-workspace/.test(p.t)) whole.changes = true; return; }
    if (name === 'xargs' && args.some((x, i) => x.ok && (isPip(progName(x.t)) || (progName(x.t) === 'uv' && /^(?:add|pip)$/.test(args[i + 1]?.t ?? '')) || (x.t === 'pip' && args[i - 1]?.t === '-m')))) { push(cx, { py: { tool: 'pip', specs: [], files: [], limits: [], urls: [], remote: [], unread: ['the names piped into it'] }, vars }); return; }
    if (name === 'xargs') {
      // `xargs uvx ruff check`: what is piped in is the program's; `xargs uv tool install`: it is what to install.
      const py = args.findIndex((x, i) => x.ok && (/^(?:uvx|pipx)$/.test(progName(x.t)) || (progName(x.t) === 'uv' && args[i + 1]?.t === 'tool')));
      if (py >= 0) {
        const call = args.slice(py), had = out.length;
        elsewhere(call, {});
        const one = out.slice(had).find((x) => x.py);
        const verb = progName(call[0].t) === 'uvx' ? 'run' : call[progName(call[0].t) === 'pipx' ? 1 : 2]?.t;
        if (one ? !one.py.then : /^(?:run|uvx|install|inject|runpip)$/.test(verb ?? '')) push(cx, { py: { ...NOTHING, unread: ['the names piped into it'] }, vars });
        return;
      }
      const at = args.findIndex((x) => x.ok && managerOf(progName(x.t)));
      if (at < 0) { disk.made = true; return; }
      const from = printed(cmd.from, how), pm = progName(args[at].t), rest = args.slice(at + 1);
      if (!rest.length || !(installVerb(managerOf(pm), rest.find((x) => !x.t.startsWith('-'))?.t ?? '') || /^(?:npx|pnpx|bunx)$/.test(pm))) return;
      const more = from?.ok ? from.t.trim().split(/\s+/).filter(Boolean).map((t) => ({ t, ok: true })) : null;
      const list = rest.filter((x) => x.t !== '{}');
      manager(pm, more ? [...list, ...more] : list.length > 1 ? list : [...list]);
      if (!more) unread(cx, 'the names piped into it');
      return;
    }
    if (RUNNERS.has(name) || (how === 'cmd' && name === 'start')) {
      const at = args.findIndex((x) => x.ok && isTool(x.t));
      if (at < 0) { disk.made = true; return; }
      for (const x of args.slice(0, at)) { const m = /^cross-env/.test(name) && /^([^=\s-][^=\s]*)=([\s\S]*)$/.exec(x.t); if (m) env[m[1]] = valueOf(m[2], x.ok); }
      return elsewhere(args.slice(at), { foreign: ELSEWHERE.has(name) });
    }
    // Writes this can't follow: `sed -i ... package.json`, `mv new.json package.json`, a clone or an unpacked archive's config.
    if (name === 'tee') { for (const x of args) if (!x.t.startsWith('-')) wrote(x, cmd.stdin ?? printed(cmd.from, how), args.some((y) => y.t === '-a')); return; }
    if (REWRITERS.has(name) && rewrites(name, args)) cx.touched = true;
    if (REWRITERS.has(name) && !(/^(?:sed|perl)$/.test(name) && !args.some((x) => /^-\w*i|^--in-place/.test(x.t))) && !/^(?:jq|awk)$/.test(name)) {
      const to = /^(?:cp|mv|copy|move|rsync|copy-item|move-item)$/.test(name) ? args.filter((x) => !x.t.startsWith('-')).slice(-1) : args;
      for (const x of to) { if (isPyFile(x.t)) cx.lost[key(cx, x.t)] = true; if (PY_CONFIG.test(x.t)) whole.py = true; }
    }
    const known = (name === 'source' || name === '.') ? args[0] : w[0];
    if (cx.files[key(cx, known?.t ?? '')]) return ranFile(known, known !== w[0]);
    if (/^(?:nrm|yrm|npmrc|npm-cli-login|vsts-npm-auth)$/.test(name) || (name === 'aws' && args.some((x) => x.t === 'codeartifact'))) whole.changes = true;
    if (args.some((x) => CONFIG.test(x.t)) && !/^(?:cat|ls|grep|rg|head|tail|test|\[|\[\[|wc|stat|diff|less|more|get-content|gc|type|echo|test-path)$/.test(name)) whole.changes = true;
    if (/^(?:rm|remove-item|ri)$/.test(name)) for (const x of args) if (!x.t.startsWith('-')) { const p = full(cx, x); if (p === null || isManifest(x.t)) disk.made = true; else disk.cloned.push(p); }
    if (whole.fns.has(name)) return;
    if (!INERT.has(name) || changesUnseen(name, args)) disk.made = true;
    if (cx.files[key(cx, w[0].t)]) return ranFile(w[0]);

    /** One pip or uv install, with the text of any file this script wrote for it. */
    function python(r, exe, foreign) {
      if (!r) return;
      if (r.changes) { whole.py = true; disk.made = true; return; }
      const from = r.chdir ? { ...cx, dir: full(cx, r.chdir) } : cx;
      const file = (f) => ({ path: f.ok ? full(from, f) : null, says: f.t, ...(f.ok && cx.lost[key(cx, f.t)] === true ? { lost: true } : f.ok && cx.files[key(cx, f.t)]?.ok ? { text: cx.files[key(cx, f.t)].t, ...(cx.lost[key(cx, f.t)] ? { more: true } : {}) } : {}) });
      push(cx, { py: { ...r, files: r.files.map(file), limits: r.limits.map(file), ...(r.script ? { script: file(r.script) } : {}), exe }, vars: { ...cx.env, ...env }, ...(r.dir ? { at: r.dir } : {}), ...(foreign ? { alien: true } : {}) });
      disk.venv();
    }
    /** pip, uv, uvx and pipx, by name or through python -m; false for anything else Python runs, which is read as any other command. */
    function pythonTool(tool, args, foreign) {
      const exe = /[\\/]/.test(w[0].t) ? full(cx, w[0]) : null;
      if (isPip(tool)) { python(pyCall('pip', args), exe); return true; }
      if (isPython(tool)) {
        let i = 0;
        while (args[i]?.t.startsWith('-') && !/^-(?:[A-Za-z]*m|c|-?help|V|-version)$/.test(args[i].t)) i += /^-[WX]$/.test(args[i].t) ? 2 : 1;
        if (!/^-[A-Za-z]*m$/.test(args[i]?.t ?? '')) return false;
        const mod = args[i + 1]?.t, rest = args.slice(i + 2);
        if (mod === 'pip') { const ver = /\d\.\d+$/.exec(tool)?.[0], r = pyCall('pip', rest); python(r && ver && !r.python ? { ...r, python: ver } : r, exe); return true; }
        if (mod === 'uv' || mod === 'pipx') return pythonTool(mod, rest, foreign);
        if (mod === 'ensurepip') { disk.venv(); return true; }
        if (!/^(?:venv|virtualenv)$/.test(mod)) return false;
        for (const x of rest) { const p = x.t.startsWith('-') ? null : full(cx, x); if (p) disk.fresh.push(p); }
        disk.venv();
        return true;
      }
      if (tool === 'pipx') {
        const j = args.findIndex((x) => !x.t.startsWith('-')), verb = args[j], rest = args.slice(j + 1);
        if (!verb || (verb.ok && /^(?:list|uninstall|uninstall-all|ensurepath|environment|completions|help|pin|unpin|interpreter)$/.test(verb.t))) disk.venv();
        else if (!verb.ok) python({ ...NOTHING, tool: 'pipx', unread: [`pipx ${verb.t.slice(0, 40)}`] }, null, foreign);
        else if (verb.t === 'run') return ran(pyCall('pipx', rest, 'run'), foreign, exe);
        else if (verb.t === 'install' || verb.t === 'inject') python(pyCall('pipx', rest, verb.t), exe, foreign);
        // pip in a program's own environment, which may have settings of its own.
        else if (verb.t === 'runpip') elsewhere([{ t: 'pip', ok: true }, ...rest.slice(1)], { foreign: true });
        else return false;
        return true;
      }
      if (tool === 'uvx') return ran(pyCall('uv', args, 'run'), foreign);
      const skip = (list) => { let n = 0; while (list[n]?.t.startsWith('-')) n += /^--(?:project|directory|config-file|cache-dir|color|allow-insecure-host|trusted-host|tls-ca-store)$/.test(list[n].t) ? 2 : 1; return n; };
      const i = skip(args);
      const [lead, sub, rest] = [args.slice(0, i), args[i]?.t, args.slice(i + 1)];
      if (sub === 'add') python(pyCall('uv', [...lead, ...rest], 'add'), null, foreign);
      else if (sub === 'pip') { if (rest[0]?.t === 'install') python(pyCall('uv', [...lead, ...rest.slice(1)], 'pip'), null, foreign); else disk.venv(); }
      else if (sub === 'tool') {
        const j = skip(rest), verb = rest[j], words = [...lead, ...rest.slice(0, j), ...rest.slice(j + 1)];
        if (verb && !verb.ok) python({ ...NOTHING, unread: [`uv tool ${verb.t.slice(0, 40)}`] }, null, foreign);
        else if (/^(?:run|uvx)$/.test(verb?.t ?? '')) return ran(pyCall('uv', words, 'run'), foreign);
        else if (verb?.t === 'install') python(pyCall('uv', words, 'tool'), null, foreign);
        else disk.venv();
      }
      else if (sub === 'run') {
        const at = rest.findIndex((x, n) => x.ok && (isPip(progName(x.t)) || (isPython(progName(x.t)) && rest[n + 1]?.t === '-m' && rest[n + 2]?.t === 'pip')));
        if (at < 0) return false;
        one(Object.assign(rest.slice(at), { scope: [], to: [], op: cmd.op }), how, scope, depth);
      } else if (sub === 'init' || sub === 'venv') { for (const x of rest) { const p = x.t.startsWith('-') ? null : full(cx, x); if (p) disk.fresh.push(p); } disk.venv(); }
      else if (/^(?:python|lock|sync|remove|tree|export|version|cache|self|build|help)$/.test(sub ?? '')) disk.venv();
      else return false;
      return true;
    }
    /** A program fetched and run: what it is, then what it is told to install (`uvx pip install x`). It may change anything, as npx's may. */
    function ran(r, foreign, exe = null) {
      if (!r) { disk.venv(); return true; }
      python(r, exe, foreign);
      if (r.then?.[0].ok && isTool(r.then[0].t)) elsewhere(r.then, { foreign: true });
      disk.made = true;
      return true;
    }
    function ranFile(f, here) { const file = f.ok ? cx.files[key(cx, f.t)] : null; if (file) nested(file.t, 'bash', here); }
  };
  /** `git clone url [dir]`, `gh repo clone x [dir]`: a folder whose settings came with it. */
  function cloned(cx, args, gh) {
    const pos = [];
    let from = null;
    for (let i = 0; i < args.length; i++) {
      if (!args[i].t.startsWith('-')) pos.push(args[i]);
      else if (args[i].t === '--') { if (pos.length > 2) break; }
      else if (args[i].t === '-C' && !pos.length) from = args[++i];
      else if (/^(?:-c|-b|--branch|-o|--origin|--config|-u|--upload-pack|--depth|-j|--jobs|--reference|--separate-git-dir|--template|--filter|--shallow-since|--upstream-remote-name)$/.test(args[i].t)) i++;
    }
    if (pos[0]?.t === 'worktree' && pos[1]?.t === 'add') { const p = pos[2] && full(cx, pos[2]); if (p) disk.cloned.push(p); return; }
    // Any other command that can change the files here may bring another config: a pull, a checkout of another branch.
    if (pos[0]?.t === 'init' && pos[1]) { const p = full(cx, pos[1]); if (p) disk.fresh.push(p); }
    if (pos[0]?.t !== 'clone') { if (!gh && pos[0] && !(pos[0].ok && GIT_READS.has(pos[0].t)) && !(/^(?:checkout|switch)$/.test(pos[0].t) && args.some((x) => /^-[bcBC]$/.test(x.t)) && pos.length < 3)) disk.made = true; return; }
    const to = pos[2] ?? (pos[1]?.ok ? { t: pos[1].t.replace(/[\\/]+$/, '').replace(/\/?\.git$/, '').replace(/^.*[\\/:]/, ''), ok: true } : null);
    const p = to && !from ? full(cx, to) : null;
    if (!p || /^\.[\\/]?$/.test(to.t)) disk.made = true; else disk.cloned.push(p);
  }
  walk(command, shell, [], 0);
  // PowerShell and cmd don't say here which operator ran what: anything but a plain list may not run in order.
  if (shell !== 'bash' && /[{|&]|\b(?:if|for|goto)\b/i.test(command)) whole.branchy = true;
  if (shell !== 'bash' && /\b(?:for|foreach|while|until|function|goto)\b|\bdo\b|%\s*\{/i.test(command)) whole.loops = true;
  // A change of registry anywhere counts for every install; so does an unread step anywhere once commands can run again or later.
  for (const x of out) { x.changes = whole.changes; if (x.py) x.changes = whole.py; if (whole.loops && disk.made) x.made = true; if (whole.loops && disk.seen) x.seen = true; }
  if (!whole.branchy && !whole.unsure) return out;
  // Which moves ran, and from where, isn't known: every folder any of them could reach from any other counts.
  const reach = new Set(['.', ...whole.visited]);
  for (const p of reach) { for (const s of whole.steps) { const next = `${p}/${s}`.replace(/^(?:\.\/)+(?=.)/, ''); if (next.length < 400 && !reach.has(next) && exists(next)) reach.add(next); } if (reach.size > 100) break; }
  const lost = reach.size > 100, folders = [...reach];
  return out.map((x) => (whole.branchy || x.unsure ? { ...x, ...(lost ? { dir: null } : {}), unsure: true, visited: [...new Set([...x.visited, ...folders])], ...(whole.branchy ? { regs: [...x.regs, ...whole.regs.map(({ cli: _cli, ...y }) => y)] } : {}) } : x));
}
/** A Python install of which nothing could be read but that it is one. */
const NOTHING = { tool: 'uv', specs: [], files: [], limits: [], urls: [], remote: [], unread: [] };
const ROOTED = /^(?:[\\/]|[A-Za-z]:|\0)/;
/** Around a folder in a path: the top of the git repo that folder is in (lib.mjs finds it). */
export const GIT_ROOT = '\0';
const CONFIG = /(?:^|[\\/])(?:\.npmrc|\.yarnrc(?:\.yml)?|\.?bunfig\.toml|pnpm-workspace\.yaml)$/;
const GIT_READS = words('status add commit log diff show push fetch branch rev-parse remote tag config blame describe ls-files ls-remote rev-list shortlog reflog init grep notes cat-file merge-base');
/** Whether a command from INERT was given something to do that this can't follow: a script, a copy of files not named, a delete. */
function changesUnseen(name, args) {
  if (/^(?:node|python3?)$/.test(name)) {
    const at = args.findIndex((x) => /^(?:-\w*[epc]|--eval|--print)$/.test(x.t));
    return at < 0 ? !args.every((x) => /^(?:-v|-V|--version)$/.test(x.t)) : writesFiles(args[at + 1]) || args.length > at + 2;
  }
  if (name === 'find') return args.some((x) => /^-(?:exec|delete|ok|fprint)/.test(x.t));
  if (name === 'cp' || name === 'mv') return args.some((x) => !x.ok || (/^-\w*[rRa]/.test(x.t) || x.t === '--recursive') || (!x.t.startsWith('-') && ((!x.q && /[*?[]/.test(x.t)) || isManifest(x.t) && x === args.at(-1)))) || (name === 'mv' && args.some((x) => !x.t.startsWith('-') && !/\.\w+$/.test(baseName(x.t))));
  if (name === 'curl' || name === 'wget') return args.some((x) => /^-\w*O|^--remote-name|-P$/.test(x.t)) && args.some((x) => !x.ok);
  return false;
}
const writesFiles = (code) => !code?.ok || /write|append|rename|copy|link|rm\(|exec|spawn|process\.binding|import\(|\bos\.|shutil|subprocess|dump\(|open\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]/i.test(code.t);
/** Whether a command that names a package.json can change it: a read (`node -p`, `cp package.json package.bak`) can't. */
function rewrites(name, args) {
  if (!args.some((x) => /package\.json/.test(x.t))) return false;
  if (/^(?:jq|awk)$/.test(name)) return false;
  if (name === 'sed' || name === 'perl') return args.some((x) => /^-\w*i|^--in-place/.test(x.t));
  if (/^(?:node|python3?|ruby)$/.test(name)) {
    const at = args.findIndex((x) => /^(?:-\w*[epc]|--eval|--print)$/.test(x.t));
    return at < 0 || writesFiles(args[at + 1]);
  }
  if (/^(?:cp|copy|copy-item|rsync)$/.test(name)) { const to = args.filter((x) => !x.t.startsWith('-')).at(-1); return isManifest(to.t) || !/\.\w+$/.test(baseName(to.t)); }
  if (name === 'curl') return args.some((x) => /^(?:-\w*[oO]|--output|--remote-name)/.test(x.t));
  return true;
}
const PLAIN_DEPS = /"(?:dev|optional)?dependencies"/i;

/** The script `bash -c "..."` runs ({ t }), or the file it runs ({ t, file: true, ok }), or null when it reads its input. */
function shellScript(args) {
  let c = false, s = false;
  for (let i = 0; i < args.length; i++) {
    const { t, ok } = args[i];
    if (/^[-+]/.test(t) && t !== '-') { if (/^-[a-z]*c/i.test(t) && !t.startsWith('--')) c = true; if (/^-[a-z]*s/.test(t) && !t.startsWith('--')) s = true; if (/^[-+][a-z]*o$/i.test(t)) i++; continue; }
    if (c) return { t, ok };
    return s || t === '-' ? null : { t, ok, file: true };
  }
  return null;
}
/** The script `powershell -Command ...` runs; -EncodedCommand is read, -File isn't. */
function psScript(args, stdin) {
  for (let i = 0; i < args.length; i++) {
    const t = lower(args[i].t);
    if (!/^[-/]\w/.test(t)) return /\.ps1$/.test(t) ? null : args.slice(i).map((x) => x.t).join(' ');
    const k = t.slice(1);
    if ('command'.startsWith(k)) { const rest = args.slice(i + 1); return rest.length === 1 && rest[0].t === '-' ? stdin?.t ?? null : rest.map((x) => x.t).join(' '); }
    if (k === 'ec' || 'encodedcommand'.startsWith(k)) { try { return Buffer.from(args[i + 1]?.t ?? '', 'base64').toString('utf16le'); } catch { return null; } }
    if ('file'.startsWith(k)) return null;
    if (!/^(?:nop\w*|nol\w*|noni\w*|noe\w*|sta|mta|login|l)$/.test(k)) i++;
  }
  return stdin?.t ?? null;
}

/** Package specs named in a shell command's installs, in order, but for those it says come from another registry. */
export const parseInstall = (command, shell) => installs(command, shell).flatMap((x) => x.specs.filter((s) => x.regs.every((r) => (r.scope && !s.name.startsWith(`${r.scope}/`)) || (r.url && PUBLIC_NPM.test(r.url)))));

/** `command` with one package argument's version (or, with `name`, its name) replaced: only a whole argument is touched, so
 *  `cd axios-app && npm i axios@1.7.2` keeps its folder. */
export function replaceSpec(command, spec, to) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const asked = `${spec.name}${spec.version ? `@${spec.version}` : ''}`;
  for (const body of [esc(asked), `${esc(spec.name)}(?:@[^\\s'"\`;|&<>()]+)?`]) {
    const all = [...command.matchAll(new RegExp(`(?<![\\w@/.:-])${body}(?![\\w@/.-])`, 'g'))];
    // The last one after an installer's verb; a name before any installer is something else.
    const from = command.search(/\b(?:npm|npx|pnpm|pnpx|yarn|yarnpkg|bun|bunx|expo)\b/);
    const hit = all.find((m) => m.index > from) ?? all[0];
    if (hit) return command.slice(0, hit.index) + to + command.slice(hit.index + hit[0].length);
  }
  return undefined;
}
