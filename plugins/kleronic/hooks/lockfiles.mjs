// Exact installed versions from a JS project's lockfile: package-lock.json / npm-shrinkwrap.json (v1 to v3),
// pnpm-lock.yaml (v5 to v9), yarn.lock (classic v1 and berry), bun.lock (text). bun.lockb is binary and is never read:
// the caller is told so, and says so plainly. No dependencies: each format gets a small line or JSON reader.
// Only package names and versions are kept, plus one yes/no per package when the lockfile shows it came from a registry
// other than the public npm one (so that name never leaves the machine). Nothing else in the file is returned.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { alternatives, crowded, readJson, readPlain, refused, there, wildPath } from './safe.mjs';

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
// The public registry and the public mirrors that only copy it (lib.mjs PUBLIC_NPM).
const PUBLIC_URL = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com|npmjs\.com|npmmirror\.com|npm\.taobao\.org)\//;
const EXACT = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,60})?$/;
const MAX_UP = 12;
/** Lockfiles past this size aren't read (no versions, so nothing is sent and the card says so); configs past 256 KiB
 *  count as pointing off the public registry (lib.mjs). Every reader below is linear in the file's size. */
const MAX_LOCK_BYTES = 32 * 1024 * 1024;

/** The workspace globs a folder declares (package.json "workspaces", array or { packages }, and pnpm-workspace.yaml's
 *  packages list), or null when it declares none. */
