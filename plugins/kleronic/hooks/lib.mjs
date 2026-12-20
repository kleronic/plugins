// Kleronic plugin hooks, day-1 dogfood build (docs/product/experience.md 2.1 to 2.3, section 8).
// Thin by design: no dependencies, nothing written except category enums. Never fails silent: a package whose
// advisories couldn't be read is reported as unchecked (the guard asks, the card says so), never shown as clear.
// What may leave the machine (section 2 allowlist): registry-matched package names and
// versions only. Never the prompt, file paths, file contents, app or repo name, git
// remotes or private-registry names. apps/plugin/test/canary.test.ts enforces it.

import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { lockVersions } from './lockfiles.mjs';
import { cleanAnswers, creditLines, matchPrograms, programProblems } from './credits.mjs';

export { findLockfile, lockVersions, jsonc, LOCKFILES } from './lockfiles.mjs';
import { cardLines, localRecord } from './history.mjs';

export const NPM = 'https://registry.npmjs.org';
export const OSV = 'https://api.osv.dev/v1';
/** The public npm registry and the public mirrors that only copy it (npmmirror, formerly taobao): a name resolved
 *  from one of them is on public npm too, so its project still gets advisories (review M5). A corporate proxy or
 *  Artifactory remote can also hold private packages, so it never counts as public. */
const PUBLIC_NPM = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com|npmmirror\.com|npm\.taobao\.org)\/?$/;

// ---------- install command parsing ----------

const INSTALLERS = [
  // [regex on a single command segment, index of first package token]
  /^(?:npm|cnpm)\s+(?:i|install|add)\b/,
  /^pnpm\s+(?:add|install|i)\b/,
  /^yarn\s+(?:global\s+)?add\b/,
  /^bun\s+(?:add|install|i)\b/,
  /^npx\s+(?:--yes\s+|-y\s+)?expo\s+install\b/,
];

/** Flags whose next token is a value, not a package: workspace selectors name local packages (npm -w, pnpm --filter),
 *  and the rest take paths, tags or URLs. pnpm's -w is --workspace-root and takes none. */
const VALUE_FLAGS = new Set(['--workspace', '--filter', '-F', '--dir', '-C', '--prefix', '--cwd', '--tag', '--registry', '--save-prefix', '--config', '--global-dir', '--modules-folder', '--cache-folder']);
const PUBLIC_REG_ARG = PUBLIC_NPM;
const MANAGERS = new Set(['npm', 'cnpm', 'pnpm', 'yarn', 'bun']);

/** Moves flags written before the verb (`pnpm --filter web add x`, `npm --prefix app i x`, `pnpm -C app add x`) and
 *  yarn's `workspace <name>` out of the way, so the verb sits right after the manager and those flags are read as
 *  flags after it (review M2). */
function verbFirst(seg) {
  const t = seg.split(/\s+/);
  if (!MANAGERS.has(t[0])) return seg;
  const lead = [];
  let i = 1;
  for (; i < t.length; i++) {
    if (t[0] === 'yarn' && t[i] === 'workspace' && t[i + 1]) { i++; continue; }
    if (!t[i].startsWith('-')) break;
    lead.push(t[i]);
    if (!t[i].includes('=') && (VALUE_FLAGS.has(t[i]) || /^--@[^:\s]+:registry$/.test(t[i]) || (/^c?npm$/.test(t[0]) && t[i] === '-w')) && t[i + 1] !== undefined) lead.push(t[++i]);
  }
  return lead.length || i > 1 ? [t[0], ...t.slice(i), ...lead].join(' ') : seg;
}

/** Package specs named in a shell command's install segments. A segment that installs from a registry other than the
 *  public one (--registry, --@scope:registry) is skipped whole: every name in it may be private. Specs with a protocol
 *  or path after the name (workspace:, npm: aliases, git, file, link, URLs) aren't registry packages and are skipped. */
export function parseInstall(command) {
  const out = [];
  for (const raw of String(command).split(/&&|\|\||;|\|/)) {
    const seg = verbFirst(raw.trim().replace(/^(?:sudo\s+)?/, ''));
    const m = INSTALLERS.map((r) => seg.match(r)).find(Boolean);
    if (!m) continue;
    const rest = seg.slice(m[0].length).trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/^['"]|['"]$/g, ''));
    const reg = rest.flatMap((t, i) => (/^--(?:@[^:=\s]+:)?registry$/.test(t) ? [rest[i + 1]] : /^--(?:@[^:=\s]+:)?registry=/.test(t) ? [t.slice(t.indexOf('=') + 1)] : []));
    if (reg.some((u) => !PUBLIC_REG_ARG.test(String(u)))) continue;
    const npmLike = /^(?:npm|cnpm)\b/.test(seg);
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (tok.startsWith('-')) {
        if (!tok.includes('=') && (VALUE_FLAGS.has(tok) || /^--@[^:\s]+:registry$/.test(tok) || (npmLike && tok === '-w'))) i++;
        continue;
      }
      // An alias (`react@npm:other@1`) installs the package after `npm:`: that one is checked (review, 18 Dec).
      const alias = /^(?:@[^/@\s]+\/)?[^@\s/]+@npm:(.+)$/.exec(tok);
      if (alias) { const t = splitSpec(alias[1]); if (t) out.push(t); continue; }
      if (/^(?:\.|\/|~|file:|link:|git\+|git:|github:|https?:|workspace:)/.test(tok) || tok.includes('/') && !tok.startsWith('@')) continue;
      const spec = splitSpec(tok);
      if (spec && !(spec.version && /[:/]/.test(spec.version))) out.push(spec);
    }
  }
  return out;
}

export function splitSpec(tok) {
  const at = tok.lastIndexOf('@');
  const name = at > 0 ? tok.slice(0, at) : tok;
  const version = at > 0 ? tok.slice(at + 1) : undefined;
  if (!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) return null;
  return version ? { name, version } : { name };
}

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
    const s = l.match(/^(@[^:\s]+):registry\s*=\s*(\S+)/);
    if (s) { conf.scopes[s[1]] = s[2]; continue; }
    const d = l.match(/^registry\s*=\s*(\S+)/);
    if (d) conf.registry = d[1];
    const a = /^(\/\/[^\s=]+:)?(?:_authToken|_auth|_password)\s*=\s*\S/.exec(l);
    if (a && (!a[1] || NPM_HOST.test(a[1]))) markAuth(conf);
  }
  return conf;
}

