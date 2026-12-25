// The check of the finished app: once, when the agent is about to say "done", and only if a package list changed since the last look
// (finish-state.mjs). The guard sees one package at a time, as each is added; this sees what the app ended up with: every direct
// dependency at the version it would install, packages the source needs that no list has, and two npm packages no version of which can
// live together. The lookups, the rule on which names may leave and the time limits are the guard's own. It speaks only when there is
// something to fix, once for each thing, and an answer that didn't come is never taken for a good one: then it says nothing.
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { checkAll, disjoint, exactVersion, NPM, pool, resolveSpec, sameStep, sayText, sevName } from './advisories.mjs';
import { around, clearOld, dirKey, lists, nameKey, print, readFinish, toldKey, topOf, writeFinish } from './finish-state.mjs';
import { jsUsed, pyUsed, sources } from './imports.mjs';
import { addIn, appFolders, depSpec, elsewhere, fits, oneList, PLAIN_PATH, readState, sendable, topFlag, verdictCache, visibilityCache, workspaceOf } from './lib.mjs';
import { findLockfile } from './lockfiles.mjs';
import { saysElsewhere } from './setup-says.mjs';
import { allows, parsePy, pickPy, pinned, pyName } from './pep440.mjs';
import { pyFromEdit, pyPlan } from './pyguard.mjs';
import { isKnownPy } from './pypi-names.mjs';
import { checkPy, PYPI, pyKey } from './pypi.mjs';
import { indexSays, parseReq, whichIndex } from './python.mjs';
import { projectTool } from './registry-of.mjs';
import { CONFIG_MAX, projectTop, readJson, readPlain, real, refused } from './safe.mjs';
import { readToml } from './toml.mjs';

const BUDGET_MS = 7000, RETRY_MS = 1500, SHOWN = 8, WALK_MS = 700;

// ---------- Python's lists ----------

/** Poetry's own way to write a version, as Python's: `^1.2` is `>=1.2,<2`. null for one that isn't a plain version from the index. */
export function poetrySpec(v) {
  const t = typeof v === 'string' ? v.trim() : typeof v?.version === 'string' && !v.git && !v.path && !v.url && !v.source ? v.version.trim() : null;
  if (t === null || t.includes('||')) return null;
  if (t === '*' || t === '') return '';
  const m = /^([\^~])\s*(\d+(?:\.\d+)*)$/.exec(t);
  if (!m) return /^\d[\w.]*$/.test(t) ? `==${t}` : /^[<>=!~]/.test(t) ? t : null;
  const n = m[2].split('.').map(Number);
  let at = m[1] === '~' ? Math.min(1, n.length - 1) : n.findIndex((x) => x > 0);
  if (at < 0) at = n.length - 1;
  return `>=${m[2]},<${[...n.slice(0, at), n[at] + 1].join('.')}`;
}
/** The requirements in Poetry's own tables of a pyproject.toml. */
function poetryReqs(text) {
  const p = readToml(text)?.tool?.poetry;
  if (!p || typeof p !== 'object') return [];
  const tables = [p.dependencies, p['dev-dependencies'], ...Object.values(p.group ?? {}).map((g) => g?.dependencies)];
  return tables.flatMap((t) => Object.entries(t && typeof t === 'object' ? t : {})).filter(([n]) => n.toLowerCase() !== 'python').map(([n, v]) => {
    const spec = poetrySpec(v), extras = Array.isArray(v?.extras) ? `[${v.extras.join(',')}]` : '';
    return { name: n, t: spec === null ? null : `${n}${extras}${spec}` };
  });
}
/** Versions uv.lock or poetry.lock settled on, where a package has just one, and the packages Poetry got from somewhere other than PyPI
 *  (whichIndex reads uv's). */
