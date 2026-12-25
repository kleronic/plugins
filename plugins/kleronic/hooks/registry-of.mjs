// Which registry an install asks, answered by npm itself (22 Dec). Reading config files by hand kept missing one: an environment
// variable, a prefix that moves npm's global file. So npm is asked: `npm config get registry`, and `@scope:registry` for a scoped
// name. Only an answer of npm's own registry makes a name public; an error or no answer in 1.5 s is 'unknown'.
//
// Nothing a project holds can decide what runs (a repo's .corepack.env pointed Corepack at a pnpm of its own, and
// asking pnpm ran it). npm is started by its full path, only when that path is npm's own npm-cli.js outside the project, in an
// empty folder of ours. It never sees the project: the registry lines of the project's .npmrc, and no others, are read here,
// checked to be plain URLs and written into that folder. pnpm, yarn and bun are never started, installed through Corepack or not:
// lib.mjs reads the files and variables they have besides npm's.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { findLockfile, LOCK_TOOL, pinOf } from './lockfiles.mjs';
import { cleanPath, CONFIG_MAX, inProject, program, projectTop, readJson, readPlain, real, there, up } from './safe.mjs';

export const ASK_MS = 1500;
const NPMJS = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/;
const URL_ = /^https?:\/\/[\w.:/@%~+-]+$/;
const WIN = process.platform === 'win32';
const isKind = (p, kind) => { try { return statSync(p)[kind](); } catch { return false; } };

/** The tool a folder's packages are added with: from the folder its lockfile is in (its own, or its workspace's top), else from the folder
 *  itself, the nearest one up to the top of the repo that pins a tool, has a lockfile or a tool's own settings file. No sign anywhere: npm. */
export function projectTool(dir) {
  const lock = findLockfile(dir), at = lock && real(dirname(lock.file));
  for (const d of up(at ?? real(dir))) {
    const pin = pinOf(d);
    if (pin) return pin;
    if (d === at) return LOCK_TOOL[lock.kind];
    const near = findLockfile(d)?.kind, set = Object.keys(SIGNS).find((f) => there(join(d, f)));
    if (near || set) return LOCK_TOOL[near] ?? SIGNS[set];
    if (there(join(d, '.git'))) break;
  }
  return 'npm';
}

export const TOOLS = ['npm', 'pnpm', 'yarn', 'bun'];
/** Files that say which tool a folder is installed with. */
const SIGNS = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'pnpm-workspace.yaml': 'pnpm', '.pnpmfile.cjs': 'pnpm', '.pnpmfile.mjs': 'pnpm', 'yarn.lock': 'yarn', '.yarnrc.yml': 'yarn', '.yarnrc': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun', 'bunfig.toml': 'bun' };
/** Every tool that may install what a folder's package.json lists: those its own files name and, for a member of a workspace, those the
 *  workspace's top names (`root`). With no such file it could be any of them, and then every tool's settings count. A pin to a tool that
 *  isn't one of the four is kept, so that the answer is that it can't be told. */
export function toolsOf(dir, root) {
  const out = new Set();
  for (const d of new Set([dir, ...(root ? [root] : [])])) {
    for (const [f, t] of Object.entries(SIGNS)) if (there(join(d, f))) out.add(t);
    const j = readJson(join(d, 'package.json')), pin = /^([a-z]+)@/.exec(String(j?.packageManager ?? ''))?.[1];
    for (const p of [pin, ...[j?.devEngines?.packageManager].flat().map((x) => x?.name)]) if (typeof p === 'string') out.add(p);
  }
  return out.size ? [...out] : TOOLS;
}

/** The folders whose .npmrc npm may take as the project's, for an install in `dir`: the nearest with a package.json or node_modules,
 *  and any above it that declares workspaces. null when one can't be read. */
export function npmProjects(dir) {
  const out = [];
  for (const d of up(dir)) {
    const pkg = isKind(join(d, 'package.json'), 'isFile');
    if (!out.length) { if (pkg || isKind(join(d, 'node_modules'), 'isDirectory')) out.push(d); continue; }
    if (!pkg) continue;
    if (readPlain(join(d, 'package.json')) === null) return null;
    if (readJson(join(d, 'package.json'))?.workspaces) out.push(d);
  }
  return out.length ? out : [resolve(dir)];
}

/** The registry lines of a folder's .npmrc, as npm would read them, or null when they can't be told for sure: a file that isn't
 *  plain, an escape, a section, a setting that points npm at other files, a value that isn't a plain URL. */