const unq = (v) => String(v ?? '').trim().replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2');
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
 *  "..."`, review L1), each a URL string or an inline table with url and optionally token or username. */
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

/** Every package-manager config that could point a name at a private registry: the user's ~/.npmrc (or
 *  NPM_CONFIG_USERCONFIG), ~/.yarnrc.yml, ~/.yarnrc and ~/.bunfig.toml; each .npmrc, .yarnrc.yml, .yarnrc and
 *  bunfig.toml from the working directory up to the root; and the registry env vars. Merged so that private wins: a
 *  scope or default registry any of them maps off the public registry counts as private, whatever the others say. */
const RC = [['.npmrc', readNpmrc], ['.yarnrc.yml', readYarnrcYml], ['.yarnrc', readYarnrc], ['bunfig.toml', readBunfig]];
/** npm's global config: npm_config_globalconfig, else $PREFIX/etc/npmrc, with the prefix from npm_config_prefix or the
 *  folder node runs from (review L2). */
export function globalNpmrc(env = process.env, execPath = process.execPath, platform = process.platform) {
  const g = env.npm_config_globalconfig || env.NPM_CONFIG_GLOBALCONFIG;
  if (g) return g;
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX || (platform === 'win32' ? dirname(execPath) : dirname(dirname(execPath)));
  return join(prefix, 'etc', 'npmrc');
}

export function loadRegistryConf(dir, env = process.env, home = homedir()) {
  const files = [[globalNpmrc(env), readNpmrc], [env.NPM_CONFIG_USERCONFIG || env.npm_config_userconfig || join(home, '.npmrc'), readNpmrc],
    [join(home, '.yarnrc.yml'), readYarnrcYml], [join(home, '.yarnrc'), readYarnrc], [join(home, '.bunfig.toml'), readBunfig]];
  for (let d = resolve(dir); ; d = dirname(d)) { for (const [f, r] of RC) files.push([join(d, f), r]); if (dirname(d) === d) break; }
  // A config too big to be a real one isn't parsed (its line readers are only bounded for normal sizes): it counts as
  // pointing the default registry off the public one, so only names in the public snapshot can leave.
  const confs = files.map(([p, r]) => { try { return !existsSync(p) ? null : statSync(p).size > 256 * 1024 ? { registry: 'oversized-config:', scopes: {} } : r(readFileSync(p, 'utf8')); } catch { return null; } }).filter(Boolean);
  for (const envReg of [env.npm_config_registry || env.NPM_CONFIG_REGISTRY, env.YARN_NPM_REGISTRY_SERVER, env.BUN_CONFIG_REGISTRY]) {
    if (envReg) confs.push({ registry: envReg, scopes: {} });
  }
  // npm and pnpm read any config key from the environment too: npm_config_@acme:registry=https://npm.acme.internal/.
  const envScopes = {};
  for (const [k, v] of Object.entries(env)) { const s = /^npm_config_(@[^:]+):registry$/i.exec(k); if (s && v) envScopes[s[1].toLowerCase()] = v; }
  if (Object.keys(envScopes).length) confs.push({ registry: `${NPM}/`, scopes: envScopes });
  // Tokens from the environment: npm_config__authToken, npm_config_//registry.npmjs.org/:_authToken, YARN_NPM_AUTH_TOKEN.
  if (Object.entries(env).some(([k, v]) => v && (/^npm_config_(?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?:)?_auth(?:token)?$/i.test(k) || /^YARN_NPM_AUTH_(?:TOKEN|IDENT)$/.test(k)))) confs.push({ registry: `${NPM}/`, scopes: {}, npmAuth: true });
  const out = { registry: `${NPM}/`, scopes: {} };
  for (const c of confs) {
    if (!PUBLIC_NPM.test(c.registry)) out.registry = c.registry;
    for (const [k, v] of Object.entries(c.scopes)) if (!out.scopes[k] || !PUBLIC_NPM.test(v)) out.scopes[k] = v;
    if (c.npmAuth) out.npmAuth = true;
    for (const sc of c.authScopes || []) markAuth(out, sc);
  }
  return out;
}

/**
 * Drop every name that could be internal: scopes mapped to a non-public registry, and,
 * when the default registry isn't public, every name not in the public snapshot.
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

// ---------- network (registry names and versions only) ----------

export async function getJson(fetchImpl, url, init, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  // A caller's own signal (a lookup no longer needed) stops this request too.
  if (init?.signal) { if (init.signal.aborted) ctl.abort(); else init.signal.addEventListener('abort', () => ctl.abort(), { once: true }); }
  try {
    const r = await fetchImpl(url, { ...init, signal: ctl.signal });
    // Cancel any body we won't read, so the socket is released and nothing is left
    // streaming when the hook process ends.
    if (r.status === 404 || !r.ok) await r.body?.cancel?.().catch(() => {});
    if (r.status === 404) return { status: 404 };
    if (!r.ok) throw new Error(`http ${r.status}`);
    return { status: r.status, body: await r.json() };
  } finally { clearTimeout(t); }
}

const enc = (name) => name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);

// ---------- public on npm? (review M1: private packages hosted on registry.npmjs.org) ----------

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
 *  lookup that failed are never kept, so they are asked again next time. Why clean is shorter (review, 18 Dec): a
 *  compromised release is often clean in OSV for its first hours, until a MAL- advisory lands; a clean verdict must not
 *  outlive that window, while agents' retries of the same add (what the cache is for) come within minutes. A block only
 *  gets more conservative with age. Unversioned adds (`npm i zod`) and tags or ranges always ask npm what they resolve
 *  to first, so a new release is never judged by an older version's verdict.
 *  One file in the Kleronic folder (mode 0600): SHA-256 prefixes of name@version, the time, and the verdict (advisory
 *  id, severity, fix version, or for a typo the public name npm's search suggested), never the name looked up. Kept on disk only for a real hook run (a session id); in memory otherwise. */
export const VERDICT_TTL_MS = 6 * 3600e3;
export const CLEAN_TTL_MS = 3600e3;
const ttlOf = (r) => (r === 'c' ? CLEAN_TTL_MS : r?.kind === 'missing' ? MISSING_TTL_MS : VERDICT_TTL_MS);
/** A name npm doesn't have is kept only 10 minutes: an agent retrying the same typo is answered at once, and a package
 *  someone publishes is seen soon after. Kept or not, a missing name is only ever blocked, never let through. */
export const MISSING_TTL_MS = 10 * 60e3;
const NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const VERDICT_FILE = 'verdicts.json';
const VERDICT_MAX = 2000;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const exactVersion = (v) => (EXACT.test(String(v ?? '')) ? String(v) : null);
export function verdictCache(sessionId, stateDir, now = Date.now()) {
  const path = join(stateDirOf(stateDir), VERDICT_FILE);
  const key = (n, v) => createHash('sha256').update(`kleronic-verdict:${n}@${v}`).digest('hex').slice(0, 24);
  let v = {}, dirty = false;
  if (sessionId) {
    try { const j = JSON.parse(readFileSync(path, 'utf8')); if (j && typeof j.v === 'object' && j.v) v = j.v; } catch { /* no cache yet */ }
  }
  /** What a verdict may hold, re-checked on every read: anything else is a miss, never a verdict. */
  const valid = (r) => r === 'c' || (r && typeof r === 'object' && (
    (r.kind === 'missing' && (r.suggestion === undefined || (NAME.test(String(r.suggestion)) && String(r.suggestion).length <= 214)))
    || (r.kind === 'malware' && /^MAL-[\w.-]{1,60}$/.test(String(r.id)))
    || (r.kind === 'cve' && /^[\w.:-]{1,80}$/.test(String(r.id)) && ['HIGH', 'CRITICAL'].includes(r.sev) && r.fix && (
      r.fix.kind === 'none' || (r.fix.kind === 'fix' && EXACT.test(String(r.fix.version)) && ['same', 'older', 'major', 'older-major'].includes(r.fix.tier))))));
  return {
    /** undefined on a miss; null for clean; else the block, with name and version put back. */
    get: (n, ver) => {
      if (!exactVersion(ver) && ver !== '*') return undefined;
      const e = v[key(n, ver)];
      if (!e || !Number.isFinite(e.at) || !valid(e.r) || now - e.at > Math.min(ttlOf(e.r), ver === '*' ? MISSING_TTL_MS : VERDICT_TTL_MS) || e.at > now + 60e3) return undefined;
      if (ver === '*' !== (e.r?.kind === 'missing')) return undefined;
      if (e.r === 'c') return null;
      if (e.r.kind === 'missing') return { kind: 'missing', name: n, ...(e.r.suggestion ? { suggestion: e.r.suggestion } : {}) };
      return e.r.kind === 'malware' ? { kind: 'malware', name: n, id: e.r.id } : { kind: 'cve', name: n, version: ver, id: e.r.id, sev: e.r.sev, fix: e.r.fix };
    },
    set: (n, ver, r) => {
      if (!exactVersion(ver) && !(ver === '*' && r?.kind === 'missing')) return;
      const keep = r === null ? 'c' : r?.kind === 'missing' ? { kind: 'missing', ...(r.suggestion ? { suggestion: r.suggestion } : {}) } : r?.kind === 'malware' ? { kind: 'malware', id: r.id }
        : r?.kind === 'cve' && (r.fix?.kind === 'fix' || r.fix?.kind === 'none') ? { kind: 'cve', id: r.id, sev: r.sev, fix: r.fix.kind === 'fix' ? { kind: 'fix', version: r.fix.version, tier: r.fix.tier } : { kind: 'none' } } : undefined;
      if (keep === undefined || !valid(keep)) return;
      v[key(n, ver)] = { at: now, r: keep }; dirty = true;
    },
    save: () => {
      if (!sessionId || !dirty) return;
      const live = Object.entries(v).filter(([, e]) => Number.isFinite(e?.at) && now - e.at <= ttlOf(e.r)).sort((a, b) => b[1].at - a[1].at).slice(0, VERDICT_MAX);
      try { mkdirSync(stateDirOf(stateDir), { recursive: true }); writeFileSync(path, JSON.stringify({ v: Object.fromEntries(live) }), { mode: 0o600 }); dirty = false; } catch { /* fail open: a cache */ }
    },
  };
}

const sevOf = (v) => String(v?.database_specific?.severity || '').toUpperCase();
const isBad = (v) => !v?.withdrawn && (String(v?.id).startsWith('MAL-') || ['HIGH', 'CRITICAL'].includes(sevOf(v)));

/** Malware, and High or Critical advisories, from OSV vulns (withdrawn ones don't count). Whether a version clears
 *  them is `safeFix`'s job: the first advisory's own fixed version can be hit by another (12 Dec: axios 1.16.0). */
export function classify(vulns) {
  const mal = vulns.filter((v) => String(v.id).startsWith('MAL-'));
  const high = vulns.filter((v) => !v.withdrawn && ['HIGH', 'CRITICAL'].includes(sevOf(v)))
    .map((v) => ({ id: v.aliases?.find((x) => x.startsWith('CVE-')) || v.id, sev: sevOf(v) }));
  return { mal, high };
}

// ---------- versions and OSV ranges ----------

/** Semver parts, or null. OSV ranges may shorten versions ("0", "1.2"), so missing minor and patch read as 0. */
export function parseVer(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v ?? '').trim());
  return m ? { major: +m[1], minor: +(m[2] ?? 0), patch: +(m[3] ?? 0), pre: m[4] ? m[4].split('.') : [] } : null;
}
function cmpParsed(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] - b[k];
  // A release outranks its prereleases; prerelease fields compare numerically, then as text, shorter first.
  if (!a.pre.length || !b.pre.length) return (b.pre.length ? 1 : 0) - (a.pre.length ? 1 : 0);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return +x - +y;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
/** Semver precedence; versions that don't parse sort before those that do, then as text. */
export function cmpVer(a, b) {
  const pa = parseVer(a), pb = parseVer(b);
  if (pa && pb) return cmpParsed(pa, pb);
  if (!pa !== !pb) return pa ? 1 : -1;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/** OSV's own range evaluation for one SEMVER or ECOSYSTEM range: walk the events in version order and apply each
 *  that is at or below the version. null when an event version can't be read (the range is unknown, never clear). */
function inRange(events, v) {
  const evs = [];
  for (const e of events) {
    const kind = ['introduced', 'fixed', 'last_affected'].find((k) => e[k] !== undefined);
    if (!kind) { if (e.limit !== undefined) continue; return null; }
    const p = kind === 'introduced' && String(e[kind]) === '0' ? { major: -1, minor: 0, patch: 0, pre: [] } : parseVer(e[kind]);
    if (!p) return null;
    evs.push({ kind, p });
  }
  evs.sort((a, b) => cmpParsed(a.p, b.p));
  let hit = false;
  for (const { kind, p } of evs) {
    const c = cmpParsed(v, p);
    if (kind === 'introduced') { if (c >= 0) hit = true; }
    else if (kind === 'fixed') { if (c >= 0) hit = false; }
    else if (c > 0) hit = false; // last_affected
  }
  return hit;
}

/** Whether OSV advisory `vuln` covers `name@version`: any listed version or any range of any of its entries for this
 *  npm package. true, false, or null when an entry can't be evaluated (unknown is never read as clear). */
export function affects(vuln, name, version) {
  const v = parseVer(version);
  if (!v) return null;
  let unknown = false;
  for (const a of vuln.affected || []) {
    if (a.package && (a.package.name !== name || (a.package.ecosystem && a.package.ecosystem !== 'npm'))) continue;
    if ((a.versions || []).includes(version)) return true;
    const ranges = (a.ranges || []).filter((r) => r.type !== 'GIT');
    if (!ranges.length && !(a.versions || []).length) unknown = true;
    for (const r of ranges) {
      const hit = inRange(r.events || [], v);
      if (hit === null) unknown = true;
      else if (hit) return true;
    }
  }
  return unknown ? null : false;
}

/** The version to recommend instead of `name@version`: the lowest published version that no High, Critical or malware
 *  advisory in `vulns` (the package's full OSV list) covers, across every range of every advisory. Kept in the requested
 *  major where possible: the lowest safe version at or above the requested one, else the nearest older one in that
 *  major; only then another major (the lowest newer one, else the nearest older one). Never a prerelease unless one
 *  was asked for, never a deprecated version, never a version npm doesn't list.
 *  Returns { kind: 'fix', version, tier } (tier: 'same' | 'older' | 'major' | 'older-major'), { kind: 'none' } when every
 *  candidate is covered, or { kind: 'unknown', why } when an advisory's ranges can't be read for some candidate that
 *  would otherwise have been chosen. */
export function safeFix(name, version, vulns, versions) {
  const req = parseVer(version);
  if (!req) return { kind: 'unknown', why: 'version unreadable' };
  const allowPre = req.pre.length > 0;
  const bad = vulns.filter(isBad);
  const cands = Object.entries(versions || {})
    .filter(([v, m]) => !m?.deprecated && parseVer(v) && (allowPre || !parseVer(v).pre.length))
    .map(([v]) => v).sort(cmpVer);
  const tiers = { same: [], older: [], major: [], 'older-major': [] };
  for (const v of cands) {
    const p = parseVer(v), up = cmpVer(v, version) >= 0;
    tiers[p.major === req.major ? (up ? 'same' : 'older') : (up ? 'major' : 'older-major')].push(v);
  }
  tiers.older.reverse(); tiers['older-major'].reverse(); // nearest first
  for (const tier of ['same', 'older', 'major', 'older-major']) {
    for (const v of tiers[tier]) {
      const hits = bad.map((x) => affects(x, name, v));
      if (hits.includes(true)) continue;
      // A candidate that might be covered stops the search: a later one would skip past an unknown, not a clear.
      if (hits.includes(null)) return { kind: 'unknown', why: 'advisory ranges unreadable' };
      return { kind: 'fix', version: v, tier };
    }
  }
  return { kind: 'none' };
}

/** Every OSV advisory for an npm package (at most 5 pages, all within `ms`), or null when OSV doesn't answer with a list. */
async function osvAll(f, name, ms) {
  const all = [];
  const until = Date.now() + ms;
  let token;
  for (let i = 0; i < 5; i++) {
    const r = await getJson(f, `${OSV}/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ package: { name, ecosystem: 'npm' }, ...(token ? { page_token: token } : {}) }) }, Math.max(1, until - Date.now()));
    if (!r.body || typeof r.body !== 'object' || (r.body.vulns !== undefined && !Array.isArray(r.body.vulns))) return null;
    all.push(...(r.body.vulns || []));
    token = r.body.next_page_token;
    if (!token) return all;
  }
  return null;
}

