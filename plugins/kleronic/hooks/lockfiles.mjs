// Exact installed versions from a JS project's lockfile: package-lock.json / npm-shrinkwrap.json (v1 to v3),
// pnpm-lock.yaml (v5 to v9), yarn.lock (classic v1 and berry), bun.lock (text). bun.lockb is binary and is never read:
// the caller is told so, and says so plainly. No dependencies: each format gets a small line or JSON reader.
// Only package names and versions are kept, plus one yes/no per package when the lockfile shows it came from a registry
// other than the public npm one (so that name never leaves the machine). Nothing else in the file is returned.

import { existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { alternatives, crowded, readJson, readPlain, refused, there, wildPath } from './safe.mjs';

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
// The public registry and the public mirrors that only copy it (lib.mjs PUBLIC_NPM, review M5).
const PUBLIC_URL = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com|npmjs\.com|npmmirror\.com|npm\.taobao\.org)\//;
const EXACT = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,60})?$/;
const MAX_UP = 12;
/** Lockfiles past this size aren't read (no versions, so nothing is sent and the card says so); configs past 256 KiB
 *  count as pointing off the public registry (lib.mjs). Every reader below is linear in the file's size. */
const MAX_LOCK_BYTES = 32 * 1024 * 1024;

/** The workspace globs a folder declares (package.json "workspaces", array or { packages }, and pnpm-workspace.yaml's
 *  packages list), or null when it declares none. */