export function registryLines(dir) {
  const text = readPlain(join(dir, '.npmrc'), CONFIG_MAX);
  if (text === null) return null;
  const out = [];
  for (const raw of (text ?? '').split(/\r?\n|\r/)) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === ';') continue;
    if (line[0] === '[' || line.length > 4096) return null;
    const e = line.indexOf('='), key = (e < 0 ? line : line.slice(0, e)).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (/[^\x20-\x7e]|\\/.test(key) || /["']/.test(key)) return null;
    if (/^(?:userconfig|globalconfig|prefix|global|location|workspaces?)(?:\[\])?$/i.test(key)) return null;
    if (!/(?:^|:)registry(?:\[\])?$/i.test(key)) continue;
    const value = (e < 0 ? '' : line.slice(e + 1)).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (!/^(?:@[\w.-]+:)?registry$/.test(key) || !URL_.test(value)) return null;
    out.push(`${key}=${value}`);
  }
  return out;
}

/** Variables a command sets, as npm would take them: the registries, or null when one can't be read, or points npm at other files, or
 *  changes which npm or Node runs or what it loads. */
export function settingsOf(vars) {
  const out = {};
  for (const [k, v] of Object.entries(vars ?? {})) {
    if (/^npm_config_(?:@[\w.-]+:)?registry$/i.test(k)) {
      if (!URL_.test(v) || Object.keys(process.env).some((x) => x !== k && x.toLowerCase() === k.toLowerCase())) return null;
      out[k] = v;
    } else if (/^(?:npm_config_(?:.*config|prefix|global|location|workspaces?|node.?options|script.?shell)$|(?:PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PREFIX|ENV|BASH_ENV|PATHEXT|ComSpec)$|NODE_|LD_|DYLD_|COREPACK_|NVM_|VOLTA_|FNM_|MISE_|ASDF_|XDG_|npm_execpath)/i.test(k)) return null;
  }
  return out;
}

/** npm's own script and what starts it, or null: never a Corepack or version-manager stand-in, never one inside the project. */
function npmCli(dir) {
  const p = program('npm', dir);
  if (!p) return null;
  const top = projectTop(dir), cli = WIN ? join(dirname(p), 'node_modules', 'npm', 'bin', 'npm-cli.js') : real(p);
  if (!/[\\/]npm[\\/]bin[\\/]npm-cli\.js$/.test(cli) || !isKind(cli, 'isFile') || inProject(cli, top)) return null;
  const beside = join(dirname(p), WIN ? 'node.exe' : 'node'), node = isKind(beside, 'isFile') ? beside : program('node', dir);
  return node && /node(?:\.exe)?$/i.test(node) && !inProject(node, top) ? [node, cli] : null;
}

/** What npm prints for one question asked in `cwd`, or null for an error or no answer in time. */
function print([node, cli], args, { cwd, env, ms }) {
  return new Promise((done) => {
    let p, out = '';
    try { p = spawn(node, [cli, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: !WIN }); } catch { return done(null); }
    const end = (v) => { clearTimeout(t); done(v); };
    const t = setTimeout(() => { try { if (WIN) p.kill(); else process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } p.stdout.destroy(); p.unref(); done(null); }, ms);
    p.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
    p.on('error', () => end(null));
    p.on('close', (code) => end(code === 0 ? out.trim() : null));
  });
}

const says = (v) => (v === null || v === undefined ? 'unknown' : NPMJS.test(v) ? 'public' : /^https?:\/\/\S+$/.test(v) ? 'private' : 'unknown');
/** npm's answer for a project in `dir` whose .npmrc says `lines`: { '': verdict, '@scope': verdict }, each 'public', 'private' or
 *  'unknown'. `dir` is only what the npm that is started must not be inside. */
