// Kleronic plugin hooks.
// Thin by design: no dependencies, nothing written except category enums. Never fails silent: a package whose
// advisories couldn't be read is reported as unchecked (the guard asks, the card says so), never shown as clear.
// What may leave the machine (section 2 allowlist): registry-matched package names and
// versions only. Never the prompt, file paths, file contents, app or repo name, git
// remotes or private-registry names. A test enforces it.

import { asksFor, asksIn, byHand, heldIn, peersIn, rangesIn } from './deps.mjs';
import { readdirSync, readFileSync, realpathSync, writeFileSync, existsSync, mkdirSync, chmodSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve, dirname, relative } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { findLockfile, lockHosts, lockPublic, lockSays, lockVersions, registrySpec } from './lockfiles.mjs';
import { cleanAnswers, creditLines, matchPrograms, programProblems } from './credits.mjs';

export { findLockfile, lockVersions, jsonc, LOCKFILES } from './lockfiles.mjs';
import { cardLines, localRecord } from './history.mjs';
import { checkAll, classify, enc, EXACT, exactVersion, findFix, fixWhy, getJson, isName, leftBy, noneYet, NPM, OSV, plainPath, plainSource, plainVersion, pool, resolveSpec, sayName, sayNotice, sayText, sayVersion, sevName } from './advisories.mjs';
import { isPublicName, publicNames, isBestKnown } from './public-names.mjs';
import { npmProjects, projectTool, registryAnswers, registryLines, settingsOf, shellSets, TOOLS, toolsOf } from './registry-of.mjs';
import { parsePy, pinned } from './pep440.mjs';
import { pyFromCommand, pyFromEdit, pyPlan, replacePy } from './pyguard.mjs';
import { checkPy, fixWhyPy, pyKey } from './pypi.mjs';
import { isPyFile, parseReq, tomlReqs } from './python.mjs';
import { noteTold, toldKey } from './finish-state.mjs';
import { saysElsewhere } from './setup-says.mjs';
import { alternatives, CONFIG_MAX, inProject, program, readJson, readPlain, real, refused, there, wild } from './safe.mjs';
import { GIT_ROOT, installs, PUBLIC_NPM, replaceSpec, specOf } from './shell.mjs';
export { parseInstall } from './shell.mjs';
export { affects, checkAll, classify, cmpVer, editDistance, exactVersion, findFix, getJson, NPM, OSV, parseVer, resolveSpec, safeFix, splitSpec } from './advisories.mjs';

// ---------- private registries ----------

/** Credentials for the public registry itself mean the person can install private packages hosted on npm (paid private
 *  scopes): a scoped name npm doesn't show anonymously may be theirs, not a typo. Recorded as `npmAuth` (any token for
 *  registry.npmjs.org) and `authScopes` (a scope with its own token), set only when present. Never the token itself. */
const NPM_HOST = /^\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?:/;
const markAuth = (conf, scope) => {
  if (scope) conf.authScopes = [...new Set([...(conf.authScopes || []), scope])];
  else conf.npmAuth = true;
};

