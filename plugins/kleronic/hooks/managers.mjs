// What each package manager's command line installs: which words are packages, which are a flag's value, which folder it
// installs in and which registry it asks. npm's tables are npm's own (npm 10.9: @npmcli/config definitions and shorthands,
// lib/utils/cmd-list.js), read the way npm reads them (nopt, abbrev), so an abbreviation, an alias or a flag npm doesn't know
// means here what it means there. A word that can't be told apart (after a flag pnpm, yarn or bun may or may not take a value
// for) is named in `unread`: the person is asked, and the word goes nowhere.
import { splitSpec } from './advisories.mjs';

const words = (s) => new Set(s.trim().split(/\s+/));

// ---------- npm's own tables ----------

const NPM_BARE = words(`all allow-same-version audit bin-links color commit-hooks description dev diff-ignore-all-space diff-name-only diff-no-prefix diff-text dry-run
  engine-strict expect-results force foreground-scripts format-package-lock fund git-tag-version global global-style if-present ignore-scripts
  include-staged include-workspace-root install-links json legacy-bundling legacy-peer-deps link long offline omit-lockfile-registry-resolved optional
  package-lock package-lock-only parseable prefer-dedupe prefer-offline prefer-online production progress provenance read-only rebuild-bundle save
  save-bundle save-dev save-exact save-optional save-peer save-prod shrinkwrap sign-git-commit sign-git-tag strict-peer-deps strict-ssl timing unicode
  update-notifier usage version versions workspaces workspaces-update yes`);
const NPM_VALUE = words(`_auth access also audit-level auth-type before browser ca cache cache-max cache-min cafile call cert cidr cpu depth diff diff-dst-prefix
  diff-src-prefix diff-unified editor expect-result-count fetch-retries fetch-retry-factor fetch-retry-maxtimeout fetch-retry-mintimeout fetch-timeout
  git globalconfig heading https-proxy include init-author-email init-author-name init-author-url init-license init-module init-version
  init.author.email init.author.name init.author.url init.license init.module init.version install-strategy key libc local-address location
  lockfile-version loglevel logs-dir logs-max maxsockets message node-options noproxy omit only os otp package pack-destination prefix preid
  provenance-file proxy registry replace-registry-host save-prefix sbom-format sbom-type scope script-shell searchexclude searchlimit searchopts
  searchstaleness shell tag tag-version-prefix umask user-agent userconfig viewer which workspace`);
const NPM_SHORT = {'enjoy-by':'before', d: 'loglevel=', dd: 'loglevel=', ddd: 'loglevel=', quiet: 'loglevel=', q: 'loglevel=', s: 'loglevel=',
  silent: 'loglevel=', verbose: 'loglevel=', desc: 'description', help: 'usage', local: 'no-global', n: 'no-yes', no: 'no-yes', porcelain: 'parseable',
  readonly: 'read-only', reg: 'registry', iwr: 'include-workspace-root', a: 'all', c: 'call', f: 'force', g: 'global', L: 'location', l: 'long',
  m: 'message', p: 'parseable', C: 'prefix', S: 'save', B: 'save-bundle', D: 'save-dev', E: 'save-exact', O: 'save-optional', P: 'save-prod', '?':'usage',
  H: 'usage', h: 'usage', v: 'version', w: 'workspace', ws: 'workspaces', y: 'yes'};
const NPM_COMMANDS = words(`access adduser audit bugs cache ci completion config dedupe deprecate diff dist-tag docs doctor edit exec explain explore find-dupes fund get help
  help-search hook init install install-ci-test install-test link ll login logout ls org outdated owner pack ping pkg prefix profile prune publish query
  rebuild repo restart root run-script sbom search set shrinkwrap star stars start stop team test token uninstall unpublish unstar update version view
  whoami`);