export const workspaceGlobs = (d) => {
  const globs = [];
  let declared = false;
  try {
    const ws = readJson(join(d, 'package.json'))?.workspaces;
    const list = Array.isArray(ws) ? ws : Array.isArray(ws?.packages) ? ws.packages : null;
    if (ws) declared = true;
    if (list) globs.push(...list.filter((g) => typeof g === 'string'));
  } catch { /* no package.json */ }
  if (existsSync(join(d, 'pnpm-workspace.yaml'))) {
    declared = true;
    let inPkgs = false;
    for (const line of (readPlain(join(d, 'pnpm-workspace.yaml')) ?? '').split(/\r?\n/)) {
      if (/^\S/.test(line)) { inPkgs = /^packages\s*:/.test(line); continue; }
      const m = inPkgs && /^\s+-\s+(.+)$/.exec(line);
      if (m) globs.push(unquote(m[1]));
    }
  }
  return declared ? globs : null;
};
/** Whether `rel` is one of the workspace's members: it matches a glob and no "!" exclusion. */
const isMember = (globs, rel) => {
  const hit = (g) => (alternatives(g.replace(/^\.\//, '')) ?? []).some((x) => wildPath(x, rel)), some = globs.slice(0, 1000);
  return some.some((g) => !g.startsWith('!') && hit(g)) && !some.some((g) => g.startsWith('!') && hit(g.slice(1)));
};
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };
export const LOCK_TOOL = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
const apart = (d) => /^\s*shared-workspace-lockfile\s*=\s*false/m.test(readPlain(join(d, '.npmrc')) ?? '') || /^sharedWorkspaceLockfile\s*:\s*false/m.test(readPlain(join(d, 'pnpm-workspace.yaml')) ?? '');
/** The tool a folder's package.json pins, or undefined. */
export function pinOf(d) {
  const j = readJson(join(d, 'package.json')), p = /^([a-z]+)@/.exec(String(j?.packageManager ?? ''))?.[1] ?? [j?.devEngines?.packageManager].flat()[0]?.name;
  return typeof p === 'string' ? p : undefined;
}
/** How each tool is called where a project is installed: a CI step, an image, a host's settings. `npm i -g pnpm` only fetches a tool. */
const INSTALLS = { npm: /\bnpm (?:ci|install|i)\b(?![^\n&;|]* (?:-g|--global)\b)/, pnpm: /\bpnpm (?:i|install|fetch)\b/, yarn: /\byarn(?: install| --|\s*(?:$|["'&;|]))/m, bun: /\bbun (?:i|install|ci)\b/ };
const RUNS = Object.fromEntries(['npm', 'pnpm', 'yarn', 'bun'].map((t) => [t, new RegExp(`(?:^|[\\s&;|])${t} (?:run|ci|install|exec|--filter|-r|build|test|dev|lint|add)\\b`)]));
let used0 = { key: '', tool: undefined };
/** With lockfiles of several tools in `d`: the one of them CI installs with, else the one the scripts call; undefined when that is none or more than one. */
function usedIn(d, found) {
  const key = [d, ...['package.json', ...found].map((f) => mtime(join(d, f)))].join('|');
  if (used0.key === key) return used0.tool;
  const have = [...new Set(found.map((f) => LOCK_TOOL[f]))], only = (text, how) => { const hit = have.filter((t) => how[t].test(text)); return hit.length === 1 ? hit[0] : undefined; };
  const read = (at, names) => names.slice(0, 40).map((n) => readPlain(join(at, n), 256 << 10) ?? '').join('\n'), list = (at, re) => { try { return readdirSync(at).filter((n) => re.test(n)); } catch { return []; } };
  const texts = [];
  for (let at = d, i = 0; i < MAX_UP; at = dirname(at), i++) {
    texts.push(read(at, list(at, /^(?:(?:[\w.-]+\.)?Dockerfile(?:\.[\w.-]+)?|vercel\.json|netlify\.toml|render\.yaml|railway\.(?:json|toml)|nixpacks\.toml|\.gitlab-ci\.yml|Procfile)$/i)), read(join(at, '.github', 'workflows'), list(join(at, '.github', 'workflows'), /\.ya?ml$/)));
    if (existsSync(join(at, '.git')) || dirname(at) === at) break;
  }
  const tool = only(texts.join('\n').replace(/^\s*#.*$/gm, ''), INSTALLS) ?? only(Object.values(readJson(join(d, 'package.json'))?.scripts ?? {}).filter((x) => typeof x === 'string').join('\n'), RUNS);
  used0 = { key, tool };
  return tool;
}

/** The lockfile that governs `dir`: its own, else the nearest workspace root's above it that lists `dir` as a member,
 *  never past the repo root (.git). A workspace's own comes before one left behind in a member: every tool installs a member from the
 *  top's (26 Dec: a stray package-lock.json in a pnpm workspace had the wrong version of fastify). Several in one folder: the package.json
 *  "packageManager" field's, else that of the one tool CI or the scripts use, else the most recently written with the rest in `others`,
 *  as nothing says which counts; the text bun.lock over bun.lockb. Returns
 *  { file, kind, rel, others? } with rel the project's path from the lockfile's folder ('' at the root). */
export function findLockfile(dir) {
  const start = resolve(dir);
  let d = start, own = null;
  for (let i = 0; i < MAX_UP; i++) {
    const rel = relative(d, start).split(sep).join('/');
    const globs = d === start ? null : workspaceGlobs(d);
    // A folder above the project counts only when its workspace lists the project: an unrelated or excluded folder
    // under a monorepo isn't installed from the root lockfile, and its versions there would be someone else's.
    if (d === start || (globs && isMember(globs, rel))) {
      const found = LOCKFILES.filter((f) => there(join(d, f)));
      if (found.length) {
        const several = new Set(found.map((f) => LOCK_TOOL[f])).size > 1, pm = several ? pinOf(d) ?? usedIn(d, found) : null;
        const pref = pm ? found.filter((f) => LOCK_TOOL[f] === pm) : [];
        const pool = pref.length ? pref : found;
        let pick = pool.reduce((a, b) => (mtime(join(d, b)) > mtime(join(d, a)) ? b : a));
        if (pick === 'bun.lockb' && found.includes('bun.lock')) pick = 'bun.lock';
        const others = several && !pref.length ? found.filter((f) => LOCK_TOOL[f] !== LOCK_TOOL[pick] && !(f === 'bun.lockb' && found.includes('bun.lock'))).map((f) => ({ file: join(d, f), kind: f, rel })) : [];
        const one = { file: join(d, pick), kind: pick, rel, ...(others.length ? { others } : {}) };
        // pnpm can be told to keep a lockfile in each member instead of one at the top.
        if (d !== start) return own?.kind === 'pnpm-lock.yaml' && apart(d) ? own : one;
        own = one;
      }
    }
    if (existsSync(join(d, '.git')) || dirname(d) === d) return own;
    d = dirname(d);
  }
  return null;
}

/** npm alias specs ("npm:other@^1") install a package under another name: its version isn't this name's, so skip it. */
const aliasOf = (range) => /^npm:(@?[^@\s]+)@/.exec(String(range))?.[1];
/** The package a listed name stands for: another one for an alias. */
const realOf = (n, range) => (/^npm:(?![\dv^~<>=*])((?:@[^/@\s]+\/)?[^/@\s]+)(?:@|$)/.exec(String(range))?.[1] ?? n);
/** Whether a package.json spec installs from the registry: a semver range or a dist-tag (or an npm: alias of the same
 *  name). Any protocol (workspace:, file:, link:, git+ssh:, github:, https:, patch:, portal:), a path (./x, ../x, ~/x,
 *  /x), GitHub shorthand (owner/repo) and a tarball (x.tgz) are not: their names never leave the machine. */
export function registrySpec(name, range) {
  const r = String(range ?? '').trim();
  if (r.startsWith('npm:')) return aliasOf(r) === name && registrySpec(name, r.slice(4 + name.length + 1));
  return r.length <= 200 && !/[:/\\]/.test(r) && !/^\./.test(r) && !/\.(?:tgz|tar|tar\.gz)$/i.test(r);
}
const exact = (v) => {
  const s = String(v ?? '').replace(/^['"]|['"]$/g, '').replace(/\(.*$/, '').replace(/_.*$/, '').trim();
  return EXACT.test(s) && !s.endsWith('-use.local') ? s : undefined;
};

/** Installed versions for the dependencies in `deps` ({ name: range } from the project's package.json).
 *  Returns { kind, versions: { name: version }, private: [names the lockfile resolved from a non-public registry] },
 *  kind null when there is no lockfile; 'bun.lockb' with no versions when only the binary lockfile exists; and
 *  tooBig: true, with no versions, when the lockfile is past MAX_LOCK_BYTES and wasn't read. */
export function lockVersions(dir, deps) { const { open: _o, ...out } = lockSays(dir, deps); return out; }
/** The same, with `open`: the names it says came from public npm. */
export function lockSays(dir, deps) {
  const { got, ...read } = readLock(dir, deps), out = { ...read, open: [] };
  for (const [n, g] of Object.entries(got)) {
    if (g.public) out.open.push(realOf(n, deps[n]));
    if (g.private) out.private.push(n);
    else if (exact(g.version)) out.versions[n] = exact(g.version);
  }
  return out;
}
/** Which of `names` the project's lockfile says it got from public npm. Only npm, yarn 1 and bun lockfiles write that down. */
/** The versions each lockfile beside the chosen one has, where nothing says which counts: [{ kind, versions }]. */
export const otherLocks = (dir, deps) => (findLockfile(dir)?.others ?? []).map((lf) => ({ kind: lf.kind, versions: Object.fromEntries(Object.entries(readLock(dir, deps, lf).got).map(([n, g]) => [n, g.version ?? null]).filter(([, v]) => EXACT.test(String(v)))) }));
export const lockPublic = (dir, names) => Object.entries(readLock(dir, Object.fromEntries(names.map((n) => [n, '']))).got).filter(([, g]) => g.public).map(([n]) => n);

/** Yarn 2 and later write where a package came from only when it isn't the registry's usual address: `name@npm:1.0.0::__archiveUrl=https%3A...`. */
const MARK = '__archiveUrl=', TOKEN_MAX = 1000;
/** Each of those in a text: [name, address], the name '' where it can't be read. Looked for by its mark, so its cost is the text's length
 *  (26 Dec: one pattern for the whole of it took minutes on a long line). */
function* archives(text) {
  for (let i = text.indexOf(MARK); i >= 0;) {
    let from = i;
    while (from > 0 && i - from < TOKEN_MAX && !/[\s"]/.test(text[from - 1])) from--;
    const before = text.slice(from, i), at = before.indexOf('@npm:'), url = /^[^\s"&]*/.exec(text.slice(i + MARK.length, i + MARK.length + 4 * TOKEN_MAX))[0];
    const name = at > 0 && before.indexOf('::', at) > 0 ? before.slice(0, at) : '';
    if (url) yield [/^(?:@[^/@]+\/)?[^/@]+$/.test(name) ? name : '', url];
    i = text.indexOf(MARK, i + MARK.length + url.length);
  }
}
const decoded = (t) => { try { return decodeURIComponent(t); } catch { return t; } };

/** Whether what is installed already came from a registry that isn't public npm: { file, all, scopes }. `all`: a package with no scope did;
 *  else only the scopes named. A git repo or a lone archive is no registry. null when nothing says so. */
export function lockHosts(dir) {
  // Every lockfile there is, not only the one that decides versions: any of them may say a name is private.
  const main = findLockfile(dir), at = [...new Set([resolve(dir), ...(main ? [dirname(main.file)] : [])])];
  const all = at.flatMap((d) => LOCKFILES.map((f) => ({ file: join(d, f), kind: f })).filter((x) => there(x.file))).map(hostsIn).filter(Boolean);
  return all.length ? { file: all[0].file, all: all.some((x) => x.all), scopes: new Set(all.flatMap((x) => [...x.scopes])) } : null;
}
function hostsIn(lf) {
  if (lf.kind === 'bun.lockb') return null;
  const text = lockText(lf), scopes = new Set();
  let all = false;
  if (typeof text !== 'string') return null;
  const put = (p) => { if (p.startsWith('@')) scopes.add(p.split(/\/|%2f/i)[0]); else all = true; };
  for (const [n, u] of archives(text)) if (privateSrc(decoded(u))) put(n);
  for (const m of text.matchAll(/https?:\/\/[^\s"',)}]{1,1000}/g)) {
    if (PUBLIC_URL.test(m[0])) continue;
    const p = /\/((?:@[^/]+(?:\/|%2f))?[^/@]+)\/-\/[^/]*[^/]/i.exec(m[0])?.[1] ?? /^https?:\/\/npm\.pkg\.github\.com\/download\/((?:@[^/]+\/)?[^/]+)\//.exec(m[0])?.[1];
    if (p) put(p);
  }
  return all || scopes.size ? { file: lf.file, all, scopes } : null;
}
/** The last lockfile read, so one check doesn't read it again for each question. */
let read0 = { key: '', at: '', text: null };
function lockText(lf) {
  if (read0.key !== lf.file) read0 = { key: lf.file, at: '', text: null };
  const at = `${mtime(lf.file)}`;
  if (read0.at !== at) read0 = { key: lf.file, at, text: readPlain(lf.file, MAX_LOCK_BYTES) };
  if (read0.text && crowded(read0.text)) read0.text = null;
  if (read0.text === null) refused.add(lf.file);
  return read0.text;
}
function readLock(dir, deps, lf = findLockfile(dir)) {
  const out = { kind: lf?.kind ?? null, versions: {}, private: [], got: {} };
  if (!lf || lf.kind === 'bun.lockb') return out;
  // Workspace, local, git and tarball specs aren't registry packages; npm aliases install another name.
  const names = Object.keys(deps || {}).filter((n) => registrySpec(n, deps[n]) || realOf(n, deps[n]) !== n);
  if (!names.length) return out;
  const text = lockText(lf);
  if (typeof text !== 'string') return { ...out, tooBig: true };
  const read = { 'package-lock.json': npmLock, 'npm-shrinkwrap.json': npmLock, 'pnpm-lock.yaml': pnpmLock, 'yarn.lock': yarnLock, 'bun.lock': bunLock }[lf.kind];
  try { const got = read(text, names, deps, lf.rel); out.got = Object.fromEntries(names.filter((n) => got[n]).map((n) => [n, got[n]])); } catch { /* not a lockfile this reads */ }
  return out;
}

/** A lockfile's record of where a package came from, when it isn't the public npm registry: another registry, a git
 *  remote (git+ssh:, github:), a local file or folder (file:, ../x). Any such source makes the name private. */
const privateSrc = (u) => typeof u === 'string' && u !== '' && !PUBLIC_URL.test(u);
const publicSrc = (u) => typeof u === 'string' && PUBLIC_URL.test(u);

// ---------- package-lock.json / npm-shrinkwrap.json ----------

/** The last lockfile parsed: a workspace's folders all read the one at its root. */
let json0 = { text: null, j: null };
function npmLock(text, names, deps, rel) {
  if (json0.text !== text) json0 = { text, j: JSON.parse(text) };
  const { j } = json0;
  const out = {};
  // A workspace member has its own entry under "packages"; a folder without one isn't installed from this lockfile.
  if (rel && !(j.packages && typeof j.packages[rel] === 'object')) return out;
  for (const n of names) {
    const e = (j.packages && ((rel && j.packages[`${rel}/node_modules/${n}`]) || j.packages[`node_modules/${n}`])) || (!rel && j.dependencies?.[n]);
    if (!e || typeof e !== 'object') continue;
    // Lockfile version 1 writes an alias as its version: `npm:lodash@4.17.20`.
    const real = realOf(n, deps[n]), old = /^npm:(.+)@([^@]+)$/.exec(e.version);
    if ((e.name ?? old?.[1] ?? n) !== real) continue;
    if (e.link) { out[n] = { private: true }; continue; }
    out[n] = { version: old ? old[2] : e.version, private: privateSrc(e.resolved), public: publicSrc(e.resolved) };
  }
  return out;
}

// ---------- pnpm-lock.yaml ----------

const SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);
export function unquote(s) {
  const t = String(s ?? '').trim();
  if (t.length > 1 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1);
  // A quoted value with a comment after it.
  const q = /^(?:"([^"]*)"|'([^']*)')\s+#/.exec(t);
  if (q) return q[1] ?? q[2];
  const h = t.search(/\s#/);
  return (h < 0 ? t : t.slice(0, h)).trim();
}
/** One block-YAML line as { depth (spaces), key, val }, or null. Hand-scanned, not one regex: a backtracking pattern
 *  took quadratic time on a long run of spaces, and a crafted lockfile could hang the session hook. */
export function yamlKey(line) {
  const ind = line.length - line.replace(/^ +/, '').length;
  const rest = line.slice(ind);
  let key, after;
  if (rest[0] === "'" || rest[0] === '"') {
    const q = rest[0];
    let j = 1;
    for (; j < rest.length; j++) {
      if (q === "'" && rest[j] === "'") { if (rest[j + 1] === "'") { j++; continue; } break; }
      if (q === '"' && rest[j] === '\\') { j++; continue; }
      if (q === '"' && rest[j] === '"') break;
    }
    if (j >= rest.length || rest[j + 1] !== ':') return null;
    key = unquote(rest.slice(0, j + 1));
    after = rest.slice(j + 2);
  } else {
    const c = rest.search(/:(?:\s|$)/);
    if (c <= 0 || rest[0] === '#') return null;
    key = rest.slice(0, c).trim();
    after = rest.slice(c + 1);
  }
  const v = after.trim();
  return { depth: ind, key, val: v === '' || v.startsWith('#') ? undefined : unquote(v) };
}
/** "name@1.2.3", "/name@1.2.3(peer)" (v6), "/@scope/name/1.2.3_peer" (v5) or "@scope/name@https://..." to its name. */
const pnpmKeyName = (k) => /^\/?(@[^/@]+\/[^/@(]+|[^/@(]+)[@/]/.exec(k)?.[1];

/** Walks the keys before `packages:` (importers, or the v5/v6 single-project sections) by indentation. Lockfile v6 to
 *  v9 write `name: { specifier, version }`; v5 writes `name: version`. Peer suffixes ("1.2.3(react@18.2.0)") are cut. */
function pnpmLock(text, names, deps, rel) {
  const want = new Set(names);
  const importer = rel || '.';
  const found = { root: {}, importer: {} };
  const priv = new Set();
  const path = [];
  let section = '';
  let pkg;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line) || /^\s*-/.test(line)) continue;
    // `packages:` records where each package came from when it isn't the configured registry: a tarball URL, a git
    // repo or a local directory. Such a source makes the name private, whatever the registry configs say.
    if (section === 'packages') {
      if (/^\S/.test(line)) { section = ''; } else {
        if (/^ {2}\S/.test(line)) { const k = yamlKey(line); pkg = k ? pnpmKeyName(k.key) : undefined; continue; }
        const t = /\btarball:\s*['"]?([^\s,'"}]+)/.exec(line);
        if (pkg && ((t && privateSrc(t[1])) || /\b(?:type:\s*['"]?git\b|directory:|repo:)/.test(line))) priv.add(pkg);
        continue;
      }
    }
    const m = yamlKey(line);
    if (!m) continue;
    const depth = m.depth / 2;
    if (!Number.isInteger(depth)) continue;
    const key = m.key;
    if (depth === 0) section = key;
    if (depth === 0 && (key === 'packages' || key === 'snapshots')) continue;
    if (section === 'snapshots') continue;
    path.length = depth;
    path[depth] = key;
    const val = m.val;
    // [section, name] or [section, name, version] at the top (single project, v5/v6)
    if (SECTIONS.has(path[0]) && want.has(path[1])) {
      if (depth === 1 && val !== undefined) found.root[path[1]] = val;
      else if (depth === 2 && key === 'version' && val !== undefined) found.root[path[1]] = val;
    }
    // [importers, <importer>, section, name] or [... name, version]
    if (path[0] === 'importers' && path[1] === importer && SECTIONS.has(path[2]) && want.has(path[3])) {
      if (depth === 3 && val !== undefined) found.importer[path[3]] = val;
      else if (depth === 4 && key === 'version' && val !== undefined) found.importer[path[3]] = val;
    }
  }
  const src = Object.keys(found.importer).length ? found.importer : importer === '.' ? found.root : {};
  return Object.fromEntries(Object.entries(src).map(([n, v]) => { const real = realOf(n, deps[n]), at = String(v).replace(/^\//, ''); return [n, priv.has(real) ? { private: true } : { version: real !== n && at.startsWith(real) ? at.slice(real.length + 1) : v }]; }));
}

// ---------- yarn.lock (classic v1 and berry) ----------

/** Entries are a header of comma-separated descriptors ("name@range", berry "name@npm:range") at column 0, then
 *  `version "x"` (classic) or `version: x` (berry) indented below it. A dependency's version is its own descriptor's;
 *  when the range isn't found as written, a name with exactly one npm version in the file has that one. */
function yarnLock(text, names, deps) {
  const want = new Set(names);
  const byDesc = new Map();
  const byName = new Map();
  let descs = null;
  let cur = null;
  const close = () => {
    if (!descs || !cur?.version) return;
    for (const d of descs) {
      byDesc.set(d, cur);
      const at = d.indexOf('@', 1);
      const name = d.slice(0, at);
      const range = d.slice(at + 1);
      if (!want.has(name) || !registrySpec(name, range.replace(/^npm:(?!@?[^@\s]+@)|^catalog:.*/, ''))) continue;
      if (!byName.has(name)) byName.set(name, new Map());
      byName.get(name).set(cur.version, cur);
    }
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      close();
      descs = null; cur = null;
      if (!line.endsWith(':') || line.startsWith('__metadata')) continue;
      descs = line.slice(0, -1).split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
      cur = {};
      continue;
    }
    if (!cur || !/^ {2}\S/.test(line)) continue;
    // Some tools that write this file for yarn put its keys in quotes too (25 Dec: one read as having no versions).
    const v = /^ {2}"?version"?:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (v) { cur.version = v[1]; continue; }
    const r = /^ {2}"?resolved"?:?\s+"?([^"\s]+)"?/.exec(line);
    if (r) { cur.private = privateSrc(r[1]); cur.public = publicSrc(r[1]); }
    // Berry writes `resolution: "name@npm:1.2.3"` for a registry package; any other protocol (git, https tarball,
    // file, link, portal, exec) isn't one.
    const b = /^ {2}resolution:\s+"?([^"\s]+)"?/.exec(line);
    if (b) { const at = b[1].indexOf('@', 1); if (!b[1].startsWith('npm:', at + 1)) cur.private = true; const [a] = archives(b[1]); if (a) { cur.private = privateSrc(decoded(a[1])); cur.public = !cur.private; } }
  }
  close();
  const out = {};
  for (const n of names) {
    const range = String(deps[n]);
    const hit = byDesc.get(`${n}@${range}`) || byDesc.get(`${n}@npm:${range}`)
      || (byName.get(n)?.size === 1 ? [...byName.get(n).values()][0] : undefined);
    if (hit) out[n] = { version: hit.version, private: !!hit.private, public: !!hit.public };
  }
  return out;
}

// ---------- bun.lock (text; JSON with trailing commas) ----------

/** JSONC to JSON: drops comments and trailing commas outside strings. */
export function jsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1); i = j; continue;
    }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) break; i++; continue; }
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

/** `packages` maps a key to ["name@version", registry, info, integrity]; a workspace's own copy of a package sits under
 *  "<workspace name>/<name>" and wins over the hoisted "<name>". A non-empty registry that isn't npm's is private, and
 *  so is any entry whose version is a protocol or path (`name@git+ssh://...`, `name@github:...`, `name@file:...`,
 *  `name@workspace:...`) rather than a plain version. */
function bunLock(text, names, deps, rel) {
  const j = JSON.parse(jsonc(text));
  const ws = j.workspaces?.[rel || '']?.name;
  const out = {};
  if (rel && !ws) return out; // not a workspace member: not installed from this lockfile
  for (const n of names) {
    const e = (ws && j.packages?.[`${ws}/${n}`]) || j.packages?.[n];
    if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
    const real = realOf(n, deps[n]);
    if (e[0].startsWith(`${real}@`) && /[:/\\]/.test(e[0].slice(real.length + 1))) { out[n] = { private: true }; continue; }
    const at = e[0].lastIndexOf('@');
    if (at <= 0 || e[0].slice(0, at) !== real) continue;
    out[n] = { version: e[0].slice(at + 1), private: typeof e[1] === 'string' ? privateSrc(e[1]) : true, public: publicSrc(e[1]) };
  }
  return out;
}