/** Registry config from .npmrc text: default registry and per-scope registries. */
export function readNpmrc(text) {
  const conf = { registry: `${NPM}/`, scopes: {} };
  for (const line of String(text || '').split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith('#') || l.startsWith(';')) continue;
    const s = l.match(/^["']?(@[^:\s"']+):registry["']?\s*=\s*["']?([^\s"']+)/);
    if (s) { conf.scopes[s[1]] = s[2]; continue; }
    const d = l.match(/^["']?registry["']?\s*=\s*["']?([^\s"']+)/);
    if (d) conf.registry = d[1];
    const a = /^(\/\/[^\s=]+:)?(?:_authToken|_auth|_password)\s*=\s*\S/.exec(l);
    if (a && (!a[1] || NPM_HOST.test(a[1]))) markAuth(conf);
  }
  return conf;
}

const unq = (v) => String(v ?? '').trim().replace(/\s#.*$/, '').trimEnd().replace(/^(['"])(.*)\1$/, '$2');
const atScope = (k) => (unq(k).startsWith('@') ? unq(k) : `@${unq(k)}`);

/** A one-line YAML or TOML flow map (`{ a: "x", b: { c: 1 } }`, `{ url = "x", token = "y" }`) as an object, or null
 *  when it isn't one. Linear: one pass with a stack. */
export function flowMap(text) {
  const t = String(text ?? '').trim();
  if (!t.startsWith('{')) return null;
  const root = {};
  const stack = [root];
  let key = null, tok = '', i = 0;
  const put = () => { const v = unq(tok); if (key !== null && v !== '') stack[stack.length - 1][key] = v; key = null; tok = ''; };
  for (i = 1; i < t.length; i++) {
    const c = t[i];
    if (c === '"' || c === "'") { const j = t.indexOf(c, i + 1); if (j < 0) return null; tok += t.slice(i, j + 1); i = j; continue; }
    if ((c === ':' || c === '=') && key === null) { key = unq(tok); tok = ''; continue; }
    if (c === '{') { if (key === null) return null; const o = {}; stack[stack.length - 1][key] = o; stack.push(o); key = null; tok = ''; continue; }
    if (c === ',' || c === '}') {
      put();
      if (c === '}') { stack.pop(); if (!stack.length) return t.slice(i + 1).trim().replace(/^#.*/, '') === '' ? root : null; }
      continue;
    }
    tok += c;
  }
  return null;
}

/** Yarn berry's .yarnrc.yml: top-level npmRegistryServer, npmScopes.<scope>.npmRegistryServer (block or flow style),
 *  and the auth keys (npmAuthToken, npmAuthIdent) at the top, per scope and under npmRegistries. A flow map that isn't
 *  on one line counts as pointing off the public registry: its scopes can't be read, so none may leave. */
export function readYarnrcYml(text) {
  const conf = { registry: `${NPM}/`, scopes: {} };
  const AUTH = /^npmAuth(?:Token|Ident)$/;
  const scopeEntry = (name, m) => {
    const sc = atScope(name);
    if (typeof m?.npmRegistryServer === 'string') conf.scopes[sc] = m.npmRegistryServer;
    if (m && Object.keys(m).some((k) => AUTH.test(k))) markAuth(conf, sc);
  };
  let top = null, scope = null, reg = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = /^( *)("[^"]*"|'[^']*'|[^\s:#][^:#]*?)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const depth = m[1].length;
    const k = unq(m[2]);
    const flow = m[3].trim().startsWith('{') ? flowMap(m[3]) : undefined;
    if (flow === null && (depth > 0 ? ['npmScopes', 'npmRegistries'].includes(top) : ['npmScopes', 'npmRegistries'].includes(k))) { conf.registry = 'unparsed-config:'; continue; }
    if (depth === 0) {
      top = k; scope = null; reg = null;
      if (k === 'npmRegistryServer' && m[3]) conf.registry = unq(m[3]);
      if (AUTH.test(k) && m[3]) markAuth(conf);
      if (flow && k === 'npmScopes') for (const [n, v] of Object.entries(flow)) scopeEntry(n, v);
      if (flow && k === 'npmRegistries') for (const [h, v] of Object.entries(flow)) if (/registry\.(?:npmjs\.org|yarnpkg\.com)/.test(h) && v && Object.keys(v).some((x) => AUTH.test(x))) markAuth(conf);
      continue;
    }
    if (top === 'npmScopes') {
      if (flow) { scopeEntry(k, flow); scope = null; continue; }
      if (!m[3]) { scope = atScope(k); continue; }
      if (scope) scopeEntry(scope, { [k]: unq(m[3]) });
    } else if (top === 'npmRegistries') {
      if (flow) { if (/registry\.(?:npmjs\.org|yarnpkg\.com)/.test(k) && Object.keys(flow).some((x) => AUTH.test(x))) markAuth(conf); continue; }
      if (!m[3]) { reg = k; continue; }
      if (reg && /registry\.(?:npmjs\.org|yarnpkg\.com)/.test(reg) && AUTH.test(k)) markAuth(conf);
    }
  }
  return conf;
}

/** Yarn classic's .yarnrc: `registry "url"` and `"@scope:registry" "url"`. */
export function readYarnrc(text) {
  const conf = { registry: `${NPM}/`, scopes: {} };
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*("[^"]+"|\S+)\s+("[^"]+"|\S+)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const k = unq(m[1]), v = unq(m[2]);
    if (k === 'registry') conf.registry = v;
    const s = /^(@[^:\s]+):registry$/.exec(k);
    if (s) conf.scopes[s[1]] = v;
    if (/^(\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?:)?_auth(?:Token)?$/.test(k)) markAuth(conf);
  }
  return conf;
}

/** bun's bunfig.toml: install.registry and install.scopes.<scope>, as tables or dotted keys (`install.scopes.acme =
 *  "..."`), each a URL string or an inline table with url and optionally token or username. */
export function readBunfig(text) {
  const conf = { registry: `${NPM}/`, scopes: {} };
  let table = '';
  const parts = (k) => (k.match(/"[^"]*"|'[^']*'|[^.\s]+/g) || []).map(unq);
  for (const line of String(text || '').split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const t = /^\[\s*([^\]]+?)\s*\]$/.exec(l);
    if (t) { table = parts(t[1]).join('.'); continue; }
    const m = /^((?:"[^"]+"|'[^']+'|[\w@-]+)(?:\s*\.\s*(?:"[^"]+"|'[^']+'|[\w@-]+))*)\s*=\s*(.+)$/.exec(l);
    if (!m) continue;
    const path = [...(table ? table.split('.') : []), ...parts(m[1])];
    const inline = /^\{/.test(m[2]) ? flowMap(m[2]) : undefined;
    const url = inline ? inline.url : inline === null ? 'unparsed-config:' : unq(m[2]);
    // A token only matters here when it is for the public registry (a private registry's names never leave anyway).
    const authed = !!(inline && (inline.token || inline.username || inline.password)) && (!url || PUBLIC_NPM.test(url));
    if (path.length === 2 && path[0] === 'install' && path[1] === 'registry') {
      if (url) conf.registry = url;
      if (authed) markAuth(conf);
    }
    if (path.length === 3 && path[0] === 'install' && path[1] === 'scopes') {
      if (url) conf.scopes[atScope(path[2])] = url;
      if (authed) markAuth(conf, atScope(path[2]));
    }
  }
  return conf;
}

/** pnpm's pnpm-workspace.yaml and config.yaml: `registry:` and `registries:` ({ default, "@scope" }), as pnpm 10 and later read them. */
export function readPnpmYaml(text) {
  const conf = { registry: `${NPM}/`, scopes: {} };
  const put = (k, v) => { if (!v) return; if (unq(k) === 'default') conf.registry = unq(v); else if (unq(k).startsWith('@')) conf.scopes[unq(k)] = unq(v); };
  let top = '';
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^( *)("[^"]*"|'[^']*'|[^\s:#][^:#]*?)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1]) { if (top === 'registries') put(m[2], m[3]); continue; }
    top = unq(m[2]);
    if (top === 'registry' && m[3]) conf.registry = unq(m[3]);
    if (top === 'registries' && m[3].trim().startsWith('{')) { const f = flowMap(m[3]); if (f) for (const [k, v] of Object.entries(f)) put(k, typeof v === 'string' ? v : 'unparsed-config:'); else conf.registry = 'unparsed-config:'; }
  }
  return conf;
}
/** Where pnpm keeps the person's own settings (`pnpm config set registry ...`). */
const pnpmHome = (env, home) => [env.XDG_CONFIG_HOME && join(env.XDG_CONFIG_HOME, 'pnpm'), process.platform === 'darwin' ? join(home, 'Library', 'Preferences', 'pnpm') : process.platform === 'win32' ? join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'pnpm', 'config') : join(home, '.config', 'pnpm')].filter(Boolean);

/** Every package-manager config that could point a name at a private registry: the user's ~/.npmrc (or
 *  NPM_CONFIG_USERCONFIG), ~/.yarnrc.yml, ~/.yarnrc and ~/.bunfig.toml; each .npmrc, .yarnrc.yml, .yarnrc and
 *  bunfig.toml from the working directory up to the root; and the registry env vars. Merged so that private wins: a
 *  scope or default registry any of them maps off the public registry counts as private, whatever the others say. */
const RC = [['.npmrc', readNpmrc], ['.yarnrc.yml', readYarnrcYml], ['.yarnrc', readYarnrc], ['bunfig.toml', readBunfig], ['pnpm-workspace.yaml', readPnpmYaml]];
/** npm's global config: npm_config_globalconfig, else $PREFIX/etc/npmrc, with the prefix from npm_config_prefix or the
 *  folder node runs from. */
export function globalNpmrc(env = process.env, execPath = process.execPath, platform = process.platform) {
  const g = env.npm_config_globalconfig || env.NPM_CONFIG_GLOBALCONFIG;
  if (g) return g;
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX || (platform === 'win32' ? dirname(execPath) : dirname(dirname(execPath)));
  return join(prefix, 'etc', 'npmrc');
}

/** One config file's registries, null when there is no such file. One that is there and can't be read, is written in a way the line
 *  readers aren't made for, or makes them fail may say anything. */
function confOf(path, reader, own) {
  const t = readPlain(path, CONFIG_MAX, { own });
  if (t === undefined) return null;
  if (t === null) return { registry: 'unreadable-config:', scopes: {} };
  if (strange(t)) return { registry: 'unparsed-config:', scopes: {} };
  try { return reader(t); } catch { return { registry: 'unparsed-config:', scopes: {} }; }
}
/** A config no person writes: a very long line or run of spaces (the readers are only quick on ordinary ones), or an escape in a key
 *  (`"\x72egistry"`), which reads as another word than it is. */
const strange = (text) => text.split(/\r?\n/).some((raw) => {
  if (raw.length > 4096) return true;
  const l = raw.trim();
  if (!l || /^(?:#|;|\/\/ )/.test(l)) return false;
  return /\S\s{100,}\S/.test(l) || /^(?:"[^"]*\\|'[^']*\\|[^"'=:\s][^=:\s]*\\|\?\s)/.test(l) || (/^\S+\s*[:=]?\s*\{/.test(l) && l.includes('\\'));
});
export function loadRegistryConf(dir, env = process.env, home = homedir()) {
  const own = [[globalNpmrc(env), readNpmrc], [env.NPM_CONFIG_USERCONFIG || env.npm_config_userconfig || join(home, '.npmrc'), readNpmrc],
    [join(home, '.yarnrc.yml'), readYarnrcYml], [join(home, '.yarnrc'), readYarnrc], [join(home, '.bunfig.toml'), readBunfig], ...(env.XDG_CONFIG_HOME ? [[join(env.XDG_CONFIG_HOME, '.bunfig.toml'), readBunfig]] : []), ...pnpmHome(env, home).flatMap((d) => [[join(d, 'rc'), readNpmrc], [join(d, 'auth.ini'), readNpmrc], [join(d, 'config.yaml'), readPnpmYaml]])];
  // Through a link too: a package manager reads the settings above the folder it really is.
  let real = resolve(dir);
  try { real = realpathSync(dir); } catch { /* not there yet */ }
  const theirs = [];
  for (const from of new Set([resolve(dir), real])) for (let d = from; ; d = dirname(d)) { for (const [f, r] of RC) (d === resolve(home) ? own : theirs).push([join(d, f), r]); if (dirname(d) === d) break; }
  const confs = [...own.map(([p, r]) => confOf(p, r, true)), ...theirs.map(([p, r]) => confOf(p, r, false))].filter(Boolean);
  for (const envReg of Object.entries(env).filter(([k]) => /^(?:p?npm_config_registry|yarn_registry|yarn_npm_registry_server|bun_config_registry)$/i.test(k)).map(([, v]) => v)) {
    if (envReg) confs.push({ registry: envReg, scopes: {} });
  }
  // npm and pnpm read any config key from the environment too: npm_config_@acme:registry=https://npm.acme.internal/.
  const envScopes = {};
  for (const [k, v] of Object.entries(env)) { const s = /^npm_config_(@[^:]+):registry$/i.exec(k); if (s && v) envScopes[s[1].toLowerCase()] = v; }
  if (Object.keys(envScopes).length) confs.push({ registry: `${NPM}/`, scopes: envScopes });
  // Tokens from the environment: npm_config__authToken, npm_config_//registry.npmjs.org/:_authToken, YARN_NPM_AUTH_TOKEN.
  if (Object.entries(env).some(([k, v]) => v && (/^npm_config_(?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?:)?_auth(?:token)?$/i.test(k) || /^YARN_NPM_AUTH_(?:TOKEN|IDENT)$/.test(k)))) confs.push({ registry: `${NPM}/`, scopes: {}, npmAuth: true });
  return mergeConfs(confs, env);
}
/** A registry that can't be told, as opposed to one known not to be the public one. */
const UNTOLD = /^(?:unparsed|oversized|unreadable|unknown)-config:|[$%]/;
/** Several configs as one, private winning over public and one that can't be told over both. A `${VAR}` is read from `env`. */
function mergeConfs(confs, env = {}) {
  const out = { registry: `${NPM}/`, scopes: {} };
  const worse = (a, b) => (!a ? b : PUBLIC_NPM.test(b) ? a : PUBLIC_NPM.test(a) || UNTOLD.test(b) ? b : a);
  const read = (v) => String(v).replace(/\$\{(\w+)[?-]?[^}]*\}/g, (m, k) => env[k] || m);
  for (const c of confs) {
    out.registry = worse(out.registry, read(c.registry));
    for (const [k, v] of Object.entries(c.scopes)) out.scopes[k] = worse(out.scopes[k], read(v));
    if (c.npmAuth) out.npmAuth = true;
    for (const sc of c.authScopes || []) markAuth(out, sc);
  }
  return out;
}

/**
 * Drop every name that could be internal: scopes mapped to a non-public registry, and,
 * when the default registry isn't public, every name not known to be public (`publicSnapshot`).
 */
export function publicOnly(specs, conf, publicSnapshot = new Set()) {
  const defaultPublic = PUBLIC_NPM.test(conf.registry);
  return specs.filter(({ name }) => {
    const scope = name.startsWith('@') ? name.split('/')[0] : null;
    if (scope && conf.scopes[scope] && !PUBLIC_NPM.test(conf.scopes[scope])) return false;
    if (!defaultPublic && !(scope && conf.scopes[scope])) return publicSnapshot.has(name);
    return true;
  });
}

// ---------- public on npm? (private packages hosted on registry.npmjs.org) ----------

/** A paid private scope lives on registry.npmjs.org itself, so no config or lockfile marks it private. Before a name goes
 *  to OSV, or is judged a typo, npm is asked anonymously whether it shows the name to anyone. npm already holds every
 *  such name, so asking it reveals nothing new. 200 is public; 401, 403, 404 and 410 are not (private, or no such
 *  package); anything else, or no answer in time, is unknown, and an unknown name is never sent on (fail closed). */
export async function npmStatus(f, name, ms, budget) {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  const t = setTimeout(stop, ms);
  budget?.addEventListener('abort', stop);
  try {
    if (budget?.aborted) return 'unknown';
    // No credentials, ever: an anonymous request is the point. Only the status is read; the body is cancelled.
    const r = await f(`${NPM}/${enc(name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: ctl.signal });
    await r.body?.cancel?.().catch(() => {});
    return r.status === 200 ? 'public' : [401, 403, 404, 410].includes(r.status) ? 'private' : 'unknown';
  } catch { return 'unknown'; } finally { clearTimeout(t); budget?.removeEventListener('abort', stop); }
}

/** Whether each name is public on npm: { name: 'public' | 'private' | 'unknown' }. Asks at most 8 at a time, each within
 *  `ms`, all within `budgetMs`; a name not answered by then is unknown. Cached answers are reused and new ones cached. */
export async function npmVisibility(names, { fetch: f = fetch, ms = 2500, budgetMs = 4000, cache } = {}) {
  const out = {};
  const todo = [];
  for (const n of new Set(names)) { const c = cache?.get(n); if (c) out[n] = c; else todo.push(n); }
  if (!todo.length) return out;
  const budget = new AbortController();
  const t = setTimeout(() => budget.abort(), budgetMs);
  try {
    await pool(todo, 8, async (n) => { out[n] = await npmStatus(f, n, ms, budget.signal); cache?.set(n, out[n]); });
  } finally { clearTimeout(t); cache?.save(); }
  return out;
}

/** This session's answers, so the guard doesn't ask npm again about a name the card already asked about. One file in the
 *  Kleronic folder (mode 0600), reset when the session changes and after a day; it holds salted SHA-256 prefixes of the
 *  names with one letter each, never a name. Without a session id it lives in memory only. */
const VIS_FILE = 'npm-visibility.json';
const VIS_MAX = 5000;
export function visibilityCache(sessionId, stateDir, now = Date.now()) {
  const path = join(stateDirOf(stateDir), VIS_FILE);
  const sid = sessionId ? createHash('sha256').update(`kleronic-session:${sessionId}`).digest('hex').slice(0, 16) : null;
  const key = (n) => createHash('sha256').update(`kleronic-npm:${n}`).digest('hex').slice(0, 24);
  let v = {}, at = now, dirty = false;
  if (sid) {
    try {
      const j = JSON.parse(readFileSync(path, 'utf8'));
      if (j.session === sid && Number.isFinite(j.at) && now - j.at < 864e5 && j.v && typeof j.v === 'object') { v = j.v; at = j.at; }
    } catch { /* no cache yet */ }
  }
  return {
    get: (n) => ({ p: 'public', x: 'private' })[v[key(n)]],
    set: (n, st) => {
      if (st !== 'public' && st !== 'private') return;
      if (Object.keys(v).length >= VIS_MAX) return;
      v[key(n)] = st === 'public' ? 'p' : 'x'; dirty = true;
    },
    save: () => {
      if (!sid || !dirty) return;
      try { mkdirSync(stateDirOf(stateDir), { recursive: true }); writeFileSync(path, JSON.stringify({ session: sid, at, v }), { mode: 0o600 }); dirty = false; } catch { /* fail open: a cache */ }
    },
  };
}

/** Guard verdicts per name@version (A4: the guard answers inside 300 ms at p95). A clean answer is kept for 1 hour;
 *  malware, or a High or Critical block with its checked fix (or no fix), for 6 hours; an unchecked answer and a fix
 *  lookup that failed are never kept, so they are asked again next time. Why clean is shorter: a
 *  compromised release is often clean in OSV for its first hours, until a MAL- advisory lands; a clean verdict must not
 *  outlive that window, while agents' retries of the same add (what the cache is for) come within minutes. A block only
 *  gets more conservative with age. Unversioned adds (`npm i zod`) and tags or ranges always ask npm what they resolve
 *  to first, so a new release is never judged by an older version's verdict.
 *  One file in the Kleronic folder (mode 0600): SHA-256 prefixes of name@version, the time, and the verdict (advisory
 *  id, severity, fix version, or for a typo the public name npm's search suggested), never the name looked up. Kept on disk only for a real hook run (a session id); in memory otherwise. */
export const VERDICT_TTL_MS = 6 * 3600e3;
export const CLEAN_TTL_MS = 3600e3;
const ttlOf = (r) => (r === 'c' || r?.kind === 'lesser' ? CLEAN_TTL_MS : r?.kind === 'missing' ? MISSING_TTL_MS : VERDICT_TTL_MS);
/** A name npm doesn't have is kept only 10 minutes: an agent retrying the same typo is answered at once, and a package
 *  someone publishes is seen soon after. Kept or not, a missing name is only ever blocked, never let through. */
export const MISSING_TTL_MS = 10 * 60e3;
const NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const VERDICT_FILE = 'verdicts.json';
const VERDICT_MAX = 2000;
export function verdictCache(sessionId, stateDir, now = Date.now()) {
  const path = join(stateDirOf(stateDir), VERDICT_FILE);
  const key = (n, v) => createHash('sha256').update(`kleronic-verdict:${n}@${v}`).digest('hex').slice(0, 24);
  let v = {}, dirty = false;
  if (sessionId) {
    try { const j = JSON.parse(readFileSync(path, 'utf8')); if (j && typeof j.v === 'object' && j.v) v = j.v; } catch { /* no cache yet */ }
  }
  /** What a verdict may hold, re-checked on every read: anything else is a miss, never a verdict. */
  const okVer = (n, x) => (String(n).startsWith('pypi:') ? !!parsePy(x) : !!exactVersion(x));
  const valid = (r, n = '') => r === 'c' || (r && typeof r === 'object' && (
    (r.kind === 'lesser' && /^[\w.:-]{1,80}$/.test(String(r.id)) && (r.fix === undefined || r.fix.kind === 'none' || (r.fix.kind === 'fix' && r.fix.tier === 'same' && okVer(n, r.fix.version)))) ||
    (r.kind === 'missing' && (r.suggestion === undefined || (NAME.test(String(r.suggestion)) && String(r.suggestion).length <= 214)))
    || (r.kind === 'malware' && /^MAL-[\w.-]{1,60}$/.test(String(r.id)))
    || (r.kind === 'cve' && /^[\w.:-]{1,80}$/.test(String(r.id)) && ['HIGH', 'CRITICAL'].includes(r.sev) && r.fix && (
      (r.fix.kind === 'none' && (r.fix.afar === undefined || okVer(n, r.fix.afar))) || (r.fix.kind === 'fix' && okVer(n, r.fix.version) && ['same', 'older', 'major'].includes(r.fix.tier) && [undefined, 'package', 'version'].includes(r.fix.deprecated))))));
  return {
    /** undefined on a miss; null for clean; else the block, with name and version put back. */
    get: (n, ver) => {
      if (!okVer(n, ver) && ver !== '*') return undefined;
      const e = v[key(n, ver)];
      if (!e || !Number.isFinite(e.at) || !valid(e.r, n) || now - e.at > Math.min(ttlOf(e.r), ver === '*' ? MISSING_TTL_MS : VERDICT_TTL_MS) || e.at > now + 60e3) return undefined;
      if (ver === '*' !== (e.r?.kind === 'missing')) return undefined;
      if (e.r === 'c' || e.r.kind === 'lesser') return null;
      if (e.r.kind === 'missing') return { kind: 'missing', name: n, ...(e.r.suggestion ? { suggestion: e.r.suggestion } : {}) };
      return e.r.kind === 'malware' ? { kind: 'malware', name: n, id: e.r.id } : { kind: 'cve', name: n, version: ver, id: e.r.id, sev: e.r.sev, fix: e.r.fix };
    },
    /** What a clean verdict left out: Low or Moderate advisories, with the version that clears them once that was looked up. */
    lesser: (n, ver) => {
      const e = okVer(n, ver) ? v[key(n, ver)] : undefined;
      return e?.r?.kind === 'lesser' && valid(e.r, n) ? { kind: 'lesser', id: e.r.id, ...(e.r.fix ? { fix: e.r.fix } : {}) } : undefined;
    },
    setLesser: (n, ver, r) => {
      const kept = { kind: 'lesser', id: r.id, ...(r.fix ? { fix: r.fix.kind === 'fix' ? { kind: 'fix', version: r.fix.version, tier: 'same', clear: true } : { kind: 'none' } } : {}) };
      if (okVer(n, ver) && valid(kept, n)) { v[key(n, ver)] = { at: now, r: kept }; dirty = true; }
    },
    set: (n, ver, r) => {
      if (!okVer(n, ver) && !(ver === '*' && r?.kind === 'missing')) return;
      const keep = r === null ? 'c' : r?.kind === 'missing' ? { kind: 'missing', ...(r.suggestion ? { suggestion: r.suggestion } : {}) } : r?.kind === 'malware' ? { kind: 'malware', id: r.id }
        : r?.kind === 'cve' && (r.fix?.kind === 'fix' || r.fix?.kind === 'none') ? { kind: 'cve', id: r.id, sev: r.sev, fix: r.fix.kind === 'fix' ? { kind: 'fix', version: r.fix.version, tier: r.fix.tier, ...(r.fix.clear === true ? { clear: true } : {}), ...(r.fix.deprecated ? { deprecated: r.fix.deprecated } : {}) } : { kind: 'none', ...(r.fix.back === true ? { back: true } : {}), ...(r.fix.afar ? { afar: r.fix.afar } : {}) } } : undefined;
      if (keep === undefined || !valid(keep, n)) return;
      v[key(n, ver)] = { at: now, r: keep }; dirty = true;
    },
    save: () => {
      if (!sessionId || !dirty) return;
      const live = Object.entries(v).filter(([, e]) => Number.isFinite(e?.at) && now - e.at <= ttlOf(e.r)).sort((a, b) => b[1].at - a[1].at).slice(0, VERDICT_MAX);
      try { mkdirSync(stateDirOf(stateDir), { recursive: true }); writeFileSync(path, JSON.stringify({ v: Object.fromEntries(live) }), { mode: 0o600 }); dirty = false; } catch { /* fail open: a cache */ }
    },
  };
}

// ---------- hook outputs ----------

const pad = (l) => l.padEnd(11);

/** The guard's word on OSV being unreachable, once a session: a network that blocks OSV would otherwise put a question in
 *  front of every install (22 Dec, a cloud session). The first install asks, and says later ones won't; those go through
 *  with everything npm alone can tell (a name that doesn't exist) and every verdict already known, and OSV is still tried
 *  each time, briefly. One file, a session hash and nothing else; without a session id it can't be kept, so it asks. */
const OSV_DOWN_FILE = 'osv-down.json';
const OSV_RETRY_MS = 1000;
const sessionHash = (id) => createHash('sha256').update(`kleronic-session:${id}`).digest('hex').slice(0, 16);
function osvTold(sessionId, stateDir) {
  if (!sessionId) return false;
  try { return JSON.parse(readFileSync(join(stateDirOf(stateDir), OSV_DOWN_FILE), 'utf8')).session === sessionHash(sessionId); } catch { return false; }
}
function tellOsv(sessionId, stateDir) {
  if (!sessionId) return;
  try { mkdirSync(stateDirOf(stateDir), { recursive: true }); writeFileSync(join(stateDirOf(stateDir), OSV_DOWN_FILE), JSON.stringify({ session: sessionHash(sessionId) }), { mode: 0o600 }); } catch { /* asked again next time */ }
}

// ---------- what a call adds, folder by folder ----------

/** A path from the reader (shell.mjs) on this machine, or null: one from the top of the repo has that looked up. */
function place(cwd, p) {
  if (p === null) return null;
  if (!p?.startsWith(GIT_ROOT)) return resolve(cwd, unixPath(p ?? ''));
  const end = p.lastIndexOf(GIT_ROOT);
  let d = place(cwd, p.slice(1, end));
  while (d && !existsSync(join(d, '.git'))) d = dirname(d) === d ? null : dirname(d);
  return d && resolve(d, unixPath(p.slice(end + 1)).replace(/^[\\/]+/, ''));
}
const inside = (d, top) => d === top || d.startsWith(`${top}/`) || d.startsWith(`${top}\\`);
const unixPath = (t) => (process.platform === 'win32' ? t.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : t); // Git Bash spells C:\x as /c/x
const RC_FILES = RC.map(([f]) => f);

/** The workspace a folder belongs to: { root, members: [{ dir, name }], sure }, or null when there is none. The nearest folder
 *  up whose package.json has `workspaces`, or with a pnpm-workspace.yaml; its globs walked as npm and pnpm do (*, **, {a,b},
 *  !not). `sure` is false when there were too many folders to look in, so a name not found may still be local. */
export function workspaceOf(dir) {
  for (let d = resolve(dir), n = 0; n < 12; d = dirname(d), n++) {
    let globs = null;
    const pj = readJson(join(d, 'package.json'));
    globs = Array.isArray(pj?.workspaces) ? pj.workspaces : Array.isArray(pj?.workspaces?.packages) ? pj.workspaces.packages : null;
    const yaml = readPlain(join(d, 'pnpm-workspace.yaml'), CONFIG_MAX);
    if (typeof yaml === 'string') {
      const y = yaml.split(/\r?\n/);
      const at = y.findIndex((l) => /^packages\s*:/.test(l));
      const items = [];
      const flow = at < 0 ? null : /^packages\s*:\s*\[(.*)\]/.exec(y[at]);
      if (flow) items.push(...flow[1].split(',').map(unq).filter(Boolean));
      for (const l of at < 0 ? [] : y.slice(at + 1)) { const t = l.trim(); if (t.startsWith('-')) items.push(unq(t.slice(1))); else if (/^\S/.test(l)) break; }
      globs = [...(globs ?? []), ...items];
    }
    if (globs) return { root: d, ...members(d, globs.map(String)) };
    if (dirname(d) === d) break;
  }
  return null;
}
function members(root, globs) {
  const clean = (g) => g.replace(/^\.?\//, '').replace(/\/+$/, '').split('/').filter((x) => x && x !== '.');
  const found = new Set();
  let seen = 0, sure = true;
  // A repo's own globs and folders are looked through for a while, not for as long as they last.
  const until = Date.now() + 1000;
  const walk = (d, parts) => {
    if (seen++ > 4000 || parts.length > 32 || Date.now() > until) { sure = false; return; }
    if (!parts.length) { found.add(d); return; }
    const [p, ...rest] = parts;
    if (p !== '**' && !/[*?[]/.test(p)) { walk(join(d, p), rest); return; }
    if (p === '**') walk(d, rest);
    let kids = [];
    try { kids = readdirSync(d, { withFileTypes: true }).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && e.name !== 'node_modules' && e.name !== '.git' && (p.startsWith('.') || !e.name.startsWith('.'))); } catch { return; }
    if (/\[/.test(p)) sure = false;
    for (const k of kids) if (p === '**') walk(join(d, k.name), parts); else if (wild(p, k.name)) walk(join(d, k.name), rest);
  };
  if (globs.length > 1000) sure = false;
  for (const g of globs.slice(0, 1000)) { if (g.startsWith('!')) continue; const all = alternatives(g); if (!all) sure = false; for (const x of all ?? []) walk(root, clean(x)); }
  const list = [];
  for (const dir of [...found, root]) { if (Date.now() > until + 1000) { sure = false; break; } const name = readJson(join(dir, 'package.json'))?.name; if (typeof name === 'string' && name) list.push({ dir, name }); }
  return { members: list, sure, folders: [...found] };
}

const parsed = (text) => JSON.parse(text.replace(/^\uFEFF/, ''));
/** A range too long to be one a person wrote is a version nothing matches: asked about, never passed over. */
export const depSpec = (n, v) => (typeof v !== 'string' || /^(?:catalog|portal|patch):/.test(v) || !isName(n) ? null : v.length > 200 && !/[:/]/.test(v) ? { name: n, version: 'unreadable-range' } : specOf(v.trim() ? `${n}@${v.trim()}` : n));
const readText = (file, max) => (readPlain(file, max) ?? '').replace(/\r\n/g, '\n');
/** What a package.json gains between two texts: the added or changed names and versions, or null when either isn't JSON. */
function gained(before, after, dir) {
  try {
    const say = (x) => JSON.stringify([x.key, x.name, x.range]), pj = parsed(after), was = before.trim() ? parsed(before) : {}, old = new Set(asksIn(was, dir).map(say));
    const lines = asksIn(pj, dir);
    // A catalog in the package.json itself (bun): its lines are what the other folders install.
    for (const [o, w] of [[pj, was], [pj?.workspaces, was?.workspaces]]) for (const [cat, wcat, named] of [[o?.catalog, w?.catalog], ...Object.entries(o?.catalogs ?? {}).map(([k, v]) => [v, w?.catalogs?.[k], k])]) if (cat && typeof cat === 'object') for (const [n, v] of Object.entries(cat)) if (wcat?.[n] !== v) lines.push({ key: n, ...asksFor(n, v), from: join(dir, 'package.json'), catalog: named ?? 'default' });
    const seen = new Set();
    return lines.filter((x) => !old.has(say(x)) && !x.far).map((x) => { const s = depSpec(x.name, x.range), k = `${x.name}@${x.range}`; if (!s || seen.has(k)) return null; seen.add(k); return { ...s, ...(x.from || x.as || x.patched ? { d: x } : {}) }; }).filter(Boolean);
  } catch { return null; /* nothing to be sure of */ }
}
/** Keys of a package.json that hold a version and aren't a dependency. */
const NOT_DEPS = new Set(['version', 'name', 'node', 'npm', 'pnpm', 'yarn', 'bun', 'vscode', 'packageManager']);
const patchedSpecs = (f) => gained(f.before, f.after, dirname(f.file)) ?? f.added ?? [];
const ours = (path) => /(?:^|[\\/])package\.json$/.test(path) && !/[\\/]node_modules[\\/]/.test(path);

/** The files a Codex apply_patch body leaves behind, for package.json only: [{ file, before, after }]. A hunk whose old lines
 *  aren't in the file as it is can't be placed, so that file is left out. One that only inserts goes after the line its `@@`
 *  names; where that leaves no JSON to compare, the dependency lines it adds are read as they stand (`added`). */
function patched(body, cwd, want = ours) {
  const out = [];
  const text = String(body).replace(/\r\n/g, '\n');
  for (const part of text.split(/^(?=\*\*\* (?:Add|Update|Delete) File: )/m)) {
    const h = /^\*\*\* (Add|Update) File: (.+)\n/.exec(part);
    if (!h) continue;
    const move = /^\*\*\* Move to: (.+)$/m.exec(part)?.[1];
    const path = (move ?? h[2]).trim();
    if (!want(path)) continue;
    const lines = part.slice(h[0].length).split('\n').filter((l) => !/^\*\*\* (?!End of File)/.test(l));
    if (h[1] === 'Add') { out.push({ file: resolve(cwd, path), before: '', after: lines.filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n') }); continue; }
    const before = readText(resolve(cwd, h[2].trim()));
    let after = before, placed = true;
    const added = [];
    for (const part of lines.join('\n').split(/^(?=@@)/m)) {
      const head = /^@@ ?(.*?)(?: @@.*)?$/m.exec(part.split('\n')[0])?.[1].trim() ?? '';
      const hunk = part.replace(/^@@.*(?:\n|$)/, '');
      const ls = hunk.split('\n').filter((l) => /^[ +-]/.test(l));
      if (!ls.some((l) => l[0] !== ' ')) continue;
      const from = ls.filter((l) => l[0] !== '+').map((l) => l.slice(1)).join('\n'), to = ls.filter((l) => l[0] !== '-').map((l) => l.slice(1)).join('\n');
      if (!from) {
        const rows = after.split('\n'), i = head ? rows.findIndex((l) => l.includes(head)) : -1;
        rows.splice(i < 0 ? rows.length : i + 1, 0, to);
        after = rows.join('\n');
        for (const l of ls) { const m = /^\+\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(l); if (m && !NOT_DEPS.has(m[1]) && /^(?:[~^=<>]|v?\d|\*$|latest$|next$|npm:)/.test(m[2])) added.push(depSpec(m[1], m[2])); }
        continue;
      }
      if (!after.includes(from)) { placed = false; break; }
      after = after.replace(from, () => to);
    }
    if (placed) out.push({ file: resolve(cwd, path), before, after, added: added.filter(Boolean) });
  }
  return out;
}

const group = (dir, specs, more = {}) => ({ dir, specs, remote: [], unread: [], visited: [], soft: true, manifest: true, ...more });

/** What an edit to a package.json adds: { groups, edit: true }, or null when nothing it can be sure of. The file as it will be
 *  is worked out here, on this machine; only the added or changed public names and versions are checked. */
export function manifestAdds(input) {
  const i = input?.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  if (input.tool_name === 'apply_patch') {
    const groups = patched(i.command ?? i.input ?? i.patch ?? '', cwd).map((f) => group(dirname(f.file), patchedSpecs(f))).filter((g) => g.specs.length);
    const py = patched(i.command ?? i.input ?? i.patch ?? '', cwd, isPyFile).map(pyFromEdit).filter(Boolean);
    return groups.length || py.length ? { groups, py, edit: true } : null;
  }
  const path = String(i.file_path ?? '');
  if (!ours(path) && !isPyFile(path)) return null;
  const file = resolve(cwd, path), before = readText(file);
  let after = before;
  if (input.tool_name === 'Write') after = String(i.content ?? '');
  else for (const e of input.tool_name === 'MultiEdit' && Array.isArray(i.edits) ? i.edits : [i]) {
    const from = String(e?.old_string ?? '').replace(/\r\n/g, '\n'), to = String(e?.new_string ?? '').replace(/\r\n/g, '\n');
    if (from ? !after.includes(from) : after) return null; // the edit won't apply as given
    after = from ? (e.replace_all ? after.split(from).join(to) : after.replace(from, () => to)) : to;
  }
  if (isPyFile(path)) { const g = after === before ? null : pyFromEdit({ file, before, after }); return g ? { groups: [], py: [g], edit: true } : null; }
  const specs = gained(before, after, dirname(file));
  return specs?.length ? { groups: [group(dirname(file), specs)], edit: true } : null;
}

/** The installs in a command, each with the folder it runs in: null when that can't be told from the command, or when the folder
 *  isn't there yet and something other than this script's own mkdir will make it (a clone may bring its own .npmrc). */
export function commandAdds(command, cwd, shell) {
  const groups = [], py = [];
  let list;
  // A command the reader itself fails on is said to be unread, never passed over: a hook that throws lets everything through.
  try { list = installs(command, shell, (p) => { const d = place(cwd, p); return d === null || existsSync(d); }); } catch { list = [{ specs: [], updates: [], remote: [], unread: ['the command'] }]; }
  for (const r of list) {
    let dir = place(cwd, r.dir), unsure = !!r.unsure;
    const under = (list) => dir !== null && (list ?? []).some((f) => { const m = place(cwd, f); return m && inside(dir, m); });
    // A folder that isn't there: this script made it (nothing in it yet), something it ran may have, or the move there fails.
    if (under(r.cloned)) dir = null;
    else if (dir !== null && !existsSync(dir) && !under(r.fresh)) { if (r.py ? r.seen : r.made) dir = null; else unsure = true; }
    if (r.py) {
      py.push(pyFromCommand(r, { dir, cwd, unsure, visited: [resolve(cwd), ...(r.visited ?? []).map((v) => place(cwd, v)).filter(Boolean)], at: (p) => place(cwd, p) }));
      continue;
    }
    const at = dir ?? cwd;
    const visited = [...new Set([resolve(cwd), ...(r.visited ?? []).map((v) => place(cwd, v)).filter(Boolean)])];
    const more = { visited, unsure, select: r.select, tool: r.tool, flags: r.flags, global: r.global, from: place(cwd, r.from), regs: r.regs, wrote: r.wrote, vars: r.vars, blind: r.changes || r.made || r.foreign };
    if (r.file || r.patch) {
      if (r.file && ours(r.file.path)) { const f = resolve(at, unixPath(r.file.path)); const specs = gained(readText(f), r.file.text, dirname(f)); if (specs?.length) groups.push(group(dir === null ? null : dirname(f), specs, more)); }
      for (const f of r.patch ? patched(r.patch, at) : []) { const specs = patchedSpecs(f); if (specs.length) groups.push(group(dir === null ? null : dirname(f.file), specs, more)); }
      continue;
    }
    if (r.bare) { if (dir !== null) { const specs = notLocked(dir); if (specs.length) groups.push(group(dir, specs, { ...more, bare: true })); } continue; }
    // npx runs the project's own copy when it has the command: nothing is downloaded, and the name may be no npm package at all.
    if (r.run && r.bin && hasBin(at, r.bin)) continue;
    const deps = manifestDeps(at);
    // `npm update x` moves x inside the range package.json gives it; a package that isn't there isn't touched.
    const updates = r.updates.filter((u) => typeof deps[u.name] === 'string').map((u) => (u.latest ? { name: u.name } : depSpec(u.name, deps[u.name]))).filter(Boolean);
    const kept = new Set(Object.values(deps));
    groups.push({ ...more, dir, specs: [...r.specs, ...updates], unread: r.unread, soft: !!r.run || !!r.pkg, manifest: !!r.pkg, run: !!r.run,
      // From somewhere other than npm, unless it's already the project's own dependency or a folder here.
      remote: r.remote.filter((x) => !kept.has(x) && !existsSync(resolve(at, x))) });
  }
  return groups.length || py.length ? { groups, py } : null;
}
const hasBin = (dir, bin) => { for (let d = dir; ; d = dirname(d)) { if (existsSync(join(d, 'node_modules', '.bin', bin))) return true; if (dirname(d) === d) return false; } };
export const fits = (version, range) => !/^[~^=v<>\d]/.test(String(range).trim()) || resolveSpec(String(range).trim(), { 'dist-tags': {}, versions: { [version]: {} } }) === version;
/** What package.json asks for that its lockfile doesn't have, or has at a version outside the range asked for: what a bare
 *  `npm install` in that folder would download anew, however it got into the file. The other packages of a workspace aren't read. Nothing when there is no lockfile, or one that can't be read: then nothing says what is new. */
function notLocked(dir) {
  const deps = manifestDeps(dir), lock = lockVersions(dir, deps);
  if (!lock.kind || lock.tooBig || !Object.keys(lock.versions).length) return [];
  return Object.entries(deps).filter(([n, v]) => !(Object.hasOwn(lock.versions, n) && fits(lock.versions[n], v)) && !lock.private.includes(n) && (registrySpec(n, v) || /^npm:/.test(v) || (typeof v === 'string' && v.length > 200 && !/[:/]/.test(v)))).map(([n, v]) => depSpec(n, v)).filter(Boolean);
}

/** THE RULE (22 Dec). A name goes to npm or OSV only when the package manager itself says the install asks the public registry
 *  (registry-of.mjs), or the name is on a list of exact public names (isListed, or this project's lockfile got it from public npm)
 *  and nothing says its registry is private. Any other name stays: `withheld` when which registry it comes from can't be told, and
 *  the person is asked; dropped without a word when it comes from a private one, is one of the workspace's own packages, or its
 *  manifest or lockfile gets it from somewhere else. The config files read here (loadRegistryConf) only ever say "private". A
 *  `loose` name is sent for being on a list alone. `opts.listed`: only listed names are wanted, so nothing is asked. */
export async function sendable(g, cwd, opts = {}) {
  const at = g.dir ?? cwd;
  const ws = g.ws ?? workspaceOf(at), deps = manifestDeps(at);
  const local = new Set((ws?.members ?? []).map((m) => m.name));
  const outside = g.specs.filter((s) => !local.has(s.name) && !(Object.hasOwn(deps, s.name) && /[:/\\]/.test(String(deps[s.name]).replace(/^(?:npm|catalog):.*/, ''))));
  const mine = g.open ? outside : withoutLockPrivate(outside, at);
  if (!mine.length && !g.card) return { pub: [], withheld: [], conf: opts.conf ?? { registry: `${NPM}/`, scopes: {} }, deps };
  const read = (d) => opts.conf ?? loadRegistryConf(d);
  const regs = g.regs ?? [];
  // pnpm installs for a workspace member with that member's own settings too.
  const picked = g.select && !opts.conf ? (ws?.members ?? []).map((m) => m.dir).filter((d) => d !== at && RC_FILES.some((f) => existsSync(join(d, f)))) : [];
  const said = [...regs.filter((x) => x.url), ...(g.wrote ?? []).flatMap((t) => [...t.matchAll(/(?:(@[\w.-]+):)?registr(?:y|yServer|ies)["']?\s*[:=]\s*["']?(https?:\/\/[^\s"']+)/gi)].map((m) => ({ scope: m[1], url: m[2] })))];
  const conf = mergeConfs([read(at), ...picked.map(read), ...said.map((x) => ({ registry: x.scope ? `${NPM}/` : x.url, scopes: x.scope ? { [x.scope]: x.url } : {} }))], process.env);
  /** Scopes a folder the script went through keeps private: they stay so for the rest of it. */
  const passed = new Set();
  if (!opts.conf) for (const v of g.visited) if (v !== at) for (const [k, u] of Object.entries(loadRegistryConf(v).scopes)) if (!PUBLIC_NPM.test(u) && !UNTOLD.test(u)) { passed.add(k); conf.scopes[k] = u; }
  const scopeOf = (name) => (name.startsWith('@') ? name.split('/')[0] : '');
  const isPrivate = (v) => !!v && !PUBLIC_NPM.test(v) && !UNTOLD.test(v);
  /** What the files and the command say, when it is "private": for the name's scope, or, without one, for every name. */
  const mapped = (name) => isPrivate(conf.scopes[scopeOf(name)]);
  const filesSay = (name) => mapped(name) || (!Object.hasOwn(conf.scopes, scopeOf(name)) && isPrivate(conf.registry));
  const lineSays = (name) => regs.some((x) => x.url && !PUBLIC_NPM.test(x.url) && (x.scope ?? '') === (regs.some((y) => y.scope === scopeOf(name)) ? scopeOf(name) : ''));

  const locked = new Set(g.open ?? (mine.some((s) => !isListed(s.name, opts)) ? lockPublic(at, mine.map((s) => s.name)) : []));
  const listed = (name) => isListed(name, opts) || locked.has(name);
  const open = mine.filter((s) => !isListed(s.name, opts) || filesSay(s.name));
  const scopes = g.scopes ?? [...new Set(open.map((s) => scopeOf(s.name)).filter(Boolean))];
  const told = (!open.length && !g.card) || opts.listed ? {} : opts.conf ? Object.fromEntries(['', ...scopes].map((k) => { const v = conf.scopes[k] ?? conf.registry; return [k, PUBLIC_NPM.test(v) ? 'public' : UNTOLD.test(v) ? 'unknown' : 'private']; }))
    : await whichRegistry(g, { at, ws, picked, scopes, regs, stateDir: stateDirOf(opts.stateDir), session: opts.session, ms: opts.askMs });
  // A list is installed later, by a Dockerfile or a CI job too, and those may name another registry than the settings here do.
  const seen = g.away === undefined && g.manifest && !g.bare && !g.tool && !opts.conf && Object.values(told).includes('public') ? saysElsewhere(process.env.CLAUDE_PROJECT_DIR || cwd, [at]) : null;
  if (g.away ?? seen?.js) for (const k of Object.keys(told)) if (told[k] === 'public') told[k] = 'unknown';
  // What is installed here came from another registry, whatever the settings say today: so may what is added.
  const lock = (g.card || (g.manifest && !g.bare && !g.tool)) && !opts.conf && Object.values(told).includes('public') ? lockHosts(at) : null;
  if (lock) for (const k of Object.keys(told)) if (told[k] === 'public' && (k ? lock.scopes.has(k) || (lock.all && !lock.scopes.size) : lock.all)) told[k] = 'unknown';
  // What couldn't be read may have said otherwise.
  if (refused.size) for (const k of Object.keys(told)) told[k] = 'unknown';
  // `registry=${ACME_URL}` with no ACME_URL here: the shell the command runs in may have one.
  for (const k of Object.keys(told)) if (told[k] === 'public' && /\$/.test(conf.scopes[k] ?? conf.registry)) told[k] = 'unknown';
  const pub = [], withheld = [];
  for (const s of mine) {
    const says = told[scopeOf(s.name)] ?? (scopeOf(s.name) && told[''] === 'private' ? undefined : told['']);
    if (passed.has(scopeOf(s.name))) continue;
    if (open.includes(s) && says === 'public') pub.push(s);
    else if (says !== 'private' && !filesSay(s.name) && (listed(s.name) || isBestKnown(s.name))) pub.push({ ...s, soft: true, loose: 'unknown' });
    else if (opts.listed || says === 'private' || (mapped(s.name) && !told.named) || (lineSays(s.name) && !g.blind) || (told.failed && filesSay(s.name))) continue;
    // Asked about every time, until it is one of the project's own dependencies; a plain install of one its lockfile doesn't have yet is asked.
    else if (g.dir !== null && !g.bare && !g.card && Object.hasOwn(deps, s.name)) continue;
    else withheld.push(s.name);
  }
  return { pub, withheld, conf, deps, registry: told[''] ?? 'unknown', ...(ws?.sure === false || seen?.big ? { big: true } : {}), ...(seen?.js && seen.at ? { named: seen.at } : lock ? { named: lock.file } : {}) };
}
/** THE RULE for the lists of a whole project (session card, check of the finished app): each folder that lists a name is asked about it by
 *  that folder's own tool and settings (26 Dec: one question for all of them, put to the top folder's tool, passed over the private
 *  registry of a yarn folder under an npm one). A name goes only when every folder that lists it says so. `folders`: what readManifest
 *  says of each, its lockfile read once.
 *  `opts.away`: what saysElsewhere said of npm, when it was asked already. Returns what sendable does, with `isNpm(name)`: whether public npm is certainly where it comes from. */
export async function sendableIn(top, folders, specs, { ws, ...opts } = {}) {
  const scopes = [...new Set(specs.filter((s) => s.name.startsWith('@')).map((s) => s.name.split('/')[0]))], asked = new Map();
  const mine = new Set((ws?.folders ?? []).map(real)), own = (d) => ws && (real(d) === real(ws.root) || (mine.has(real(d)) && !there(join(d, 'pnpm-workspace.yaml')) && !readJson(join(d, 'package.json'))?.workspaces));
  const said = opts.away === undefined && !opts.conf && !opts.listed ? saysElsewhere(top, folders.map((x) => x.dir)) : null, away = opts.away ?? said?.js ?? false;
  const each = await pool(folders, 4, async (x) => {
    const has = new Set(x.list.map((d) => d.name)), names = specs.filter((s) => has.has(s.name)), shut = new Set(x.list.filter((d) => d.private).map((d) => d.name));
    return { names, ...await sendable({ dir: x.dir, specs: names.filter((s) => !shut.has(s.name)), open: x.open, visited: [], tool: 'project', card: true, scopes, asked, away, ...(own(x.dir) ? { ws } : {}) }, x.dir, opts) };
  });
  const no = new Set(), kept = new Set(), loose = new Map(), other = new Set();
  for (const e of each) {
    const go = new Map(e.pub.map((s) => [s.name, s]));
    for (const { name } of e.names) {
      if (!go.has(name)) no.add(name); else if (go.get(name).loose) loose.set(name, go.get(name).loose);
      if (e.registry !== 'public') other.add(name);
    }
    for (const n of e.withheld) kept.add(n);
  }
  const listed = new Set(each.flatMap((e) => e.names.map((s) => s.name)));
  const pub = specs.filter((s) => listed.has(s.name) && !no.has(s.name)).map((s) => (loose.has(s.name) ? { ...s, soft: true, loose: loose.get(s.name) } : s));
  return { pub, withheld: specs.filter((s) => kept.has(s.name) || !listed.has(s.name)).map((s) => s.name), registry: ['public', 'private'].find((v) => each.every((e) => e.registry === v)) ?? 'unknown', big: !!said?.big || each.some((e) => e.big), npmAuth: each.some((e) => e.conf.npmAuth), isNpm: (n) => listed.has(n) && !other.has(n) };
}
/** Asks the package manager which registry this install uses, for unscoped names ('') and each scope, in every folder it may run in:
 *  'public' only when each says so. `failed`: the folder and settings were known, but the tool gave no answer. */
async function whichRegistry(g, { at, ws, picked, scopes, regs, stateDir, session, ms }) {
  const none = Object.fromEntries(['', ...scopes].map((k) => [k, 'unknown']));
  const inWs = ws && (ws.folders ?? []).some((d) => real(d) === real(at));
  const tools = g.tool && g.tool !== 'project' ? [g.tool] : toolsOf(at, inWs ? ws.root : undefined);
  if (tools.some((t) => !TOOLS.includes(t))) return none;
  const env = settingsOf(g.vars);
  if (!g.dir || g.blind || ws?.sure === false || !env || regs.some((x) => x.any || (x.url === null)) || shellSets()) return none;
  const asked = g.asked ?? new Map();
  let up = at;
  while (!existsSync(up)) up = dirname(up);
  // The folders it may run in, by the path the tool sees: the real one, and on Windows the link's too, by which shell runs it.
  const seen = (d) => { try { return process.platform === 'win32' ? [d, realpathSync(d)] : [realpathSync(d)]; } catch { return [d]; } };
  const there = [...new Set([up, ...picked, ...(g.unsure ? g.visited.filter((d) => existsSync(d)) : [])].flatMap(seen))];
  if (there.length > 10) return none;
  // With no project here yet, the install may make its own, which none of the files above it apply to.
  const alone = g.global || !existsSync(join(at, 'package.json'));
  const all = await Promise.all(tools.map((t) => asks(t))), named = all.some((a) => a.named);
  return tools.length > 1 ? { ...settle(all.map(({ named: _n, failed: _f, ...a }) => a), scopes), ...(named ? { named } : {}) } : all[0];
  async function asks(tool) {
    if (tool === 'bun') return settle(there.map((d) => bunSays(d, env, scopes, regs)), scopes);
    // A flag that names the folder makes that folder the project, whatever is above it; a global install's folder is npm's own prefix.
    const flagged = tool === 'npm' && g.from && g.from !== at;
    if (flagged && g.global) return none;
    const projects = flagged ? [at] : there.map(npmProjects).flat();
    // pnpm's workspace is declared in a file npm doesn't know.
    if (tool === 'pnpm') for (const d of there) for (let u = d; ; u = dirname(u)) { if (existsSync(join(u, 'pnpm-workspace.yaml'))) projects.push(u); if (dirname(u) === u) break; }
    if (projects.includes(null)) return none;
    const lines = [...new Set(projects)].map(registryLines);
    if (lines.includes(null)) return none;
    const sets = [...new Map([...lines, ...(alone ? [[]] : [])].map((l) => [JSON.stringify(l), l])).values()];
    if (sets.length > 6) return none;
    const o = { flags: g.flags ?? [], env, scopes, session, stateDir, asked, own: [globalNpmrc(process.env), ...Object.entries(process.env).filter(([k, v]) => v && /^npm_config_(?:user|global)config$/i.test(k)).map(([, v]) => v)], ...(ms ? { ms } : {}) };
    const npm = settle(await Promise.all(sets.map((l) => registryAnswers(at, { ...o, lines: l }))), scopes);
    return tool === 'npm' ? npm : andTheirs(npm, theirsSay(tool, there, projects, g.vars), scopes);
  }
}
/** pnpm and yarn are never started (registry-of.mjs). They read what npm reads and some files and variables of their own, so npm's
 *  answer is theirs when none of those names another registry; one that does, or can't be read, leaves it unknown (`named`). */
function andTheirs(npm, theirs, scopes) {
  const out = { ...npm };
  for (const k of ['', ...scopes]) {
    // Yarn 2 and later don't read .npmrc: what it says to npm says nothing about them.
    const v = theirs.conf.scopes[k] ?? theirs.conf.registry;
    if (theirs.odd || !isNpm(v) || (theirs.berry && npm[k] === 'private')) { out[k] = 'unknown'; out.named = true; }
  }
  return out;
}
function theirsSay(tool, dirs, projects, vars = {}) {
  const e = { ...process.env, ...vars }, home = homedir(), pnpm = tool === 'pnpm';
  const own = pnpm ? pnpmHome(e, home).flatMap((d) => [[join(d, 'rc'), readNpmrc], [join(d, 'auth.ini'), readNpmrc], [join(d, 'config.yaml'), readPnpmYaml]])
    : [[join(home, '.yarnrc'), readYarnrc], [join(home, '.yarnrc.yml'), readYarnrcYml], [join(home, '.yarn', 'config'), readYarnrc], [join(home, '.config', 'yarn', 'config'), readYarnrc], ['/etc/yarnrc', readYarnrc], ['/etc/yarn/config', readYarnrc],
      // Yarn 1's global file sits under the prefix of the Node it runs on, or $PREFIX.
      ...[...new Set([e.PREFIX, ...[process.execPath, program('node', dirs[0])].filter(Boolean).map((n) => (process.platform === 'win32' ? dirname(real(n)) : dirname(dirname(real(n)))))].filter(Boolean))].map((d) => [join(...(e.DESTDIR ? [e.DESTDIR] : []), d, 'etc', 'yarnrc'), readYarnrc])];
  const above = new Set();
  for (const d of dirs) for (let u = resolve(d); ; u = dirname(u)) { if (u !== resolve(home)) above.add(u); if (dirname(u) === u) break; }
  const theirs = [...above].flatMap((d) => [...(pnpm ? [[join(d, 'pnpm-workspace.yaml'), readPnpmYaml]] : [[join(d, '.yarnrc'), readYarnrc], [join(d, '.yarnrc.yml'), readYarnrcYml]]),
    // npm was told about the project's own .npmrc; these tools also read the ones above it.
    ...(projects.includes(d) ? [] : [[join(d, '.npmrc'), readNpmrc]])]);
  const read = [...own.map(([f, by]) => [f, by, true]), ...theirs.map(([f, by]) => [f, by, false])].map(([f, by, mine]) => ({ f, conf: confOf(f, by, mine), text: readPlain(f, CONFIG_MAX, { own: mine }) ?? '' })).filter((x) => x.conf);
  // A pnpm hook file can change registries in ways that can't be read, so having one is enough; yarn's own .env is read; and settings
  // that name more files are followed nowhere.
  const hook = pnpm && [...above].some((d) => ['.pnpmfile.cjs', '.pnpmfile.mjs', '.pnpmfile.js', 'pnpmfile.js', 'pnpmfile.cjs', 'pnpmfile.mjs'].some((f) => there(join(d, f))));
  const code = pnpm ? [] : [...above].map((d) => join(d, '.env.yarn'));
  const more = /pnpmfile|configDependencies|npmrc-?auth-?file|userconfig|globalconfig|config-?dir\b/i;
  const relevant = pnpm ? /^(?:pnpm_config_|npm_config_(?:.*pnpmfile|npmrc_auth_file|config_dir))/i : /^yarn_/i, names = Object.entries(e).filter(([k]) => relevant.test(k));
  const reg = /^(?:pnpm_config_(?:(@[^:]+):)?registry|yarn_(?:npm_)?registry(?:_server)?)$/i;
  const odd = hook || read.some(({ text }) => mentions(text)) || code.some((f) => { const t = readPlain(f); return t === null || /registr|npm_?scopes/i.test(t ?? ''); })
    || (pnpm && (read.some(({ text }) => more.test(text)) || projects.some((d) => /pnpmfile|npmrc-auth-file|config-dir/i.test(readPlain(join(d, '.npmrc'), CONFIG_MAX) ?? '')) || [...above].some((d) => readJson(join(d, 'package.json'))?.pnpm?.configDependencies)))
    || names.some(([k, v]) => (reg.test(k) ? !v : /registr|scopes|rc_filename|pnpmfile|auth_file|userconfig|globalconfig|config_dir|^yarn_config$/i.test(k)));
  const set = names.map(([k, v]) => [reg.exec(k), v]).filter(([m, v]) => m && v).map(([m, v]) => (m[1] ? { registry: `${NPM}/`, scopes: { [m[1].toLowerCase()]: v } } : { registry: v, scopes: {} }));
  return { conf: mergeConfs([...read.map((x) => x.conf), ...set], e), odd, berry: !pnpm && read.some(({ f }) => f.endsWith('.yarnrc.yml')) };
}
/** Whether a config speaks of a registry in some way the line readers may not have taken in: any value beside such a word that isn't
 *  a plain address (which they do take in). */
const mentions = (text) => text.split(/\r?\n/).some((raw) => {
  const l = raw.replace(/(^|\s)#.*$/, '');
  return /registr|npmScopes/i.test(l) && (l.length > 2000 || l.includes('\\') || /[&*]\w|<</.test(l) || !/^[\s{"'-]*[\w@./:-]+["']?\s*[:=\s]\s*["']?(?:https?:\/\/[^\s"'{}]+)?["']?\s*(?:\{.*\})?\s*[:,]?\s*$/.test(l));
});
/** Several answers as one: public or private only when every one is. */
const settle = (all, scopes) => ({ ...Object.fromEntries(['', ...scopes].map((k) => [k, ['public', 'private'].find((v) => all.every((a) => a[k] === v)) ?? 'unknown'])), ...(all.some((a) => Object.values(a).includes('unknown')) ? { failed: true } : {}) });
/** Bun can't be asked. Its registry is in its own two files, the .npmrc files it also reads, and the environment; anything there
 *  about a registry that isn't plainly npm's own makes it unknown, or private when that is what it says. */
function bunSays(dir, env, scopes, regs) {
  const e = { ...process.env, ...env };
  const own = [join(homedir(), '.bunfig.toml'), join(homedir(), '.npmrc'), ...(e.XDG_CONFIG_HOME ? [join(e.XDG_CONFIG_HOME, '.bunfig.toml')] : [])], theirs = [];
  for (let d = resolve(dir); ; d = dirname(d)) { if (d !== homedir()) theirs.push(join(d, 'bunfig.toml'), join(d, '.npmrc')); if (dirname(d) === d) break; }
  const reader = (f) => (f.endsWith('.npmrc') ? readNpmrc : readBunfig);
  const vars = Object.entries(e).filter(([k, v]) => v && /^(?:npm_config_registry|bun_config_registry)$/i.test(k)).map(([, v]) => v);
  const confs = [...own.map((f) => [f, true]), ...theirs.map((f) => [f, false])].map(([f, mine]) => [f, confOf(f, reader(f), mine), mine]).filter(([, c]) => c);
  const conf = mergeConfs([...confs.map(([, c]) => c), ...[...vars, ...regs.filter((x) => x.cli && !x.scope && x.url).map((x) => x.url)].map((v) => ({ registry: v, scopes: {} }))], e);
  /** Whether a file speaks of registries in a way the readers above didn't take in. */
  const odd = confs.some(([f, c, mine]) => PUBLIC_NPM.test(c.registry) && !Object.keys(c.scopes).length
      && (readPlain(f, CONFIG_MAX, { own: mine }) ?? '').split(/\r?\n/).some((l) => /registry|scopes|\\u/i.test(l.split('#')[0]) && !/^\s*(?:;|\/\/)/.test(l) && !/registry["']?\s*=\s*["']?https?:\/\/registry\.npmjs\.org/.test(l)))
    || ['.env', '.env.local', '.env.development', '.env.production'].some((f) => { const t = readPlain(join(dir, f), CONFIG_MAX); return t === null || /(?:npm|bun)_config_/i.test(t ?? ''); });
  return Object.fromEntries(['', ...scopes].map((k) => { const v = conf.scopes[k] ?? conf.registry; return [k, isNpm(v) ? (odd ? 'unknown' : 'public') : UNTOLD.test(v) ? 'unknown' : 'private']; }));
}
const isNpm = (v) => /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/.test(v);
/** A name on a list of public ones (public-names.mjs). */
const isListed = (name, opts = {}) => isPublicName(name) || !!opts.publicSnapshot?.has(name);
/** The package names in one request to npm or OSV. */
function namesIn(url, body) {
  try {
    const u = new URL(url);
    if (u.pathname === '/-/v1/search') return [u.searchParams.get('text')];
    if (u.host === new URL(OSV).host) { const j = body ? JSON.parse(String(body)) : {}; return [j.package?.name, ...(j.queries ?? []).map((q) => q.package?.name)].filter(Boolean); }
    return [decodeURIComponent(u.pathname.slice(1)).replace(/\/latest$/, '')];
  } catch { return []; }
}

/** The shell a tool's command is written for, or null when the tool runs none. Codex calls its shell Bash everywhere; on Windows
 *  that is PowerShell. */
export const isCodex = (input) => typeof input?.turn_id === 'string';
const shellOf = (input, platform = process.platform) => (input?.tool_name === 'PowerShell' ? 'ps' : input?.tool_name === 'Bash' || input?.tool_name === 'Monitor' ? (platform === 'win32' && isCodex(input) ? 'ps' : 'bash') : null);

/** Blocks spelt out in one answer: a requirements file can hold more than anyone reads. */
const BLOCKS_SHOWN = 12;

/** Guard: PreToolUse on Bash (installs) and on Edit, Write and MultiEdit (a package.json's dependencies). Returns hook JSON
 *  or null (allow silently). Every package in the call is checked together (advisories.mjs checkAll).
 *  Time (p95 under 300 ms): a name@version with a live verdict (clean 1 hour, block 6) answers from
 *  `verdicts.json` with no request; otherwise npm's small latest-version documents in parallel, one OSV batch for all of
 *  them, and on a High or Critical only, the fix lookup (full advisory list and version list together).
 *  On timeout it fails safe: every request gets at most 2.5 s and the whole check 8 s (inside the hook's 10 s, so it is
 *  never killed, which would let the install through). A package not answered by then gets a question ("Unchecked ...
 *  nothing was installed"), never a block; when it is OSV itself that can't be reached, that question comes once a session.
 *  A block whose fix lookup timed out still blocks, naming no version. Unanswered checks are never cached. */
export async function guard(input, opts = {}) {
  const shell = shellOf(input, opts.platform);
  const command = shell ? String(input.tool_input?.command || '') : '';
  const cwd = input?.cwd || process.cwd();
  refused.clear();
  const adds = shell ? commandAdds(command, cwd, shell) : ['Edit', 'Write', 'MultiEdit', 'apply_patch'].includes(input?.tool_name) ? manifestAdds(input) : null;
  // A project file that was there and couldn't be read may have held anything: that is asked about, whatever else was found.
  if (!adds && !refused.size) return null;
  const { edit = !shell, groups: found = [], py: pyFound = [] } = adds ?? {};
  // The whole check fits in 8 s, inside the hook's 10 s timeout with room for node to start; past it, the person is asked.
  const deadline = Date.now() + (opts.budgetMs ?? 8000);
  // Every request this call makes, by the name in it: what is said about where a name went is read from here.
  const went = new Set(), net = opts.fetch || fetch;
  const watched = (url, init) => { for (const n of namesIn(url, init?.body)) went.add(n); return net(url, init); };
  const groups = await Promise.all(found.map(async (g) => ({ ...g, ...await sendable(g, cwd, { ...opts, session: input.session_id }) })));
  // A line written into a list is installed later, perhaps by a Dockerfile or a CI job that names another index: then
  // only well-known names are looked up and the rest are asked about.
  for (const g of pyFound) if (g.edit && !g.loose) { const s = saysElsewhere(process.env.CLAUDE_PROJECT_DIR || cwd, g.dirs); if (s.py) { g.loose = true; g.named = s.at; g.big = s.big; } }
  const py = pyPlan(pyFound, opts.py);
  // Upgrade detection: what the manifests held before this command, for the field line after it.
  if (!edit) stash(command, Object.assign({}, ...groups.map((g) => priorVersions(g.pub, g.dir ?? cwd))), opts.stateDir, opts.now);
  const remote = [...new Set([...groups.flatMap((g) => g.remote), ...py.remote])], unread = [...new Set([...groups.flatMap((g) => g.unread), ...py.unread])], untold = new Set(groups.flatMap((g) => g.withheld));
  // Every package of every install in the call, checked together. `soft`: a name npm doesn't have isn't called a typo on that alone.
  const all = groups.flatMap((g) => g.pub.map((spec) => ({ spec, g })));
  const pub = all.map((x) => x.spec);
  if (!pub.length && !remote.length && !unread.length && !untold.size && !refused.size && !py.specs.length && !py.withheld.length) return null;
  const cache = opts.cache || visibilityCache(input.session_id, opts.stateDir);
  const verdicts = opts.verdicts || verdictCache(input.session_id, opts.stateDir);
  // A name npm doesn't show anonymously: already a dependency, or in a scope with its own token, is the person's
  // private package (allowed, nothing searched); a new scoped name while they hold an npm token may be theirs or a typo, so
  // they're asked; otherwise it doesn't exist for them either, and it's blocked as a likely typo.
  const notPublic = (name) => {
    const scope = name.startsWith('@') ? name.split('/')[0] : null;
    const mine = all.filter((x) => x.spec.name === name), gs = mine.map((x) => x.g);
    if (gs.some((g) => Object.hasOwn(g.deps, name) || (scope && g.conf.authScopes?.includes(scope)))) return 'skip';
    // Looked up only for being on the list, from a registry that may not be npm: npm not having it says nothing about it.
    if (mine.length && mine.every((x) => x.spec.loose)) { if (mine.some((x) => x.spec.loose === 'unknown')) untold.add(name); return 'skip'; }
    return scope && gs.some((g) => g.conf.npmAuth) ? 'ask' : undefined;
  };
  const told = osvTold(input.session_id, opts.stateDir);
  const dead = new Map();
  const osvMs = told ? { osvMs: Math.min(opts.ms ?? OSV_RETRY_MS, OSV_RETRY_MS) } : {};
  const [results, pyResults] = await Promise.all([checkAll(pub, { deprecated: (n, mark) => dead.set(n, sayNotice(mark)), fetch: watched, ms: opts.ms, ...osvMs, cache, verdicts, notPublic, established: (n) => Object.hasOwn(choices(), n), names: publicNames(), deadline }),
    py.specs.length ? checkPy(py.specs, { fetch: net, ms: opts.ms, ...osvMs, verdicts, deadline }) : []]);
  const withheld = [...untold];
  // What the guard did, as one enum count (A2): the counts leave only as totals at the next session start.
  const done = (event, out, pending = []) => {
    bumpState(opts.stateDir, (st) => {
      if (event === 'guard_block') st.blocks = (st.blocks || 0) + 1;
      if (event) tally(st, event);
      if (event === 'guard_allow') {
        // The agent ran what a block told it to (the named safe version, or the suggested name): a fix taken.
        const hit = [...pub.map((s) => [fixKey(s.name, exactVersion(s.version)), fixKey(s.name)]), ...py.specs.map((s) => [fixKey(pyKey(s.name), pinned(s.spec)), fixKey(pyKey(s.name))])].flat().find((k) => st.fixPending[k]);
        if (hit) { delete st.fixPending[hit]; tally(st, 'guard_fix_taken'); }
      }
      for (const p of pending) st.fixPending[p] = Date.now();
    });
    verdicts.save();
    return out;
  };
  const editName = pyFound.length && !found.length ? plainPath(pyFound[0].name) || 'the requirements file' : 'package.json';
  /** Why a name was kept here, and what the person can do about it. `at`: the file that names another registry. */
  const kept = (at, isPy, many, big) => { const f = at ? plainPath(relative(process.env.CLAUDE_PROJECT_DIR || cwd, at)) || 'a setup file here' : '', it = many ? 'they' : 'it', pub = isPy ? 'PyPI' : 'npm';
    return { why: big ? 'this project is too big to tell which names are private' : `${f ? `${f} installs from somewhere other than public ${pub}` : `which ${isPy ? 'Python index' : 'registry'} ${it} come${many ? '' : 's'} from can't be told`}, so ${it} may be private`, act: `allow ${many ? 'them' : 'it'} if you know ${many ? 'them' : 'it'}; if not, look ${many ? 'them' : 'it'} up at ${isPy ? 'pypi.org' : 'npmjs.com'} first` }; };
  const nothing = edit ? 'nothing was written' : 'nothing was installed';
  const codex = isCodex(input);
  // Codex has no "ask": it marks the hook failed and runs the command. There the question is said instead, to the person and the
  // agent, and the call goes on.
  const decide = (permissionDecision, lines, systemMessage) => (codex && permissionDecision === 'ask' ? { systemMessage: `${systemMessage}. Codex can't stop to ask, so it went ahead`,
    hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: [...lines.filter(([k]) => k !== 'Allow').map(([k, t]) => `${pad(k)}${t.replace(/; nothing was (?:installed|written)/, '')}`), `${pad('Note')}Codex can't stop to ask, so this went ahead: tell the builder what wasn't checked`].join('\n') } } : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason: lines.map(([k, t]) => `${pad(k)}${t}`).join('\n') }, systemMessage });
  const shown = (x) => sayText(x, 60);
  // Python's rows are npm's in every way but these: where the name was looked up, and how a version is written.
  const rows = [...results.map((r, i) => ({ r, ...all[i] })), ...pyResults.map((r, i) => ({ r, spec: py.specs[i], g: { py: true, manifest: edit || !!py.specs[i].file } }))];
  const reg = (g) => (g.py ? 'PyPI' : 'npm'), pair = (n, v, g) => `${n}${v ? `${g.py ? '==' : '@'}${v}` : ''}`;
  const of = (k) => rows.filter(({ r }) => r?.kind === k);

  // Blocks first, all of them in one answer, so an agent fixes a command once. In a manifest or an npx run a name npm doesn't have
  // is blocked only when an established package is spelt almost the same: otherwise it may be a local package or a command
  // installed globally, and npm refuses it anyway.
  const noFix = of('cve').filter(({ r }) => r.fix.kind === 'none');
  const blocks = rows.filter(({ r, g, spec }) => r && (r.kind === 'malware' || (r.kind === 'missing' && !spec.soft && (!g.soft || r.suggestion)) || (r.kind === 'cve' && r.fix.kind !== 'none')));
  if (blocks.length) {
    let fixed = command;
    const pending = [], why = [], use = [], carry = [];
    for (const { r, spec, g } of blocks) {
      const id = (n) => (g.py ? pyKey(n) : n);
      // Patched here on purpose: a command or a line with the newer version would drop the patch.
      if (!g.py && r.kind === 'cve' && r.fix.kind === 'fix' && (spec.d?.patched || heldIn(g.dir ?? cwd)({ name: r.name, as: spec.d?.as }).patched)) {
        carry.push(byHand({ name: r.name, as: spec.d?.as, patched: true }, r.fix.version, cwd));
        pending.push(fixKey(r.name, r.fix.version));
        why.push(nothing);
        fixed = undefined;
        continue;
      }
      const to = r.kind === 'missing' ? r.suggestion && `${r.suggestion}${spec.extras ?? ''}` : r.kind === 'cve' && r.fix.kind === 'fix' ? pair(`${r.name}${spec.extras ?? ''}`, r.fix.version, g) : undefined;
      if (to && r.kind === 'missing') pending.push(fixKey(id(r.suggestion))); else if (to) pending.push(fixKey(id(r.name), r.fix.version));
      // A name in a package.json's text isn't a command argument: its line is given instead.
      if (!g.manifest) fixed = to && fixed !== undefined ? (g.py ? replacePy(fixed, spec.raw, to) : replaceSpec(fixed, spec, to)) : undefined;
      if (to && g.py && (g.manifest || fixed === undefined)) use.push(`${to}${spec.file ? ` in ${plainPath(spec.file) || 'the requirements file'}` : ''}`);
      else if (to && g.manifest) {
        const d = spec.d, line = `"${d?.as ?? r.name}": "${d?.as ? `npm:${r.name}@` : ''}${r.kind === 'missing' ? '' : r.fix.version}"`, f = d?.from && (plainPath(relative(cwd, d.from)) || basename(d.from));
        use.push(r.kind === 'missing' ? `"${to}"` : `${line}${f ? ` in the catalog${d.catalog === 'default' ? '' : ' it uses'} in ${f}` : ''}`);
      }
      why.push(r.kind === 'missing' ? `made-up names are how malware gets in; ${nothing}` : r.kind === 'malware' ? `known malicious package; ${nothing}`
        // The requested version is known to be affected; which version is safe isn't. No version is guessed: any version the
        // agent tries next goes through this check again.
        : r.fix.kind === 'fix' ? `${(g.py ? fixWhyPy : fixWhy)(r.version, r.fix)}; ${nothing}` : `no safe version checked: ${r.fix.why}; ${nothing}`);
    }
    // A command is only offered when it clears every block and nothing in it is without a safe version.
    if (noFix.length || blocks.every(({ g }) => g.manifest) || use.length) fixed = undefined;
    // npm asks its own registry for the name of an install a second later, so it is looked up here too. But where a file beside the app
    // names another registry, a name public npm doesn't have may well be one of the person's own.
    const gone = !edit && blocks.filter(({ r }) => r.kind === 'missing'), beside = gone?.length ? saysElsewhere(process.env.CLAUDE_PROJECT_DIR || cwd, [...new Set(gone.flatMap(({ g }) => (g.py ? pyFound.flatMap((x) => x.dirs) : [g.dir ?? cwd])))]) : {};
    // The same when only the lockfile says so.
    const lock = beside.js ? null : (gone || []).map(({ r, g }) => { const l = g.py ? null : lockHosts(g.dir ?? cwd); return l && (l.all || l.scopes.has(r.name.split('/')[0])) ? l : null; }).find(Boolean);
    if (lock) { beside.js = true; beside.at ??= lock.file; }
    const theirs = (g) => (g.py ? beside.py : beside.js), filed = beside.at && plainPath(relative(process.env.CLAUDE_PROJECT_DIR || cwd, beside.at));
    if (gone && gone.some(({ g }) => theirs(g))) for (const [i, w] of why.entries()) if (blocks[i].r.kind === 'missing' && theirs(blocks[i].g)) why[i] = `${filed || 'a setup file here'} names another registry. If this one is yours, set that registry for this project (.npmrc or pip.conf) and run it again; if not, it's made up. Nothing was installed`;
    const first = blocks[0].r, rest = blocks.length - BLOCKS_SHOWN;
    return done('guard_block', decide('deny', [
      ...blocks.slice(0, BLOCKS_SHOWN).map(({ r, g }) => ['Blocked', r.kind === 'missing' ? (theirs(g) ? `${r.name} isn't on public ${reg(g)}; it may be a private one of yours` : `${r.name} does not exist on ${reg(g)} (likely typo)`) : r.kind === 'malware' ? `${r.name} is flagged as malware (${r.id})` : `${pair(r.name, plainVersion(r.version), g)} has a ${sevName(r.sev)} ${r.id}`]),
      ...(rest > 0 ? [['', `and ${rest} more: fix these, then run it again`]] : []),
      ...noFix.map(({ r, g }) => ['No fix', `${pair(r.name, plainVersion(r.version), g)} has a ${sevName(r.sev)} ${r.id}, and ${r.fix.back ? 'no newer version is clear' : 'so does every version'}`]),
      ...[...new Set(use)].slice(0, BLOCKS_SHOWN).map((u) => ['Use', u]), ...carry.map((c) => ['Patched', c]), ...(fixed ? [['Run', fixed]] : []),
      ...[...new Set(why)].map((w) => ['Why', w]),
    ], `Kleronic blocked ${first.name}: ${first.kind === 'missing' ? `not on ${reg(blocks[0].g)}` : first.kind === 'malware' ? 'malware' : first.id}${blocks.length > 1 ? ` (+${blocks.length - 1} more)` : ''}`), pending);
  }
  // Then every question at once: one about a private name must never stand in front of another package's.
  const asks = [];
  if (noFix.length) {
    // Nothing to run instead, so not a block (plan: blocks name the safe version); the person decides.
    const { r } = noFix[0], more = noFix.slice(1);
    // The person is asked here, once: the check of the finished app doesn't ask it again.
    noteTold(input.session_id, noFix.map((x) => toldKey('flaw', x.g.py ? pyKey(x.r.name) : x.r.name)), opts.stateDir);
    asks.push({ lines: [...noFix.map((x) => ['No fix', `${pair(x.r.name, plainVersion(x.r.version), x.g)} has a ${sevName(x.r.sev)} ${x.r.id}`]), ['Why', noFix.some((x) => x.r.fix.back) ? 'nothing newer is safe yet' : `every ${more.length ? 'version of each' : `${r.name} version`} has a High or Critical advisory`],
      ['Allow', `only if you accept that risk; ${nothing}`]], says: `no ${noFix.some((x) => x.r.fix.back) ? 'newer ' : ''}version of ${noFix.map((x) => x.r.name).join(', ')} is clear of High and Critical advisories` });
  }
  const priv = of('private').map(({ r }) => r.name);
  if (priv.length && !edit) {
    asks.push({ lines: [['Not public', `${priv.join(', ')} ${priv.length > 1 ? "aren't" : "isn't"} on public npm (private, or a typo)`], ['Why', `allow it if ${priv.length > 1 ? "they're your private packages" : "it's your private package"}; nothing was installed`]],
      says: `${priv.join(', ')} ${priv.length > 1 ? "aren't" : "isn't"} on public npm; allow it if it's yours` });
  }
  if (withheld.length) {
    const stayed = withheld.filter((n) => !went.has(n)), sent = withheld.filter((n) => went.has(n)), many = withheld.length > 1, t = kept(groups.find((g) => g.named && g.withheld.length)?.named, false, many, groups.some((g) => g.big && g.withheld.length));
    asks.push({ lines: [...(stayed.length ? [['Unchecked', `${stayed.join(', ')} ${stayed.length > 1 ? "weren't" : "wasn't"} looked up; ${stayed.length > 1 ? "their names weren't" : "its name wasn't"} sent anywhere`]] : []),
      ...(sent.length ? [['Unchecked', `${sent.join(', ')}: npm was asked about the name${sent.length > 1 ? 's' : ''}, but not for certain about what this installs`]] : []),
      ['Why', `${t.why}; ${nothing}`], ['Allow', t.act.replace(/^allow (?:it|them) /, '')]],
      says: `${many ? `${withheld.length} packages weren't` : `${withheld[0]} wasn't`} checked: ${t.why}. ${t.act[0].toUpperCase()}${t.act.slice(1)}` });
  }
  if (py.withheld.length) {
    const names = [...new Set(py.withheld.map((x) => shown(x.name)))], many = names.length > 1, file = py.withheld.find((x) => x.why)?.why, t = kept(pyFound.find((g) => g.named)?.named, true, many, pyFound.some((g) => g.big)), from = file && plainPath(basename(file)) ? ` (from ${basename(file)})` : '';
    asks.push({ lines: [['Unchecked', `${names.slice(0, 6).join(', ')}${names.length > 6 ? ` (+${names.length - 6} more)` : ''} ${many ? "weren't" : "wasn't"} looked up; ${many ? "their names weren't" : "its name wasn't"} sent anywhere`],
      ['Why', `${t.why}${from}; ${nothing}`], ['Allow', t.act.replace(/^allow (?:it|them) /, '')]], says: `${many ? `${names.length} Python packages weren't` : `${names[0]} wasn't`} checked: ${t.why}. ${t.act[0].toUpperCase()}${t.act.slice(1)}` });
  }
  if (refused.size) {
    const files = [...refused].map((f) => plainPath((relative(cwd, f) || f).replace(/^(?:\.\.[\\/])+/, '')) || 'a file here'), many = files.length > 1;
    asks.push({ lines: [['Not read', files.slice(0, 4).join(', ') + (files.length > 4 ? ` (+${files.length - 4} more)` : '')], ['Why', `${many ? "they aren't plain files" : "it isn't a plain file"}, or ${many ? 'are' : 'is'} too big or closed to read, so what this installs wasn't fully checked; ${nothing}`]],
      says: `${files[0]} couldn't be read, so what this installs wasn't fully checked` });
  }
  if (unread.length) {
    asks.push({ lines: [['Unread', unread.map(shown).join(', ')], ['Why', edit ? `it can't be read, so what it adds wasn't checked; ${nothing}` : "this installs something that can't be read before it runs, so it wasn't checked; nothing was installed"], ['Allow', 'if you know what it installs, or have it run again with the names written out']],
      says: edit ? `couldn't read ${shown(unread[0])}, so what it adds wasn't checked` : `this installs something that can't be read before it runs (${shown(unread[0])})`, soft: edit });
  }
  if (remote.length) {
    const from = !py.remote.length ? 'npm' : py.remote.length === remote.length ? 'PyPI' : 'npm or PyPI';
    asks.push({ lines: [['Unchecked', `${remote.map((x) => plainSource(x) || 'a package from a web address').join(', ')} ${remote.length > 1 ? "don't" : "doesn't"} come from ${from}`], ['Why', 'no advisory covers code from a URL or a git repo; allow it if you trust the source; nothing was installed']],
      says: `${remote.length > 1 ? `${remote.length} packages don't` : "a package here doesn't"} come from ${from}, so it can't be checked` });
  }
  // Fails closed to a question, not a block: a registry or advisory service that didn't answer leaves the package
  // unchecked, and an unchecked add is never let through as if clean (2 Dec). The person decides; nothing is installed yet.
  const un = of('unchecked');
  for (const isPy of [false, true]) {
    const unplaced = un.filter(({ r, g }) => r.why === 'version' && !!g.py === isPy), from = isPy ? 'PyPI' : 'npm';
    if (!unplaced.length) continue;
    const which = unplaced.map(({ spec }) => (isPy ? shown(`${spec.shown}${spec.spec.map(([op, v, wild]) => `${op}${v}${wild ? '.*' : ''}`).join(',')}`) : `${spec.name}${spec.version ? `@${sayVersion(spec.version)}` : ''}`)).join(', ');
    asks.push({ lines: [['Unchecked', which], ['Why', `${from} lists no published version that matches, so there is nothing to check; ${nothing}`]], says: `${from} lists no published version of ${which}`, soft: true });
  }
  const unrated = un.filter(({ r }) => r.why === 'unrated');
  if (unrated.length) {
    const which = unrated.map(({ r }) => `${r.name} (${r.id})`).join(', ');
    asks.push({ lines: [['Unchecked', which], ['Why', `it has an advisory nobody has given a severity, so how bad it is can't be told; ${nothing}`]], says: `${which} has an advisory with no severity`, soft: true });
  }
  const other = un.filter(({ r }) => !/^(?:osv|version|unrated)$/.test(r.why));
  const osv = un.some(({ r }) => r.why === 'osv');
  if (other.length || (osv && !told)) {
    const list = other.length ? other : un.filter(({ r }) => r.why === 'osv');
    const which = `${list[0].r.name}${list.length > 1 ? ` (+${list.length - 1} more)` : ''}`;
    if (osv) tellOsv(input.session_id, opts.stateDir);
    asks.push({ lines: [['Unchecked', `couldn't check advisories for ${which}`],
      ['Why', other.length ? `${[...new Set(other.map(({ g }) => reg(g)))].join(', ')} or OSV didn't answer in time; nothing was installed` : `OSV can't be reached; nothing was installed${input.session_id ? '. Said once: later installs this session go through without an advisory check while it stays unreachable' : ''}`]],
    says: `couldn't check advisories for ${which}`, soft: true });
  }
  // npm lets a deprecated package install, and so does the guard: the agent hears npm's own notice, once, and decides with the builder.
  const old = [...dead].slice(0, 3).map(([n, says]) => `npm marks ${n} deprecated${says ? `. npm's notice: "${says}"` : ''}`);
  if (dead.size > 3) old.push(`npm marks ${dead.size - 3} more here deprecated`);
  const heard = old.length ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `Kleronic: ${old.join('; ')}. It isn't blocked; check there is no maintained replacement first.` } } : null;
  if (asks.length) {
    // An edit installs nothing, so one that only couldn't be checked is told, not asked.
    if (edit && asks.every((a) => a.soft)) return done(null, { systemMessage: `Kleronic${/^couldn't/.test(asks[0].says) ? '' : ':'} ${asks[0].says}${asks[0].says.includes(editName) ? '' : ` in ${editName}`}`, ...heard });
    return done('guard_ask', decide('ask', [...asks.flatMap((a) => a.lines), ...old.map((l) => ['Deprecated', l])], `Kleronic${/^couldn't/.test(asks[0].says) ? '' : ':'} ${asks.map((a) => a.says).join('; ')}`));
  }
  return done(osv || untold.size ? null : 'guard_allow', heard);
}

/** The packages past the three the card spells out, by name while they fit one line. */
const more = (names) => { const all = `and ${names.length} more: ${names.join(', ')}`; return all.length + pad('').length <= 78 ? all : `and ${names.length} more, ${names[0]} first`; };
/** The first card's sign-in line: only what signing in gives today. */
export const CARD_NEXT = 'kleronic login  (GitHub, read-only): your stack in the record';
/** The card reads advisory details for at most this many affected packages and advisories each; the rest are unchecked. */
export const CARD_MAX_DEPS = 12;
export const CARD_MAX_VULNS = 5;

// ---------- session-start card (2.1) ----------

const STACK = [
  ['expo', (v) => `Expo ${/^[~^=v]?(\d{1,3})(?=[.\s]|$)/.exec(v)?.[1] ?? ''}`.trim()],
  ['next', () => 'Next.js'], ['@supabase/supabase-js', () => 'Supabase'], ['firebase', () => 'Firebase'],
  ['react-native-purchases', () => 'RevenueCat'], ['posthog-react-native', () => 'PostHog'], ['posthog-js', () => 'PostHog'],
  ['@sentry/react-native', () => 'Sentry'], ['stripe', () => 'Stripe'], ['@clerk/clerk-expo', () => 'Clerk'],
];

/** Direct dependencies with the exact versions their lockfile installed (lockfiles.mjs: npm, pnpm, yarn, text bun;
 *  in a monorepo, the workspace root's). A package the lockfile resolved from a non-public registry is marked private. */
export function readManifest(dir) {
  const pj = readJson(join(dir, 'package.json')) ?? {};
  // A key that isn't a package name isn't a dependency, and its text never goes further than this line.
  const all = asksIn(pj, dir), asks = all.filter((x) => isName(x.key) && x.far !== 'odd'), odd = all.filter((x) => !asks.includes(x)).map((x) => x.key);
  const deps = Object.fromEntries(asks.map((x) => [x.key, x.as ? `npm:${x.name}@${x.range}` : x.range]));
  const lock = lockSays(dir, deps);
  const priv = new Set(lock.private);
  // Listed twice at two ranges: each line is looked up by what it asks for (yarn may have installed both), and one whose range nothing installed fits isn't used.
  const twice = new Set(asks.filter((x, i) => asks.some((y, j) => j !== i && y.key === x.key)).map((x) => x.key)), by = new Map();
  for (const x of asks) if (twice.has(x.key)) { const v = lockSays(dir, { [x.key]: x.as ? `npm:${x.name}@${x.range}` : x.range }); by.set(x, v.versions[x.key]); if (v.private.length) priv.add(x.key); }
  const installed = (x) => (by.has(x) ? by.get(x) : lock.versions[x.key]), others = (x) => asks.filter((y) => y !== x && y.key === x.key && installed(y));
  const used = (x) => { const v = installed(x); return !twice.has(x.key) || (v ? fits(v, x.range) || !others(x).some((y) => fits(installed(y), y.range)) : !others(x).length); };
  const list = asks.filter(used).map((x) => { const { key, ...rest } = x; return { ...rest, version: exactVersion(installed(x)) ?? undefined, ...(priv.has(key) ? { private: true } : {}) }; })
    // Two lines that came to one version are one package, said once.
    .filter((d, i, all) => !d.version || all.findIndex((y) => y.name === d.name && y.version === d.version) === i);
  return { appName: isName(pj.name) ? pj.name.slice(0, 60) : 'this app', deps, list, odd, peers: peersIn(pj), lockfile: lock.kind, open: lock.open, ...(lock.tooBig ? { tooBig: true } : {}) };
}

/** The app folders inside a project the card also reads: a workspace's members, or, with no workspace declared, the places nested apps
 *  usually live (and `globs`, for more). Bounded by count and time: a card is worth no wait, so what wasn't reached is counted in `left`, never passed over.
 *  A folder reached twice (a link, a loop) is read once. */
export const CARD_MAX_FOLDERS = 100;
const FOLDERS_MS = 1500;
const NESTED = ['apps/*', 'packages/*', 'services/*', 'frontend', 'backend', 'client', 'server', 'web', 'api', 'app', 'mobile'];
export function appFolders(dir, ws, { max = CARD_MAX_FOLDERS, ms = FOLDERS_MS, globs = [] } = {}) {
  const until = Date.now() + ms, top = real(dir);
  // Started inside a workspace, not at its root: that folder is the app.
  if (ws && real(ws.root) !== top) return { read: [], left: 0, sure: true };
  // Home, or the top of a disk, isn't a project: folders that happen to sit there aren't its apps.
  if (!ws && (top === real(homedir()) || dirname(top) === top)) return { read: [], left: 0, sure: true };
  const all = ws ?? members(dir, [...NESTED, ...globs]), seen = new Set([top]), dirs = [];
  for (const d of all.folders) {
    if (!there(join(d, 'package.json'))) continue;
    const at = real(d);
    // A link that leads out of the project isn't part of it.
    if (seen.has(at) || !inProject(at, top) || /[\\/]node_modules(?:[\\/]|$)/.test(at)) continue;
    seen.add(at); dirs.push(d);
  }
  // Apps before shared packages: an app is what gets shipped.
  const rank = (d) => (/^packages\//.test(relative(dir, d).replace(/\\/g, '/')) ? 1 : 0);
  dirs.sort((a, b) => rank(a) - rank(b));
  const read = [];
  for (const d of dirs) { if (read.length >= max || Date.now() > until) break; read.push({ dir: d, at: relative(dir, d).replace(/\\/g, '/'), ...readManifest(d) }); }
  return { read, left: dirs.length - read.length, sure: all.sure };
}
/** The command that adds one version in one folder, as the project's own package manager spells it. A folder whose name isn't plain
 *  is never written into a command (a repo chooses its folder names). */
const ADD = { npm: 'npm i', pnpm: 'pnpm add', yarn: 'yarn add', bun: 'bun add' };
export const PLAIN_PATH = /^(?![-/])(?!.*\.\.)[\w@./-]{1,80}$/;
export const addIn = (spec, at, tool, top = '') => (!at ? `${ADD[tool] ?? ADD.npm}${top} ${spec}` : PLAIN_PATH.test(at) ? `cd ${at} && ${ADD[tool] ?? ADD.npm}${top} ${spec}` : `${ADD[tool] ?? ADD.npm}${top} ${spec} in that folder`);
/** What pnpm and Yarn 1 want before they add to a workspace's root: without it both refuse, and pnpm refuses it anywhere else. Later Yarns
 *  have no such flag. */
export const topFlag = (dir, tool) => { const pj = readJson(join(dir, 'package.json')); return tool === 'pnpm' ? (/^packages\s*:/m.test(readPlain(join(dir, 'pnpm-workspace.yaml')) ?? '') ? ' -w' : '') : tool === 'yarn' && pj?.workspaces && !there(join(dir, '.yarnrc.yml')) && !/^yarn@(?:[2-9]|\d\d)/.test(String(pj.packageManager)) ? ' -W' : ''; };
/** Where a package is, for a line of the card: nothing for the project's own folder. */
const whereOf = (d) => { const [first, ...rest] = d.at ?? []; return !first ? '' : ` in ${plainPath(first) || 'a folder inside'}${rest.length ? ` and ${rest.length} more folder${rest.length > 1 ? 's' : ''}` : ''}`; };
/** A range that gets a package from somewhere other than a registry: a folder, a URL, a git repo. */
export const elsewhere = (range) => /^workspace:|[:/\\]/.test(String(range).replace(/^(?:npm|catalog):.*/, ''));

/** One list of direct dependencies for the project and the app folders inside it (session card, check of the finished app). `apart`: with
 *  no lockfile to say which version each folder has, two that ask for different ranges are two questions (25 Dec, expo/examples: one
 *  folder's expo-router 58 was held against 40 others that ask for 57). */
export function oneList(dir, folders, { apart = false } = {}) {
  const root = readManifest(dir);
  // One list for the whole project: the same package at the same version in several folders is one question, its folders kept in `at`.
  const list = [...root.list], deps = { ...root.deps };
  const keyOf = (d) => `${d.name}@${d.version ?? (apart ? `:${d.range}` : '')}${apart && d.from ? `|${d.from}|${d.catalog}` : ''}`, same = new Map(list.map((d) => [keyOf(d), d]));
  for (const x of folders) {
    for (const [n, v] of Object.entries(x.deps)) if (!Object.hasOwn(deps, n)) deps[n] = v;
    // A folder whose own .npmrc names another registry keeps its names here, even where npm itself, run in a workspace, would pass
    // over that file and ask public npm (24 Dec: only the Windows run, with a real npm, showed it).
    const rc = RC_FILES.some((f) => existsSync(join(x.dir, f))) ? loadRegistryConf(x.dir) : null;
    const theirs = (name) => { const v = rc && (rc.scopes[name.startsWith('@') ? name.split('/')[0] : ''] ?? rc.registry); return !!v && !PUBLIC_NPM.test(v); };
    for (const d of x.list) {
      if (d.far || elsewhere(d.range) || theirs(d.name)) d.private = true;
      const k = keyOf(d), had = same.get(k);
      // Private in one folder is private: the same name must not leave for another folder's sake.
      if (had) { if (d.private) had.private = true; if (had.at) had.at.push(x.at); } else { const y = { ...d, at: [x.at] }; same.set(k, y); list.push(y); }
    }
  }
  // Private in one folder is private in all, whatever each asks for.
  if (apart) { const kept = new Set(list.filter((d) => d.private).map((d) => d.name)); for (const d of list) if (kept.has(d.name)) d.private = true; }
  return { root, list, deps };
}

/** The names of the workspace's own packages: only these, and local paths, are certainly the project's. The top folder is one when a glob says so. */
export const membersOf = (ws) => new Set((ws?.members ?? []).filter((m) => ws.folders.includes(m.dir)).map((m) => m.name));
/** Those, and what every other folder here calls itself: an app may ask npm for a package of that name, or not, so a name that isn't well known stays here. */
export const notOurs = (dir, ws, folders, more = []) => { const own = membersOf(ws); return new Set([...own, ...[...more, readJson(join(dir, 'package.json'))?.name, ...(ws?.members ?? []).map((m) => m.name), ...folders.map((x) => readJson(join(x.dir, 'package.json'))?.name)].filter((n) => typeof n === 'string' && n && !isBestKnown(n))]); };

export async function sessionCard(input, opts = {}) {
  const dir = input?.cwd || process.cwd();
  // Earlier sessions' counts leave now, alongside the card's own checks (A2); this card's are counted for the next one.
  const flushed = flushCounts({ stateDir: opts.stateDir, fetch: opts.fetch || fetch, url: opts.url, ms: 1500, env: opts.env, age: { now: opts.now, born: opts.born } });
  const t0 = Date.now();
  refused.clear();
  const ws = workspaceOf(dir);
  const { read: folders, left: unread, sure } = appFolders(dir, ws, opts.folders);
  if (!existsSync(join(dir, 'package.json')) && !folders.length) { await flushed; return null; }
  // Every network step fits inside the SessionStart hook's 15 s limit, with room to print: each request gets at most
  // what's left of this budget, and whatever didn't answer in it is reported as unchecked.
  const deadline = t0 + (opts.budgetMs || 12000);
  const left = (ms) => Math.max(1, Math.min(ms, deadline - Date.now()));
  const { root, list, deps } = oneList(dir, folders), { appName } = root;
  const lockfile = root.lockfile ?? folders.find((x) => x.lockfile)?.lockfile, tooBig = root.tooBig || folders.some((x) => x.tooBig);
  // The local record (history.mjs) reads git on this machine while the network checks run; it sends nothing.
  const st0 = readState(opts.stateDir);
  const record = st0.quiet || st0.muted.includes('record') ? Promise.resolve(null)
    // Never waited for past the card's own time: a repo's git config can make git slow.
    : Promise.race([localRecord(dir, { stateDir: opts.stateDir, ...(opts.now ? { now: opts.now } : {}) }).catch(() => null), new Promise((done) => { setTimeout(done, left(10000), null).unref(); })]);
  const f = opts.fetch || fetch;
  const ms = opts.ms || 8000;
  // The live credits list (at most once a day; session-start.mjs passes refreshCredits here), alongside the advisory checks.
  const credits = opts.programs || st0.quiet || st0.muted.includes('credits') || !opts.refreshCredits ? Promise.resolve(false)
    : opts.refreshCredits({ stateDir: opts.stateDir, fetch: f, ms: left(2500) }).catch(() => false);
  // This workspace's own packages are local whatever the lockfile says.
  const own = notOurs(dir, ws, folders);
  const missed = unread ? `${unread} of ${unread + folders.length} app folders` : sure ? '' : 'some app folders';
  for (const d of list) if (own.has(d.name)) d.private = true;
  const versioned = list.filter((d) => d.version && !d.private);
  // The guard's own rule: a name leaves only when the project's package manager asks public npm, or it is on a public list.
  const { pub: cfgPub, withheld: untold, registry } = await sendableIn(dir, [...(there(join(dir, 'package.json')) ? [{ dir, ...root }] : []), ...folders], versioned, { ...opts, ws, session: input?.session_id });
  // Only names npm shows to anyone go to OSV (private scopes hosted on npm itself look public to every
  // config and lockfile). Not public: skipped as private. No answer: never sent, reported as unchecked.
  const cache = opts.cache || visibilityCache(input?.session_id, opts.stateDir);
  const vis = cfgPub.length ? await npmVisibility(cfgPub.map((d) => d.name), { fetch: f, ms: left(Math.min(ms, 2500)), budgetMs: left(4000), cache }) : {};
  const pub = cfgPub.filter((d) => vis[d.name] === 'public');
  const npmUnknown = cfgPub.filter((d) => vis[d.name] === 'unknown').map((d) => d.name);
  // Private: the lockfile says so, a registry config maps it off npm, or npm doesn't show it anonymously.
  const privCount = list.filter((d) => d.private).length + (versioned.length - cfgPub.length - untold.length) + cfgPub.filter((d) => vis[d.name] === 'private').length;
  const noVersion = list.filter((d) => !d.version && !d.private).length;
  const stack = [...new Set(STACK.filter(([n]) => Object.hasOwn(deps, n)).map(([n, f]) => f(deps[n])))];
  const fix = [];
  // Packages with advisories whose details didn't all load (timeout, error, 404) or weren't read: unknown, never clear.
  // 2 Dec: one timed-out detail read printed "no High or Critical advisories" for axios 1.7.2 while the guard blocked it.
  const unchecked = [...npmUnknown];
  let checked = false;
  // Nothing to send (no lockfile versions, or no public packages): OSV isn't asked, and the card says why rather than
  // blaming OSV (7 Dec: a project without package-lock.json read "OSV didn't answer" on a working network). bun.lockb is
  // binary and never parsed: the card says so rather than guessing versions.
  const skip = !list.length && refused.size ? "couldn't check advisories: package.json couldn't be read"
    : !list.length ? 'nothing to check: no dependencies'
    : !list.some((d) => d.version || d.private) ? (lockfile === 'bun.lockb' ? "couldn't check advisories: bun.lockb is binary, versions not read"
      : tooBig ? "couldn't check advisories: the lockfile couldn't be read" : "couldn't check advisories: no lockfile versions to check")
    : !pub.length && !npmUnknown.length && untold.length ? "couldn't check advisories: the registry here can't be told"
    : !pub.length && !npmUnknown.length ? 'nothing to check: no public registry packages'
    : !pub.length ? "couldn't check advisories: npm didn't answer" : null;
  // What the check didn't cover, so the count never reads as the whole project.
  const skipped = [privCount && `${privCount} private`, untold.length && `${untold.length} whose registry can't be told`, noVersion && `${noVersion} with no registry version`].filter(Boolean).join(', ');
  if (!skip) try {
    const r = await getJson(f, `${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: pub.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version })) }) }, left(ms));
    const results = r.body?.results;
    if (Array.isArray(results) && results.length === pub.length) {
      // Every package OSV lists no advisory for at its installed version is a clean guard verdict too, so re-adding it
      // this session answers with no lookup (A4).
      const verdicts = opts.verdicts || verdictCache(input?.session_id, opts.stateDir);
      results.forEach((x, i) => { if (x && typeof x === 'object' && (x.vulns === undefined || (Array.isArray(x.vulns) && !x.vulns.length))) verdicts.set(pub[i].name, pub[i].version, null); });
      verdicts.save();
      const ids = results.map((x, i) => [pub[i], (x?.vulns || []).map((v) => String(v.id))]).filter(([, v]) => v.length);
      const read = ids.slice(0, CARD_MAX_DEPS);
      for (const [dep] of ids.slice(CARD_MAX_DEPS)) unchecked.push(dep.name);
      // Details six at a time across packages (one at a time made a slow OSV the card's whole budget).
      const jobs = read.flatMap(([, vids], d) => vids.slice(0, CARD_MAX_VULNS).map((id) => ({ d, id })));
      const got = await pool(jobs, 6, ({ id }) => getJson(f, `${OSV}/vulns/${encodeURIComponent(id)}`, {}, left(ms)).then((v) => (v.body && typeof v.body === 'object' ? v.body : null), () => null));
      const found = [];
      const verdict = (dep, vids, vulns) => {
        const { high } = classify(vulns);
        // A MAL- id is malware from the batch answer alone, details or not.
        if (vids.some((id) => id.startsWith('MAL-'))) found.push({ dep });
        else if (high[0]) found.push({ dep, high: high[0], vulns });
        else return vulns.length >= vids.length;
        return true;
      };
      const retry = read.filter(([dep, vids], d) => !verdict(dep, vids, got.filter((v, j) => v && jobs[j].d === d)));
      // Packages whose details didn't all load get one more try through the guard's own per-package query (full advisories
      // in one answer), so the card and the guard read the same data; still unknown after that = unchecked.
      await pool(retry, 6, async ([dep, vids]) => {
        const q = await getJson(f, `${OSV}/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ package: { name: dep.name, ecosystem: 'npm' }, version: dep.version }) }, left(ms)).catch(() => null);
        const vulns = q?.body && typeof q.body === 'object' && (q.body.vulns === undefined || Array.isArray(q.body.vulns)) ? q.body.vulns || [] : null;
        if (!vulns || !verdict(dep, vids, vulns)) unchecked.push(dep.name);
      });
      // The command to run is checked against every advisory the package has (12 Dec: the first advisory's fixed
      // version, axios 1.16.0, had a High of its own). No answer in the budget: the line says so, with no version.
      found.sort((a, b) => pub.indexOf(a.dep) - pub.indexOf(b.dep));
      const toolAt = (at) => projectTool(at ? join(dir, at) : dir), flagAt = (at) => topFlag(at ? join(dir, at) : dir, toolAt(at));
      const fixes = await pool(found, 6, (x) => (x.high ? findFix(x.dep.name, x.dep.version, { fetch: f, ms: left(ms), seen: x.vulns }) : null));
      const held = heldIn(dir, ws);
      found.forEach(({ dep, high }, i) => {
        if (!high) return fix.push(`${`${dep.name} ${plainVersion(dep.version)}`.trim()}${whereOf(dep)} is flagged as malware; remove it`);
        const r = fixes[i], has = `${`${dep.name} ${plainVersion(dep.version)}`.trim()}${whereOf(dep)} has a ${high.sev === 'CRITICAL' ? 'Critical' : 'High'} CVE`;
        fix.push(r.kind === 'fix' ? `${has}; ${byHand(dep, r.version, dir, held) ?? `agent can run: ${addIn(`${dep.as ? `${dep.as}@npm:` : ''}${dep.name}@${r.version}`, dep.at?.[0], toolAt(dep.at?.[0]), flagAt(dep.at?.[0]))}`}${{ same: '', older: ' (an older version: nothing newer is safe)', major: ' (new major)' }[r.tier]}${r.deprecated ? `; ${leftBy(r)}` : ''}`
          : r.kind === 'none' ? `${has}; ${noneYet(r)}` : `${has}; safe version unchecked`);
      });
      checked = true;
    }
  } catch { checked = false; /* the card still renders from local manifests, saying advisories weren't checked */ }
  // Names the first unchecked package when the line fits one screen (78 columns), else counts them.
  const recordLines = await record.then((r) => (r ? cardLines(r, { newTag: r.newTag }) : []), () => []);
  const named = unchecked.length > 1 ? `${unchecked[0]} (+${unchecked.length - 1} more)` : unchecked[0];
  const which = named && named.length <= 36 ? named : `${unchecked.length} package${unchecked.length > 1 ? 's' : ''}`;
  const asked = pub.length + npmUnknown.length;
  const status = skip ?? (!checked ? `couldn't check advisories: OSV didn't answer`
    : unchecked.length ? `couldn't check advisories for ${which}`
    : `nothing: no High or Critical advisories in ${pub.length === list.length ? '' : `${pub.length} of `}${list.length} package${list.length === 1 ? '' : 's'}${folders.length ? `, ${folders.length} app folder${folders.length > 1 ? 's' : ''} included` : ''}`);
  const lines = [
    `${pad('Kleronic')}${appName}${stack.length ? ` · ${stack.join(', ')}` : ''}`,
    ...(fix.length ? fix.slice(0, 3).map((l, i) => `${pad(i ? '' : 'Fix now')}${l}`) : [`${pad('Fix now')}${status}`]),
    ...(fix.length > 3 ? [`${pad('')}${more(fix.slice(3).map((l) => l.split(' ')[0]))}`] : []),
    ...(missed ? [`${pad('Not read')}${missed} inside: start Claude Code in one to check it`] : []),
    ...(fix.length && unchecked.length ? [`${pad('Unchecked')}${which}: advisories didn't load`] : []),
    // Private names are named nowhere, not even here: a count only.
    ...(skipped && list.some((d) => d.version || d.private) ? [`${pad('Skipped')}${skipped}: not checked`] : []),
    ...recordLines,
    // What is true here: the guard looks up every package only where the project asks public npm.
    `${pad('Guard')}on · ${{ public: 'blocks fakes, malware, fixable High CVEs · clean adds silent', private: 'private registry here: checks only names known to be public' }[registry] ?? "registry unclear here: says so for names it can't check"}`,
    `${pad('Sent')}${registry === 'public' ? 'package' : 'publicly known'} names and versions${st0.countsOff || dntOn(opts.env) ? '' : ', usage counts'}. No code, no chats.`,
  ];
  const st = readState(opts.stateDir);
  // Shown only when it says something the last one for this project didn't (24 Dec). A check that failed or only partly ran always
  // shows and is never remembered: it can't say nothing changed, and the next full one is still compared with the last full one.
  // What the project itself leaves unreadable (no lockfile, bun.lockb) is the same every day, so that is remembered.
  const whole = !missed && !untold.length && !refused.size && !tooBig && (skip ? !npmUnknown.length : checked && !unchecked.length);
  const where = hash16(`kleronic-card:${real(dir)}`), says = hash16(JSON.stringify([fix, status, skipped, registry, list.map((d) => `${d.name}@${d.version ?? d.range}`).sort()]));
  const fresh = !whole || st.cards[where] !== says || recordLines.length > 0 && (await record)?.newTag === true;
  const first = lines.length;
  // The card never asks (founder-plugin.md 1): what sign-in unlocks is named once, in the first session, and only once
  // `kleronic login` exists; naming a command that doesn't work yet would be a false claim.
  if (fresh && !st.firstShown) {
    if (LOGIN_LIVE && !readSession(opts.stateDir)) lines.push(`${pad('Next')}${CARD_NEXT}`);
    lines.push(`${pad('Ask')}ask Kleronic anything about your stack: /kleronic`);
    bumpState(opts.stateDir, (x) => { x.firstShown = new Date().toISOString().slice(0, 10); });
  }
  // One startup program per session at most, each program once ever (F7); signed in, the server tags the window.
  await credits;
  // One a session: a resume, a clear or a compact is the same day's work going on, not a new session.
  // The first session's card already carries the welcome lines: a credit waits for the second, so the card fits a screen.
  const credit = !st.firstShown || ['resume', 'clear', 'compact'].includes(input?.source) ? null : creditMoment(stackPairs(Object.keys(deps), dir), { stateDir: opts.stateDir, now: opts.now, programs: opts.programs, width: 11 });
  if (credit) {
    lines.push(...credit.lines);
    await reportCreditShown(credit.match, { stateDir: opts.stateDir, fetch: f, url: opts.url, ms: left(1500) });
  }
  bumpState(opts.stateDir, (x) => {
    if (fresh) tally(x, 'card_shown');
    if (fresh && recordLines.length) tally(x, 'record_line');
    if (credit) tally(x, 'credit_line');
    // Deleted first, so the newest is last and the oldest is what the cap drops.
    if (whole) { delete x.cards[where]; x.cards[where] = says; }
  });
  // No card: the person sees nothing. A fix the last card gave and nobody made is still told to the agent, or silence would read as clear.
  if (!fresh) lines.splice(0, first, ...fix.slice(0, 3).map((l, i) => `${pad(i ? '' : 'Kleronic')}${i ? '' : 'still to fix: '}${l}`), ...(fix.length > 3 ? [`${pad('')}${more(fix.slice(3).map((l) => l.split(' ')[0]))}`] : []));
  lines.push(agentContext(Object.keys(deps), readState(opts.stateDir), dir, readAppLabels(opts.stateDir)));
  await flushed;
  return {
    ...(fresh ? { systemMessage: fix.length ? `Kleronic: ${fix.length} fix${fix.length > 1 ? 'es' : ''} for ${appName} (${fix[0].split(' has ')[0].split(' is flagged')[0]}...)${unchecked.length ? `, ${unchecked.length} unchecked` : ''}`
      : skip ? `Kleronic: ${appName}, ${skip}`
      : !checked ? `Kleronic: couldn't check advisories for ${appName} (offline)`
      : unchecked.length ? `Kleronic: couldn't check advisories for ${unchecked.length} of ${asked} packages in ${appName}`
      : missed ? `Kleronic: ${appName} is clear where it was read; ${missed} not checked`
      : `Kleronic: ${appName} checked, nothing to fix` } : {}),
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') },
    ms: Date.now() - t0,
  };
}

