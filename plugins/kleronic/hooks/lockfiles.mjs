// Exact installed versions from a JS project's lockfile: package-lock.json / npm-shrinkwrap.json (v1 to v3),
// pnpm-lock.yaml (v5 to v9), yarn.lock (classic v1 and berry), bun.lock (text). bun.lockb is binary and is never read:
// the caller is told so, and says so plainly. No dependencies: each format gets a small line or JSON reader.
// Only package names and versions are kept, plus one yes/no per package when the lockfile shows it came from a registry
// other than the public npm one (so that name never leaves the machine). Nothing else in the file is returned.

import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const PUBLIC_URL = /^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com|npmjs\.com)\//;
const EXACT = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,60})?$/;
const MAX_UP = 12;

const isWorkspaceRoot = (d) => {
  if (existsSync(join(d, 'pnpm-workspace.yaml'))) return true;
  try { const pj = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')); return !!pj.workspaces; } catch { return false; }
};
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };

/** The lockfile that governs `dir`: its own, else the nearest workspace root's above it, never past the repo root (.git).
 *  Several in one folder: the most recently written wins (a project that moved package manager), the text bun.lock
 *  over bun.lockb. Returns { file, kind, rel } with rel the project's path from the lockfile's folder ('' at the root). */
export function findLockfile(dir) {
  const start = resolve(dir);
  let d = start;
  for (let i = 0; i < MAX_UP; i++) {
    if (d === start || isWorkspaceRoot(d)) {
      const found = LOCKFILES.filter((f) => existsSync(join(d, f)));
      if (found.length) {
        let pick = found.reduce((a, b) => (mtime(join(d, b)) > mtime(join(d, a)) ? b : a));
        if (pick === 'bun.lockb' && found.includes('bun.lock')) pick = 'bun.lock';
        return { file: join(d, pick), kind: pick, rel: relative(d, start).split(sep).join('/') };
      }
    }
    if (existsSync(join(d, '.git')) || dirname(d) === d) return null;
    d = dirname(d);
  }
  return null;
}

/** npm alias specs ("npm:other@^1") install a package under another name: its version isn't this name's, so skip it. */
const aliasOf = (range) => /^npm:(@?[^@\s]+)@/.exec(String(range))?.[1];
const exact = (v) => {
  const s = String(v ?? '').replace(/^['"]|['"]$/g, '').replace(/\(.*$/, '').replace(/_.*$/, '').trim();
  return EXACT.test(s) && !s.endsWith('-use.local') ? s : undefined;
};

/** Installed versions for the dependencies in `deps` ({ name: range } from the project's package.json).
 *  Returns { kind, versions: { name: version }, private: [names the lockfile resolved from a non-public registry] },
 *  kind null when there is no lockfile; 'bun.lockb' with no versions when only the binary lockfile exists. */
export function lockVersions(dir, deps) {
  const lf = findLockfile(dir);
  const out = { kind: lf?.kind ?? null, versions: {}, private: [] };
  if (!lf || lf.kind === 'bun.lockb') return out;
  // Workspace, local and git specs aren't registry packages; npm aliases install another name.
  const names = Object.keys(deps || {}).filter((n) => !/^(?:workspace|link|file|portal|patch|git|git\+[a-z]+|github|https?):/.test(String(deps[n])) && (!aliasOf(deps[n]) || aliasOf(deps[n]) === n));
  if (!names.length) return out;
  let text;
  try { text = readFileSync(lf.file, 'utf8'); } catch { return out; }
  const read = { 'package-lock.json': npmLock, 'npm-shrinkwrap.json': npmLock, 'pnpm-lock.yaml': pnpmLock, 'yarn.lock': yarnLock, 'bun.lock': bunLock }[lf.kind];
  let got = {};
  try { got = read(text, names, deps, lf.rel); } catch { got = {}; }
  for (const n of names) {
    const g = got[n];
    if (!g) continue;
    if (g.private) out.private.push(n);
    else if (exact(g.version)) out.versions[n] = exact(g.version);
  }
  return out;
}

const privateUrl = (u) => typeof u === 'string' && /^https?:\/\//.test(u) && !PUBLIC_URL.test(u);

// ---------- package-lock.json / npm-shrinkwrap.json ----------

function npmLock(text, names, _deps, rel) {
  const j = JSON.parse(text);
  const out = {};
  for (const n of names) {
    const e = (j.packages && ((rel && j.packages[`${rel}/node_modules/${n}`]) || j.packages[`node_modules/${n}`])) || (!rel && j.dependencies?.[n]);
    if (!e || typeof e !== 'object' || e.link || (e.name && e.name !== n)) continue;
    out[n] = { version: e.version, private: privateUrl(e.resolved) };
  }
  return out;
}

// ---------- pnpm-lock.yaml ----------

const SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);
const yamlKey = /^( *)('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s'"#][^#]*?)\s*:(?:\s+(.*?))?\s*$/;
const unquote = (s) => {
  const t = String(s ?? '').trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1);
  return t.replace(/\s+#.*$/, '');
};

/** Walks the keys before `packages:` (importers, or the v5/v6 single-project sections) by indentation. Lockfile v6 to
 *  v9 write `name: { specifier, version }`; v5 writes `name: version`. Peer suffixes ("1.2.3(react@18.2.0)") are cut. */
function pnpmLock(text, names, _deps, rel) {
  const want = new Set(names);
  const importer = rel || '.';
  const found = { root: {}, importer: {} };
  const path = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line) || /^\s*-/.test(line)) continue;
    const m = yamlKey.exec(line);
    if (!m) continue;
    const depth = m[1].length / 2;
    if (!Number.isInteger(depth)) continue;
    const key = unquote(m[2]);
    if (depth === 0 && (key === 'packages' || key === 'snapshots')) break;
    path.length = depth;
    path[depth] = key;
    const val = m[3] !== undefined && m[3] !== '' ? unquote(m[3]) : undefined;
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
  return Object.fromEntries(Object.entries(src).map(([n, v]) => [n, { version: v }]));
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
      if (!want.has(name) || /^(?:workspace|patch|portal|link|file|git|github|https?):/.test(range) || aliasOf(range)) continue;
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
    if (r) cur.private = privateUrl(r[1]);
  }
  close();
  const out = {};
  for (const n of names) {
    const range = String(deps[n]);
    const hit = byDesc.get(`${n}@${range}`) || byDesc.get(`${n}@npm:${range}`)
      || (byName.get(n)?.size === 1 ? [...byName.get(n).values()][0] : undefined);
    if (hit) out[n] = { version: hit.version, private: !!hit.private };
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
 *  "<workspace name>/<name>" and wins over the hoisted "<name>". A non-empty registry that isn't npm's is private. */
function bunLock(text, names, _deps, rel) {
  const j = JSON.parse(jsonc(text));
  const ws = j.workspaces?.[rel || '']?.name;
  const out = {};
  for (const n of names) {
    const e = (ws && j.packages?.[`${ws}/${n}`]) || j.packages?.[n];
    if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
    const at = e[0].lastIndexOf('@');
    if (at <= 0 || e[0].slice(0, at) !== n) continue;
    out[n] = { version: e[0].slice(at + 1), private: privateUrl(e[1]) };
  }
  return out;
}