export async function askNpm(dir, { lines = [], flags = [], env = {}, scopes = [], ms = ASK_MS } = {}) {
  const none = Object.fromEntries(['', ...scopes].map((s) => [s, 'unknown'])), top = projectTop(dir);
  const cli = scopes.some((s) => !/^@[\w.-]+$/.test(s)) || flags.some((f) => !/^--(?:global|location=(?:global|user|project)|(?:@[\w.-]+:)?registry=https?:\/\/[\w.:/@%~+-]+)$/.test(f)) ? null : npmCli(dir);
  // A variable of this process may point npm at a file of the project's (a project's own settings can set variables).
  if (!cli || Object.entries(process.env).some(([k, v]) => /^npm_config_(?:.*config|prefix)$/i.test(k) && v && (!isAbsolute(v) || inProject(v, top)))) return none;
  let cwd;
  try {
    cwd = mkdtempSync(join(tmpdir(), 'kleronic-ask-'));
    if (inProject(cwd, top)) return none;
    writeFileSync(join(cwd, 'package.json'), '{}');
    writeFileSync(join(cwd, '.npmrc'), lines.map((l) => `${l}\n`).join(''));
    const { NODE_OPTIONS: _o, NODE_PATH: _p, ...rest } = process.env;
    for (const k of Object.keys(rest)) if (/^path$/i.test(k)) delete rest[k];
    const o = { cwd, ms, env: { ...rest, ...env, PATH: cleanPath(dir).join(delimiter), COREPACK_ENV_FILE: '0', COREPACK_ENABLE_PROJECT_SPEC: '0', COREPACK_ENABLE_STRICT: '0', COREPACK_ENABLE_NETWORK: '0',
      NO_UPDATE_NOTIFIER: '1', npm_config_update_notifier: 'false', npm_config_logs_max: '0', NO_COLOR: '1', FORCE_COLOR: '0', NoDefaultCurrentDirectoryInExePath: '1' } };
    const t = await print(cli, ['config', 'get', 'registry', ...scopes.map((s) => `${s}:registry`), ...flags], o);
    if (t === null) return none;
    // Several keys come back as `key=value` lines, one key as its value alone.
    const vals = scopes.length ? Object.fromEntries(t.split(/\r?\n/).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : { registry: t };
    return Object.fromEntries(['', ...scopes].map((s) => { const v = s ? vals[`${s}:registry`] : vals.registry; return [s, s && (v === 'undefined' || v === '') ? says(vals.registry) : says(v)]; }));
  } catch { return none; } finally { if (cwd) try { rmSync(cwd, { recursive: true, force: true }); } catch { /* left for the system to clear */ } }
}

let answer = askNpm;
/** Tests give their own answers; undefined puts npm back. */
export const setAsk = (f) => { answer = f ?? askNpm; };

const FILE = 'registries.json';
const stamp = (p) => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };
/** Asks npm once a session for each set of settings: kept as hashes and one word each, in one small file, and asked again when one of
 *  the person's own config files (`own`) has changed. */
export async function registryAnswers(dir, { lines = [], flags = [], env = {}, scopes = [], ms = ASK_MS, session, stateDir, own = [], asked = new Map() } = {}) {
  const hash = (...x) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24);
  const mine = Object.entries(process.env).filter(([k]) => /registry|npm_config|^(?:home|userprofile|appdata|prefix|path)$/i.test(k)).sort();
  const base = hash(session ?? '', projectTop(dir), lines, flags, Object.entries(env).sort(), mine, [join(homedir(), '.npmrc'), ...own].map(stamp));
  const file = join(stateDir, FILE), who = hash('session', session ?? '');
  let kept = {};
  if (session) { try { const j = JSON.parse(readFileSync(file, 'utf8')); if (j.session === who && j.answers && typeof j.answers === 'object') kept = j.answers; } catch { /* none yet */ } }
  const key = (s) => hash(base, s), out = {}, want = [];
  for (const s of ['', ...scopes]) { const v = kept[key(s)]; if (v === 'public' || v === 'private' || v === 'unknown') out[s] = v; else want.push(s); }
  if (!want.length) return out;
  // The same question for another folder of the same check waits for the one answer (`asked`): npm takes a third of a second to start.
  const t0 = Date.now(), one = hash(base, want);
  if (!asked.has(one)) asked.set(one, answer(dir, { lines, flags, env, scopes: want.filter(Boolean), ms }));
  const got = await asked.get(one);
  Object.assign(out, Object.fromEntries(want.map((s) => [s, got[s] ?? 'unknown'])));
  // An npm that ran out of time is asked again next time; one that answered, or failed at once, isn't.
  if (session && Date.now() - t0 < ms) {
    try {
      mkdirSync(stateDir, { recursive: true });
      const all = Object.entries({ ...kept, ...Object.fromEntries(want.map((s) => [key(s), out[s]])) }).slice(-1000);
      writeFileSync(file, JSON.stringify({ session: who, answers: Object.fromEntries(all) }), { mode: 0o600 });
    } catch { /* asked again next time */ }
  }
  return out;
}

/** Files the person's shell reads at its start: a registry set there that this process doesn't have was set for the shell the
 *  command runs in, and not for the question asked here. */
export function shellSets(home = homedir(), names = /(?:p?npm_config_|YARN_|BUN_CONFIG_|XDG_CONFIG_HOME)[\w:@.-]*/, env = process.env) {
  const sets = new RegExp(`^[ \\t]*(?:export[ \\t]+|set[ \\t]+(?:-\\w+[ \\t]+)*|\\$env:)?(${names.source})[ \\t=]`, 'gim');
  const files = ['.zshenv', '.zprofile', '.zshrc', '.bash_profile', '.bash_login', '.profile', '.bashrc', '.config/fish/config.fish', 'Documents/PowerShell/Microsoft.PowerShell_profile.ps1', 'Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1'];
  try { for (const f of readdirSync(join(home, '.config/fish/conf.d')).slice(0, 100)) files.push(`.config/fish/conf.d/${f}`); } catch { /* no fish */ }
  return files.some((f) => { const t = existsSync(join(home, f)) ? readPlain(join(home, f), 1 << 20, { own: true }) : ''; return t === null || [...(t ?? '').matchAll(sets)].some((m) => env[m[1]] === undefined); });
}