// ---------- decision-time hint (2.3): no network, no prompt stored ----------

const VERBS = /\b(add|adding|choose|choosing|pick|picking|which|switch|switching|replace|replacing|set up|setting up|setup|integrate|integrating|should (?:we|i) use|(?:use|using) \S+ or|move to|moving to|migrate|migrating|recommend)\b/i;
export const CATEGORIES = {
  auth: /\b(auth|authentication|login|log in|user accounts?|sign[- ]?in|clerk|auth0|magic links?)\b/i,
  vector: /\b(vector|embeddings?)\b/i,
  database: /\b(database|db|postgres|orm|backend as a service|baas|supabase|firebase|mongodb|neon|convex|sqlite)\b/i,
  payments: /\b(payments?|billing|subscriptions?|checkout|paywall|stripe|revenuecat|in-app purchases?)\b/i,
  email: /\b(email|e-mail|transactional mail)\b/i,
  analytics: /\b(analytics|tracking|telemetry|posthog|mixpanel)\b/i,
  ai_sdk: /\b(ai sdk|llm|openai|anthropic|model provider|(?:ai|llm|language|chat) models?|which model|gemini|claude|gpt-?[0-9.o]*|mistral|llama|openrouter)\b/i,
  queue: /\b(queue|background jobs?|cron)\b/i,
  hosting: /\b(hosting|deploy(?:ment)? target|host|deploy(?:ing)? (?:to|on)|vercel|netlify|fly\.io|railway|heroku|deploy (?:this|it) somewhere|cloudflare (?:workers|pages))\b/i,
  // Driving a browser, for tests or for a job: the one testing choice where the record tells two tools apart (Puppeteer, Playwright).
  testing: /\b(puppeteer|playwright|headless (?:browser|chrome)|browser automation|(?:end[- ]to[- ]end|e2e|browser) test(?:s|ing)?|e2e)\b/i,
  pricing: /\b(pricing|price points?|plans?)\b/i,
};