/** Looks up the full advisory list and npm's versions (reusing `meta` when it holds them), then `safeFix`. Either
 *  lookup failing is { kind: 'unknown', why }: a fix is never guessed. `seen` (advisories already read) are added. */
export async function findFix(name, version, { fetch: f = fetch, ms = 2500, meta, seen = [] } = {}) {
  const [vulns, versions] = await Promise.all([
    osvAll(f, name, ms).catch(() => null),
    meta?.versions && typeof meta.versions === 'object' ? meta.versions
      : getJson(f, `${NPM}/${enc(name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } }, ms)
        .then((r) => (r.body?.versions && typeof r.body.versions === 'object' ? r.body.versions : null), () => null),
  ]);
  if (!vulns) return { kind: 'unknown', why: "OSV didn't answer" };
  if (!versions) return { kind: 'unknown', why: "npm didn't answer" };
  const ids = new Set(vulns.map((v) => v.id));
  return safeFix(name, version, [...vulns, ...seen.filter((v) => !ids.has(v.id))], versions);
}

export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Check one public package. Returns null when clean, or a block. A name npm doesn't show anonymously is handed to
 *  `notPublic(name)` first: 'skip' (a private package of the person's own) returns null and nothing more is asked;
 *  'ask' returns { kind: 'private' }; anything else is treated as a typo, which may search npm for the nearest name.
 *  Fast path (A4): a verdict already reached for this name@version (`verdicts`: clean 1 hour, block 6) answers with no
 *  request at all. Otherwise npm first (a name goes to OSV only once npm shows it anonymously), reading only the small
 *  latest-version document, then OSV for that one version. Only a High or Critical answer goes on to the fix lookup:
 *  the full advisory list and npm's version list, fetched together. */
/** The version npm installs for a tag or range, from its abbreviated document (`dist-tags`, `versions`), or undefined
 *  when the spec isn't understood. Like npm-pick-manifest: `latest` when it satisfies the range, else the highest
 *  release that does. Handles tags, x-ranges and partials, ^, ~, comparators and ||; prereleases and hyphen ranges are
 *  left unresolved (asked), never guessed. */
export function resolveSpec(spec, doc) {
  const tags = doc?.['dist-tags'], vers = doc?.versions && typeof doc.versions === 'object' ? Object.keys(doc.versions) : [];
  const s = String(spec ?? '').trim();
  const pick = (v) => (exactVersion(v) && vers.includes(v) ? v : undefined);
  if (/^[a-z][\w.-]*$/i.test(s) && !/^[xX]$/.test(s) && !/^v\d/i.test(s)) return pick(tags?.[s]);
  if (/\s-\s|-/.test(s) || s.length > 100) return undefined;
  const P = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/;
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  // Each comparator as [lo, loInclusive, hi] bounds on [major, minor, patch]; hi exclusive.
  const comp = (c) => {
    if (c === '' || c === '*' || /^[xX]$/.test(c)) return [[0, 0, 0], true, null];
    const m = P.exec(c); if (!m) return null;
    const op = m[1] || '=';
    const parts = [m[2], m[3], m[4]].map((x) => (x === undefined || /^[xX*]$/.test(x) ? null : +x));
    const n = parts.indexOf(null) === -1 ? 3 : parts.indexOf(null);
    if (n === 0) return op === '<' || op === '>' ? [[0, 0, 0], true, [0, 0, 0]] : [[0, 0, 0], true, null];
    const [M, mi = 0, pa = 0] = parts.slice(0, n);
    const base = [M, n > 1 ? mi : 0, n > 2 ? pa : 0];
    const next = n === 1 ? [M + 1, 0, 0] : n === 2 ? [M, mi + 1, 0] : [M, mi, pa + 1];
    if (op === '=') return [base, true, next];
    if (op === '>=') return [base, true, null];
    if (op === '>') return [n === 3 ? base : next, n !== 3, null];
    if (op === '<') return [[0, 0, 0], true, base];
    if (op === '<=') return [[0, 0, 0], true, next];
    if (op === '~') return [base, true, n === 1 ? [M + 1, 0, 0] : [M, mi + 1, 0]];
    // ^: the left-most non-zero part (of those given) can't change.
    return [base, true, M > 0 || n === 1 ? [M + 1, 0, 0] : mi > 0 || n === 2 ? [0, mi + 1, 0] : [0, 0, pa + 1]];
  };
  const sets = s.split('||').map((x) => x.trim().split(/\s+/).filter(Boolean).map(comp));
  if (sets.some((set) => set.some((c) => !c))) return undefined;
  const ok = (v) => {
    const p = EXACT.test(v) && !v.includes('-') ? v.split('+')[0].split('.').map(Number) : null;
    return !!p && sets.some((set) => (set.length ? set : [comp('*')]).every(([lo, inc, hi]) => (inc ? cmp(p, lo) >= 0 : cmp(p, lo) > 0) && (!hi || cmp(p, hi) < 0)));
  };
  if (tags?.latest && ok(tags.latest) && vers.includes(tags.latest)) return tags.latest;
  return vers.filter(ok).sort((a, b) => cmp(a.split('+')[0].split('.').map(Number), b.split('+')[0].split('.').map(Number))).pop();
}

export async function checkPackage(spec, { fetch: f = fetch, ms: per = 2500, cache, verdicts, notPublic, deadline } = {}) {
  // Each request gets `per` ms, cut to what's left before `deadline` (the guard's whole budget), so the hook always
  // answers before its own timeout: a hook that's killed blocks nothing.
  const t = () => (deadline ? Math.max(1, Math.min(per, deadline - Date.now())) : per);
  // What the add names (review, 18 Dec): an exact version is checked as given; nothing is npm's `latest`; a tag
  // (`@next`) or a range (`@1`, `@^1.2`, `@1.x`) is checked at the version npm would install, read from npm's version
  // list. Before, a range went to OSV as written, matched nothing and was allowed silently, and a tag was judged by
  // `latest`. A range this can't resolve is unchecked: the person is asked.
  const given = exactVersion(spec.version) ?? undefined;
  const tagged = !!spec.version && !given;
  // null is a clean verdict, so only undefined (no verdict) goes on to the typo entry.
  let known = verdicts?.get(spec.name, given);
  if (known === undefined) known = verdicts?.get(spec.name, '*');
  if (known !== undefined) return known;
  const cached = cache?.get(spec.name);
  if (cached === 'private') return null;
  // npm's latest-version document (a few KB) says whether the name is public and what `latest` is; the full version list
  // (up to megabytes) is read only for a tag or range, or on a block, for the fix.
  const meta = cached === 'public' && given ? { status: 200 }
    : tagged ? await getJson(f, `${NPM}/${enc(spec.name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } }, t())
    : await getJson(f, `${NPM}/${enc(spec.name)}/latest`, { headers: { accept: 'application/json' } }, t());
  if (meta.status === 404) {
    const np = notPublic?.(spec.name);
    // Never searched and never called a typo: a private scope's names stay between the person and npm.
    if (np === 'skip') { cache?.set(spec.name, 'private'); cache?.save(); return null; }
    if (np === 'ask') return { kind: 'private', name: spec.name };
    let suggestion;
    const s = await getJson(f, `${NPM}/-/v1/search?text=${encodeURIComponent(spec.name)}&size=10`, {}, t()).catch(() => null);
    const cands = (s?.body?.objects || []).map((o) => o.package?.name).filter(Boolean);
    // Compare the whole name, the bare name and the scope, so a typo of a scoped package's
    // old unscoped name (react-native-async-storge) still finds it.
    const parts = (n) => [n, n.replace(/^@[^/]+\//, ''), n.startsWith('@') ? n.slice(1).split('/')[0] : n];
    const dist = (n) => Math.min(...parts(n).map((p) => editDistance(p, spec.name)));
    const best = cands.map((n) => [n, dist(n)]).sort((a, b) => a[1] - b[1])[0];
    // npm's search lists this exact name, so it exists and only its latest-version document is missing (no `latest`
    // tag): unknown, never called a typo.
    if (cands.includes(spec.name)) throw new Error('latest version unreadable');
    if (best && best[1] <= 3) suggestion = best[0];
    const r = { kind: 'missing', name: spec.name, suggestion };
    if (s?.body) verdicts?.set(spec.name, '*', r);
    return r;
  }
  if (cached !== 'public') { cache?.set(spec.name, 'public'); cache?.save(); }
  const version = given ?? (tagged ? resolveSpec(spec.version, meta.body) : typeof meta.body?.version === 'string' ? meta.body.version : undefined);
  if (tagged && !version) throw new Error('version unresolved');
  // An unversioned, tagged or range add whose resolved version has a live verdict: that verdict.
  if (!given) { const k = verdicts?.get(spec.name, version); if (k !== undefined) return k; }
  // OSV's own match for this one version, as advisory ids only (querybatch): a few bytes when clean, where the full
  // answer with every advisory's text took 0.6 s more to read on a block (18 Dec, axios 1.7.2).
  const pkg = { name: spec.name, ecosystem: 'npm' };
  const b = await getJson(f, `${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: [{ package: pkg, ...(version ? { version } : {}) }] }) }, t());
  const res = Array.isArray(b.body?.results) && b.body.results.length === 1 ? b.body.results[0] : null;
  // Anything but a list of ids (or none) is unknown, never clear; so is a list that runs to another page.
  if (!res || typeof res !== 'object' || (res.vulns !== undefined && !Array.isArray(res.vulns)) || res.next_page_token) throw new Error('advisories unreadable');
  const ids = [...new Set((res.vulns || []).map((v) => String(v?.id ?? '')))];
  if (ids.some((id) => !id)) throw new Error('advisories unreadable');
  if (!ids.length) { verdicts?.set(spec.name, version, null); return null; }
  // A MAL- id is malware from OSV's match alone, details or not.
  const malId = ids.find((id) => id.startsWith('MAL-'));
  if (malId) { const r = { kind: 'malware', name: spec.name, id: malId }; verdicts?.set(spec.name, version, r); return r; }
  // Advisories match this version: their severities, and (on a High or Critical) the fix, come from the package's full
  // advisory list, read alongside npm's version list. The version list is dropped unread if nothing here is High.
  const stopVersions = new AbortController();
  const allP = osvAll(f, spec.name, t()).catch(() => null);
  const verP = getJson(f, `${NPM}/${enc(spec.name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: stopVersions.signal }, t())
    .then((r) => (r.body?.versions && typeof r.body.versions === 'object' ? r.body.versions : null), () => null);
  try {
    const all = await allP;
    // In OSV's match order, so the advisory named first is the one OSV lists first for this version.
    const matched = ids.map((id) => (all || []).find((v) => String(v.id) === id)).filter(Boolean);
    const missing = ids.filter((id) => !matched.some((v) => String(v.id) === id));
    // An id the full list didn't hold (or no full list): its own record, or the package stays unchecked.
    if (missing.length > 10) throw new Error('advisories unreadable');
    const got = await pool(missing, 6, (id) => getJson(f, `${OSV}/vulns/${encodeURIComponent(id)}`, {}, t()).then((v) => (v.body && typeof v.body === 'object' && String(v.body.id) === id ? v.body : null), () => null));
    if (got.some((v) => !v)) throw new Error('advisories unreadable');
    const { high } = classify(ids.map((id) => [...matched, ...got].find((v) => String(v.id) === id)));
    if (!high.length) { verdicts?.set(spec.name, version, null); return null; }
    // Blocked: what to run instead is checked against every advisory the package has, not just the ones that matched.
    const versions = await verP;
    const fix = !all ? { kind: 'unknown', why: "OSV didn't answer" } : !versions ? { kind: 'unknown', why: "npm didn't answer" }
      : safeFix(spec.name, version, [...all, ...got], versions);
    const r = { kind: 'cve', name: spec.name, version, ...high[0], fix };
    verdicts?.set(spec.name, version, r);
    return r;
  } finally { stopVersions.abort(); }
}

// ---------- hook outputs ----------

const pad = (l) => l.padEnd(11);

/** Guard: PreToolUse on Bash. Returns hook JSON or null (allow silently).
 *  Time (A4, plan section 10: p95 under 300 ms): a name@version with a live verdict (clean 1 hour, block 6) answers from
 *  `verdicts.json` with no request; otherwise npm's small latest-version document, then OSV for that version, and on a
 *  High or Critical only, the fix lookup (full advisory list and version list together).
 *  On timeout it fails safe, never open: every request gets at most 2.5 s and the whole check 8 s (inside the hook's
 *  10 s, so it is never killed, which would let the install through). A package not answered by then gets a question
 *  ("Unchecked ... nothing was installed"), never a silent allow and never a block; a block whose fix lookup timed out
 *  still blocks, naming no version. Unanswered checks are never cached, so the next add asks again. */
export async function guard(input, opts = {}) {
  if (input?.tool_name !== 'Bash') return null;
  const command = String(input.tool_input?.command || '');
  const specs = parseInstall(command);
  if (!specs.length) return null;
  const cwd = input.cwd || process.cwd();
  const conf = opts.conf || loadRegistryConf(cwd);
  const pub = withoutLockPrivate(publicOnly(specs, conf, opts.publicSnapshot), cwd);
  // Upgrade detection (review M4): what the manifest held before this command, for the field line after it.
  stashBefore(command, pub, cwd, opts.stateDir, opts.now);
  const cache = opts.cache || visibilityCache(input.session_id, opts.stateDir);
  const verdicts = opts.verdicts || verdictCache(input.session_id, opts.stateDir);
  const manifest = new Set(Object.keys(manifestDeps(cwd)));
  // A name npm doesn't show anonymously (review M1): already a dependency, or in a scope with its own token, is the
  // person's private package (allowed, nothing searched); a new scoped name while they hold an npm token may be theirs
  // or a typo, so they're asked; otherwise it doesn't exist for them either, and it's blocked as a likely typo.
  const notPublic = (name) => {
    const scope = name.startsWith('@') ? name.split('/')[0] : null;
    if (manifest.has(name) || (scope && conf.authScopes?.includes(scope))) return 'skip';
    return scope && conf.npmAuth ? 'ask' : undefined;
  };
  let current = pub[0]?.name;
  // The whole check fits in 8 s, inside the hook's 10 s timeout with room for node to start; past it, the person is asked.
  const deadline = Date.now() + (opts.budgetMs ?? 8000);
  // What the guard did, as one enum count (A2): the counts leave only as totals at the next session start.
  const done = (event, out, pending) => {
    bumpState(opts.stateDir, (st) => {
      if (event === 'guard_block') st.blocks = (st.blocks || 0) + 1;
      tally(st, event);
      if (event === 'guard_allow') {
        // The agent ran what a block told it to (the named safe version, or the suggested name): a fix taken.
        const hit = pub.map((s) => [fixKey(s.name, exactVersion(s.version)), fixKey(s.name)]).flat().find((k) => st.fixPending[k]);
        if (hit) { delete st.fixPending[hit]; tally(st, 'guard_fix_taken'); }
      }
      if (pending) st.fixPending[pending] = Date.now();
    });
    verdicts.save();
    return out;
  };
  try {
    for (const spec of pub) {
      current = spec.name;
      const r = await checkPackage(spec, { ...opts, cache, verdicts, notPublic, deadline });
      if (!r) continue;
      if (r.kind === 'private') {
        return done('guard_ask', {
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: [
            `${pad('Not public')}${r.name} isn't on public npm (private, or a typo)`,
            `${pad('Why')}allow it if it's your private package; nothing was installed`,
          ].join('\n') },
          systemMessage: `Kleronic: ${r.name} isn't on public npm; allow it if it's yours`,
        });
      }
      let fixCmd, why, head, pending;
      if (r.kind === 'missing') {
        head = `${r.name} does not exist on npm (likely typo)`;
        fixCmd = r.suggestion ? command.replace(r.name, r.suggestion) : undefined;
        if (r.suggestion) pending = fixKey(r.suggestion);
        why = 'nonexistent names are a slopsquatting risk; nothing was installed';
      } else if (r.kind === 'malware') {
        head = `${r.name} is flagged as malware (${r.id})`;
        why = 'known malicious package; nothing was installed';
      } else {
        head = `${r.name}@${r.version} has a ${r.sev === 'CRITICAL' ? 'Critical' : 'High'} ${r.id}`;
        const major = `${parseVer(r.version)?.major ?? '?'}.x`;
        if (r.fix.kind === 'none') {
          // Nothing to run instead, so not a block (plan: blocks name the safe version); the person decides.
          return done('guard_ask', {
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: [
              `${pad('No fix')}${head}`,
              `${pad('Why')}every ${r.name} version has a High or Critical advisory`,
              `${pad('Allow')}only if you accept that risk; nothing was installed`,
            ].join('\n') },
            systemMessage: `Kleronic: no version of ${r.name} is clear of High and Critical advisories`,
          });
        }
        if (r.fix.kind === 'fix') {
          fixCmd = command.replace(new RegExp(`${r.name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(@\\S+)?`), `${r.name}@${r.fix.version}`);
          pending = fixKey(r.name, r.fix.version);
          why = `${{
            same: `lowest ${major} with no High or Critical advisory`,
            older: `nearest safe ${major} (none at or above ${r.version})`,
            major: `no safe ${major}; lowest safe version overall`,
            'older-major': `no safe ${major} or newer; nearest safe version`,
          }[r.fix.tier]}; nothing was installed`;
        } else {
          // The requested version is known to be affected; which version is safe isn't. No version is guessed: any
          // version the agent tries next goes through this check again.
          why = `no safe version checked: ${r.fix.why}; nothing was installed`;
        }
      }
      const reason = [`${pad('Blocked')}${head}`, ...(fixCmd ? [`${pad('Run')}${fixCmd}`] : []), `${pad('Why')}${why}`].join('\n');
      return done('guard_block', {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
        systemMessage: `Kleronic blocked ${r.name}: ${r.kind === 'missing' ? 'not on npm' : r.kind === 'malware' ? 'malware' : r.id}`,
      }, pending);
    }
  } catch {
    // Fails closed to a question, not a block: a registry or advisory service that didn't answer leaves the package
    // unchecked, and an unchecked add is never let through as if clean (2 Dec). The person decides; nothing is installed yet.
    return done('guard_ask', {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: [
        `${pad('Unchecked')}couldn't check advisories for ${current}`,
        `${pad('Why')}npm or OSV didn't answer in time; nothing was installed`,
      ].join('\n') },
      systemMessage: `Kleronic couldn't check advisories for ${current}`,
    });
  }
  return pub.length ? done('guard_allow', null) : null;
}

/** Runs `fn` over `items`, `n` at a time, in order of results. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

/** The first card's sign-in line: only what signing in gives today (apps/mcp/src/features.test.ts checks it). */
export const CARD_NEXT = 'kleronic login  (GitHub, read-only): your stack in the record';
/** The card reads advisory details for at most this many affected packages and advisories each; the rest are unchecked. */
export const CARD_MAX_DEPS = 12;
export const CARD_MAX_VULNS = 5;

// ---------- session-start card (2.1) ----------

const STACK = [
  ['expo', (v) => `Expo ${String(v).replace(/^[~^]/, '').split('.')[0]}`],
  ['next', () => 'Next.js'], ['@supabase/supabase-js', () => 'Supabase'], ['firebase', () => 'Firebase'],
  ['react-native-purchases', () => 'RevenueCat'], ['posthog-react-native', () => 'PostHog'], ['posthog-js', () => 'PostHog'],
  ['@sentry/react-native', () => 'Sentry'], ['stripe', () => 'Stripe'], ['@clerk/clerk-expo', () => 'Clerk'],
];

/** Direct dependencies with the exact versions their lockfile installed (lockfiles.mjs: npm, pnpm, yarn, text bun;
 *  in a monorepo, the workspace root's). A package the lockfile resolved from a non-public registry is marked private. */
export function readManifest(dir) {
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const deps = { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) };
  const lock = lockVersions(dir, deps);
  const priv = new Set(lock.private);
  const list = Object.entries(deps).map(([name, range]) => ({ name, version: lock.versions[name], range, ...(priv.has(name) ? { private: true } : {}) }));
  return { appName: String(pj.name || 'this app'), deps, list, lockfile: lock.kind, ...(lock.tooBig ? { tooBig: true } : {}) };
}

export async function sessionCard(input, opts = {}) {
  const dir = input?.cwd || process.cwd();
  // Earlier sessions' counts leave now, alongside the card's own checks (A2); this card's are counted for the next one.
  const flushed = flushCounts({ stateDir: opts.stateDir, fetch: opts.fetch || fetch, url: opts.url, ms: 1500, env: opts.env });
  if (!existsSync(join(dir, 'package.json'))) { await flushed; return null; }
  const t0 = Date.now();
  // Every network step fits inside the SessionStart hook's 15 s limit, with room to print: each request gets at most
  // what's left of this budget, and whatever didn't answer in it is reported as unchecked.
  const deadline = t0 + (opts.budgetMs || 12000);
  const left = (ms) => Math.max(1, Math.min(ms, deadline - Date.now()));
  const { appName, deps, list, lockfile, tooBig } = readManifest(dir);
  // The local record (history.mjs) reads git on this machine while the network checks run; it sends nothing.
  const st0 = readState(opts.stateDir);
  const record = st0.quiet || st0.muted.includes('record') ? Promise.resolve(null)
    : localRecord(dir, { stateDir: opts.stateDir, ...(opts.now ? { now: opts.now } : {}) }).catch(() => null);
  const conf = opts.conf || loadRegistryConf(dir);
  const f = opts.fetch || fetch;
  const ms = opts.ms || 8000;
  // The live credits list (at most once a day; session-start.mjs passes refreshCredits here), alongside the advisory checks.
  const credits = opts.programs || st0.quiet || st0.muted.includes('credits') || !opts.refreshCredits ? Promise.resolve(false)
    : opts.refreshCredits({ stateDir: opts.stateDir, fetch: f, ms: left(2500) }).catch(() => false);
  const versioned = list.filter((d) => d.version && !d.private);
  const cfgPub = publicOnly(versioned, conf, opts.publicSnapshot);
  // Only names npm shows to anyone go to OSV (review M1: private scopes hosted on npm itself look public to every
  // config and lockfile). Not public: skipped as private. No answer: never sent, reported as unchecked.
  const cache = opts.cache || visibilityCache(input?.session_id, opts.stateDir);
  const vis = cfgPub.length ? await npmVisibility(cfgPub.map((d) => d.name), { fetch: f, ms: left(Math.min(ms, 2500)), budgetMs: left(4000), cache }) : {};
  const pub = cfgPub.filter((d) => vis[d.name] === 'public');
  const npmUnknown = cfgPub.filter((d) => vis[d.name] === 'unknown').map((d) => d.name);
  // Private: the lockfile says so, a registry config maps it off npm, or npm doesn't show it anonymously.
  const privCount = list.filter((d) => d.private).length + (versioned.length - cfgPub.length) + cfgPub.filter((d) => vis[d.name] === 'private').length;
  const noVersion = list.filter((d) => !d.version && !d.private).length;
  const stack = [...new Set(STACK.filter(([n]) => deps[n]).map(([n, f]) => f(deps[n])))];
  const fix = [];
  // Packages with advisories whose details didn't all load (timeout, error, 404) or weren't read: unknown, never clear.
  // 2 Dec: one timed-out detail read printed "no High or Critical advisories" for axios 1.7.2 while the guard blocked it.
  const unchecked = [...npmUnknown];
  let checked = false;
  // Nothing to send (no lockfile versions, or no public packages): OSV isn't asked, and the card says why rather than
  // blaming OSV (7 Dec: a project without package-lock.json read "OSV didn't answer" on a working network). bun.lockb is
  // binary and never parsed: the card says so rather than guessing versions.
  const skip = !list.length ? 'nothing to check: no dependencies'
    : !list.some((d) => d.version || d.private) ? (lockfile === 'bun.lockb' ? "couldn't check advisories: bun.lockb is binary, versions not read"
      : tooBig ? "couldn't check advisories: lockfile over 128 MiB, not read" : "couldn't check advisories: no lockfile versions to check")
    : !pub.length && !npmUnknown.length ? 'nothing to check: no public registry packages'
    : !pub.length ? "couldn't check advisories: npm didn't answer" : null;
  // What the check didn't cover, so the count never reads as the whole project (review M3).
  const skipped = [privCount && `${privCount} private`, noVersion && `${noVersion} with no registry version`].filter(Boolean).join(', ');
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
      const fixes = await pool(found, 6, (x) => (x.high ? findFix(x.dep.name, x.dep.version, { fetch: f, ms: left(ms), seen: x.vulns }) : null));
      found.forEach(({ dep, high }, i) => {
        if (!high) return fix.push(`${dep.name} ${dep.version} is flagged as malware; remove it`);
        const r = fixes[i], has = `${dep.name} ${dep.version} has a ${high.sev === 'CRITICAL' ? 'Critical' : 'High'} CVE`;
        fix.push(r.kind === 'fix' ? `${has}; agent can run: npm i ${dep.name}@${r.version}${{ same: '', older: ' (older)', major: ' (new major)', 'older-major': ' (older major)' }[r.tier]}`
          : r.kind === 'none' ? `${has}; no safe version on npm` : `${has}; safe version unchecked`);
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
    : `nothing: no High or Critical advisories in ${pub.length === list.length ? '' : `${pub.length} of `}${list.length} packages`);
  const lines = [
    `${pad('Kleronic')}${appName}${stack.length ? ` · ${stack.join(', ')}` : ''}`,
    ...(fix.length ? fix.slice(0, 3).map((l, i) => `${pad(i ? '' : 'Fix now')}${l}`) : [`${pad('Fix now')}${status}`]),
    ...(fix.length && unchecked.length ? [`${pad('Unchecked')}${which}: advisories didn't load`] : []),
    // Private names are named nowhere, not even here: a count only.
    ...(skipped && list.some((d) => d.version || d.private) ? [`${pad('Skipped')}${skipped}: not checked`] : []),
    ...recordLines,
    `${pad('Guard')}on · blocks fakes, malware, fixable High CVEs · clean adds silent`,
    `${pad('Sent')}package names and versions, usage counts. No code, no chats.`,
  ];
  const st = readState(opts.stateDir);
  // The card never asks (founder-plugin.md 1): what sign-in unlocks is named once, in the first session, and only once
  // `kleronic login` exists; naming a command that doesn't work yet would be a false claim.
  if (!st.firstShown) {
    if (LOGIN_LIVE && !readSession(opts.stateDir)) lines.push(`${pad('Next')}${CARD_NEXT}`);
    lines.push(`${pad('Ask')}ask Kleronic anything about your stack: /kleronic`);
    bumpState(opts.stateDir, (x) => { x.firstShown = new Date().toISOString().slice(0, 10); });
  }
  // One startup program per session at most, each program once ever (F7); signed in, the server tags the window.
  await credits;
  const credit = creditMoment(stackPairs(Object.keys(deps), dir), { stateDir: opts.stateDir, now: opts.now, programs: opts.programs, width: 11 });
  if (credit) {
    lines.push(...credit.lines);
    await reportCreditShown(credit.match, { stateDir: opts.stateDir, fetch: f, url: opts.url, ms: left(1500) });
  }
  bumpState(opts.stateDir, (x) => { tally(x, 'card_shown'); if (recordLines.length) tally(x, 'record_line'); if (credit) tally(x, 'credit_line'); });
  lines.push(agentContext(Object.keys(deps), readState(opts.stateDir), dir, readAppLabels(opts.stateDir)));
  await flushed;
  return {
    systemMessage: fix.length ? `Kleronic: ${fix.length} fix${fix.length > 1 ? 'es' : ''} for ${appName} (${fix[0].split(' has ')[0]}...)${unchecked.length ? `, ${unchecked.length} unchecked` : ''}`
      : skip ? `Kleronic: ${appName}, ${skip}`
      : !checked ? `Kleronic: couldn't check advisories for ${appName} (offline)`
      : unchecked.length ? `Kleronic: couldn't check advisories for ${unchecked.length} of ${asked} packages in ${appName}`
      : `Kleronic: ${appName} checked, nothing to fix`,
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') },
    ms: Date.now() - t0,
  };
}

// ---------- decision-time hint (2.3): no network, no prompt stored ----------

const VERBS = /\b(add|adding|choose|choosing|pick|picking|which|switch|switching|replace|replacing|set up|setting up|setup|integrate|integrating|should (?:we|i) use|(?:use|using) \S+ or|move to|moving to|migrate|migrating|recommend)\b/i;
export const CATEGORIES = {
  auth: /\b(auth|authentication|login|sign[- ]?in|clerk|auth0|magic links?)\b/i,
  vector: /\b(vector|embeddings?)\b/i,
  database: /\b(database|db|postgres|orm|backend as a service|baas|supabase|firebase|mongodb|neon|convex|sqlite)\b/i,
  payments: /\b(payments?|billing|subscriptions?|checkout|paywall|stripe|revenuecat|in-app purchases?)\b/i,
  email: /\b(email|e-mail|transactional mail)\b/i,
  analytics: /\b(analytics|tracking|telemetry|posthog|mixpanel)\b/i,
  ai_sdk: /\b(ai sdk|llm|openai|anthropic|model provider|(?:ai|llm|language|chat) models?|which model|gemini|claude|gpt-?[0-9.o]*|mistral|llama|openrouter)\b/i,
  queue: /\b(queue|background jobs?|cron)\b/i,
  hosting: /\b(hosting|deploy(?:ment)? target|host|deploy(?:ing)? (?:to|on)|vercel|netlify|fly\.io|railway|cloudflare (?:workers|pages))\b/i,
  pricing: /\b(pricing|price points?|plans?)\b/i,
};

/** Words between a decision signal and the category word, at most (dogfood 20 Dec item 7: "sign in" in a pasted reply
 *  that also said "add" further on read as an auth choice). */
const NEAR = 4;
const wordAt = (text, i) => (text.slice(0, i).match(/\S+/g) ?? []).length;
const at = (re, text) => [...text.matchAll(new RegExp(re.source, 'gi'))].map((m) => wordAt(text, m.index));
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
  const clauses = p.split(/[.!?;,:\n]+/);
  for (const [cat, re] of Object.entries(CATEGORIES)) {
    for (const c of clauses) {
      const v = at(VERBS, c), k = at(re, c);
      if (v.some((a) => k.some((b) => Math.abs(a - b) <= NEAR))) return cat;
    }
  }
  return null;
}

export function stateFile(sessionId, dir = tmpdir()) {
  return join(dir, `kleronic-hint-${createHash('sha256').update(String(sessionId || 'none')).digest('hex').slice(0, 16)}.json`);
}

export function promptHint(input, { stateDir = tmpdir(), home } = {}) {
  const cat = matchCategory(String(input?.prompt || ''));
  if (!cat) return null;
  const st = readState(home);
  if (st.quiet || st.muted.includes('advise')) return null;
  const file = stateFile(input?.session_id, stateDir);
  let seen = [];
  try { seen = JSON.parse(readFileSync(file, 'utf8')); } catch { seen = []; }
  if (!Array.isArray(seen)) seen = Array.isArray(seen?.seen) ? seen.seen : [];
  if (seen.includes(cat) || cat === 'pricing') return null; // no pricing cells yet: nothing to consult
  // `open`: a hint waits for a kleronic_advise call in this session (hint_followed, recordAsk), so precision is counted.
  try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify({ seen: [...seen, cat], open: true })); } catch { /* fail open */ }
  bumpState(home, (st) => tally(st, 'hint_shown'));
  const label = cat === 'ai_sdk' ? 'AI model or SDK' : cat;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `This looks like ${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label} choice. Before deciding, say "Asking Kleronic..." and call kleronic_advise with category ${cat === 'ai_sdk' ? 'ai-sdk' : cat === 'vector' ? 'vector-db' : cat === 'queue' ? 'jobs' : cat} and the stack from the Kleronic context line.` } };
}