const workspaceGlobs = (d) => {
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
const BY_MANAGER = { npm: ['package-lock.json', 'npm-shrinkwrap.json'], pnpm: ['pnpm-lock.yaml'], yarn: ['yarn.lock'], bun: ['bun.lock', 'bun.lockb'] };

/** The lockfile that governs `dir`: its own, else the nearest workspace root's above it that lists `dir` as a member,
 *  never past the repo root (.git). Several in one folder: the package.json "packageManager" field's, else the most
 *  recently written (a project that moved package manager), the text bun.lock over bun.lockb. Returns
 *  { file, kind, rel } with rel the project's path from the lockfile's folder ('' at the root). */
export function findLockfile(dir) {
  const start = resolve(dir);
  let d = start;
  for (let i = 0; i < MAX_UP; i++) {
    const rel = relative(d, start).split(sep).join('/');
    const globs = d === start ? null : workspaceGlobs(d);
    // A folder above the project counts only when its workspace lists the project: an unrelated or excluded folder
    // under a monorepo isn't installed from the root lockfile, and its versions there would be someone else's.
    if (d === start || (globs && isMember(globs, rel))) {
      const found = LOCKFILES.filter((f) => there(join(d, f)));
      if (found.length) {
        let pm;
        try { pm = /^(npm|pnpm|yarn|bun)@/.exec(String(readJson(join(d, 'package.json'))?.packageManager))?.[1]; } catch { pm = undefined; }
        const pref = pm ? found.filter((f) => BY_MANAGER[pm].includes(f)) : [];
        const pool = pref.length ? pref : found;
        let pick = pool.reduce((a, b) => (mtime(join(d, b)) > mtime(join(d, a)) ? b : a));
        if (pick === 'bun.lockb' && found.includes('bun.lock')) pick = 'bun.lock';
        return { file: join(d, pick), kind: pick, rel };
      }
    }
    if (existsSync(join(d, '.git')) || dirname(d) === d) return null;
    d = dirname(d);
  }
  return null;
}

/** npm alias specs ("npm:other@^1") install a package under another name: its version isn't this name's, so skip it. */
const aliasOf = (range) => /^npm:(@?[^@\s]+)@/.exec(String(range))?.[1];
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
 *  tooBig: true, with no versions, when the lockfile is past MAX_LOCK_BYTES and wasn't read (review L4). */
export function lockVersions(dir, deps) {
  const { got, ...out } = readLock(dir, deps);
  for (const [n, g] of Object.entries(got)) {
    if (g.private) out.private.push(n);
    else if (exact(g.version)) out.versions[n] = exact(g.version);
  }
  return out;
}
/** Which of `names` the project's lockfile says it got from public npm. Only npm, yarn 1 and bun lockfiles write that down. */
export const lockPublic = (dir, names) => Object.entries(readLock(dir, Object.fromEntries(names.map((n) => [n, '']))).got).filter(([, g]) => g.public).map(([n]) => n);

/** The last lockfile read, so one check doesn't read it again for each question. */
let read0 = { key: '', at: '', text: null };
function readLock(dir, deps) {
  const lf = findLockfile(dir);
  const out = { kind: lf?.kind ?? null, versions: {}, private: [], got: {} };
  if (!lf || lf.kind === 'bun.lockb') return out;
  // Workspace, local, git and tarball specs aren't registry packages; npm aliases install another name.
  const names = Object.keys(deps || {}).filter((n) => registrySpec(n, deps[n]));
  if (!names.length) return out;
  let text;
  if (read0.key !== lf.file) read0 = { key: lf.file, at: '', text: null };
  const at = `${mtime(lf.file)}`;
  if (read0.at !== at) read0 = { key: lf.file, at, text: readPlain(lf.file, MAX_LOCK_BYTES) };
  if (read0.text && crowded(read0.text)) read0.text = null;
  text = read0.text;
  if (text === null) refused.add(lf.file);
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
function npmLock(text, names, _deps, rel) {
  if (json0.text !== text) json0 = { text, j: JSON.parse(text) };
  const { j } = json0;
  const out = {};
  // A workspace member has its own entry under "packages"; a folder without one isn't installed from this lockfile.
  if (rel && !(j.packages && typeof j.packages[rel] === 'object')) return out;
  for (const n of names) {
    const e = (j.packages && ((rel && j.packages[`${rel}/node_modules/${n}`]) || j.packages[`node_modules/${n}`])) || (!rel && j.dependencies?.[n]);
    if (!e || typeof e !== 'object' || (e.name && e.name !== n)) continue;
    if (e.link) { out[n] = { private: true }; continue; }
    out[n] = { version: e.version, private: privateSrc(e.resolved), public: publicSrc(e.resolved) };
  }
  return out;
}

// ---------- pnpm-lock.yaml ----------

const SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);
function unquote(s) {
  const t = String(s ?? '').trim();
  if (t.length > 1 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1);
  const h = t.search(/\s#/);
  return (h < 0 ? t : t.slice(0, h)).trim();
}
/** One block-YAML line as { depth (spaces), key, val }, or null. Hand-scanned, not one regex: a backtracking pattern
 *  took quadratic time on a long run of spaces, and a crafted lockfile could hang the session hook. */
function yamlKey(line) {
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
function pnpmLock(text, names, _deps, rel) {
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
  return Object.fromEntries(Object.entries(src).map(([n, v]) => [n, priv.has(n) ? { private: true } : { version: v }]));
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
      if (!want.has(name) || !registrySpec(name, range.replace(/^npm:(?!@?[^@\s]+@)/, ''))) continue;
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
    const v = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (v) { cur.version = v[1]; continue; }
    const r = /^ {2}resolved:?\s+"?([^"\s]+)"?/.exec(line);
    if (r) { cur.private = privateSrc(r[1]); cur.public = publicSrc(r[1]); }
    // Berry writes `resolution: "name@npm:1.2.3"` for a registry package; any other protocol (git, https tarball,
    // file, link, portal, exec) isn't one.
    const b = /^ {2}resolution:\s+"?([^"\s]+)"?/.exec(line);
    if (b) { const at = b[1].indexOf('@', 1); if (!b[1].startsWith('npm:', at + 1)) cur.private = true; }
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
 *  `name@workspace:...`) rather than a plain version (review L5). */
function bunLock(text, names, _deps, rel) {
  const j = JSON.parse(jsonc(text));
  const ws = j.workspaces?.[rel || '']?.name;
  const out = {};
  if (rel && !ws) return out; // not a workspace member: not installed from this lockfile
  for (const n of names) {
    const e = (ws && j.packages?.[`${ws}/${n}`]) || j.packages?.[n];
    if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
    if (e[0].startsWith(`${n}@`) && /[:/\\]/.test(e[0].slice(n.length + 1))) { out[n] = { private: true }; continue; }
    const at = e[0].lastIndexOf('@');
    if (at <= 0 || e[0].slice(0, at) !== n) continue;
    out[n] = { version: e[0].slice(at + 1), private: typeof e[1] === 'string' ? privateSrc(e[1]) : true, public: publicSrc(e[1]) };
  }
  return out;
}