/** Words between a decision signal and the category word, at most (dogfood 20 Dec item 7: "sign in" in a pasted reply
 *  that also said "add" further on read as an auth choice). */
const NEAR = 4;
/** Plainer ways to make a choice (24 Dec: 26 of 34 choices typed the way founders type them got nothing). Looser than VERBS, so a
 *  clause that reports a problem never counts by them ("it doesn't let users log in"). */
const PLAIN = /\b(swap|swapping|mov(?:e|ing) (?:\S+ )?(?:off|from|away)|get(?:ting)? off|where (?:should|can|could) (?:we|i)|(?:host|deploy) \S+ somewhere|best way|(?:take|accept)(?= (?:\S+ )?payments)|let (?:people|ppl|users|customers|them))\b/i;
const PROBLEM = /\b(?:\w+n'?t|cannot|not|broken|errors?|crash\w*|fail\w*|bugs?|fix|why)\b/i;
/** Two products of one kind with "or" between them ("neon or supabase for prod"). */
const PRODUCT = '(?:supabase|firebase|mongodb|neon|convex|sqlite|postgres|clerk|auth0|stripe|revenuecat|posthog|mixpanel|openai|anthropic|gemini|claude|gpt-?[0-9.o]*|mistral|llama|vercel|netlify|railway|heroku|puppeteer|playwright)';
const EITHER = new RegExp(`\\b${PRODUCT} or ${PRODUCT}(?!\\w| (?:problem|issue|env|names?|keys?|thing|bug)\\b)`, 'i');
const wordAt = (text, i) => (text.slice(0, i).match(/\S+/g) ?? []).length;
const at = (re, text) => [...text.matchAll(new RegExp(re.source, 'gi'))].map((m) => wordAt(text, m.index));
/** The category word only names a part of the app or a file ("login button", "auth middleware", "claude.md"): the part is
 *  what's being worked on, and no tool is being chosen. */
const PART = /^(?:[- ]+(?:[a-z]+[- ]+)?(?:buttons?|links?|icons?|pages?|screens?|forms?|fields?|modals?|navbar|headers?|footers?|spinner|labels?|copy|text|middleware|files?|folders?|routes?|handlers?|tests?|tables?|columns?|migrations?|quer(?:y|ies)|index(?:es)?|bugs?|errors?|keys?|secrets?|tokens?|urls?|webhooks?|docs)\b)/i;
const FILE_NAME = /[\w-]+\.(?:md|json|ts|tsx|js|jsx|mjs|css|ya?ml|toml|env)\b/gi;
const named = (re, text) => [...text.matchAll(new RegExp(re.source, 'gi'))].filter((m) => !PART.test(text.slice(m.index + m[0].length))).map((m) => wordAt(text, m.index));
/** A category only when a decision signal (add, choose, pick, switch, replace, migrate, "should we use", "X or Y") sits
 *  within NEAR words of its word in the same clause. Pasted text never triggers: more than 4 lines, over 400 characters,
 *  or a fenced or quoted block is someone else's words, not a choice being made. */
/** Text the user didn't type (dogfood 20 Dec item 9): task notifications, agent hand-backs, tool output, system
 *  reminders and slash-command output all arrive tagged, and agent reports read as reports. */
const NOT_TYPED = /<\/?[a-z][a-z0-9_-]*(?:\s[^>]*)?>|\[(?:agent|subagent|task)[^\]]*\]|^\s*(?:task|agent|subagent)\b[^\n]{0,40}(?:notification|report|result|complete|finished|hand-?back)|tool[_ ]?(?:use|result)/im;
export function matchCategory(prompt) {
  const p = String(prompt);
  // Precision over recall (item 10): only the user's own short message. Longer text, several lines, fenced or quoted
  // blocks and anything carrying an agent's or the system's markers never hint; the skill still covers real decisions.
  if (p.length > 200 || p.split('\n').filter((l) => l.trim()).length > 2 || /```|^\s*>/m.test(p) || NOT_TYPED.test(p)) return null;
  const clauses = p.replace(FILE_NAME, 'file').split(/[.!?;,:\n]+/);
  for (const [cat, re] of Object.entries(CATEGORIES)) {
    for (const c of clauses) {
      const plain = !PROBLEM.test(c);
      const v = [...at(VERBS, c), ...(plain ? [...at(PLAIN, c), ...at(EITHER, c)] : [])], k = named(re, c);
      if (v.some((a) => k.some((b) => Math.abs(a - b) <= NEAR))) return cat;
    }
  }
  return null;
}

export function stateFile(sessionId, dir = tmpdir()) {
  return join(dir, `kleronic-hint-${createHash('sha256').update(String(sessionId || 'none')).digest('hex').slice(0, 16)}.json`);
}

/** The hint's categories that have a published figure to hand back. The others matched here (email, analytics, vector,
 *  queue, pricing) had none in the week of 7 Dec 2026, so a hint only sent the agent to an empty answer. */
export const HINTED = new Set(['auth', 'database', 'payments', 'ai_sdk', 'hosting']);
/** KLERONIC_HINT=off silences the hint for one run: our tests run both ways to settle whether it earns its
 *  place beside the skill. */
export function promptHint(input, { stateDir = tmpdir(), home, env = process.env } = {}) {
  if (env.KLERONIC_HINT === 'off') return null;
  const cat = matchCategory(String(input?.prompt || ''));
  if (!cat || !HINTED.has(cat)) return null;
  const st = readState(home);
  if (st.quiet || st.muted.includes('advise')) return null;
  const file = stateFile(input?.session_id, stateDir);
  let seen = [];
  try { seen = JSON.parse(readFileSync(file, 'utf8')); } catch { seen = []; }
  if (!Array.isArray(seen)) seen = Array.isArray(seen?.seen) ? seen.seen : [];
  if (seen.includes(cat)) return null;
  // `open`: a hint waits for a kleronic_advise call in this session (hint_followed, recordAsk), so precision is counted.
  try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify({ seen: [...seen, cat], open: true })); } catch { /* fail open */ }
  bumpState(home, (st) => tally(st, 'hint_shown'));
  const label = cat === 'ai_sdk' ? 'AI model or SDK' : cat;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `This looks like ${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label} choice. Before deciding, say "Asking Kleronic..." and call kleronic_advise with category ${cat === 'ai_sdk' ? 'ai-sdk' : cat} and the stack from the Kleronic context line.` } };
}

/** The taxonomy category Kleronic answers for, per category matched here. Pricing has no record to read. */
const ASKS = { ai_sdk: 'ai-sdk', vector: 'vector-db', queue: 'jobs', pricing: null };
const BRIEF_MS = 1500;
const BROWSER = ['testing:google', 'testing:microsoft'];
/** The tools of one category a request names, as taxonomy pairs: "neon or supabase" is database:neon and database:supabase.
 *  Whole words from the public list only, so nothing else of the request can come out of it. */
export function namedIn(prompt, category) {
  const said = ` ${String(prompt).toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `, all = choices();
  // by the maker's name, or by the package's own ("puppeteer" is testing:google)
  const byPackage = said.trim().split(' ').filter((w) => Object.hasOwn(all, w)).map((w) => all[w]);
  return [...new Set(Object.values(all))].filter((x) => x.startsWith(`${category}:`) && !x.endsWith(':generic') && (byPackage.includes(x) || said.includes(` ${x.slice(category.length + 1).replace(/-/g, ' ')} `))).slice(0, 4);
}
/** The automatic brief (23 Dec), so there is no set of tools to remember.
 *  When a request makes a stack choice, the record's answer arrives beside it before the agent starts. The request is read
 *  on this machine and stays here: only the category, the stack's taxonomy pairs and the framework (one of four values) go, the same the agent
 *  would send with kleronic_advise. It adds and never rewrites: in our test a rewritten request met
 *  72% of the project's own rules against 91% untouched. Nothing published: the agent is told so, once. No answer in time: the hint. */
export async function promptBrief(input, opts = {}) {
  const env = opts.env ?? process.env;
  if (env.KLERONIC_HINT === 'off') return null;
  const cat = matchCategory(String(input?.prompt || ''));
  const category = cat && (ASKS[cat] === undefined ? cat : ASKS[cat]);
  if (!category) return null;
  const st = readState(opts.stateDir);
  if (st.quiet || st.muted.includes('advise')) return null;
  const hintDir = opts.hintDir ?? tmpdir(), file = stateFile(input?.session_id, hintDir);
  const seen = (() => { try { const s = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(s?.seen) ? s.seen : []; } catch { return []; } })();
  if (input?.session_id && seen.includes(cat)) return null; // no session id: nothing to remember it by, so it is never silenced
  const dir = input?.cwd || process.cwd();
  let stack = [], deps = {}, framework;
  try { deps = manifestDeps(dir); stack = stackPairs(Object.keys(deps), dir).slice(0, 20); } catch { stack = []; }
  // Not for browser automation: only the two tools that drive a browser are an answer there, and a framework's picks are mostly test runners.
  try { if (category !== 'testing') framework = frameworkOf(Object.keys(deps), dir); } catch { framework = undefined; }
  // The payments record is web checkout almost entirely (Stripe 72%). Beside "add a paywall" in a phone app it points the agent at
  // the wrong tool, so there it says nothing until the record is split by kind of app.
  if (category === 'payments' && (Object.hasOwn(deps, 'expo') || Object.hasOwn(deps, 'react-native'))) return null;
  const had = stack.some((x) => x.startsWith(`${category}:`));
  // Tools the request names, as the fixed list spells them, go first so their own figures come back.
  stack = [...new Set([...namedIn(input.prompt, category), ...(category === 'testing' ? BROWSER : []), ...stack])].slice(0, 20);
  const url = opts.url || MCP_URL;
  const a = await getJson(opts.fetch || fetch, url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeader(opts.stateDir, url) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kleronic_advise', arguments: { category, stack, ...(framework ? { framework } : {}) } } }) }, opts.ms ?? BRIEF_MS)
    .then((r) => (Array.isArray(r.body?.result?.structuredContent?.lines) ? r.body.result.structuredContent : null), () => null);
  if (!a) return promptHint(input, { stateDir: hintDir, home: opts.stateDir, env });
  // A figure comes as state 'check' with its finished sentence (render.ts forModel, since 0.2.17), or 'published' with raw
  // numbers from an older server. Reading only 'published' told the agent "not enough data yet" beside a full record (24 Dec).
  // For testing only the two that drive a browser are an answer: a unit-test runner's share says nothing about that choice.
  const lines = a.lines.filter((l) => category !== 'testing' || isGap(l) || /^(?:Puppeteer|Playwright)\b/.test(String(l.label))).filter((l) => (l.fig && (l.state === 'published' || (l.state === 'check' && typeof l.text === 'string'))) || isGap(l) || isPicked(l));
  // `open: false`: the answer is already here, so a later kleronic_advise is the agent's own question, not a hint followed.
  try { mkdirSync(hintDir, { recursive: true }); writeFileSync(file, JSON.stringify({ seen: [...seen, cat], open: false })); } catch { /* fail open */ }
  const label = category === 'ai-sdk' ? 'AI model or SDK' : category === 'testing' ? 'browser automation' : category.replace(/-/g, ' ');
  // Nothing on record: said once to the agent alone, so it neither goes looking nor quotes Kleronic for it.
  if (!lines.length) return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `kleronic_advise was already asked about ${label} for this request: not enough data yet. Don't call it again for this. Say so in a few words ("Kleronic has not enough data yet on this one"), then choose on docs and fit.` } };
  bumpState(opts.stateDir, (x) => tally(x, 'brief_shown', 1, env));
  return { systemMessage: `Kleronic: read the record on ${label} for this request`, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: [
    `kleronic_advise was already asked for this request. Kleronic's record on ${label}${had ? ' (this app already has one)' : ''}:`,
    ...lines.map((l) => `- ${l.text ?? r2text({ lines: [l], notes: [] })}`), ...(a.notes ?? []),
    `Weigh it with what the builder asked for and what the project already uses. In your reply give the one line above that bears most on this choice, as "Kleronic's record: ..." with its figure, range, n and date exactly as written, then your own view. Calling kleronic_advise again for ${label} returns these same lines.`,
  ].join('\n') } };
}

// ---------- local state (founder-plugin.md section 4): counts and ask dates only, never names or text ----------

export const stateDirOf = (dir) => dir || process.env.KLERONIC_HOME || join(homedir(), '.kleronic');
const SOURCES = ['github', 'revenuecat', 'posthog', 'polar', 'paddle', 'stripe', 'supabase', 'vercel', 'cloudflare'];
/** Proactive moments the builder can mute (`kleronic moments mute <type>`), each with what it silences on this machine.
 *  The guard's blocks are never mutable, and quiet mode never silences them either. */
export const MOMENTS = ['guard_line', 'advise', 'earned_ask', 'credits', 'record', 'finish'];
export const MOMENT_WHAT = { guard_line: 'field line after a stack-choice install', advise: 'the record beside a request that makes a stack choice', earned_ask: 'connect asks at the end of answers', credits: 'startup credit lines for your stack', record: 'agent and release lines from local git', finish: 'the check of the whole app before your agent says it is done' };
/** What the plugin did on this machine, as counts of these events only (A2). They leave as totals, never with a name,
 *  path, version or time finer than the day the server receives them, through kleronic-mcp's POST /count into
 *  ops.service_daily (migration 0042). Ratings are counted there already (kleronic_rate). */
export const PLUGIN_EVENTS = ['card_shown', 'record_line', 'credit_line', 'field_line', 'guard_allow', 'guard_block', 'guard_ask', 'guard_fix_taken', 'hint_shown', 'hint_followed', 'brief_shown'];
const COUNT_CAP = 1000;
/** DO_NOT_TRACK set to 1, true or yes stops counting as well as sending: counts kept under it would
 *  otherwise leave from the first session that runs without it. */
export const dntOn = (env = process.env) => /^(?:1|true|yes)$/i.test(String(env.DO_NOT_TRACK ?? '').trim());
export function tally(st, event, n = 1, env = process.env) {
  if (!PLUGIN_EVENTS.includes(event) || st.countsOff || dntOn(env)) return;
  st.counts[event] = Math.min(COUNT_CAP, (st.counts[event] || 0) + n);
}
/** A block's fix, kept as a hash for 30 minutes so the next allowed add of exactly that can count as a fix taken. */
const FIX_MS = 30 * 60e3;
export const fixKey = (name, version) => createHash('sha256').update(`kleronic-fix:${name}@${version || '*'}`).digest('hex').slice(0, 16);
const CARDS_MAX = 100;
const HASH16 = /^[0-9a-f]{16}$/;
const hash16 = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
export function readState(dir) {
  try {
    const s = JSON.parse(readFileSync(join(stateDirOf(dir), 'state.json'), 'utf8'));
    // Read back only the fixed shape, whatever the file holds.
    const out = { blocks: Number.isInteger(s.blocks) ? s.blocks : 0, lines: Number.isInteger(s.lines) ? s.lines : 0, declined: {}, asked: {},
      quiet: s.quiet === true, muted: Array.isArray(s.muted) ? MOMENTS.filter((m) => s.muted.includes(m)) : [], ...(typeof s.firstShown === 'string' ? { firstShown: s.firstShown.slice(0, 10) } : {}),
      // Credits (F7): the two eligibility answers as enums, the day the one question was asked, and each program's
      // first show. Nothing else about credits is kept, and none of it leaves the machine except the two enums.
      credits: cleanAnswers(s.credits), creditsShown: {}, ...(/^\d{4}-\d{2}-\d{2}$/.test(String(s.creditAsked ?? '')) ? { creditAsked: s.creditAsked } : {}) };
    for (const [k, v] of Object.entries(s.creditsShown && typeof s.creditsShown === 'object' ? s.creditsShown : {}).slice(0, 200)) {
      if (/^[a-z0-9][a-z0-9-]{1,40}$/.test(k) && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) out.creditsShown[k] = v;
    }
    if (s.countsOff === true) out.countsOff = true;
    out.counts = {};
    for (const e of PLUGIN_EVENTS) if (Number.isInteger(s.counts?.[e]) && s.counts[e] > 0) out.counts[e] = Math.min(COUNT_CAP, s.counts[e]);
    out.fixPending = {};
    const now = Date.now();
    for (const [k, at] of Object.entries(s.fixPending && typeof s.fixPending === 'object' ? s.fixPending : {}).slice(-20)) {
      if (/^[0-9a-f]{16}$/.test(k) && Number.isFinite(at) && now - at < FIX_MS && at <= now + 60e3) out.fixPending[k] = at;
    }
    // The last card shown for each project, as two hashes: the project's folder, and what its card said (cardIsNew).
    out.cards = {};
    for (const [k, v] of Object.entries(s.cards && typeof s.cards === 'object' ? s.cards : {}).slice(-CARDS_MAX)) if (HASH16.test(k) && HASH16.test(String(v))) out.cards[k] = v;
    for (const k of SOURCES) {
      if (Number.isInteger(s.declined?.[k])) out.declined[k] = s.declined[k];
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.asked?.[k] ?? ''))) out.asked[k] = s.asked[k];
    }
    return out;
  } catch { return { blocks: 0, lines: 0, declined: {}, asked: {}, quiet: false, muted: [], credits: {}, creditsShown: {}, counts: {}, fixPending: {}, cards: {} }; }
}
export function bumpState(dir, f) {
  try {
    const st = readState(dir); f(st);
    // The first thing ever kept here may be a guard's answer, before any session start: the first day is noted while that can still be told.
    if (!st.countsOff && !dntOn() && !existsSync(join(stateDirOf(dir), 'state.json'))) { try { firstDay(dir); } catch { /* the age is then unknown */ } }
    mkdirSync(stateDirOf(dir), { recursive: true }); writeFileSync(join(stateDirOf(dir), 'state.json'), JSON.stringify(st));
  } catch { /* fail open */ }
}