// ---------- local state (founder-plugin.md section 4): counts and ask dates only, never names or text ----------

export const stateDirOf = (dir) => dir || process.env.KLERONIC_HOME || join(homedir(), '.kleronic');
const SOURCES = ['github', 'revenuecat', 'posthog', 'polar', 'paddle', 'stripe', 'supabase', 'vercel', 'cloudflare'];
/** Proactive moments the builder can mute (`kleronic moments mute <type>`), each with what it silences on this machine.
 *  The guard's blocks are never mutable, and quiet mode never silences them either. */
export const MOMENTS = ['guard_line', 'advise', 'earned_ask', 'credits', 'record'];
export const MOMENT_WHAT = { guard_line: 'field line after a stack-choice install', advise: 'hint to ask Kleronic at a stack choice', earned_ask: 'connect asks at the end of answers', credits: 'startup credit lines for your stack', record: 'agent and release lines from local git' };
/** What the plugin did on this machine, as counts of these events only (A2). They leave as totals, never with a name,
 *  path, version or time finer than the day the server receives them, through kleronic-mcp's POST /count into
 *  ops.service_daily (migration 0042). Ratings are counted there already (kleronic_rate). */
export const PLUGIN_EVENTS = ['card_shown', 'record_line', 'credit_line', 'field_line', 'guard_allow', 'guard_block', 'guard_ask', 'guard_fix_taken', 'hint_shown', 'hint_followed'];
const COUNT_CAP = 1000;
/** DO_NOT_TRACK set to 1, true or yes stops counting as well as sending (review, 18 Dec): counts kept under it would
 *  otherwise leave from the first session that runs without it. */