const NPM_ALIASES = {author: 'owner', home: 'docs', issues: 'bugs', info: 'view', show: 'view', find: 'search', add: 'install', unlink: 'uninstall',
  remove: 'uninstall', rm: 'uninstall', r: 'uninstall', un: 'uninstall', rb: 'rebuild', list: 'ls', ln: 'link', create: 'init', i: 'install',
  it: 'install-test', cit: 'install-ci-test', up: 'update', c: 'config', s: 'search', se: 'search', tst: 'test', t: 'test', ddp: 'dedupe', v: 'view',
  run: 'run-script', 'clean-install':'ci', 'clean-install-test':'install-ci-test', x: 'exec', why: 'explain', la: 'll', verison: 'version', ic: 'ci',
  innit: 'init', in: 'install', ins: 'install', inst: 'install', insta: 'install', instal: 'install', isnt: 'install', isnta: 'install', isntal: 'install',
  isntall: 'install', 'install-clean':'ci', 'isntall-clean':'ci', hlep: 'help', 'dist-tags':'dist-tag', upgrade: 'update', udpate: 'update',
  rum: 'run-script', sit: 'install-ci-test', urn: 'run-script', ogr: 'org', 'add-user':'adduser'};

/** The one word of `list` that `k` is a prefix of, or k itself when listed (npm's abbrev). */
function abbrev(list, k) {
  if (list.has(k)) return k;
  let hit;
  for (const w of list) if (k && w.startsWith(k)) { if (hit) return undefined; hit = w; }
  return hit;
}
const NPM_FLAGS = new Set([...NPM_BARE, ...NPM_VALUE]);
const NPM_WORDS = new Set([...NPM_COMMANDS, ...Object.keys(NPM_ALIASES)]);
/** The npm command a word runs (`inst` is install, `up` is update, `installTest` is install-test), or undefined. */
export function npmCommand(w) {
  const c = String(w).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  if (NPM_COMMANDS.has(c)) return c;
  if (Object.hasOwn(NPM_ALIASES, c)) return NPM_ALIASES[c];
  let a = abbrev(NPM_WORDS, c);
  while (a && Object.hasOwn(NPM_ALIASES, a)) a = NPM_ALIASES[a];
  return a;
}
/** One npm flag: its full name and whether the next word is its value. A flag npm doesn't know takes none (nopt). */
function npmFlag(raw) {
  let k = raw.replace(/^-+/, '');
  if (!NPM_FLAGS.has(k)) {
    const short = (x) => (NPM_SHORT[x].endsWith('=') ? { key: NPM_SHORT[x].slice(0, -1), value: false } : npmFlag(NPM_SHORT[x]));
    if (Object.hasOwn(NPM_SHORT, k)) return short(k);
    if (k.length > 1 && [...k].every((x) => Object.hasOwn(NPM_SHORT, x))) { const all = [...k].map(short); return { ...all.at(-1), also: all.slice(0, -1).map((x) => x.key) }; }
    if (!abbrev(NPM_FLAGS, k)) { const s = abbrev(new Set(Object.keys(NPM_SHORT)), k); if (s) return short(s); }
  }
  if (/^no-/i.test(k)) { const on = k.replace(/^(?:no-)+/i, ''); return { key: abbrev(NPM_FLAGS, on) ?? on, value: false, no: true }; }
  k = abbrev(NPM_FLAGS, k) ?? k;
  return { key: k, value: NPM_VALUE.has(k) };
}

// ---------- pnpm, yarn and bun ----------

/** Flags whose next word is a value, by the name they are treated under here. */
const VALUE = words(`filter filter-prod dir prefix cwd tag registry save-prefix config global-dir global-folder global-bin-dir modules-folder modules-dir cache-folder cache
  cache-dir state-dir loglevel omit include only script-shell reporter store-dir virtual-store-dir lockfile-dir network-timeout network-concurrency child-concurrency
  workspace-concurrency mutex proxy https-proxy http-proxy noproxy cpu os libc backend depth mode allow-build node-linker linker scope maxsockets cafile ca cert key otp access
  minimum-release-age package-import-method public-hoist-pattern hoist-pattern save-catalog-name fetch-retries fetch-timeout userconfig globalconfig npmrc-auth-file use-yarnrc pnpmfile global-pnpmfile config-dir
  preferred-cache-folder link-folder user-agent node-options package call shell-emulator-path use-node-version test-pattern changed-files-ignore-pattern workspace
  concurrent-scripts lockfile registry-url minimum-release-age-exclude env-file`);