// ---------- how long the plugin has been here: one of six bands, at most once a day ----------

/** The only thing about age that is ever sent, at a day's first session start. `age_unknown`: here before this was counted with
 *  no first day to go by, or a clock that says the first day hasn't come yet. */
export const AGE_EVENTS = ['age_day_0', 'age_days_1_7', 'age_days_8_14', 'age_days_15_28', 'age_later', 'age_unknown'];
/** On the machine only: `first-day` holds one UTC date (or the word unknown), and an empty file named for the last day counted. */
export const FIRST_DAY = 'first-day';
export const COUNTED_DAY = /^counted-\d{4}-\d{2}-\d{2}$/;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && Number.isFinite(Date.parse(s));
const daysFrom = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
/** A home folder that is thrown away with the job or the cloud session: each would look like a new install, so none is counted. */
const THROWAWAY = ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'TF_BUILD', 'JENKINS_URL', 'TEAMCITY_VERSION', 'CODEBUILD_BUILD_ID', 'CLAUDE_CODE_REMOTE'];
export const throwaway = (env = process.env) => THROWAWAY.some((k) => env[k] && !/^(?:0|false|no)$/i.test(env[k]));
/** When these plugin files were put on this machine. */
const bornAt = () => { const s = statSync(new URL(import.meta.url)); return s.birthtimeMs || s.ctimeMs; };
/** The day this install was first used, or 'unknown'. Written down once. An install from before this was kept goes by the day its
 *  first card was shown (state.json), else it is unknown. No state at all is a new install only when the plugin's own files
 *  are new too: a state folder that keeps being deleted isn't a new install every day. */