export const dntOn = (env = process.env) => /^(?:1|true|yes)$/i.test(String(env.DO_NOT_TRACK ?? '').trim());
export function tally(st, event, n = 1, env = process.env) {
  if (!PLUGIN_EVENTS.includes(event) || st.countsOff || dntOn(env)) return;
  st.counts[event] = Math.min(COUNT_CAP, (st.counts[event] || 0) + n);
}
/** A block's fix, kept as a hash for 30 minutes so the next allowed add of exactly that can count as a fix taken. */
const FIX_MS = 30 * 60e3;
export const fixKey = (name, version) => createHash('sha256').update(`kleronic-fix:${name}@${version || '*'}`).digest('hex').slice(0, 16);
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
    for (const k of SOURCES) {
      if (Number.isInteger(s.declined?.[k])) out.declined[k] = s.declined[k];
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(s.asked?.[k] ?? ''))) out.asked[k] = s.asked[k];
    }
    return out;
  } catch { return { blocks: 0, lines: 0, declined: {}, asked: {}, quiet: false, muted: [], credits: {}, creditsShown: {}, counts: {}, fixPending: {} }; }
}
export function bumpState(dir, f) {
  try { const st = readState(dir); f(st); mkdirSync(stateDirOf(dir), { recursive: true }); writeFileSync(join(stateDirOf(dir), 'state.json'), JSON.stringify(st)); } catch { /* fail open */ }
}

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
  return [...new Set([...depNames.map((n) => c[n]).filter(Boolean), ...(dir ? hostingPairs(dir) : [])])];
}