/** Flags that take none, so the word after them is a package. */
const BARE = words(`save save-dev save-prod save-optional save-peer save-exact save-bundle save-catalog save-workspace-protocol global force legacy-peer-deps strict-peer-deps
  strict-peer-dependencies audit fund silent quiet verbose yes dry-run ignore-scripts package-lock package-lock-only prefer-offline prefer-online prefer-dedupe offline
  production prod dev exact latest recursive workspace-root workspaces include-workspace-root ignore-workspace-root-check ignore-workspace ignore-pnpmfile peer optional
  tilde caret trust interactive install-links foreground-scripts json long progress color frozen-lockfile lockfile-only fix-lockfile merge-git-branch-lockfiles
  shamefully-hoist cached check fix npm pnpm yarn bun ignore-engines ignore-platform ignore-optional non-interactive bin-links engine-strict development only-missing
  prefer-frozen-lockfile resolution-only side-effects-cache side-effects-cache-readonly use-store-server use-running-store-server strict-store-pkg-content-check
  no-save aggregate-output stream parallel sort bail if-present shell-mode silent-dlx update-checksums refresh-lockfile check-files flat har pure-lockfile
  skip-integrity-check link-duplicates focus enable-pnp disable-pnp ignore-workspace-cycles dangerously-allow-all-builds force-legacy-deploy shared-workspace-lockfile
  auto-install-peers dedupe-peer-dependents no-verify verify no-cache no-progress no-summary only-dev analyze hot watch version help`);
const SHORT_VALUE = { C: 'dir', F: 'filter', c: 'config' };
const ALIAS = { cwd: 'dir', prefix: 'dir', 'filter-prod': 'filter', 'npmrc-auth-file': 'userconfig' };
function otherFlag(pm, raw) {
  const long = raw.startsWith('--');
  const k = raw.replace(/^-+/, '');
  if (!long) {
    const last = k.at(-1) ?? '';
    if (pm === 'yarn' && /^p$/.test(k)) return { key: 'peer', value: false };
    if (Object.hasOwn(SHORT_VALUE, last) && !(last === 'c' && pm === 'pnpm')) return { key: SHORT_VALUE[last], value: true };
    return { key: k, value: false, unknown: !/^[DEPOSTWLgfsdywrRqAivh]+$/.test(k) };
  }
  if (/^no-/.test(k)) return { key: k.slice(3), value: false, no: true };
  if (/^config\./.test(k)) return { key: k.slice(7), value: false };
  if (VALUE.has(k)) return { key: ALIAS[k] ?? k, value: true };
  return { key: k, value: false, unknown: !BARE.has(k) };
}

// ---------- package arguments ----------

/** The public npm registry and the public mirrors that only copy it (npmmirror, formerly taobao): a name resolved
 *  from one of them is on public npm too, so its project still gets advisories (review M5). A corporate proxy or
 *  Artifactory remote can also hold private packages, so it never counts as public. */
export const PUBLIC_NPM = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com|npmmirror\.com|npm\.taobao\.org)\/?$/;

const TAGS = /^(?:latest|next|canary|beta|alpha|rc)$/;
/** One package argument as a spec to check, or null when it isn't a public registry package: a path, URL, tarball, or a
 *  spec with a protocol after the name (workspace:, git, file, link). An alias (`react@npm:other@1`) installs the package
 *  after `npm:`, so that one is checked (review, 18 Dec); `react@npm:19.0.0`, as yarn writes it, is react itself. */
export function specOf(tok, yarn = false) {
  const alias = /^((?:@[^/@\s]+\/)?[^@\s/]+)@npm:(.*)$/.exec(tok);
  if (alias) {
    const own = /^(?:[~^=<>*\d]|v\d|[xX]$|$)/.test(alias[2]) || TAGS.test(alias[2]) || (yarn && !/^@|.@/.test(alias[2]));
    return own ? splitSpec(alias[2] ? `${alias[1]}@${alias[2]}` : alias[1]) : splitSpec(alias[2]);
  }
  if (/^(?:\.|\/|~|[A-Za-z]:|file:|link:|git\+|git:|github:|https?:|workspace:)/.test(tok) || tok.includes('\\') || /\.(?:tgz|tar|tar\.gz)$/i.test(tok) || (tok.includes('/') && !tok.startsWith('@'))) return null;
  const spec = splitSpec(tok);
  return spec && !(spec.version && /[:/]/.test(spec.version)) ? spec : null;
}