function firstDay(dir, { now = Date.now(), born, keep = true } = {}) {
  const home = stateDirOf(dir), file = join(home, FIRST_DAY), today = utcDay(now);
  if (existsSync(file)) { const s = readFileSync(file, 'utf8').trim(); return isDay(s) ? s : 'unknown'; }
  let day;
  if (existsSync(join(home, 'state.json'))) { const s = readState(dir).firstShown; day = isDay(s) && s <= today ? s : 'unknown'; }
  else day = daysFrom(utcDay(born ?? bornAt()), today) > 1 ? 'unknown' : today;
  if (keep) {
    const part = `${file}.${process.pid}`;
    mkdirSync(home, { recursive: true });
    // Whole or not at all: another session starting now never reads half a date.
    try { writeFileSync(part, day, { mode: 0o600 }); renameSync(part, file); } catch (e) { rmSync(part, { force: true }); if (!existsSync(file)) throw e; }
  }
  return day;
}
export function ageBand(first, today) {
  const n = isDay(first) ? daysFrom(first, today) : -1;
  return n < 0 ? 'age_unknown' : n === 0 ? 'age_day_0' : n <= 7 ? 'age_days_1_7' : n <= 14 ? 'age_days_8_14' : n <= 28 ? 'age_days_15_28' : 'age_later';
}
/** What the next session start would send, for `kleronic counts`: the band, or why there is none. Writes nothing. */
export function ageNow(dir, { now = Date.now(), born, env = process.env } = {}) {
  try {
    if (throwaway(env)) return { none: 'not counted in CI or a cloud session' };
    if (existsSync(join(stateDirOf(dir), `counted-${utcDay(now)}`))) return { none: 'counted already today' };
    return { band: ageBand(firstDay(dir, { now, born, keep: false }), utcDay(now)) };
  } catch { return { none: "not counted: this machine's Kleronic folder can't be read" }; }
}
/** Takes today's one count, or null. The file named for the day is made only if it isn't there, so of two sessions starting at once
 *  one gets it, and where nothing can be written nothing is counted. A later day already counted means the clock went back:
 *  today is passed over (put forward again, that later day may count once more). `back` gives the day back when the count can't have arrived. */