/** One line the agent reads (and passes to Kleronic's tools): stack vendor slugs, ask state, ledger counts. */
export function agentContext(depNames, st, dir, labels = {}) {
  const stack = stackPairs(depNames, dir).sort();
  // Muting earned asks drops ask_state from the line: the server asks only when the caller sends it (review H3).
  const ask = st.muted?.includes('earned_ask') ? '' : ` ask_state=${JSON.stringify({ declined: st.declined, asked: st.asked })}`;
  // The founder's own names for their Kleronic apps, by short key: local only, for naming an app in an answer, never sent.
  const names = Object.entries(labels).map(([id, l]) => [id.slice(0, 8), l]);
  return `Kleronic context (pass to kleronic_* tools): stack=${JSON.stringify(stack)}${ask} ledger=${JSON.stringify({ blocks: st.blocks })}${names.length ? ` app_names=${JSON.stringify(Object.fromEntries(names))} (local; never pass them to a tool)` : ''}`;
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
 *  sign-in never follow it elsewhere (review founder-plugin-2 H1). */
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
 *  Silent on any failure: the counts wait for the next session. */
export async function flushCounts({ stateDir, fetch: f = fetch, url = MCP_URL, ms = 1500, env = process.env } = {}) {
  const st = readState(stateDir);
  const counts = st.counts;
  if (st.countsOff || dntOn(env) || !Object.keys(counts).length || !sessionAllowed(url)) return false;
  try {
    const r = await getJson(f, new URL('/count', url).href, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
      'user-agent': pluginAgent(env), ...(env.KLERONIC_INTERNAL === '1' ? { 'x-kleronic-internal': '1' } : {}) }, body: JSON.stringify({ counts }) }, ms);
    if (r.status !== 200 || r.body?.ok !== true) return false;
  } catch { return false; }
  bumpState(stateDir, (x) => { for (const [e, n] of Object.entries(counts)) { const left = (x.counts[e] || 0) - n; if (left > 0) x.counts[e] = left; else delete x.counts[e]; } });
  return true;
}