function pyLocked(dir) {
  const versions = new Map(), elsewhere = new Set();
  for (const f of ['uv.lock', 'poetry.lock']) {
    const text = existsSync(join(dir, f)) ? readPlain(join(dir, f), 16 << 20) : undefined;
    for (const part of (text ?? '').replace(/\r\n/g, '\n').split('[[package]]\n').slice(1)) {
      const m = /^name = "([^"\n]+)"\nversion = "([^"\n]+)"/.exec(part), at = part.indexOf('\n[package.source]\n');
      if (!m) continue;
      const n = pyName(m[1]), from = at < 0 ? null : part.slice(at, at + 2000);
      if (from && !(/^type = "legacy"$/m.test(from) && indexSays(/^url = "([^"\n]*)"$/m.exec(from)?.[1]) === 'public')) elsewhere.add(n);
      versions.set(n, versions.has(n) && versions.get(n) !== m[2] ? null : m[2]);
    }
  }
  return { versions, elsewhere };
}
/** The project's own packages, by what each one's file calls it: a name another part of the repo may ask for. */
function ownNames(near) {
  const js = new Set(), py = new Set();
  for (const f of near.lists) {
    if (basename(f) === 'package.json') { const n = readJson(f)?.name; if (typeof n === 'string') js.add(n); } else if (/\.toml$/i.test(f)) {
      const j = readToml(readPlain(f) ?? '');
      for (const n of [j?.project?.name, j?.tool?.poetry?.name]) if (typeof n === 'string') py.add(pyName(n));
    }
  }
  for (const f of near.setups) for (const m of (readPlain(f, CONFIG_MAX) ?? '').matchAll(/\bname[ \t]*=[ \t]*["']?([\w.-]+)/g)) py.add(pyName(m[1]));
  // `acme-core` beside a folder acme_core/: the folder may well be where it comes from.
  for (const n of near.names) if (!isKnownPy(pyName(n))) py.add(pyName(n));
  return { js, py };
}
/** Every Python list of the project, read as the guard reads an edit that writes the whole file: { groups, names, sure }. `sure`: the
 *  lists hold all there is, so a package in none of them is really missing. */
function pyLists(files, top) {
  const groups = [], names = new Set(), dirs = new Set();
  let sure = true;
  for (const file of files) {
    const text = readPlain(file);
    if (typeof text !== 'string') { sure = false; continue; }
    const g = pyFromEdit({ file, before: '', after: text, top }), at = /[\\/]requirements$/.test(dirname(file)) ? dirname(dirname(file)) : dirname(file);
    if (!g || g.unread.length || g.unread === undefined) sure = false;
    if (!g) continue;
    dirs.add(at);
    let own = [];
    if (/\.toml$/i.test(file)) {
      own = poetryReqs(text);
      const j = readToml(text);
      if (!j || [j.project?.dynamic].flat().includes('dependencies')) sure = false;
      // Tools with tables of their own for what they install, which aren't read here.
      if (['pdm', 'hatch', 'rye', 'flit', 'pixi', 'briefcase', 'conda', 'conda-lock'].some((x) => j?.tool?.[x] && (x !== 'hatch' || j.tool.hatch.envs) && (x !== 'pdm' || j.tool.pdm['dev-dependencies']))) sure = false;
    }
    g.reqs = [...(g.reqs ?? []), ...own.filter((x) => x.t).map((x) => ({ t: x.t, file: g.name, poetry: true }))].map((x) => ({ ...x, from: file }));
    for (const x of own) names.add(pyName(x.name));
    for (const x of g.reqs) { const r = parseReq(x.t), n = r?.name ?? /^([\w.-]+)\s*(?:\[[^\]]*\])?\s*@/.exec(x.t)?.[1]; if (n) names.add(pyName(n)); else sure = false; }
    if (/\.toml$/i.test(file) && !g.reqs.length && !own.length && !readToml(text)?.project) continue; // a formatter's settings: no list
    groups.push(g);
  }
  for (const d of dirs) if (['setup.py', 'setup.cfg', 'Pipfile', 'environment.yml', 'environment.yaml', 'conda.yml', 'pixi.toml'].some((f) => existsSync(join(d, f)))) sure = false;
  return { groups, names, sure, dirs };
}
const isPyList = (f) => basename(f) !== 'package.json';

// ---------- what the session began with ----------

const depPairs = (file) => { const j = readJson(file); return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => (j?.[k] && typeof j[k] === 'object' ? Object.entries(j[k]) : [])); };
const depNames = (file) => depPairs(file).map(([n]) => n);
/** A package with what is asked of it: changed, it is this session's doing. */
const jsAsk = (name, range) => `${name}@${String(range).trim()}`, pyAsk = (t) => `pypi:${String(t).split(';')[0].replace(/\s+/g, '').toLowerCase()}`;
function hadOf(top) {
  const files = lists(top), py = pyLists(files.filter(isPyList), projectTop(top));
  return [...new Set([...files.filter((f) => !isPyList(f)).flatMap(depPairs).flatMap(([n, v]) => [n, jsAsk(n, v)]), ...[...py.names].map(pyKey), ...py.groups.flatMap((g) => g.reqs.map((x) => pyAsk(x.t)))])].map(nameKey);
}
/** At a session's start: what the package lists say now. A resume or a compact is the same session, and keeps what it had. And before
 *  each request (`asked`): what changed since the last turn ended is the person's own doing, so it is theirs from here on. A request to
 *  bring the app up to date or make it safe (`ASKS_ALL`, matched here and nowhere else) makes everything in the lists this session's. */
const ASKS_ALL = /\b(?:up[ -]to[ -]date|out[ -]of[ -]date|outdated|vulnerab\w*|(?:security|package|dependency) (?:audit|check|review|fix\w*))\b|\b(?:updat|upgrad|bump|moderni[sz]|refresh|secur)\w*\b[^.?!\n]{0,24}\b(?:packages|dependenc\w+|deps|libraries|requirements|everything)\b|\b(?:updat|upgrad|moderni[sz]|secur)\w* (?:my|this|the|our) (?:[\w-]+ ){0,2}(?:app|project|repo|codebase|site|api)\b/i;
export const asksAll = (prompt) => typeof prompt === 'string' && ASKS_ALL.test(prompt.slice(0, 4000));
export function baseline(input, { stateDir, env, asked } = {}) {
  try {
    if (typeof input?.session_id !== 'string' || !input.session_id) return;
    if (!asked) clearOld(stateDir);
    const top = topOf(input, env), st = readFinish(input.session_id, stateDir), k = dirKey(top), was = st.dirs[k];
    if (was && !asked) return;
    const now = print(top), all = !!asked && asksAll(input.prompt);
    if (was?.end === now && !(all && was.had.length)) return;
    st.dirs[k] = { print: now, tries: 0, had: all ? [] : hadOf(top), at: Date.now(), end: now };
    writeFinish(input.session_id, st, stateDir);
  } catch { /* then the first look only writes down what is there */ }
}

// ---------- npm ----------

/** What npm sent back while the check ran, by package ({ versions, 'dist-tags' }): which version needs what beside it, and what it brings. */
function docsOf(net) {
  const docs = new Map();
  const watched = async (url, init) => {
    const r = await net(url, init);
    const name = url.startsWith(`${NPM}/`) && !url.startsWith(`${NPM}/-/`) ? decodeURIComponent(url.slice(NPM.length + 1)).replace(/\/latest$/, '') : null;
    if (!name) return r;
    // The response itself, with its JSON looked at on the way past.
    return { ok: r.ok, status: r.status, headers: r.headers, body: r.body, json: async () => { const j = await r.json(); const all = docs.get(name) ?? { versions: {}, 'dist-tags': {} };
      if (j?.versions && typeof j.versions === 'object') { Object.assign(all.versions, j.versions); Object.assign(all['dist-tags'], j['dist-tags']); } else if (exactVersion(j?.version)) { all.versions[j.version] = j; all['dist-tags'].latest = j.version; }
      docs.set(name, all);
      return j;
    } };
  };
  return { docs, watched };
}
/** Settings that let npm install packages that don't fit each other. */
const lenient = (dir, pj, env) => !!pj?.overrides || /^(?:1|true)$/i.test(String(env.npm_config_legacy_peer_deps ?? env.NPM_CONFIG_LEGACY_PEER_DEPS ?? env.npm_config_force ?? '')) || [join(dir, '.npmrc'), join(homedir(), '.npmrc')].some((f, i) => { const t = readPlain(f, CONFIG_MAX, { own: i === 1 }); return t === null || /^\s*(?:legacy-peer-deps|force)\s*(?:=\s*(?:true|1))?\s*$/m.test(t ?? ''); });
/** Two direct dependencies of one package.json that `npm install` refuses: one asks for a version of the other that its own range can
 *  never give. npm refuses over an optional peer too, once the project lists it itself (25 Dec: next-auth 4 beside nodemailer 9). Only from what npm already sent for the version that installs, only when the two ranges can't meet at
 *  all, and never with a lockfile, which means an install went through. */
function clashes(dir, deps, picked, docs) {
  const out = [];
  for (const [name, version] of picked) {
    const d = docs.get(name)?.versions[version], peers = d?.peerDependencies;
    if (!peers || typeof peers !== 'object') continue;
    for (const [other, wants] of Object.entries(peers)) {
      const has = deps[other];
      if (other === name || typeof has !== 'string' || typeof wants !== 'string' || has.length > 200 || wants.length > 200 || elsewhere(has) || !disjoint(has, wants)) continue;
      out.push({ kind: 'clash', name, version, other, has, wants, dir });
    }
  }
  return out;
}

/** Whether the version to use instead goes with the project's other packages: what they need of it, and what it needs of them. A lesser
 *  advisory isn't worth one that doesn't, or that can't be told; for a High one the other package is named (`beside`). */
async function besideNpm({ found, pub, pick, docs, watched, deadline, top }) {
  const mine = found.filter((x) => x.r.fix?.kind === 'fix');
  if (!mine.length) return;
  const picked = new Map(pub.map((s) => [s.name, pick(s)]).filter(([, v]) => v)), lock = findLockfile(top), locked = /^(?:package-lock|npm-shrinkwrap)/.test(lock?.kind ?? '') ? readJson(lock.file, 32 << 20)?.packages : null;
  const peers = (n, v) => {
    const d = docs.get(n)?.versions[v] ?? [readJson(join(top, 'node_modules', n, 'package.json')), locked?.[`node_modules/${n}`]].find((x) => x?.version === v);
    return d ? (d.peerDependencies && typeof d.peerDependencies === 'object' ? d.peerDependencies : {}) : null;
  };
  const get = (n) => watched(`${NPM}/${n.startsWith('@') ? n.replace('/', '%2F') : n}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  await pool([...new Set([...[...picked].filter(([n, v]) => !peers(n, v)).map(([n]) => n), ...mine.filter((x) => !peers(x.r.name, x.r.fix.version)).map((x) => x.r.name)])].slice(0, 40), 16, get);
  const no = (v, range) => typeof range === 'string' && range.length <= 200 && !fits(v, range);
  for (const x of mine) {
    const { name, version, fix } = x.r, own = peers(name, fix.version), was = peers(name, version) ?? {};
    x.r.beside = [];
    if (!own) x.r.unsure = true;
    for (const [n, v] of picked) {
      if (n === name) continue;
      const needs = peers(n, v)?.[name];
      if (!peers(n, v)) x.r.unsure = true;
      if (no(fix.version, needs) && !no(version, needs)) x.r.beside.push(`${n} ${show(v, 40)} asks for ${name} ${showRange(needs)}`);
      if (no(v, own?.[n]) && !no(v, was[n])) x.r.beside.push(`it asks for ${n} ${showRange(own[n])}`);
    }
  }
}

async function npmSide({ top, env, session, opts, fetch: net, deadline, cache, verdicts, fresh, ours, listed }) {
  const ws = workspaceOf(top), { read: folders } = appFolders(top, ws, opts.folders), out = { found: [], late: false, deps: new Set(), known: false, folders, ws };
  if (!existsSync(join(top, 'package.json')) && !folders.length) return out;
  const { list, root } = oneList(top, folders);
  const own = new Set([...ours, ...(ws?.members ?? []).map((m) => m.name), ...folders.map((x) => readJson(join(x.dir, 'package.json'))?.name).filter(Boolean)]);
  // The version in the lockfile while it fits what package.json asks for; past that, what the range would bring.
  const asks = list.filter((d) => !d.private && !own.has(d.name) && !elsewhere(d.range)).map((d) => { const s = d.version && fits(d.version, d.range) ? { name: d.name, version: d.version } : depSpec(d.name, d.range); return s && s.name === d.name ? { ...s, d } : null; }).filter(Boolean);
  if (!asks.length) return out;
  const { pub, conf, registry } = await sendable({ dir: top, specs: asks, visited: [], tool: 'project', card: true, folders: folders.map((x) => x.dir) }, top, { ...opts, session, ...(listed ? { listed: true } : {}) });
  const { docs, watched } = docsOf(net);
  // A name npm doesn't have is somebody's own unless this session added it, it has no scope and npm is certainly where it comes from.
  const theirs = (s) => !fresh(s.name) || s.name.startsWith('@') || s.loose || registry !== 'public' || conf.npmAuth;
  const by = new Map(pub.map((s) => [s.name, s]));
  const res = await checkAll(pub.map(({ name, version }) => ({ name, version })), { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: (n) => (theirs(by.get(n)) ? 'skip' : undefined), deadline, lesser: true });
  res.forEach((r, i) => {
    if (r?.kind === 'unchecked') { if (r.why !== 'version') out.late = true; return; }
    if (r && !(r.kind === 'missing' && theirs(pub[i]))) out.found.push({ r, d: pub[i].d, asks: [jsAsk(r.name, pub[i].d.range)] });
  });
  const pick = (s) => exactVersion(s.version) ?? resolveSpec(s.version, docs.get(s.name));
  await besideNpm({ found: out.found, pub, pick, docs, watched, deadline, top });
  for (const s of pub) out.deps.add(s.name);
  // Which of them needs which version of another, folder by folder. In a workspace npm may keep two versions apart.
  if (!ws) for (const x of [{ dir: top, deps: root.deps, at: '' }, ...folders]) {
    if (projectTool(x.dir, findLockfile(x.dir)?.kind) !== 'npm' || findLockfile(x.dir) || lenient(x.dir, readJson(join(x.dir, 'package.json')), env)) continue;
    const picked = pub.filter((s) => (x.at ? s.d.at?.includes(x.at) : !s.d.at)).map((s) => { const v = pick(s); return v ? [s.name, v] : null; }).filter(Boolean);
    for (const c of clashes(x.dir, x.deps, picked, docs)) {
      // Never sent back to versions the guard would stop.
      if (by.has(c.other)) { const [bad] = await checkAll([{ name: c.other, version: c.wants }], { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: () => 'skip', deadline }); if (bad?.kind === 'unchecked') out.late ||= bad.why !== 'version'; else if (bad) c.bad = bad; }
      out.found.push({ r: c, d: { at: x.at ? [x.at] : undefined }, asks: [jsAsk(c.name, x.deps[c.name]), jsAsk(c.other, c.has)] });
    }
  }
  // What the direct dependencies bring by themselves. Only when all of them were asked about: else one unread may bring it.
  out.brings = async () => {
    if (pub.length !== list.filter((d) => !own.has(d.name)).length) return null;
    const names = new Set();
    const ok = await pool(pub, 16, async (s) => {
      if (!docs.get(s.name)) await watched(`${NPM}/${s.name.startsWith('@') ? s.name.replace('/', '%2F') : s.name}/latest`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const all = Object.values(docs.get(s.name)?.versions ?? {});
      for (const v of all) for (const n of Object.keys({ ...v?.dependencies, ...v?.peerDependencies, ...v?.optionalDependencies })) names.add(n);
      return all.length > 0;
    });
    return ok.every(Boolean) ? names : null;
  };
  return out;
}
// ---------- Python ----------

const pyGet = (net, path, deadline) => net(`${PYPI}/pypi/${path}/json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
/** What PyPI sent back while the check ran, by path (`flask`, `flask/3.0.0`). */
function pagesOf(raw) {
  const pages = new Map();
  return { pages, net: async (url, init) => {
    const r = await raw(url, init), path = url.startsWith(`${PYPI}/pypi/`) ? decodeURIComponent(url.slice(PYPI.length + 6)).replace(/\/json$/, '') : null;
    return path === null ? r : { ok: r.ok, status: r.status, headers: r.headers, body: r.body, json: async () => { const j = await r.json(); pages.set(path, j); return j; } };
  } };
}
/** The same question for Python: what each package's own page says it needs. */
async function besidePy({ found, specs, pages, net, deadline }) {
  const mine = found.filter((x) => x.r.fix?.kind === 'fix');
  if (!mine.length) return;
  const needs = async (name, v) => {
    const page = [pages.get(`${name}/${v}`), pages.get(name)].find((j) => j?.info?.version === v) ?? await pyGet(net, `${encodeURIComponent(name)}/${encodeURIComponent(v)}`, deadline);
    return page?.info ? (Array.isArray(page.info.requires_dist) ? page.info.requires_dist : []).slice(0, 500).map((l) => ({ r: parseReq(l), extra: /;.*\bextra\s*==/.test(l), maybe: l.includes(';') })).filter((x) => x.r?.name) : null;
  };
  const others = await pool(specs.slice(0, 60), 16, async (s) => {
    let v = pinned(s.spec);
    if (!v) { const j = pages.get(s.name) ?? await pyGet(net, encodeURIComponent(s.name), deadline); v = pickPy(s.spec, Object.entries(j?.releases ?? {}).filter(([x, f]) => parsePy(x) && Array.isArray(f) && f.some((y) => y?.yanked !== true)).map(([x]) => x), { pre: s.pre }); }
    return { s, v, asks: v ? await needs(s.name, v) : null };
  });
  for (const x of mine) {
    const { name, version, fix } = x.r, own = await needs(name, fix.version);
    x.r.beside = [];
    if (!own || specs.length > 60) x.r.unsure = true;
    for (const { s, v, asks } of others) {
      if (s.name === name) continue;
      if (!asks) { x.r.unsure = true; continue; }
      for (const q of asks) if (q.r.name === name && !(q.extra && !s.extras) && !allows(q.r.spec, fix.version) && allows(q.r.spec, version)) { if (q.maybe) x.r.unsure = true; else x.r.beside.push(`${s.name} ${v} asks for ${name}${saySpec(q.r.spec)}`); }
      if (pinned(s.spec)) for (const q of own ?? []) if (q.r.name === s.name && !q.extra && !allows(q.r.spec, v)) { if (q.maybe) x.r.unsure = true; else x.r.beside.push(`it asks for ${s.name}${saySpec(q.r.spec)}`); }
    }
  }
}
const saySpec = (spec) => sayText(` ${spec.map(([op, v, wild]) => `${op}${v}${wild ? '.*' : ''}`).join(',')}`, 60);

async function pySide({ files, top, opts, fetch: raw, deadline, verdicts, fresh, ours, known }) {
  const all = pyLists(files, projectTop(top)), out = { found: [], late: false, ...all };
  if (!all.groups.length) return out;
  const { pages, net } = pagesOf(raw), locks = new Map(), lockOf = (d) => { if (!locks.has(d)) locks.set(d, pyLocked(d)); return locks.get(d); };
  // One index of its own anywhere in the project may be where any list's packages come from: then only well-known names go.
  const other = known || all.groups.some((g) => g.urls.some((u) => u !== 'public') || whichIndex(g.dirs, { vars: g.vars, ...opts.py }).says !== 'public');
  for (const g of all.groups) { g.loose = other; g.skip = [...(g.skip ?? []), ...ours, ...g.dirs.flatMap((d) => [...lockOf(d).elsewhere])]; }
  const plan = pyPlan(all.groups, opts.py), poetry = new Set(all.groups.flatMap((g) => g.reqs.filter((x) => x.poetry).map((x) => x.t))), from = new Map(all.groups.flatMap((g) => g.reqs.map((x) => [x.t, x.from])));
  const seen = new Set(), specs = [];
  for (const s of plan.specs) {
    const file = from.get(s.raw), lock = file && lockOf(dirname(file)).versions.get(s.name), k = `${s.name}${JSON.stringify(s.spec)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    specs.push({ ...s, from: file, had: s.spec, poetry: poetry.has(s.raw), ...(lock && parsePy(lock) && allows(s.spec, lock) ? { spec: [['==', lock, false]], locked: true } : {}) });
  }
  out.specs = specs; out.whole = !plan.withheld.length && !plan.remote.length;
  const res = await checkPy(specs, { fetch: net, ms: opts.ms, verdicts, deadline, lesser: true });
  res.forEach((r, i) => {
    const s = specs[i], pin = pinned(s.had);
    if (r?.kind === 'unchecked') { if (r.why === 'version' && pin && !s.locked && !pin.includes('+')) out.found.push({ py: s, r: { kind: 'noversion', name: s.name, version: pin }, asks: [pyAsk(s.raw)] }); else if (!/^(?:version|unrated)$/.test(r.why)) out.late = true; return; }
    if (r && !(r.kind === 'missing' && !fresh(pyKey(s.name)))) out.found.push({ r, py: s, asks: [pyAsk(s.raw)] });
  });
  await besidePy({ found: out.found, specs, pages, net, deadline });
  /** Whether a declared package brings one of `any`, itself or through what it needs: true, false, or null when that can't be told. */
  out.brings = async (any) => {
    if (!out.whole || all.groups.some((g) => g.unread?.length)) return null;
    let left = 40;
    const seen = new Map(specs.map((s) => [s.name, s.extras.length > 2])), queue = [...seen].map(([name, extras]) => ({ name, extras, depth: 0 }));
    while (queue.length) {
      const now = queue.splice(0, 16);
      if ((left -= now.length) < 0 || Date.now() > deadline) return null;
      const got = await pool(now, 16, (x) => net(`${PYPI}/pypi/${encodeURIComponent(x.name)}/json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null));
      for (const [i, j] of got.entries()) {
        if (!j?.info) return null;
        for (const line of j.info.requires_dist ?? []) {
          const r = parseReq(line);
          // One an extra brings counts only for a package asked for with an extra.
          if (!r?.name || (/;.*\bextra\s*==/.test(line) && !now[i].extras)) continue;
          if (any.includes(r.name)) return true;
          if (now[i].depth < 1 && !seen.has(r.name)) { seen.set(r.name, true); queue.push({ name: r.name, extras: r.extras.length > 2, depth: now[i].depth + 1 }); }
        }
      }
    }
    return false;
  };
  return out;
}

// ---------- what is said ----------

const ORDER = ['malware', 'missing', 'noversion', 'cve', 'undeclared', 'clash', 'lesser'];
const show = (t, n = 80) => sayText(t, n);
/** A range as npm writes one. Anyone may write words after the dash of a version, and what is said here is read by an agent. */
const showRange = (t) => (/^[\d.\s|^~<>=*xXv-]*$/.test(String(t).replace(/-(?:alpha|beta|rc|canary|next|dev|pre|preview|experimental|nightly|snapshot|insiders)\b[\d.a-f-]{0,40}/g, '')) ? show(t) : 'another version');
const place = (at) => (at && PLAIN_PATH.test(at) ? at : 'a folder inside');
/** `>=1.0,<2` stays a range with a new floor, `==1.0` a pin. In Poetry's own table it is written Poetry's way. */
function pyLine(s, version) {
  const pin = pinned(s.had) || !s.had.length;
  if (s.poetry) return `set ${s.shown} to "${pin ? '' : '^'}${version}"`;
  const kept = s.had.filter((x) => /^(?:<=?|!=)$/.test(x[0]) && allows([x], version)).map(([op, v, wild]) => `,${op}${v}${wild ? '.*' : ''}`).join('');
  return `write ${s.shown}${s.extras.length > 60 ? '' : s.extras}${pin ? '==' : '>='}${version}${pin ? '' : kept}`;
}

/** The hook: { decision: 'block', reason } once for each thing this session brought in and has to fix; { systemMessage } alone, which the
 *  agent isn't held for, when only the person should decide; else null. */
export async function finishCheck(input, opts = {}) {
  const what = opts.due, stateDir = opts.stateDir, session = input.session_id;
  if (!what || readState(stateDir).muted.includes('finish')) return null;
  if (what.first) { baseline(input, { stateDir, env: opts.env }); return null; }
  const env = opts.env ?? process.env, deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS), top = real(what.top);
  refused.clear();
  const st = readFinish(session, stateDir), k = dirKey(what.top), was = st.dirs[k] ?? { print: '0'.repeat(16), tries: 0, had: [], at: 0, end: '' }, had = new Set(was.had);
  const fresh = (name) => !had.has(nameKey(name));
  // Counted before it starts: a look that is stopped halfway (the hook's time ran out) isn't begun again at every turn.
  const begun = was.tries + 1;
  st.dirs[k] = { ...was, print: begun < 2 ? was.print : what.print, tries: begun < 2 ? begun : 0, end: what.print };
  if (!writeFinish(session, st, stateDir)) return null;
  const net = opts.fetch || fetch, cache = opts.cache || visibilityCache(session, stateDir), verdicts = opts.verdicts || verdictCache(session, stateDir);
  const near = around(top), files = near.lists, ours = ownNames(near), away = saysElsewhere(top, files.map((f) => dirname(f))), at = (f) => relative(top, f).split(sep).join('/');
  // An answer that didn't come is asked for once more while there is time: most turns are the last one before the person reads the reply.
  const twice = async (side) => { const one = await side(); return one.late && deadline - Date.now() > RETRY_MS ? side() : one; };
  const [js, py] = await Promise.all([twice(() => npmSide({ top, env, session, opts, fetch: net, deadline, cache, verdicts, fresh, ours: ours.js, listed: away.js })), twice(() => pySide({ files: files.filter(isPyList), top, ours: ours.py, known: away.py, opts, fetch: net, deadline, verdicts, fresh }))]);
  verdicts.save();
  const found = [...js.found, ...py.found];

  // What the source needs and no list has. The names found in the source are compared here; not one is looked up.
  const s = sources(top, opts.walkMs ?? WALK_MS);
  if (s && !refused.size) {
    const listed = new Set(files.filter((f) => !isPyList(f)).flatMap(depNames));
    for (const d of js.ws?.members ?? []) listed.add(d.name);
    for (let d = top; dirname(d) !== d; d = dirname(d)) for (const n of depNames(join(d, 'package.json'))) listed.add(n);
    // Only what this session did: the file was written since it began, or the package was on a list then.
    const lately = (f, names) => names.some((n) => had.has(nameKey(n))) || (() => { try { return statSync(f).mtimeMs >= was.at - 50; } catch { return false; } })();
    // Preact and React Native for the web stand in for these without a line in any config.
    const standIn = (n) => (/^react(?:-dom)?$/.test(n) && listed.has('preact')) || (n === 'react-native' && listed.has('react-native-web'));
    const jsGone = (js.deps.size || files.some((f) => !isPyList(f)) ? jsUsed(s) : []).filter((x) => !listed.has(x.name) && !listed.has(`@types/${x.name}`) && !listedAbove(x, top) && !standIn(x.name) && lately(x.file, [x.name]) && !here(x.dir, x.name));
    if (jsGone.length) { const brings = js.brings ? await js.brings() : listed.size ? null : new Set(); if (brings) for (const x of jsGone) if (!brings.has(x.name)) found.push({ r: { kind: 'undeclared', name: x.name, file: at(x.file) }, d: { at: x.dir === top ? undefined : [at(x.dir)] } }); }
    if (py.sure && py.groups.length) for (const x of pyUsed(s, files.filter(isPyList))) {
      if (x.any.some((n) => py.names.has(n))) continue;
      if (!lately(join(top, x.file), x.any.map(pyKey)) || whichIndex([x.dir], { ...opts.py }).says === 'private') continue;
      if (py.brings ? await py.brings(x.any) === false : false) found.push({ r: { kind: 'undeclared', name: x.name, file: x.file, how: x.how }, py: { dir: x.dir } });
    }
  }

  // Each thing once a session, by the package and not its version: one the builder keeps isn't raised again.
  const told = new Set(st.told), keyOf = ({ r, py: p }) => { const n = p ? pyKey(r.name) : r.name; return toldKey(r.kind === 'cve' ? 'flaw' : r.kind === 'clash' ? `clash-${r.other}` : r.kind === 'noversion' ? 'missing' : r.kind, n); };
  const seen = new Set(), say = found.filter((x) => {
    const key = keyOf(x), n = x.py ? pyKey(x.r.name) : x.r.name;
    if (seen.has(key) || told.has(key) || (x.r.kind === 'lesser' && (x.r.fix.kind !== 'fix' || told.has(toldKey('flaw', n)) || x.r.unsure || x.r.beside?.length))) return false;
    // There before this session, and not touched: nobody asked for it. Malware alone is still told, to the person.
    x.theirs = !!x.asks?.length && x.asks.every((a) => had.has(nameKey(a)));
    if (x.theirs && x.r.kind !== 'malware') return false;
    seen.add(key);
    return true;
  }).sort((a, b) => ORDER.indexOf(a.r.kind) - ORDER.indexOf(b.r.kind) || Number(b.r.sev === 'CRITICAL') - Number(a.r.sev === 'CRITICAL'));
  const now = say.slice(0, SHOWN), late = js.late || py.late || refused.size > 0;
  const next = readFinish(session, stateDir);
  // A registry that didn't answer: one more try at the end of the next turn, then not until something changes.
  const again = late && begun < 2;
  next.dirs[k] = { ...was, print: again ? was.print : what.print, tries: again ? begun : 0, end: what.print };
  next.told = [...new Set([...next.told, ...now.map(keyOf)])];
  // Not remembered means it could be said again and again: then it isn't said.
  if (!writeFinish(session, next, stateDir) || !now.length) return null;

  const tool = projectTool(top, findLockfile(top)?.kind), flag = js.ws && real(js.ws.root) === top ? topFlag(top, tool) : '';
  const add = (name, d) => addIn(name, d?.at?.[0], tool, flag);
  const pyFile = (p) => { const f = p.from ? at(p.from) : ''; return PLAIN_PATH.test(f) ? f : 'the requirements file'; };
  const lines = now.map(({ r, d, py: p }) => {
    const whereIn = d?.at?.[0] ? ` in ${place(d.at[0])}` : '', pair = `${show(r.name, 100)} ${show(r.version ?? '', 40)}`.trim();
    const use = r.fix?.kind === 'fix' ? (p ? `in ${pyFile(p)} ${pyLine(p, r.fix.version)}${p.locked ? ', then lock again' : ''}` : `run ${add(`${r.name}@${r.fix.version}`, d)}`) : '';
    const jump = { older: ' (an older version)', major: ' (a new major version: check what changed)', 'older-major': ' (an older major version)' }[r.fix?.tier] ?? (r.fix?.tier === 'same' && r.kind === 'cve' && !sameStep(r.version, r.fix.version) ? ' (before 1.0 that may break things: check what changed)' : '');
    if (r.kind === 'malware') return `${pair}${whereIn} is flagged as malware (${r.id}): remove it`;
    if (r.kind === 'missing') return `${r.name}${whereIn} doesn't exist on ${p ? 'PyPI' : 'npm'}, so installing fails: ${r.suggestion ? `did you mean ${r.suggestion}?` : 'remove it or use the real name'}`;
    if (r.kind === 'noversion') return `${r.name} has no version ${show(r.version, 40)} on PyPI, so installing fails: in ${pyFile(p)} use one that exists`;
    if (r.kind === 'cve') return `${pair}${whereIn} has a ${sevName(r.sev)} advisory (${r.id}): ${use ? `${use}${jump}` : r.fix.kind === 'none' ? 'no version is clear of it, so replace the package or tell the builder' : "the safe version couldn't be looked up, so pick a newer one"}${r.beside?.length ? `; ${r.beside.slice(0, 2).join(' and ')}, so change both together` : ''}`;
    if (r.kind === 'lesser') return `${pair}${whereIn} has a lesser advisory (${r.id}): ${use}`;
    if (r.kind === 'clash') return `${r.name} ${r.version} needs ${r.other} ${showRange(r.wants)}, but package.json${whereIn} asks for ${showRange(r.has)}, so npm install fails: ${r.bad ? `change ${r.name} to one that takes yours (what it asks for has ${r.bad.kind === 'malware' ? 'malware' : `a ${sevName(r.bad.sev)} advisory`}, ${r.bad.id})` : `change ${r.other} to a version in that range, or ${r.name} to one that takes yours`}`;
    const file = PLAIN_PATH.test(r.file) ? r.file : 'the source';
    if (!p) return `${r.name} is imported in ${file}, but no package.json lists it: run ${add(r.name, d)}`;
    const toml = existsSync(join(p.dir, 'pyproject.toml')) && !files.some((f) => dirname(f) === p.dir && /\.txt$/.test(f)), txt = files.find((f) => dirname(f) === p.dir && /requirements\.txt$/i.test(f)), text = toml ? readPlain(join(p.dir, 'pyproject.toml')) ?? '' : '';
    return `${r.name} is ${r.how === 'start' ? 'what starts the app' : 'imported'} in ${file}, but no requirements list has it: ${toml ? (/^\[tool\.poetry[.\]]/m.test(text) ? `run poetry add ${r.name}` : `add "${r.name}" to dependencies in pyproject.toml`) : `add the line ${r.name} to ${txt && PLAIN_PATH.test(at(txt)) ? at(txt) : 'requirements.txt'}`}`;
  });
  // What was there before, and what a turn that changed nothing only learned now (a registry that was down), isn't work anyone asked the
  // agent for: the person is told, and decides.
  const mine = was.end === what.print ? [] : now.filter((x) => !x.theirs), theirs = lines.filter((_, i) => !mine.includes(now[i])).map((l) => `- ${l}`);
  const tell = theirs.length ? ['Kleronic read the finished package lists. For you to decide:', ...theirs].join('\n') : '';
  if (!mine.length) return { systemMessage: tell };
  const names = [...new Set(mine.map((x) => show(x.r.name, 60)))];
  return {
    decision: 'block',
    reason: ['Kleronic read the finished package lists once. To fix before you finish:', ...lines.filter((_, i) => mine.includes(now[i])).map((l) => `- ${l}`), 'Leave any the builder pinned on purpose or said no to, and tell them which. This is said once.'].join('\n'),
    systemMessage: `Kleronic: ${mine.length} thing${mine.length > 1 ? 's' : ''} to fix before this is done (${names.slice(0, 3).join(', ')}${names.length > 3 ? `, +${names.length - 3} more` : ''})${tell ? `\n${tell}` : ''}`,
  };
}
/** Listed by the folder's own package.json or one above it: `lists` doesn't look everywhere the source does. */
function listedAbove({ dir, name }, top) {
  for (let d = dir; ; d = dirname(d)) { if (depNames(join(d, 'package.json')).includes(name)) return true; if (d === top || dirname(d) === d) return false; }
}
/** Installed already, or in the lockfile through another package: it works as it is. */
function here(dir, name) {
  for (let d = dir; ; d = dirname(d)) { if (existsSync(join(d, 'node_modules', name, 'package.json'))) return true; if (dirname(d) === d) break; }
  const lock = findLockfile(dir), text = lock ? readPlain(lock.file, 32 << 20) : undefined;
  // One that can't be read may have it.
  return !!lock && (typeof text !== 'string' || text.includes(name));
}