function takeAge(dir, { now = Date.now(), born } = {}) {
  try {
    const home = stateDirOf(dir), today = utcDay(now), mine = `counted-${today}`, band = ageBand(firstDay(dir, { now, born }), today);
    const had = readdirSync(home).filter((f) => COUNTED_DAY.test(f) && f !== mine);
    writeFileSync(join(home, mine), '', { flag: 'wx', mode: 0o600 });
    for (const f of had) { try { rmSync(join(home, f), { force: true }); } catch { /* next time */ } }
    return had.some((f) => f > mine) ? null : { band, back: () => { try { rmSync(join(home, mine), { force: true }); } catch { /* counted as sent */ } } };
  } catch { return null; }
}
/** The request surely wasn't counted: it never left, or Kleronic turned it away unread. Anything else (a timeout, say) may have been. */
const notCounted = (e) => /^http (?:429|503)$/.test(e?.message) || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(e?.cause?.code ?? e?.code);

let CHOICES;
/** npm name -> taxonomy vendor for stack choices (choices.json, built from the taxonomy). */
export function choices() {
  CHOICES ??= JSON.parse(readFileSync(new URL('./choices.json', import.meta.url), 'utf8'));
  return CHOICES;
}

let HOSTING;
/** Hosting pairs from deploy config files in dir (hosting.json, built from the taxonomy's configFiles): presence only,
 *  never contents. The taxonomy maps hosting from these files, not packages, so this is how a wrangler project is Cloudflare. */
export function hostingPairs(dir) {
  HOSTING ??= JSON.parse(readFileSync(new URL('./hosting.json', import.meta.url), 'utf8'));
  return [...new Set(Object.entries(HOSTING).filter(([f]) => { try { return statSync(join(dir, f)).isFile(); } catch { return false; } }).map(([, p]) => p))];
}
/** The app's stack pairs: its dependencies' taxonomy pairs in manifest order, then its hosting. */
export function stackPairs(depNames, dir) {
  const c = choices();
  return [...new Set([...depNames.filter((n) => Object.hasOwn(c, n)).map((n) => c[n]), ...(dir ? hostingPairs(dir) : [])])];
}

/** The project's framework, as one of four fixed values, or undefined: anything else is said nowhere. Worked out here from public
 *  package names in package.json, then requirements.txt and pyproject.toml, in the order the record's own families are
 *  (a test holds it and the history read together). The names stay on this machine. */