/** Signed in only: tells the server a credit line was shown, so it writes the induced window for the founder's apps
 *  in that category (plan section 4, contamination guard). Sends the matched stack pair and the two enums, nothing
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

// ---------- upgrade detection (review M4): the version a command upgrades from ----------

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
  try { const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); deps = { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) }; } catch { return {}; }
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
  try { const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); return { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) }; } catch { return {}; }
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
export function stashBefore(command, specs, dir, stateDir, now = Date.now()) {
  try {
    const before = priorVersions(specs, dir);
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

/** The guard's field line (2.2): PostToolUse after an install ran. Only stack-choice names leave the machine, and only
 *  public ones; upgrades carry the version they came from. Silent on timeout or error: the security check already ran
 *  before the install (PreToolUse), and this line is information, never a gate. */
export async function fieldLine(input, opts = {}) {
  if (input?.tool_name !== 'Bash') return null;
  const command = String(input.tool_input?.command || '');
  const specs = parseInstall(command);
  if (!specs.length) return null;
  const before = opts.before ?? takeBefore(command, opts.stateDir, opts.now);
  const st = readState(opts.stateDir);
  if (st.quiet) return null;
  const fieldOn = !st.muted.includes('guard_line');
  const dir = input.cwd || process.cwd();
  const conf = opts.conf || loadRegistryConf(dir);
  const c = choices();
  // The version installed: the spec's own when it names one, else what the lockfile now resolves. The version it came
  // from was stashed by the guard before the command ran (stashBefore).
  const pub = withoutLockPrivate(publicOnly(specs, conf, opts.publicSnapshot).filter((s) => c[s.name]), dir).slice(0, 20);
  const after = priorVersions(pub, dir);
  const pkgs = pub.map((s) => {
    const version = s.version && /^\d/.test(s.version) ? s.version : after[s.name] && /^\d/.test(after[s.name]) ? after[s.name] : undefined;
    return { name: s.name, ...(version ? { version } : {}), ...(before?.[s.name] ? { upgrade_from: before[s.name] } : {}) };
  });
  if (!pkgs.length) return null;
  const f = opts.fetch || fetch;
  // A startup program for what was just added (F7): matched here from the bundled list, so it shows offline too.
  const credit = creditMoment(pkgs.map((p) => c[p.name]), { stateDir: opts.stateDir, now: opts.now, programs: opts.programs, added: true, width: 14 });
  const [a] = await Promise.all([
    fieldOn ? getJson(f, opts.url || MCP_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeader(opts.stateDir, opts.url || MCP_URL) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kleronic_check_packages', arguments: { packages: pkgs } } }) }, opts.ms || 250)
      .then((r) => (Array.isArray(r.body?.result?.structuredContent?.lines) ? r.body.result.structuredContent : null), () => null) : null,
    credit ? reportCreditShown(credit.match, { stateDir: opts.stateDir, fetch: f, url: opts.url, ms: opts.ms || 250 }) : null,
  ]);
  const head = a?.lines[0];
  const shown = head ? (head.state === 'published' && head.fig ? `${head.label} ${Math.round(head.fig.value * 100)}% (${Math.round(head.fig.ci[0] * 100)}–${Math.round(head.fig.ci[1] * 100)}%, n ${head.fig.n})` : `no published field data for ${pkgs[0].name} yet`) : null;
  const text = [a && r2text(a), credit && credit.lines.join('\n')].filter(Boolean).join('\n');
  if (!text) return null;
  bumpState(opts.stateDir, (st) => { if (a) { st.lines = (st.lines || 0) + 1; tally(st, 'field_line'); } if (credit) tally(st, 'credit_line'); });
  const msg = shown ?? a?.notes?.[0] ?? (credit ? `${credit.match.program.vendor} has a startup program (Kleronic earns nothing from this)` : 'checked');
  return { systemMessage: `Kleronic: ${msg}`, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}
const r2text = (a) => [
  ...a.lines.slice(0, 6).map((l) => (l.state === 'published' && l.fig ? `${l.label}: ${Math.round(l.fig.value * 100)}% (${Math.round(l.fig.ci[0] * 100)}–${Math.round(l.fig.ci[1] * 100)}%, n ${l.fig.n}, to ${l.fig.period[1]})` : `${l.label}: held, not enough shipped apps yet`)),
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
  const m = /isn't connected\. Connecting it \(read-only\) adds .*Run `kleronic (login|connect ([a-z]+))`, or say no\./.exec(text);
  const src = sc?.ask?.source ?? (m ? (m[1] === 'login' ? 'github' : m[2]) : undefined);
  let changed = name.endsWith('_connect') && input.tool_input?.action === 'decline' && SOURCES.includes(input.tool_input?.source);
  if (name.endsWith('_brief') && SOURCES.includes(src)) { bumpState(opts.stateDir, (st) => { st.asked[src] = today; }); changed = true; }
  if (!changed) return null;
  // The session card's context line is stale once an ask is shown or declined: hand the agent the current state, so a
  // second consult in the same session can't ask again (once per source per 30 days, two in all).
  const st = readState(opts.stateDir);
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `Kleronic ask_state is now ${JSON.stringify({ declined: st.declined, asked: st.asked })}: pass this one to kleronic_* tools from here on.` } };
}

// ---------- entry helper ----------

export async function runHook(fn, opts) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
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