/** A package argument that comes from somewhere other than npm: a tarball URL, a git URL or a GitHub shorthand. No advisory
 *  covers it. A path on this machine isn't one. */
export const isRemote = (tok) => /^(?:https?:|git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:|gist:)/.test(tok.replace(/^(?:@[^/@\s]+\/)?[^@\s/:]+@(?=\w+[+:@])/, '')) || /^[\w-]+\/[\w.-]+(?:#\S*)?$/.test(tok);
const versionOf = (t) => t.replace(/^(@?[^@]+)@.*$/, '$1');

// ---------- one command line ----------

const REG_ENV = /^(?:p?npm_config_(?:@[^:=]+:)?registry|yarn_registry|yarn_npm_registry_server|bun_config_registry)$/i;
/** Settings that point at another config file: what it says about registries isn't known here. */
const CONF_ENV = /^p?npm_config_(?:userconfig|globalconfig)$/i;
const DIR_ENV = /^npm_config_(?:local_)?prefix$/i;
const REG_KEY = /^(?:@[^:=\s]+:)?registry$/;

const VERBS = {
  pnpm: { add: words('add i install it install-test'), up: words('update up upgrade'), bare: words('i install it install-test') },
  yarn: { add: words('add'), up: words('up upgrade'), bare: words('install') },
  bun: { add: words('add a i install'), up: words('update'), bare: words('i install') },
};
const NAMES = { npm: 'npm', cnpm: 'npm', pnpm: 'pnpm', pn: 'pnpm', yarn: 'yarn', yarnpkg: 'yarn', bun: 'bun', npx: 'npx', pnpx: 'pnpx', bunx: 'bunx' };
/** The manager a program name is, or undefined. */
export const managerOf = (name) => (Object.hasOwn(NAMES, name) ? NAMES[name] : undefined);
export const installVerb = (pm, w) => (pm === 'npm' ? /^(?:install|install-test|update)$/.test(npmCommand(w) ?? '') : pm in VERBS ? VERBS[pm].add.has(w) || VERBS[pm].up.has(w) : true);

const empty = () => ({ specs: [], updates: [], remote: [], unread: [] });
const show = (t) => (t.length > 60 ? `${t.slice(0, 57)}...` : t);

/** A registry setting: the scope it is for (none: every other name) and its URL, null when that can't be read. `cli`: given on
 *  the command line, which npm and pnpm put above every config file. */
const setting = (key, url, more = {}) => ({ ...(key.startsWith('@') ? { scope: key.split(':')[0].toLowerCase() } : {}), url: url || null, ...more });
/** The registry settings a set of variables makes; one that names another config file makes every registry unknown. */
export const envRegs = (env) => Object.entries(env).flatMap(([k, v]) => (CONF_ENV.test(k) ? [{ any: true, url: null }] : REG_ENV.test(k) ? [setting(/@[^:=]+/.exec(k)?.[0] ?? '', v)] : []));

/** A walk over a command line's flags, shared by every command: `see` collects what matters about where and from which
 *  registry; it returns how many words the flag used. */
function reader(pm, env) {
  const r = { dir: undefined, select: false, flags: [], regs: envRegs(env), latest: false, noInstall: false, tool: pm, packages: [], call: null, unread: [] };
  /** `--registry $REG`, with REG set earlier in the same command, is that value. */
  const valueOf = (v) => (v?.ok ? v.t : env[/^\$\{?(\w+)\}?$/.exec(v?.t ?? '')?.[1] ?? ''] || env[String(v?.t).toLowerCase()] || null);
  for (const [k, v] of Object.entries(env)) if (DIR_ENV.test(k)) r.dir = { t: v, ok: v !== '' };
  const see = (args, i, run) => {
    const { t, ok } = args[i], next = args[i + 1];
    const eq = t.indexOf('=');
    const raw = eq > 0 ? t.slice(0, eq) : t;
    const bare = raw.replace(/^-+/, '');
    let f = REG_KEY.test(bare) ? { key: bare, value: true } : pm === 'npm' ? npmFlag(raw) : otherFlag(pm, raw);
    if (run && pm === 'npm' && raw === '-p') f = { key: 'package', value: true };
    if (run && pm === 'npm' && raw === '--shell') f = { key: 'script-shell', value: true };
    if (run && pm !== 'npm' && raw === '-p') f = { key: 'package', value: true };
    if (run && pm === 'pnpm' && raw === '-c') f = { key: 'shell-mode', value: false };
    const inline = eq > 0 ? { t: t.slice(eq + 1), ok } : null;
    const val = inline ?? (f.value ? next : null);
    let used = 1;
    if (f.value && !inline) used = next ? 2 : 1;
    else if (!f.value && !inline && pm === 'npm' && next?.ok && (next.t === 'true' || next.t === 'false' || (f.key === 'color' && next.t === 'always'))) used = 2;
    else if (f.unknown && !inline && next && !next.t.startsWith('-')) {
      // Its value, or a package? `name@1.2.3` can only be a package; anything else is named, not guessed.
      if (!(next.ok && /.@[~^=v]?\d/.test(next.t))) { r.unread.push(`${show(raw)} ${show(next.t)}`); used = 2; }
    }
    const off = f.no || (inline ?? (used === 2 && !f.value ? next : null))?.t === 'false';
    if (REG_KEY.test(f.key)) { const v = valueOf(val); r.regs.push(setting(f.key, v, { cli: true })); if (v) r.flags.push(`--${f.key}=${v}`); }
    else if (f.key === 'userconfig' || f.key === 'globalconfig' || f.key === 'use-yarnrc' || f.key === 'pnpmfile' || f.key === 'global-pnpmfile' || (f.key === 'config-dir' && pm === 'pnpm')) r.regs.push({ any: true, url: null });
    else if (f.key === 'config' && pm === 'bun') r.regs.push({ any: true, url: null });
    else if (f.key === 'global' || (f.key === 'g' && pm !== 'npm') || f.key === 'location') { if (!off) r.global = true; if (f.key === 'location') r.flags.push(`--location=${val?.ok ? val.t : 'global'}`); else if (!off && pm === 'npm') r.flags.push('--global'); }
    else if (f.key === 'prefix' || f.key === 'dir') r.dir = val ?? { t: '', ok: false };
    else if (f.key === 'workspace' || f.key === 'filter' || f.key === 'workspaces' || f.key === 'recursive' || f.key === 'r') r.select = true;
    else if (f.key === 'latest' || (f.key === 'L' && pm === 'pnpm')) r.latest = true;
    else if (f.key === 'package') { if (val) r.packages.push(val); }
    else if (f.key === 'call') r.call = val;
    else if ((f.key === 'yes' || f.key === 'install') && off) r.noInstall = true;
    if (!ok && !inline && !f.value) r.unread.push(show(t));
    return used;
  };
  return { r, see };
}
/** Puts what the flags said on a result: the folder, the workspace choice and the registry settings that apply to it. */
const finish = (out, r) => ({ ...out, unread: [...out.unread, ...r.unread], regs: r.regs, flags: r.flags, tool: r.tool, ...(r.global ? { global: true } : {}), ...(r.dir ? { at: r.dir } : {}), ...(r.select ? { select: true } : {}) });
/** Package words: specs, remote specs, and what can't be read. `evil@$VER` still names evil. */
function sort(list, yarn = false) {
  const out = empty();
  for (const { t, ok } of list) {
    if (!ok) {
      const n = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@/i.exec(t)?.[1];
      if (n) out.specs.push({ name: n });
      out.unread.push(show(t));
    } else if (isRemote(t)) out.remote.push(t);
    else {
      const s = specOf(t, yarn);
      if (s) out.specs.push(s);
      // Yarn 1 reads `a@npm:b` as package b under the name a, yarn 2 and later as a at the tag b: both are checked, and a name npm
      // doesn't have says nothing then.
      const two = yarn && /^((?:@[^/@\s]+\/)?[^@\s/]+)@npm:([a-z][\w.-]*)$/i.exec(t);
      if (two && s && s.name === two[1] && s.version === two[2] && !TAGS.test(two[2])) { out.specs.pop(); out.specs.push({ name: two[2], soft: true }, { name: two[1], soft: true }); }
    }
  }
  return out;
}

/** What one call of a package manager installs or runs. `args` are the words after its name. The result: specs, updates
 *  (moved inside the manifest's range), remote, unread, at (the folder its flags name), select (a workspace is chosen), run and
 *  bin (it downloads a package to run it once), bare (installs what the manifest says), pkg (`npm pkg set`), script (npx -c). */
export function managerCall(name, args, env = {}) {
  const pm = managerOf(name);
  if (pm === 'npx') return runCall('npm', args, env);
  if (pm === 'pnpx') return runCall('pnpm', args, env);
  if (pm === 'bunx') return runCall('bun', args, env);
  const { r, see } = reader(pm, env);
  const pos = [];
  let verb = null;
  for (let i = 0; i < args.length;) {
    const { t, ok } = args[i];
    if (ok && t === '--') { pos.push(...args.slice(i + 1)); break; }
    if (t.length > 1 && t.startsWith('-')) { i += see(args, i, false); continue; }
    if (verb === null) {
      if (!ok) return finish({ ...empty(), unread: installish(args.slice(i + 1), pm) ? [show(t)] : [] }, r);
      if (pm === 'yarn' && t === 'workspace') { r.select = true; i += 2; continue; }
      if (pm === 'yarn' && t === 'global') { r.global = true; i++; continue; }
      if (pm === 'yarn' && t === 'workspaces' && args[i + 1]?.t === 'foreach') {
        r.select = true; i += 2;
        while (i < args.length && args[i].t.startsWith('-')) i += /^(?:--include|--exclude|--from|--jobs|-j)$/.test(args[i].t) ? 2 : 1;
        if (args[i]?.t === 'run') return empty();
        continue;
      }
      if (t === 'expo') return runCall(pm, args.slice(i), env, r);
      verb = pm === 'npm' ? npmCommand(t) ?? t : t;
      const rest = args.slice(i + 1);
      // `npm exec`, `npm x`, `bun x` and `pnpm|yarn dlx` download and run a package; `pnpm exec` and `yarn exec` run a local one.
      if ((verb === 'exec' && pm === 'npm') || (verb === 'x' && pm === 'bun') || (verb === 'dlx' && pm !== 'npm')) return runCall(pm, rest, env, r);
      if (verb === 'exec') return rest[0]?.t === 'expo' ? runCall(pm, rest, env, r) : empty();
      if (pm === 'npm' ? verb === 'init' : verb === 'create') return createCall(pm, rest, env, r);
      if (pm === 'npm' && verb === 'pkg') return pkgCall(rest, env, r);
      if (!installVerb(pm, verb) && !(VERBS[pm]?.bare.has(verb))) return empty();
      i++; continue;
    }
    pos.push(args[i]); i++;
  }
  if (verb === null) return pm === 'yarn' && !args.some((w) => /^(?:-v|-h|--version|--help)$/.test(w.t)) ? finish({ ...empty(), bare: true }, r) : empty();
  const out = sort(pos, pm === 'yarn');
  const adds = pm === 'npm' ? verb !== 'update' : VERBS[pm].add.has(verb);
  if (!adds && !VERBS[pm]?.bare.has(verb)) return finish({ ...out, specs: out.specs.filter((x) => x.version), updates: out.specs.filter((x) => !x.version).map((x) => ({ name: x.name, latest: r.latest || (pm === 'yarn' && verb === 'up') })) }, r);
  if (!pos.length && !r.unread.length) return { ...finish(out, r), bare: true };
  return finish(adds ? out : empty(), r);
}
const installish = (rest, pm) => rest.some((w) => w.ok && !w.t.startsWith('-') && installVerb(pm, w.t));

/** `npx x` and its kin: the package it downloads and runs, `bin` being the command it is known by (a project that has that
 *  command installed runs its own copy, and nothing is downloaded). Also `npx expo install x`, and a package manager run this
 *  way (`npx pnpm@9 add x`), which install what they name. */
function runCall(pm, args, env, outer) {
  const { r, see } = reader(pm, env);
  if (outer) Object.assign(r, { dir: outer.dir ?? r.dir, regs: [...outer.regs, ...r.regs], flags: [...outer.flags, ...r.flags], global: outer.global || r.global, packages: [...outer.packages], select: outer.select });
  let i = 0;
  while (i < args.length) {
    const { t } = args[i];
    if (t === '--') { i++; break; }
    if (!(t.length > 1 && t.startsWith('-'))) break;
    i += see(args, i, true);
  }
  if (r.noInstall) return empty(); // only what is already installed
  const first = args[i], tool = first?.ok ? versionOf(first.t) : '';
  if (tool === 'expo' && args[i + 1]?.t === 'install') { const x = managerCall('npm', args.slice(i + 1), env); return { ...finish({ ...x, unread: [...x.unread] }, r), tool: 'project', bare: false }; } // expo picks the project's own manager
  if (managerOf(tool) && !r.packages.length) { const x = managerCall(tool, args.slice(i + 1), env); return { ...x, regs: [...(x.regs ?? []), ...r.regs], ...(x.tool ? { tool: tool === 'npx' ? 'npm' : x.tool } : {}), ...(r.dir ? { at: r.dir } : {}) }; }
  const said = r.packages.length ? r.packages : first ? [first] : [];
  return { ...finish(sort(said, pm === 'yarn'), r), run: true, ...(tool && !r.packages.length ? { bin: tool.replace(/^@[^/]+\//, '') } : {}), ...(r.call ? { script: r.call } : {}),
    // `npx cross-env CI=1 npm i x`: the tool itself, and the command it runs.
    ...(RUN_TOOLS.has(tool) && !r.packages.length ? { then: [{ t: tool, ok: true }, ...args.slice(i + 1)] } : {}) };
}
const RUN_TOOLS = words('cross-env cross-env-shell dotenv dotenv-cli dotenvx env-cmd');

/** What `npm config set`, `npm set`, `yarn config set` and a login change for what runs after them: `regs`, the registries they name,
 *  and `changes`, whether which registry is asked, or with which credentials, may be different at all. null when this call is none
 *  of those. */
const HARMLESS = /^(?:save|fund|audit|loglevel|progress|engine-strict|legacy-peer-deps|strict-|auto-install-peers|shamefully-hoist|node-linker|nodeLinker|init[-.]|fetch-|maxsockets|enableTelemetry|update-notifier)/;
export function configCall(name, args, env = {}) {
  const pm = managerOf(name);
  const pos = args.filter((w) => !(w.t.length > 1 && w.t.startsWith('-')));
  const verb = pm === 'npm' ? npmCommand(pos[0]?.t ?? '') : pos[0]?.t;
  if (/^(?:login|logout|adduser)$/.test(verb ?? '') || (pm === 'yarn' && verb === 'npm' && /^log/.test(pos[1]?.t ?? ''))) {
    const { r, see } = reader(pm, env);
    for (let i = 0; i < args.length;) i += args[i].t.startsWith('-') ? see(args, i, false) : 1;
    // `npm login --scope @x --registry url` maps that scope; without one it changes which token is held.
    const i = args.findIndex((w) => /^--scope(?:=|$)/.test(w.t)), v = i < 0 ? null : args[i].t.includes('=') ? args[i].t.slice(8) : args[i + 1]?.t;
    const url = r.regs.filter((x) => !x.scope && x.url).at(-1)?.url;
    return { regs: v && url ? [setting(`@${v.replace(/^@/, '')}`, url)] : [], changes: true };
  }
  const set = verb === 'config' ? (pos[1]?.t === 'set' ? 2 : /^(?:get|list|ls|json)$/.test(pos[1]?.t ?? 'list') ? 0 : -1) : verb === 'set' && (pm === 'npm' || pm === 'pnpm') ? 1 : null;
  if (set === null) return null;
  if (set < 1) return { regs: [], changes: set < 0 };
  const rest = pos.slice(set), pairs = [];
  for (let i = 0; i < rest.length; i++) { const { t, ok } = rest[i], e = t.indexOf('='); if (e > 0) pairs.push([t.slice(0, e), ok ? t.slice(e + 1) : null]); else { i++; pairs.push([t, rest[i]?.ok ? rest[i].t : null]); } }
  return { regs: pairs.flatMap(([k, v]) => {
    const scope = /^npmScopes\.["']?@?([\w.-]+?)["']?\.npmRegistryServer$/.exec(k);
    return !v ? [] : REG_KEY.test(k) || k === 'npmRegistryServer' ? [setting(k, v)] : scope ? [setting(`@${scope[1]}`, v)] : [];
  }), changes: pairs.some(([k]) => !HARMLESS.test(k)) };
}
/** Subcommands that install nothing and run no script of the project's. Any other word runs one, or something else unread. */
const QUIET = words(`view info show ls list la ll outdated audit fund search docs repo bugs home whoami ping pack version versions help prefix root bin explain why doctor cache dedupe prune rebuild uninstall remove rm un r
  unlink link ln publish query sbom diff get config c init completion access owner team org star stars hook profile pkg ci clean-install import store licenses approve-builds install i add update up upgrade node patch patch-commit`);
export const runsScript = (args) => { const w = args.find((x) => !x.t.startsWith('-')); return !!w && !(w.ok && QUIET.has(w.t)); };

/** `npm create x` (`npm init x`, `pnpm create x`, `yarn create x`, `bun create x`) downloads and runs create-x. */
function createCall(pm, args, env, outer) {
  const { r, see } = reader(pm, env);
  if (outer) Object.assign(r, { dir: outer.dir ?? r.dir, regs: [...outer.regs, ...r.regs], flags: [...outer.flags, ...r.flags], global: outer.global || r.global });
  let i = 0;
  while (i < args.length && args[i].t.length > 1 && args[i].t.startsWith('-')) { if (args[i].t === '--') { i++; break; } i += see(args, i, false); }
  const w = args[i];
  if (!w) return finish(empty(), r);
  if (!w.ok) return { ...finish({ ...empty(), unread: [show(w.t)] }, r), run: true };
  if (isRemote(w.t)) return { ...finish({ ...empty(), remote: [w.t] }, r), run: true };
  const m = /^(@[^/@]+)?(?:\/?([^/@]+))?(?:@(.+))?$/.exec(w.t);
  if (!m || (!m[1] && !m[2])) return finish(empty(), r);
  const pkg = m[1] ? `${m[1]}/create${m[2] ? `-${m[2]}` : ''}` : `create-${m[2]}`;
  const spec = specOf(m[3] ? `${pkg}@${m[3]}` : pkg);
  return { ...finish({ ...empty(), specs: spec ? [spec] : [] }, r), run: true };
}

/** `npm pkg set dependencies.x=1.0.0`: an edit to package.json by another door. */
function pkgCall(args, env, outer) {
  const { r, see } = reader('npm', env);
  if (outer) Object.assign(r, { dir: outer.dir ?? r.dir, regs: [...outer.regs, ...r.regs], flags: [...outer.flags, ...r.flags], global: outer.global || r.global });
  const pos = [];
  for (let i = 0; i < args.length;) { if (args[i].t.length > 1 && args[i].t.startsWith('-')) i += see(args, i, false); else pos.push(args[i++]); }
  if (pos[0]?.t !== 'set') return empty();
  const out = empty();
  const put = (name, range) => { const s = splitSpec(name) && specOf(range ? `${name}@${range}` : name); if (s) out.specs.push(s); else if (isRemote(range)) out.remote.push(range); };
  for (const { t, ok } of pos.slice(1)) {
    const m = /^(?:dependencies|devDependencies|optionalDependencies)(?:\.([^=]+)|\[["']?([^=\]]+?)["']?\])?=([\s\S]*)$/.exec(t);
    if (!ok) { if (!/^(?!(?:dev|optional)?dependencies)[\w.-]+=/i.test(t)) { if (m && (m[1] ?? m[2]) && !/[$%!]/.test(m[1] ?? m[2])) put(m[1] ?? m[2], ''); out.unread.push(show(t)); } continue; }
    if (!m) continue;
    const v = m[3].replace(/^"(.*)"$/, '$1');
    if (m[1] ?? m[2]) put((m[1] ?? m[2]).trim(), v);
    else { try { for (const [n, x] of Object.entries(JSON.parse(m[3]))) put(n, String(x)); } catch { out.unread.push(show(t)); } }
  }
  return { ...finish(out, r), pkg: true };
}