const PY_WEB = new Set(['django', 'flask', 'fastapi', 'starlette', 'litestar', 'quart', 'sanic']);
export function frameworkOf(depNames, dir) {
  const has = (n) => depNames.includes(n);
  if (has('expo')) return 'expo';
  if (has('next')) return 'nextjs';
  if (has('vite') && ['react', 'react-dom', '@vitejs/plugin-react', '@vitejs/plugin-react-swc'].some(has)) return 'vite_react';
  if (!dir) return undefined;
  const read = (f) => readPlain(join(dir, f), CONFIG_MAX) ?? '';
  const reqs = [...read('requirements.txt').split(/\r?\n/).map((l) => l.replace(/(?:^|\s)#.*$/, '').replace(/\s--?[a-z][\s\S]*$/i, '').trimEnd()), ...(tomlReqs(read('pyproject.toml')) ?? [])];
  return reqs.some((r) => PY_WEB.has(parseReq(r)?.name)) ? 'python_web' : undefined;
}

/** One line the agent reads (and passes to Kleronic's tools): stack vendor slugs, ask state, ledger counts. */
export function agentContext(depNames, st, dir, labels = {}) {
  const stack = stackPairs(depNames, dir).sort(), framework = frameworkOf(depNames, dir);
  // Muting earned asks drops ask_state from the line: the server asks only when the caller sends it.
  const ask = st.muted?.includes('earned_ask') ? '' : ` ask_state=${JSON.stringify({ declined: st.declined, asked: st.asked })}`;
  // The founder's own names for their Kleronic apps, by short key: local only, for naming an app in an answer, never sent.
  const names = Object.entries(labels).map(([id, l]) => [id.slice(0, 8), l]);
  return `Kleronic context (pass to kleronic_* tools): stack=${JSON.stringify(stack)}${framework ? ` framework=${JSON.stringify(framework)}` : ''}${ask} ledger=${JSON.stringify({ blocks: st.blocks })}${names.length ? ` app_names=${JSON.stringify(Object.fromEntries(names))} (local; never pass them to a tool)` : ''}`;
}

/** The founder's names for their Kleronic apps (apps.json, {app id: name}), kept only on this machine: the store holds
 *  the app's id alone (migration 0044). */
const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const APP_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
export function readAppLabels(dir) {
  try {
    const o = JSON.parse(readFileSync(join(stateDirOf(dir), 'apps.json'), 'utf8'));
    return Object.fromEntries(Object.entries(o).filter(([id, l]) => APP_ID.test(id) && typeof l === 'string' && APP_LABEL.test(l)));
  } catch { return {}; }
}
export function writeAppLabel(dir, id, label) {
  if (!APP_ID.test(id) || !APP_LABEL.test(label)) return false;
  const all = { ...readAppLabels(dir), [id]: label };
  mkdirSync(stateDirOf(dir), { recursive: true });
  writeFileSync(join(stateDirOf(dir), 'apps.json'), JSON.stringify(all), { mode: 0o600 });
  return true;
}
/** An answer's `app <short key>` mentions with the founder's own name for each app beside them. */
export function withAppLabels(text, labels) {
  let t = text;
  for (const [id, l] of Object.entries(labels)) t = t.split(`app ${id.slice(0, 8)}`).join(`app ${id.slice(0, 8)} (${l})`);
  return t;
}

/** The hosted endpoint: endpoint.json (scripts/plugin/marketplace-tree.mjs --mcp-url rewrites it in a release), with
 *  KLERONIC_MCP winning. */
export function endpointUrl(env = process.env) {
  if (env.KLERONIC_MCP) return env.KLERONIC_MCP;
  try { const u = JSON.parse(readFileSync(new URL('../endpoint.json', import.meta.url), 'utf8')).mcp; if (/^https:\/\/[a-z0-9.-]+\/mcp$/.test(u)) return u; } catch { /* fall through */ }
  return 'https://mcp.kleronic.com/mcp';
}
export const MCP_URL = endpointUrl();
/** `kleronic login` is live (slice 2): the first session names it once, when not signed in. */
export const LOGIN_LIVE = true;

// ---------- the Kleronic session (kleronic login): ~/.kleronic/session.json, mode 0600, 30 days ----------

export const SESSION_RE = /^kls_[A-Za-z0-9_-]{43}$/;
const sessionPath = (dir) => join(stateDirOf(dir), 'session.json');
/** The saved session, or null when absent, malformed or expired. Holds the Kleronic token and its expiry only. */
export function readSession(dir, now = Date.now()) {
  try {
    const s = JSON.parse(readFileSync(sessionPath(dir), 'utf8'));
    return SESSION_RE.test(String(s.token)) && Date.parse(s.expires) > now ? { token: s.token, expires: String(s.expires).slice(0, 10) } : null;
  } catch { return null; }
}
export function writeSession(dir, token, days = 30, now = Date.now()) {
  if (!SESSION_RE.test(token)) throw new Error('not a Kleronic session');
  mkdirSync(stateDirOf(dir), { recursive: true, mode: 0o700 });
  const p = sessionPath(dir);
  writeFileSync(p, JSON.stringify({ token, expires: new Date(now + days * 864e5).toISOString().slice(0, 10) }), { mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* Windows: the profile folder's own ACL applies */ }
}
export function clearSession(dir) { try { rmSync(sessionPath(dir), { force: true }); } catch { /* nothing to remove */ } }
/** Where the Kleronic session may go: Kleronic's own endpoints over https, or a server on this machine (the live evals).
 *  KLERONIC_MCP can point the plugin anywhere, and a cloned project's agent settings can set it, so the session and
 *  sign-in never follow it elsewhere. */
export const SESSION_HOSTS = ['mcp.kleronic.com', 'kleronic-mcp.kleronic.workers.dev'];
export function sessionAllowed(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return SESSION_HOSTS.includes(u.hostname) && !u.port && !u.username && !u.password;
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && !u.username && !u.password;
  } catch { return false; }
}
/** The bearer header when signed in and `url` is a Kleronic endpoint, else nothing. */
export const authHeader = (dir, url) => {
  if (!sessionAllowed(url)) return {};
  const s = readSession(dir);
  return s ? { authorization: `Bearer ${s.token}` } : {};
};

// ---------- startup credits (F7): the bundled list, matched on this machine ----------

let PROGRAMS;
/** The newest last_checked_on in a list ('' for none), so two copies of the list can be compared. */
const newestCheck = (ps) => ps.reduce((m, p) => (/^\d{4}-\d{2}-\d{2}$/.test(String(p?.last_checked_on)) && p.last_checked_on > m ? p.last_checked_on : m), '');
/** A list's programs that pass the checks the bundle does (credits.mjs programProblems), active only. The bundle leaves
 *  page_sha256 out (the check's own field), so that one problem doesn't apply to a bundled copy. */
const cleanList = (ps) => (Array.isArray(ps) ? ps.filter((p) => p && typeof p === 'object' && p.status === 'active'
  && !programProblems(p).filter((x) => x !== 'active without page_sha256').length) : []);
const CREDITS_CACHE = 'credits.json';
/** The programs to match: the copy the live list last sent this machine (~/.kleronic/credits.json, refreshCredits) when it
 *  is newer than the bundle the plugin shipped with, else the bundle (credits.json, built from data/credits/programs.json).
 *  The monthly re-read reaches installed plugins this way, without a plugin release. None when neither can be read. */
export function creditPrograms(stateDir) {
  const bundled = (PROGRAMS ??= (() => { try { return cleanList(JSON.parse(readFileSync(new URL('./credits.json', import.meta.url), 'utf8')).programs); } catch { return []; } })());
  let cached = [];
  try { cached = cleanList(JSON.parse(readFileSync(join(stateDirOf(stateDir), CREDITS_CACHE), 'utf8')).programs); } catch { /* none yet */ }
  return cached.length && newestCheck(cached) > newestCheck(bundled) ? cached : bundled;
}

/** Fetches the live list (GET <Kleronic endpoint origin>/credits.json: no body, no header, no session) at most once a day
 *  and keeps it for creditPrograms. Only from Kleronic's own hosts or this machine (sessionAllowed), so KLERONIC_MCP set
 *  by a cloned project can't feed it. Fails quietly: the bundle stands in. */
export async function refreshCredits(opts = {}) {
  const now = opts.now ?? Date.now();
  const path = join(stateDirOf(opts.stateDir), CREDITS_CACHE);
  try { if (now - statSync(path).mtimeMs < 864e5) return false; } catch { /* no cache yet */ }
  const mcp = opts.url ?? endpointUrl();
  if (!sessionAllowed(mcp)) return false;
  try {
    const r = await getJson(opts.fetch || fetch, new URL('/credits.json', mcp).href, { headers: { accept: 'application/json' } }, opts.ms ?? 2500);
    const programs = cleanList(r.body?.programs);
    if (r.status !== 200 || !programs.length) return false;
    mkdirSync(stateDirOf(opts.stateDir), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify({ source: 'kleronic', programs }), { mode: 0o600 });
    return true;
  } catch { return false; }
}

/** The credit lines for the first program the stack pairs match that this machine hasn't shown before, or null.
 *  Each program shows once, ever; the eligibility question goes with the first match only, and only while neither
 *  answer is stored. A program the stored answers rule out prints nothing. Marks the show (and the ask) in state. */
export function creditMoment(pairs, opts = {}) {
  const st = opts.state ?? readState(opts.stateDir);
  if (st.quiet || st.muted.includes('credits')) return null;
  const now = opts.now ?? Date.now();
  const m = matchPrograms(opts.programs ?? creditPrograms(opts.stateDir), pairs, st.credits, now).find((x) => !st.creditsShown[x.program.id]);
  if (!m) return null;
  const ask = !st.credits.stage && !st.credits.age && !st.creditAsked;
  const lines = creditLines(m, { answers: st.credits, added: opts.added === true, ask, width: opts.width ?? 14 });
  const today = new Date(now).toISOString().slice(0, 10);
  bumpState(opts.stateDir, (x) => { x.creditsShown[m.program.id] = today; if (ask) x.creditAsked = today; });
  return { match: m, lines, ask };
}

/** The founder's two answers (stage, company age), stored here as enums only; anything off the lists is dropped. */
export function setCreditAnswers(dir, answers) {
  const a = cleanAnswers(answers);
  if (!a.stage && !a.age) return false;
  bumpState(dir, (x) => { x.credits = { ...x.credits, ...a }; });
  return true;
}

/** The user agent the plugin's counts carry: Claude Code sets CLAUDECODE=1 for its hooks, so those count as claude_code
 *  (kleronic-mcp clientOfName); other hosts count as other. Nothing about the machine. */
export const pluginAgent = (env = process.env) => (env.CLAUDECODE === '1' ? 'kleronic-plugin (claude-code)' : 'kleronic-plugin');
/** Sends this machine's pending counts (PLUGIN_EVENTS totals, nothing else: no name, path, version, session or
 *  identifier, not even the Kleronic session) to kleronic-mcp's POST /count, and takes what was sent off the local
 *  totals once it's accepted. Only to Kleronic's own endpoints (sessionAllowed). Off with `kleronic counts off` or
 *  DO_NOT_TRACK=1; Kleronic's own checks (KLERONIC_INTERNAL=1) are marked so the service counts them apart as internal.
 *  Silent on any failure: the counts wait for the next session.
 *  `age` (a session start): the day's one AGE_EVENTS band goes in the same request. It is never kept with the waiting totals, so two
 *  days' bands can't leave together and be joined. A request of its own would hide nothing: it would come from the same address
 *  in the same second, and the service keeps no requests, only each day's sums. */
export async function flushCounts({ stateDir, fetch: f = fetch, url = MCP_URL, ms = 1500, env = process.env, age } = {}) {
  const st = readState(stateDir);
  const counts = st.counts;
  if (st.countsOff || dntOn(env) || !sessionAllowed(url)) return false;
  const aged = age && !throwaway(env) ? takeAge(stateDir, age) : null;
  if (!aged && !Object.keys(counts).length) return false;
  try {
    const r = await getJson(f, new URL('/count', url).href, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
      'user-agent': pluginAgent(env), ...(env.KLERONIC_INTERNAL === '1' ? { 'x-kleronic-internal': '1' } : {}) }, body: JSON.stringify({ counts: { ...counts, ...(aged ? { [aged.band]: 1 } : {}) } }) }, ms);
    if (r.status !== 200 || r.body?.ok !== true) return false;
  } catch (e) { if (notCounted(e)) aged?.back(); return false; }
  if (Object.keys(counts).length) bumpState(stateDir, (x) => { for (const [e, n] of Object.entries(counts)) { const left = (x.counts[e] || 0) - n; if (left > 0) x.counts[e] = left; else delete x.counts[e]; } });
  return true;
}

/** Signed in only: tells the server a credit line was shown, so it writes the induced window for the founder's apps
 *  in that category. Sends the matched stack pair and the two enums, nothing
 *  else; signed out it sends nothing. */
export async function reportCreditShown(m, opts = {}) {
  const url = opts.url || MCP_URL;
  const auth = authHeader(opts.stateDir, url);
  if (!auth.authorization) return false;
  const st = readState(opts.stateDir);
  try {
    const r = await getJson(opts.fetch || fetch, url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...auth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kleronic_savings', arguments: { stack: [m.pair], ...st.credits } } }) }, opts.ms || 1500);
    return r.status === 200;
  } catch { return false; }
}

// ---------- upgrade detection: the version a command upgrades from ----------

const PENDING_MS = 10 * 60e3;
const pendingPath = (dir) => join(stateDirOf(dir), 'pending.json');
const cmdKey = (command) => createHash('sha256').update(String(command)).digest('hex');
const VER = /^[~^=v]?[0-9][0-9A-Za-z.+-]{0,40}$/;
/** What the app's manifest held, before the command ran, for the stack-choice packages it names: the lockfile's exact
 *  version first (any lockfile lockfiles.mjs reads), else package.json's range. Public stack-choice names only (the
 *  caller passes publicOnly specs); a name the lockfile resolved from a private registry is left out. */
export function priorVersions(specs, dir) {
  const c = choices();
  let deps = {};
  deps = manifestDeps(dir);
  const wanted = Object.fromEntries(specs.filter(({ name }) => c[name] && deps[name]).map(({ name }) => [name, deps[name]]));
  const lock = Object.keys(wanted).length ? lockVersions(dir, wanted) : { versions: {}, private: [] };
  const out = {};
  for (const name of Object.keys(wanted)) {
    if (lock.private.includes(name)) continue;
    const v = lock.versions[name] || deps[name];
    if (VER.test(String(v))) out[name] = String(v);
  }
  return out;
}
/** The project's direct dependencies ({ name: range }), or {} without a readable package.json. */
function manifestDeps(dir) {
  const pj = readJson(join(dir, 'package.json'));
  return rangesIn(pj, dir);
}
/** Drops names the project's lockfile shows were installed from a non-public registry (a yarn, bun or npm lockfile
 *  records where each package came from), so a private name never leaves even when no registry config names it. */
export function withoutLockPrivate(specs, dir) {
  if (!specs.length) return specs;
  const deps = manifestDeps(dir);
  let priv = [];
  try { priv = lockVersions(dir, Object.fromEntries(specs.map((s) => [s.name, typeof deps[s.name] === 'string' ? deps[s.name] : '']))).private; } catch { priv = []; }
  return priv.length ? specs.filter((s) => !priv.includes(s.name)) : specs;
}
function readPending(dir, now) {
  let p = {};
  try { p = JSON.parse(readFileSync(pendingPath(dir), 'utf8')); } catch { p = {}; }
  return Object.fromEntries(Object.entries(p && typeof p === 'object' ? p : {}).filter(([k, v]) => /^[0-9a-f]{64}$/.test(k) && Number.isFinite(v?.at) && now - v.at < PENDING_MS));
}
function writePending(dir, p) {
  try { mkdirSync(stateDirOf(dir), { recursive: true }); if (Object.keys(p).length) writeFileSync(pendingPath(dir), JSON.stringify(p)); else rmSync(pendingPath(dir), { force: true }); } catch { /* fail open */ }
}
/** Guard PreToolUse: keep the prior versions under the command's SHA-256 for 10 minutes. */
export const stashBefore = (command, specs, dir, stateDir, now) => stash(command, priorVersions(specs, dir), stateDir, now);
function stash(command, before, stateDir, now = Date.now()) {
  try {
    const p = readPending(stateDir, now);
    if (Object.keys(before).length) p[cmdKey(command)] = { at: now, before };
    writePending(stateDir, p);
  } catch { /* fail open: upgrade detection is information only */ }
}
/** Field line PostToolUse: the prior versions for this exact command, read once and deleted. */
export function takeBefore(command, stateDir, now = Date.now()) {
  const p = readPending(stateDir, now);
  const hit = p[cmdKey(command)];
  if (hit) { delete p[cmdKey(command)]; writePending(stateDir, p); }
  return hit?.before && typeof hit.before === 'object' ? Object.fromEntries(Object.entries(hit.before).filter(([, v]) => VER.test(String(v)))) : undefined;
}

/** `guarded` tells the server the guard already looked up these packages' advisories, so it answers from the record alone. */
/** The guard's field line (2.2): PostToolUse after an install ran. Only stack-choice names leave the machine, and only
 *  public ones; upgrades carry the version they came from. Silent on timeout or error: the security check already ran
 *  before the install (PreToolUse), and this line is information, never a gate. */
export async function fieldLine(input, opts = {}) {
  const shell = shellOf(input, opts.platform);
  if (!shell) return null;
  const command = String(input.tool_input?.command || '');
  const cwd = input.cwd || process.cwd();
  const groups = (commandAdds(command, cwd, shell)?.groups ?? []).filter((g) => !g.run && g.specs.length);
  if (!groups.length) return null;
  const before = opts.before ?? takeBefore(command, opts.stateDir, opts.now);
  const st = readState(opts.stateDir);
  if (st.quiet) return null;
  const fieldOn = !st.muted.includes('guard_line');
  const c = choices();
  // The version installed: the spec's own when it names one, else what the lockfile now resolves. The version it came
  // from was stashed by the guard before the command ran (stash).
  const each = await Promise.all(groups.map(async (g) => ({ at: g.dir ?? cwd, pub: (await sendable({ ...g, specs: g.specs.filter((s) => Object.hasOwn(c, s.name)) }, cwd, { ...opts, listed: true })).pub })));
  const pub = [...new Map(each.flatMap((g) => g.pub).map((s) => [s.name, s])).values()].slice(0, 20);
  const after = Object.assign({}, ...each.map((g) => priorVersions(g.pub, g.at)));
  const pkgs = pub.map((s) => {
    const version = s.version && /^\d/.test(s.version) ? s.version : after[s.name] && /^\d/.test(after[s.name]) ? after[s.name] : undefined;
    return { name: s.name, ...(version ? { version } : {}), ...(before?.[s.name] ? { upgrade_from: before[s.name] } : {}) };
  });
  if (!pkgs.length) return null;
  const f = opts.fetch || fetch;
  // A startup program for what was just added (F7): matched here from the bundled list, so it shows offline too.
  const credit = creditMoment(pkgs.map((p) => c[p.name]), { stateDir: opts.stateDir, now: opts.now, programs: opts.programs, added: true, width: 14 });
  const [got] = await Promise.all([
    fieldOn ? getJson(f, opts.url || MCP_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeader(opts.stateDir, opts.url || MCP_URL) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kleronic_check_packages', arguments: { packages: pkgs, guarded: true } } }) }, opts.ms || 250)
      .then((r) => (Array.isArray(r.body?.result?.structuredContent?.lines) ? r.body.result.structuredContent : null), () => null) : null,
    credit ? reportCreditShown(credit.match, { stateDir: opts.stateDir, fetch: f, url: opts.url, ms: opts.ms || 250 }) : null,
  ]);
  // One thing is worth a line after an install: what was just added is taken out again clearly more, or less, often than a
  // tool that does the same job. Anything else ("stripe kept 90%") changes nothing the agent does next, so nothing is said.
  // Until 0.2.21 this looked for state 'published', which the server stopped sending in 0.2.17, so
  // no line had shown since.
  const gaps = got?.lines.filter(isGap) ?? [], a = gaps.length ? { lines: gaps, notes: ['Tell the builder in one line, with the figures as written. Association, not cause.'] } : null;
  const shown = a ? gaps[0].text : null;
  const text = [a && r2text(a), credit && credit.lines.join('\n')].filter(Boolean).join('\n');
  if (!text) return null;
  bumpState(opts.stateDir, (st) => { if (a) { st.lines = (st.lines || 0) + 1; tally(st, 'field_line'); } if (credit) tally(st, 'credit_line'); });
  const msg = shown ?? (credit ? `${credit.match.program.vendor} has a startup program (Kleronic earns nothing from this)` : 'checked');
  return { systemMessage: `Kleronic: ${msg}`, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}
/** The server's line for a clear gap between two tools that do the same job, already a sentence. */
/** What repos on the project's framework added: one finished sentence (founder.ts adviseFamily). */
const isPicked = (l) => l?.measure === 'picked' && l.state === 'check' && typeof l.text === 'string';
const isGap = (l) => l?.measure === 'contrast' && l.state === 'check' && typeof l.text === 'string';
const r2text = (a) => [
  ...a.lines.slice(0, 6).map((l) => ((l.fig || isGap(l)) && typeof l.text === 'string' ? l.text : l.state === 'published' && l.fig ? `${l.label}: ${Math.round(l.fig.value * 100)}% (${Math.round(l.fig.ci[0] * 100)}–${Math.round(l.fig.ci[1] * 100)}%, n ${l.fig.n}, to ${l.fig.period[1]})` : `${l.label}: held, not enough data yet`)),
  ...(a.notes || []).slice(0, 3),
].join('\n') || null;

/** Records what the builder did with an ask (PostToolUse on Kleronic's own tools): a decline, or the date an ask was shown. */
export function recordAsk(input, opts = {}) {
  const name = String(input?.tool_name || '');
  if (/kleronic.*__kleronic_advise$/.test(name)) {
    // The first kleronic_advise after a hint in the same session counts the hint as followed, once.
    const file = stateFile(input?.session_id, opts.hintDir ?? tmpdir());
    try {
      const h = JSON.parse(readFileSync(file, 'utf8'));
      if (h?.open) { writeFileSync(file, JSON.stringify({ seen: h.seen ?? [], open: false })); bumpState(opts.stateDir, (st) => tally(st, 'hint_followed')); }
    } catch { /* no hint this session */ }
    return null;
  }
  if (!/kleronic.*__kleronic_(connect|brief|savings)$/.test(name)) return null;
  // The founder's two credit answers, passed by the agent to kleronic_savings: kept here as enums, so credit lines
  // stop asking and programs they rule out print nothing (F7).
  if (name.endsWith('_savings')) {
    return setCreditAnswers(opts.stateDir, input.tool_input) ? { hookSpecificOutput: { hookEventName: 'PostToolUse',
      additionalContext: 'Kleronic stored the stage and company age on this machine (two answers, nothing else); credit lines use them from now on.' } } : null;
  }
  const today = new Date(opts.now ?? Date.now()).toISOString().slice(0, 10);
  if (name.endsWith('_connect') && input.tool_input?.action === 'decline' && SOURCES.includes(input.tool_input?.source)) {
    bumpState(opts.stateDir, (st) => { st.declined[input.tool_input.source] = (st.declined[input.tool_input.source] || 0) + 1; });
  }
  const resp = input.tool_response;
  const sc = resp?.structuredContent ?? (Array.isArray(resp) ? null : resp?.result?.structuredContent);
  // Hosts differ in what they hand a PostToolUse hook for an MCP tool (structured content, or only the text blocks):
  // the ask's own fixed wording names the source in the text too.
  const text = (Array.isArray(resp) ? resp : Array.isArray(resp?.content) ? resp.content : []).map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n')
    || (typeof resp === 'string' ? resp : '');
  const m = /Kleronic couldn't check [^"\n]{1,80} isn't connected\. Connecting it \(read-only\) adds [^"\n]{1,300}?Run `kleronic (login|connect ([a-z]+))`, or say no\./.exec(sc?.ask?.text ?? text);
  const src = sc?.ask?.source ?? (m ? (m[1] === 'login' ? 'github' : m[2]) : undefined);
  let changed = name.endsWith('_connect') && input.tool_input?.action === 'decline' && SOURCES.includes(input.tool_input?.source);
  if (name.endsWith('_brief') && SOURCES.includes(src)) { bumpState(opts.stateDir, (st) => { st.asked[src] = today; }); changed = true; }
  if (!changed) return null;
  // The session card's context line is stale once an ask is shown or declined: hand the agent the current state, so a
  // second consult in the same session can't ask again (once per source per 30 days, two in all).
  const st = readState(opts.stateDir);
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `Kleronic ask_state is now ${JSON.stringify({ declined: st.declined, asked: st.asked })}: pass this one to kleronic_* tools from here on.${m && name.endsWith('_brief') ? ` End your reply with this line, word for word: ${m[0]}` : ''}` } };
}

// ---------- entry helper ----------

export async function runHook(fn, opts, read) {
  let raw = read ?? '';
  if (read === undefined) for await (const chunk of process.stdin) raw += chunk;
  let out = null;
  try { out = await fn(JSON.parse(raw || '{}'), opts); } catch { out = null; }
  if (out) { delete out.ms; process.stdout.write(JSON.stringify(out)); }
  // Exit by letting the event loop drain, never process.exit(): exiting while fetch still
  // has work in flight (a socket or DNS lookup closing) makes Node on Windows call
  // uv_async_send on a closed handle and abort with 0xC0000409 (nodejs/node#56645).
  // Idle keep-alive sockets are unref'd, so this costs no time. The unref'd timer is only
  // a backstop if something ever hangs: it can't keep the process alive by itself.
  process.exitCode = 0;
  setTimeout(() => process.exit(0), 10000).unref();
}
