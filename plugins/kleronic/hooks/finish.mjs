// The check of the finished app: once, when the agent is about to say "done", and only if a package list changed since the last look
// (finish-state.mjs). The guard sees one package at a time, as each is added; this sees what the app ended up with: every direct
// dependency at the version it would install, packages the source needs that no list has, two npm packages no version of which can
// live together, and a lockfile that is behind. The lookups, the rule on which names may leave and the time limits are the guard's own. It speaks only when there is
// something to fix, once for each thing, and an answer that didn't come is never taken for a good one: then it says nothing.
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { checkAll, cmpVer, disjoint, exactVersion, getJson, isName, leftBy, noneYet, NPM, parseRange, parseVer, plainPath, plainRange, plainSource, plainVersion, pool, resolveSpec, sameStep, sayText, sevName } from './advisories.mjs';
import { around, clearOld, dirKey, lists, nameKey, print, readFinish, toldKey, topOf, writeFinish } from './finish-state.mjs';
import { asksIn, byHand, heldIn, yamlBlock } from './deps.mjs';
import { isCopy, jsUsed, pyUsed, sources } from './imports.mjs';
import { addIn, appFolders, depSpec, elsewhere, fits, membersOf, notOurs, oneList, PLAIN_PATH, readState, sendableIn, topFlag, verdictCache, visibilityCache, workspaceOf } from './lib.mjs';
import { findLockfile, otherLocks } from './lockfiles.mjs';
import { saysElsewhere } from './setup-says.mjs';
import { allows, cmpPy, isPre, parsePy, parseSpec, pickPy, pinned, pyName } from './pep440.mjs';
import { pyFromEdit, pyPlan } from './pyguard.mjs';
import { isKnownPy } from './pypi-names.mjs';
import { checkPy, PYPI, pyKey } from './pypi.mjs';
import { indexSays, notAList, parseReq, whichIndex } from './python.mjs';
import { projectTool, toolsOf } from './registry-of.mjs';
import { goesWith, lowestPython, markerSays, newerOf, whatMoves } from './together.mjs';
import { CONFIG_MAX, projectTop, readJson, readPlain, real, refused, there } from './safe.mjs';
import { isBestKnown, publicNames } from './public-names.mjs';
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
    const spec = poetrySpec(v), far = v?.path ? 'local' : v?.git || v?.url || v?.source ? 'afar' : 'odd', extras = Array.isArray(v?.extras) ? `[${v.extras.join(',')}]` : '';
    return { name: n, far, t: spec === null ? null : `${n}${extras}${spec}` };
  });
}
/** Versions uv.lock or poetry.lock settled on, every one of them (one for older Pythons, another for newer), and the packages Poetry got from somewhere other than PyPI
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
      versions.set(n, new Set([...(versions.get(n) ?? []), m[2]]));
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
  const groups = [], names = new Set(), dirs = new Set(), lost = new Set(), set = new Set(), far = { local: new Set(), afar: new Set(), odd: new Set() }, unread = new Set(), prose = new Set();
  let sure = true;
  for (const file of files) {
    const text = readPlain(file);
    if (typeof text !== 'string') { sure = false; continue; }
    if (!/\.toml$/i.test(file) && notAList(text)) { sure = false; prose.add(file); continue; }
    const g = pyFromEdit({ file, before: '', after: text, top }), at = /[\\/]requirements$/.test(dirname(file)) ? dirname(dirname(file)) : dirname(file);
    if (!g || g.unread.length || g.unread === undefined) sure = false;
    if (!g) continue;
    for (const n of g.lost ?? []) lost.add(n);
    dirs.add(at);
    let own = [];
    if (/\.toml$/i.test(file)) {
      own = poetryReqs(text);
      const j = readToml(text);
      if (!j || [j.project?.dynamic].flat().includes('dependencies')) sure = false;
      if ([j?.project?.dynamic].flat().includes('dependencies')) unread.add('dependencies that the build works out (pyproject.toml says "dynamic")');
      for (const t of [j?.tool?.uv?.['override-dependencies']].flat()) { const n = parseReq(String(t ?? ''))?.name; if (n) set.add(n); }
      for (const [n, v] of Object.entries(j?.tool?.uv?.sources ?? {})) { const one = [v].flat(), k = one.some((x) => x?.git || x?.url) ? 'afar' : one.some((x) => x?.workspace || x?.path) ? 'local' : null; if (k) far[k].add(pyName(n)); }
      // Tools with tables of their own for what they install, which aren't read here.
      const tables = ['pdm', 'hatch', 'rye', 'flit', 'pixi', 'briefcase', 'conda', 'conda-lock'].filter((x) => j?.tool?.[x] && (x !== 'hatch' || j.tool.hatch.envs) && (x !== 'pdm' || j.tool.pdm['dev-dependencies']));
      if (tables.length) sure = false;
      for (const x of tables) if (!/^(?:rye|flit)$/.test(x)) unread.add(`what ${x}'s own tables in pyproject.toml list`);
    }
    g.reqs = [...(g.reqs ?? []), ...own.filter((x) => x.t).map((x) => ({ t: x.t, file: g.name, poetry: true }))].map((x) => ({ ...x, from: x.path ?? file }));
    for (const x of own) { names.add(pyName(x.name)); if (!x.t) far[x.far].add(pyName(x.name)); }
    for (const x of g.reqs) { const r = parseReq(x.t), n = r?.name ?? /^([\w.-]+)\s{0,9}(?:\[[^\]]{0,500}\])?\s{0,9}@/.exec(x.t)?.[1]; if (n) names.add(pyName(n)); else sure = false; }
    if (/\.toml$/i.test(file) && !g.reqs.length && !own.length && !readToml(text)?.project) continue; // a formatter's settings: no list
    groups.push(g);
  }
  for (const d of dirs) if (['setup.py', 'setup.cfg', 'Pipfile', 'environment.yml', 'environment.yaml', 'conda.yml', 'pixi.toml'].some((f) => existsSync(join(d, f)))) sure = false;
  return { groups, names, sure, dirs, far, unread, lost, set, prose };
}
/** Plain source or a page: not a list, a lockfile, or settings that may say where packages come from. */
const isSource = (f) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|ipynb|html?)$/i.test(f) && !/(?:^|[._-])(?:config|setup|conf|noxfile|\.?pnpmfile)\.\w+$|\.config\./i.test(basename(f));
const isPyList = (f) => basename(f) !== 'package.json';

// ---------- what the session began with ----------

const depNames = (file) => { const j = readJson(file); return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => (j?.[k] && typeof j[k] === 'object' ? Object.keys(j[k]) : [])); };
/** Each package with what is asked of it, as the look asks: a catalog's version, an alias's own name. */
const depAsks = (file) => asksIn(readJson(file), dirname(file)).flatMap((x) => [x.key, x.name, jsAsk(x.name, x.range)]);
/** A package with what is asked of it: changed, it is this session's doing. */
const jsAsk = (name, range) => `${name}@${String(range).trim()}`, pyAsk = (t) => `pypi:${String(t).split(';')[0].replace(/\s+/g, '').toLowerCase()}`;
function hadOf(top) {
  const files = lists(top), py = pyLists(files.filter(isPyList), projectTop(top));
  return [...new Set([...files.filter((f) => !isPyList(f)).flatMap((f) => [...depNames(f), ...depAsks(f)]), ...[...py.names].map(pyKey), ...py.groups.flatMap((g) => g.reqs.map((x) => pyAsk(x.t)))])].map(nameKey);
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
const lenient = (dir, pj, env) => !!pj?.overrides || (!!(pj?.resolutions || pj?.pnpm?.overrides) && toolsOf(dir).some((t) => t !== 'npm')) || /^(?:1|true)$/i.test(String(env.npm_config_legacy_peer_deps ?? env.NPM_CONFIG_LEGACY_PEER_DEPS ?? env.npm_config_force ?? '')) || [join(dir, '.npmrc'), join(homedir(), '.npmrc')].some((f, i) => { const t = readPlain(f, CONFIG_MAX, { own: i === 1 }); return t === null || /^[ \t]{0,50}(?:legacy-peer-deps|force)[ \t]{0,50}(?:=[ \t]{0,50}(?:true|1))?[ \t]{0,50}\r?$/m.test(t ?? ''); });
/** The build part of a version is no part of which version it is: npm drops it when a package is published, and when it looks one up. */
const noBuild = (v) => (typeof v === 'string' && v.length <= 200 ? v.replace(/(\d[\w.-]*)\+[0-9A-Za-z.-]+/g, '$1') : v);
/** What a version needs its project to have beside it. A package it lists in `dependencies` or `optionalDependencies` too isn't one of
 *  them: there npm reads the dependency and installs a copy of its own (arborist's Node loads those last; 25 Dec: expo-router 57.0.32
 *  beside another react-native-screens installs). */
function peersOf(d) {
  const all = d?.peerDependencies, own = { ...d?.dependencies, ...d?.optionalDependencies };
  return all && typeof all === 'object' ? Object.fromEntries(Object.entries(all).filter(([n]) => !Object.hasOwn(own, n))) : {};
}
/** Two direct dependencies of one package.json that `npm install` refuses: one asks for a version of the other that its own range can
 *  never give. npm refuses over an optional peer too, once the project lists it itself (25 Dec: next-auth 4 beside nodemailer 9). Only
 *  when the two ranges can't meet at all. `peers(name, version)`: from the lockfile's own entry where there is one, else from npm. A
 *  lockfile doesn't mean npm lets them through: one made with --legacy-peer-deps stops `npm install` and `npm ci` alike (26 Dec, 411
 *  public apps asked of npm itself: 3 refused, each by both). */
function clashes(dir, deps, picked, peers) {
  const out = [];
  for (const [name, version] of picked) {
    for (const [other, wants] of Object.entries(peers(name, version))) {
      const has = deps[other];
      if (other === name || typeof has !== 'string' || typeof wants !== 'string' || has.length > 200 || wants.length > 200 || elsewhere(has) || !disjoint(has, wants)) continue;
      out.push({ kind: 'clash', name, version, other, has, wants, dir });
    }
  }
  return out;
}

/** Which way `wants` lies from `has`, two ranges that can't meet: { range, way: 'newer' | 'older' }, the newer part of it where it has one. */
function wayTo(wants, has) {
  const low = (t) => { const n = (parseRange(t) ?? []).map((set) => set.find(([op]) => op === '=' || op[0] === '>')?.[1]).map((c) => (c ? `${c.major}.${c.minor}.${c.patch}` : '0.0.0')); return n.sort(cmpVer)[0] ?? '0.0.0'; };
  const up = wants.split('||').map((t) => t.trim()).filter((t) => cmpVer(low(t), low(has)) > 0 || (cmpVer(low(t), low(has)) === 0 && !/^[\s<]/.test(t) && /^\s*</.test(has)));
  return up.length ? { range: up.join(' || '), way: 'newer', major: !sameStep(low(up[0]), low(has)) } : { range: wants, way: 'older' };
}
/** Two packages that can't be together, solved by moving the one that asks: { newer: version } it can go up to and take what the project
 *  has, { older: true } when only versions behind it do, {} when none does, null when npm's list of its versions didn't come. */
async function otherWay({ name, version, other, has }, deps, picked, { peers, watched, deadline, vet }) {
  const got = await watched(`${NPM}/${name.replace('/', '%2F')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!got?.versions) return null;
  const beside = picked.get(other);
  const goes = (v) => {
    const mine = peersOf(got.versions[v]);
    if (beside && typeof mine[other] === 'string' && !fits(beside, mine[other])) return false;
    return Object.entries(mine).every(([n, r]) => typeof r !== 'string' || typeof deps[n] !== 'string' || !disjoint(deps[n], r))
      && [...picked].every(([n, x]) => { const r = n === name ? undefined : peers(n, x)[name]; return typeof r !== 'string' || fits(v, r) || !fits(version, r); });
  };
  const all = Object.keys(got.versions).filter((v) => plainVersion(v) === v && !v.includes('-') && !got.versions[v]?.deprecated && goes(v)).sort(cmpVer), up = all.filter((v) => cmpVer(v, version) > 0);
  // The nearest step up that takes it, at its newest; the next one when that has an advisory of its own.
  const steps = [...new Map(up.map((v) => [/^0\.\d+|^\d+/.exec(v)[0], v])).values()].slice(0, 3);
  for (const v of steps) if (await vet(v)) return { newer: v };
  return all.length > up.length ? { older: true } : up.length ? null : {};
}

/** Whether the version to use instead goes with the project's other packages, and what has to move with it when it doesn't (together.mjs):
 *  `moves`, and `beside`, who asks for what. `stuck`: something has to, and what wasn't found. `unsure`: it couldn't be told. A lesser
 *  advisory isn't worth any of these. */
function settle(r, got) {
  r.beside = got.say; r.moves = got.moves;
  if (!got.ok) r.stuck = true; else if (got.unsure) { r.unsure = true; if (got.blank) r.blank = got.blank; }
  if (got.version !== r.fix.version) r.fix = { ...r.fix, version: got.version };
}
async function besideNpm({ found, pub, pick, docs, watched, deadline, top, vet }) {
  const mine = found.filter((x) => x.r.fix?.kind === 'fix');
  if (!mine.length) return;
  const lock = findLockfile(top), locked = /^(?:package-lock|npm-shrinkwrap)/.test(lock?.kind ?? '') ? readJson(lock.file, 32 << 20)?.packages : null, full = new Map();
  const get = (n) => { if (!full.has(n)) full.set(n, watched(`${NPM}/${n.startsWith('@') ? n.replace('/', '%2F') : n}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(Math.max(1, Math.min(2500, deadline - Date.now()))) }).then((r) => (r.ok ? r.json() : null)).catch(() => null)); return full.get(n); };
  const entry = (n, v) => docs.get(n)?.versions[v] ?? [readJson(join(top, 'node_modules', n, 'package.json')), locked?.[`node_modules/${n}`]].find((x) => x?.version === v);
  const asks = async (n, v) => { let e = entry(n, v); if (!e) { await get(n); e = entry(n, v); } return e ? Object.entries(peersOf(e)).filter(([, r]) => typeof r === 'string' && r.length <= 200).map(([name, r]) => ({ name, ok: (x) => fits(x, r), say: `${`${n} ${plainVersion(v)}`.trim()} asks for ${name} ${showRange(r)}` })) : null; };
  const newer = async (n, ok, left) => { const j = await get(n), from = have.get(n)?.v; return newerOf(Object.keys(j?.versions ?? {}).filter((v) => ok(v) && plainVersion(v) === v && !v.includes('-') && (left || !j.versions[v]?.deprecated)), from, { cmp: cmpVer, same: sameStep, per: 60 }); };
  // A package that is deprecated as a whole still moves with its family (@angular/animations).
  const options = async (n, ok) => { return [...new Set([...await newer(n, ok, false), ...await newer(n, ok, true)])]; };
  let have;
  for (const x of mine) {
    // What one folder installs: a version another folder has is no answer to what this one needs.
    const at = x.d.at?.[0], near = pub.filter((s) => (at ? s.d.at?.includes(at) : !s.d.at));
    have = new Map(near.map((s) => [s.name, { v: pick(s) }]).filter(([, h]) => h.v));
    have.set(x.r.name, { v: x.r.version });
    if (x.r.fix.kind === 'fix') settle(x.r, x.r.kind === 'lesser' ? { version: x.r.fix.version, ...await whatMoves({ name: x.r.name, to: x.r.fix.version, have, asks, options: async () => [], safe: vet }) } : await goesWith({ name: x.r.name, fix: x.r.fix, have, asks, options, safe: vet }));
    x.r.with = new Map(near.map((s) => [s.name, s.d]));
    x.r.has = have;
    // Every package the lists name fits, and npm still stops at one the lockfile holds for the old version (26 Dec, a real app: vite 6 beside
    // the svelte-inspector of the older plugin). Let past it once, npm replaces that one too, and a plain npm i then has nothing to object to.
    const own = findLockfile(at ? join(top, at) : top), all = x.r.fix.kind === 'fix' && !x.r.stuck ? npmLock(own)?.all : null;
    const goes = new Map([[x.r.name, [x.r.version, x.r.fix.version]], ...(x.r.moves ?? []).map((m) => [m.name, [m.from, m.version]])]);
    const stops = Object.entries(all ?? {}).find(([k, e]) => { const n = k.split('node_modules/').at(-1); return k.startsWith('node_modules/') && !have.has(n) && Object.entries(peersOf(e)).some(([p, r]) => goes.has(p) && typeof r === 'string' && r.length <= 200 && fits(goes.get(p)[0], r) && !fits(goes.get(p)[1], r)); });
    if (stops) x.r.holds = stops[0].split('node_modules/').at(-1);
  }
}

/** npm's own lockfile of a folder, by path; null for none, for one of another tool and for one that can't be read, and `{ old: true }` for
 *  version 1, which says nothing of peers and which npm installs from whatever they ask. */
function npmLock(lock) {
  if (!/^(?:package-lock|npm-shrinkwrap)/.test(lock?.kind ?? '')) return null;
  const j = readJson(lock.file, 32 << 20), all = j?.packages;
  return all && typeof all === 'object' && j.lockfileVersion !== 1 ? { all } : j ? { old: true } : null;
}
/** What package.json asks for and its lockfile doesn't have, or has in a version that doesn't fit, an optional one too: `npm ci` stops
 *  there (26 Dec: it did in each of the 10 of 411 public apps this names). Only what a list names: in 16 more the lockfile was behind deeper
 *  down, which isn't looked at. `parts`: the folders npm installs together, [{ at, deps }]. */
function behind(all, parts, overrides) {
  const set = overrides ? JSON.stringify(overrides) : '', out = [];
  for (const { at, deps } of parts) for (const [name, range] of Object.entries(deps)) {
    if (typeof range !== 'string' || range.length > 200 || !parseRange(range) || set.includes(`"${name}`)) continue;
    const e = (at && all[`${at}/node_modules/${name}`]) || all[`node_modules/${name}`];
    if (!e) out.push({ name, range }); else if (!e.link && exactVersion(e.version) && !(e.name && e.name !== name) && !fits(e.version, range)) out.push({ name, range });
  }
  return out;
}

const noVersion = (s, docs) => ({ r: { kind: 'noversion', name: s.name, version: s.version, newest: exactVersion(docs.get(s.name)?.['dist-tags']?.latest) ?? undefined }, d: s.d, asks: [jsAsk(s.name, s.d.range)] });

async function npmSide({ top, env, session, opts, fetch: net, deadline, cache, verdicts, fresh, ours, listed }) {
  const ws = workspaceOf(top), { read: folders, left } = appFolders(top, ws, opts.folders), out = { left, found: [], late: false, deps: new Set(), known: false, folders, ws, two: [], asked: [], kept: [], afar: [], guessed: [], un: [], names: new Set(), mine: new Set(), noCatalog: [], odd: [], peers: [], held: heldIn(top, ws) };
  if (!existsSync(join(top, 'package.json')) && !folders.length) return out;
  const { list, root } = oneList(top, folders, { apart: true });
  // Lockfiles of two tools in one folder and nothing that says which counts: what each has installed is looked at.
  out.two = [];
  for (const x of [{ dir: top, at: '', deps: root.deps }, ...folders]) for (const { kind, versions } of otherLocks(x.dir, x.deps)) {
    if (!(ws && x.at && findLockfile(x.dir)?.rel)) out.two.push([x.at, findLockfile(x.dir).kind, kind]);
    for (const d of list.filter((y) => !y.far && !y.private && (x.at ? y.at?.includes(x.at) : !y.at))) { const v = versions[d.name]; if (v && d.version && v !== d.version && !list.some((y) => y.name === d.name && y.version === v)) list.push({ ...d, version: v, at: x.at ? [x.at] : undefined }); }
  }
  const own = notOurs(top, ws, folders, ours), mine = membersOf(ws);
  // The version in the lockfile, whatever set it. Where the list asks for another and no override says why, the lockfile is behind: what the next install would bring is looked at too.
  const asks = list.filter((d) => !d.far && !d.private && !own.has(d.name)).flatMap((d) => (!d.version ? [depSpec(d.name, d.range)] : [{ name: d.name, version: d.version }, ...(!fits(d.version, d.range) && parseRange(d.range) && !out.held(d).set ? [depSpec(d.name, d.range)] : [])]).map((s) => { return s && s.name === d.name ? { ...s, ...(s.version ? { version: noBuild(s.version) } : {}), d } : null; })).filter(Boolean);
  // For the check by hand, which says what it didn't look at: names that may be private, and packages from git or a URL.
  // Every name there is ends up in one of these, so that none is passed over without a word.
  const far = (why) => [...new Set(list.filter((d) => d.far === why && !own.has(d.name)).map((d) => d.name))], all = [root, ...folders];
  for (const d of list) out.names.add(d.name);
  out.mine = new Set([...list.filter((d) => mine.has(d.name)).map((d) => d.name), ...list.filter((d) => d.far === 'local').map((d) => d.name)]);
  out.noCatalog = far('catalog');
  out.odd = [...new Set([...all.flatMap((x) => x.odd), ...list.filter((d) => !d.far && !d.private && !own.has(d.name) && !asks.some((s) => s.name === d.name)).map((d) => d.name)])];
  out.peers = [...new Set(all.flatMap((x) => x.peers))].filter((n) => !out.names.has(n));
  for (const n of out.peers) if (mine.has(n)) out.mine.add(n);
  for (const n of [...out.odd, ...out.peers]) out.names.add(n);
  out.peers = out.peers.filter((n) => !mine.has(n));
  const hid = [...new Set(list.filter((d) => !d.far && !mine.has(d.name) && (d.private || own.has(d.name))).map((d) => d.name))];
  out.kept = hid;
  out.afar = far('afar');
  // There is a lockfile, and which version it has can't be read from it (bun.lockb): what the range would bring is looked at instead.
  out.guessed = asks.filter(({ d, version }) => !d.version && !exactVersion(version) && !out.held(d).set && (d.at?.length ? d.at.map((x) => join(top, x)) : [top]).some((x) => findLockfile(x))).map((s) => s.name);
  if (!asks.length) return out;
  const { pub, npmAuth, isNpm } = await sendableIn(top, [...(there(join(top, 'package.json')) ? [{ dir: top, ...root }] : []), ...folders], asks, { ...opts, ws, session, ...(listed ? { listed: true } : { away: false }) });
  out.asked = pub.map((s) => s.name); out.kept = [...new Set([...hid, ...asks.map((s) => s.name)])].filter((n) => !out.asked.includes(n));
  const { docs, watched } = docsOf(net);
  // A name npm doesn't have is somebody's own unless this session added it, it has no scope and npm is certainly where it comes from.
  const theirs = (s) => !fresh(s.name) || s.name.startsWith('@') || s.loose || !isNpm(s.name) || npmAuth;
  /** One listed under a name of its own is no answer to what another package needs beside it. */
  const plain = pub.filter((s) => !s.d.as);
  const by = new Map(pub.map((s) => [s.name, s]));
  /** Another version is installed than the one asked about: nothing is claimed of it, and the check by hand says it wasn't looked at. */
  const setElsewhere = (s) => { const { set } = out.held(s.d), yes = !!set && !set.refused; if (yes) out.un.push({ kind: 'unchecked', name: s.name, why: 'set' }); return yes; };
  const res = await checkAll(pub.map(({ name, version }) => ({ name, version })), { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: (n) => (theirs(by.get(n)) ? 'skip' : undefined), deadline, lesser: true, names: publicNames() });
  res.forEach((r, i) => {
    // No lockfile to say which version an override left: what the list asks for isn't what is installed, good or bad.
    if (!pub[i].d.version && !/^(?:unchecked|missing)$/.test(r?.kind) && out.held(pub[i].d).set) { out.un.push({ kind: 'unchecked', name: pub[i].name, why: 'set' }); return; }
    if (r?.kind === 'unchecked') {
      // npm sent the whole list of versions and the range fits none of them: `npm install` stops there too.
      const s = pub[i], all = docs.get(s.name)?.versions;
      if (r.why === 'version' && all && Object.keys(all).length && parseRange(String(s.version ?? '')) && !resolveSpec(s.version, docs.get(s.name))) { if (!setElsewhere(s)) out.found.push(noVersion(s, docs)); } else { out.un.push(r); if (r.why !== 'version') out.late = true; }
      return;
    }
    if (r && !(r.kind === 'missing' && (theirs(pub[i]) || setElsewhere(pub[i])))) out.found.push({ r, d: pub[i].d, asks: [jsAsk(r.name, pub[i].d.range)] });
  });
  const pick = (s) => exactVersion(s.version) ?? resolveSpec(s.version, docs.get(s.name));
  // A version written out in full is taken as it is, and npm was asked about the latest one only. By hand there is time to ask for that
  // very version: whether it exists, and what it needs beside it.
  if (opts.exact) await pool(pub.filter((s, i) => exactVersion(s.version) && !/^(?:missing|malware)$/.test(res[i]?.kind) && !/^(?:npm|version)$/.test(res[i]?.why) && (docs.has(s.name) || cache?.get(s.name) === 'public') && !docs.get(s.name)?.versions[exactVersion(s.version)]), 16, async (s) => {
    const v = exactVersion(s.version), r = await getJson(net, `${NPM}/${s.name.replace('/', '%2F')}/${encodeURIComponent(v)}`, { headers: { accept: 'application/json' } }, Math.max(1, Math.min(2500, deadline - Date.now()))).catch(() => null);
    // An advisory on a version that isn't there: that it isn't there is the news.
    if (r?.status === 404 && noBuild(s.d.version) !== s.version) { if (!setElsewhere(s)) out.found = [...out.found.filter((x) => x.r.name !== s.name), noVersion(s, docs)]; } else if (r?.body?.version === v) { if (!docs.has(s.name)) docs.set(s.name, { versions: {}, 'dist-tags': {} }); docs.get(s.name).versions[v] = r.body; }
  });
  await besideNpm({ found: out.found, pub: plain, pick, docs, watched, deadline, top, vet: (name, version) => checkAll([{ name, version }], { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: () => 'skip', deadline }).then(([r]) => !r) });
  for (const s of pub) out.deps.add(s.name);
  // Which of them needs which version of another, folder by folder, and whether the lockfile is behind. What npm really does was measured
  // shape by shape (26 Dec): a member of a workspace is refused only while there is no lockfile.
  const parts = [{ dir: top, deps: root.deps, at: '' }, ...folders], members = new Set((ws?.members ?? []).map((m) => real(m.dir))), wsTop = ws ? real(ws.root) : null;
  for (const x of parts) {
    const lock = findLockfile(x.dir), member = !!ws && real(x.dir) !== wsTop && members.has(real(x.dir));
    if (projectTool(x.dir) !== 'npm') continue;
    const home = member ? ws.root : x.dir, pj = readJson(join(home, 'package.json')), kept = npmLock(lock), all = member ? null : kept?.all;
    if (all) {
      const together = [x, ...(ws && real(x.dir) === wsTop ? folders.filter((y) => members.has(real(y.dir))) : [])].map((y) => { const j = readJson(join(y.dir, 'package.json')); return { at: relative(x.dir, y.dir).split(sep).join('/'), deps: { ...j?.devDependencies, ...j?.dependencies, ...j?.optionalDependencies } }; });
      const names = behind(all, together, pj?.overrides);
      if (names.length) out.found.push({ r: { kind: 'stale', name: basename(lock.file), names: [...new Set(names.map((n) => n.name))] }, d: { at: x.at ? [x.at] : undefined }, asks: names.map((n) => jsAsk(n.name, n.range)) });
    }
    if ((lock && !all) || lenient(home, pj, env)) continue;
    // The version the lockfile has, where the list still takes it: that is the one npm keeps.
    const lockOf = (n) => { const e = all?.[`node_modules/${n}`]; return e && !e.link && typeof x.deps[n] === 'string' && exactVersion(e.version) && fits(e.version, x.deps[n]) ? e : null; };
    const peers = (n, v) => { const e = lockOf(n); return peersOf(e?.version === v ? e : docs.get(n)?.versions[v]); };
    const picked = [...new Map(plain.filter((s) => (x.at ? s.d.at?.includes(x.at) : !s.d.at) && !all?.[`node_modules/${s.name}`]?.link).map((s) => { const v = lockOf(s.name)?.version ?? pick(s); return v ? [s.name, v] : null; }).filter(Boolean))];
    for (const c of clashes(x.dir, x.deps, picked, peers)) {
      if (all) c.locked = true;
      // Never sent back to versions the guard would stop.
      if (by.has(c.other)) { const [bad] = await checkAll([{ name: c.other, version: c.wants }], { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: () => 'skip', deadline }); if (bad?.kind === 'unchecked') out.late ||= bad.why !== 'version'; else if (bad) c.bad = bad; }
      c.move = await otherWay(c, x.deps, new Map(picked), { peers, watched, deadline, vet: (version) => checkAll([{ name: c.name, version }], { fetch: watched, ms: opts.ms, cache, verdicts, notPublic: () => 'skip', deadline }).then(([r]) => !r || r.kind === 'unchecked') });
      out.found.push({ r: c, d: { at: x.at ? [x.at] : undefined }, asks: [jsAsk(c.name, x.deps[c.name]), jsAsk(c.other, c.has)] });
    }
  }
  // What the direct dependencies bring by themselves. Only when all of them were asked about: else one unread may bring it.
  out.brings = async () => {
    if (new Set(pub.map((s) => s.d)).size !== list.filter((d) => !mine.has(d.name)).length || out.odd.length) return null;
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
/** What a version needs when PyPI has no list of it (an older upload, 26 Dec: django-debug-toolbar 3.6.0): the packages its newest version asks
 *  for and the frameworks it says it is for, each only to be named as one it couldn't be told about, but for a version it says it was made for. */
function unlisted(info, newest) {
  const out = new Map(), made = (Array.isArray(info.classifiers) ? info.classifiers : []).map((c) => /^Framework :: (\w[\w .-]{0,40}?)(?: :: (\d+\.\d+))?$/.exec(c)).filter(Boolean);
  for (const l of (Array.isArray(newest?.requires_dist) ? newest.requires_dist : []).slice(0, 500)) { const r = parseReq(l), at = l.indexOf(';'); if (r?.name && (at < 0 || markerSays(l.slice(at + 1)) !== false)) out.set(r.name, []); }
  for (const [, name, v] of made) { const n = pyName(name); out.set(n, [...(out.get(n) ?? []), ...(v ? [v] : [])]); }
  return [...out].map(([name, vs]) => ({ name, fits: (x) => vs.some((v) => x === v || x.startsWith(`${v}.`)) }));
}
/** The same question for Python: what each package's own page says it needs, by the Python the project runs on where that is known. `dirOf`:
 *  the folder a line belongs to, `lowest`: the lowest Python that folder says it runs on. */
async function besidePy({ found, specs, pages, net, deadline, vet, dirOf, lowest }) {
  const mine = found.filter((x) => x.r.fix?.kind === 'fix');
  if (!mine.length) return;
  const got = new Map(), page = (path) => { if (!got.has(path)) got.set(path, pages.has(path) ? Promise.resolve(pages.get(path)) : pyGet(net, path.split('/').map(encodeURIComponent).join('/'), deadline)); return got.get(path); };
  const list = async (n) => { const j = await page(n); return j?.releases ? Object.entries(j.releases).filter(([x, f]) => parsePy(x) && Array.isArray(f) && f.some((y) => y?.yanked !== true)).map(([x]) => x) : null; };
  const infoOf = async (n, v) => { const j = pages.get(n); return (j?.info?.version === v ? j : await page(`${n}/${v}`))?.info ?? null; };
  const PY = 'python itself';
  await pool([...new Set(mine.map((x) => dirOf(x.py)))], 1, async (dir) => {
    const near = specs.filter((s) => dirOf(s) === dir), have = new Map(), low = lowest(dir), python = near.find((s) => s.python)?.python ?? undefined;
    await pool(near, 16, async (s) => {
      const v = pinned(s.spec) ?? pickPy(s.spec, (await list(s.name)) ?? [], { pre: s.pre }), pin = pinned(s.had);
      if (v && (!have.has(s.name) || s.locked)) have.set(s.name, { v, extras: s.extras.replace(/[[\]]/g, '').split(',').filter(Boolean), py: s, ...(pin || !s.had.length ? {} : { takes: (x) => allows(s.had, x) }) });
    });
    for (const s of near) if (have.has(s.name)) { const h = have.get(s.name); have.delete(s.name); have.set(s.name, h); }
    if (low ?? python) have.set(PY, { v: low ?? python });
    const memo = new Map(), asks = async (n, v) => {
      if (n === PY) return [];
      const k = `${n}/${v}`;
      if (!memo.has(k)) memo.set(k, infoOf(n, v).then(async (info) => {
        if (!info) return null;
        const bare = Array.isArray(info.requires_dist) ? [] : unlisted(info, (await page(n))?.info).filter((x) => have.has(x.name));
        const who = `${n} ${plainVersion(v)}`.trim(), runs = info.requires_python ? parseSpec(info.requires_python) : null;
        return [...(runs ? [{ name: PY, ok: (x) => allows(runs, x), say: `${who} needs Python ${saySpec(runs)}, and this project says it runs on ${plainVersion(low ?? python)}` }] : []),
          ...bare.map(({ name, fits }) => ({ name, blank: true, ok: (x) => fits(x) || null, say: (x) => `PyPI doesn't list what ${who} needs, so whether it goes with ${name} ${plainVersion(x)} couldn't be told` })),
          ...(Array.isArray(info.requires_dist) ? info.requires_dist : []).slice(0, 500).flatMap((l) => {
            const r = parseReq(l), at = l.indexOf(';'), counts = at < 0 ? true : markerSays(l.slice(at + 1), { python, extras: have.get(n)?.extras });
            return !r?.name || counts === false ? [] : [{ name: r.name, ok: (x) => allows(r.spec, x) || (counts ? false : null), say: `${who} asks for ${r.name}${saySpec(r.spec)}` }];
          })];
      }));
      return memo.get(k);
    };
    const options = async (n, ok) => (n === PY ? [] : newerOf(((await list(n)) ?? []).filter((v) => (!isPre(v) || isPre(have.get(n).v)) && ok(v)), have.get(n).v, { cmp: cmpPy, same: sameStep }));
    for (const x of mine.filter((y) => dirOf(y.py) === dir)) {
      // A lockfile can hold one version for older Pythons and one for newer: this is about the one with the hole.
      if (have.has(x.r.name)) have.set(x.r.name, { ...have.get(x.r.name), v: x.r.version });
      settle(x.r, x.r.kind === 'lesser' ? { version: x.r.fix.version, ...await whatMoves({ name: x.r.name, to: x.r.fix.version, have, asks, options: async () => [], safe: vet }) } : await goesWith({ name: x.r.name, fix: x.r.fix, have, asks, options, safe: vet }));
      x.r.with = new Map([...have].map(([n, h]) => [n, h.py]));
      // The project doesn't say which Python it runs on, and this version wants a newer one than the version in use did.
      if (!have.has(PY)) { const [is, was] = await Promise.all([x.r.fix.version, x.r.version].map((v) => infoOf(x.r.name, v).then((i) => lowestPython(i?.requires_python)))); if (is && cmpPy(is, '3.10') >= 0 && !(was && cmpPy(was, is) >= 0)) x.r.python = is; }
    }
  });
}
/** Modules of Python's own that end up in a requirements file by mistake, and that PyPI has no package for. */
const WITH_PYTHON = new Set('abc argparse ast asyncio base64 binascii bisect calendar collections configparser contextlib copy csv ctypes datetime decimal difflib email enum fnmatch fractions functools gc getpass glob gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json logging math mimetypes multiprocessing operator os pathlib pickle platform pprint queue random re sched secrets shutil signal smtplib socket sqlite3 ssl stat statistics string struct subprocess sys tempfile textwrap threading time timeit tkinter traceback types typing unicodedata unittest urllib uuid warnings weakref webbrowser xml zipfile zlib zoneinfo'.split(' '));
const saySpec = (spec) => plainRange(spec.map(([op, v, wild]) => `${op}${v}${wild ? '.*' : ''}`).join(',')) || ' in another version';

async function pySide({ files, top, opts, fetch: raw, deadline, verdicts, fresh, ours, known }) {
  const all = pyLists(files, projectTop(top)), out = { found: [], late: false, specs: [], kept: [], afar: [], un: [], mine: new Set(), odd: [], ...all, unread: [...all.unread] };
  if (!all.groups.length) return out;
  const { pages, net } = pagesOf(raw), locks = new Map(), lockOf = (d) => { if (!locks.has(d)) locks.set(d, pyLocked(d)); return locks.get(d); };
  // One index of its own anywhere in the project may be where any list's packages come from: then only well-known names go.
  const other = known || all.groups.some((g) => g.urls.some((u) => u !== 'public') || whichIndex(g.dirs, { vars: g.vars, ...opts.py }).says !== 'public');
  for (const g of all.groups) { g.loose = other; g.skip = [...(g.skip ?? []), ...[...ours].filter((n) => !isBestKnown(n, true)), ...g.dirs.flatMap((d) => [...lockOf(d).elsewhere])]; }
  const plan = pyPlan(all.groups, opts.py), poetry = new Set(all.groups.flatMap((g) => g.reqs.filter((x) => x.poetry).map((x) => x.t))), from = new Map(all.groups.flatMap((g) => g.reqs.map((x) => [x.t, x.from]))), named = new Map();
  for (const x of all.groups.flatMap((g) => g.reqs)) { const n = parseReq(x.t)?.name, k = `${dirname(x.from ?? '')}|${n}|${JSON.stringify(parseReq(x.t)?.spec)}`; if (n) named.set(k, [...(named.get(k) ?? []), x.from]); }
  const seen = new Map(), specs = [], caps = new Map();
  for (const x of all.groups.flatMap((g) => g.caps ?? [])) { const r = parseReq(x.t); if (r?.name && r.spec?.length) caps.set(r.name, [...(caps.get(r.name) ?? []), { spec: r.spec, path: x.path }]); }
  // A uv workspace keeps one lockfile, at its top.
  const lockFor = (file) => { for (let d = dirname(file), own = d; ; d = dirname(d)) { if (d === own || there(join(d, 'uv.lock'))) { const l = lockOf(d); if (l.versions.size || d !== own) return l; } if (real(d) === real(top) || dirname(d) === d) return lockOf(own); } };
  for (const s of plan.specs) {
    const file = from.get(s.raw), k = `${s.name}${JSON.stringify(s.spec)}`;
    if (seen.has(k)) { const one = seen.get(k); if (file !== one.from) one.also.add(file); continue; }
    const locked = [...((file && lockFor(file).versions.get(s.name)) || [])].filter((v) => parsePy(v)), set = all.set.has(s.name), ok = locked.length && (set || locked.some((v) => allows(s.spec, v)));
    const one = { ...s, from: file, also: new Set((named.get(`${dirname(file ?? '')}|${s.name}|${JSON.stringify(s.spec)}`) ?? []).filter((f) => f !== file)), had: s.spec, poetry: poetry.has(s.raw), caps: caps.get(s.name), ...(set ? { set: true } : {}) };
    seen.set(k, one);
    // What the lockfile installs, each version it holds. Where none of them is what the list asks for, it is behind: what the next install would bring is looked at too.
    if (!ok) specs.push(one);
    if (ok || (!set && /\.toml$/i.test(file))) for (const v of locked) specs.push({ ...one, spec: [['==', v, false]], locked: true });
  }
  const far = new Set(all.groups.flatMap((g) => g.reqs).map((x) => /^([\w.-]+)\s{0,9}(?:\[[^\]]{0,500}\])?\s{0,9}@|^git\+\S*?([\w.-]+?)(?:\.git)?(?:[@#]\S*)?$/.exec(x.t.slice(0, 500))).filter(Boolean).map((m) => pyName(m[1] ?? m[2])));
  // Every line ends up somewhere: looked up, a folder here, from elsewhere, may be private, or not read. One with no name goes by its address.
  const says = (t) => plainSource(t) || 'one with no plain name', put = (kind, n) => { all.far[kind].add(n); all.names.add(n); };
  for (const x of all.groups.flatMap((g) => [...g.reqs, ...(g.edits ?? []).map((t) => ({ t }))])) {
    const r = parseReq(x.t), n = /^([\w.-]+)\s{0,9}(?:\[[^\]]{0,500}\])?\s{0,9}@/.exec(x.t)?.[1] ?? /[#&]egg=([\w.-]+)/.exec(x.t)?.[1];
    if (r?.path) put(/\.(?:whl|zip|tgz|tar(?:\.\w+)?)$/i.test(r.path) ? 'afar' : 'local', n ? pyName(n) : says(x.t)); else if (r?.remote) put('afar', n ? pyName(n) : [...far].find((f) => x.t.toLowerCase().includes(f)) ?? says(x.t));
  }
  const looked = new Set(specs.map((s) => s.name)), only = (s) => [...s].filter((n) => !looked.has(n));
  out.unread = [...new Set([...all.unread, ...all.groups.flatMap((g) => g.unread ?? []), ...plan.unread])]; out.mine = new Set(only(all.far.local)); out.odd = only(all.far.odd);
  for (const n of all.far.afar) far.add(n);
  for (const n of [...all.far.local, ...all.far.odd]) far.delete(n);
  out.specs = specs; out.afar = only(far); out.kept = [...all.names].filter((n) => !far.has(n) && !out.mine.has(n) && !out.odd.includes(n) && !specs.some((s) => s.name === n)); out.whole = !plan.withheld.length && !plan.remote.length;
  const res = await checkPy(specs, { fetch: net, ms: opts.ms, verdicts, deadline, lesser: true });
  res.forEach((r, i) => {
    const s = specs[i], pin = pinned(s.had);
    if (s.set && !s.locked && !/^(?:unchecked|missing)$/.test(r?.kind)) { out.un.push({ kind: 'unchecked', name: s.name, why: 'set' }); return; }
    if (r?.kind === 'unchecked') { if (r.why === 'version' && pin && !s.locked && !pin.includes('+')) out.found.push({ py: s, r: { kind: 'noversion', name: s.name, version: pin }, asks: [pyAsk(s.raw)] }); else { out.un.push(r); if (!/^(?:version|unrated)$/.test(r.why)) out.late = true; } return; }
    if (r && !(r.kind === 'missing' && !fresh(pyKey(s.name)))) out.found.push({ r, py: s, asks: [pyAsk(s.raw)] });
  });
  // A line of requirements/base.txt is installed with the folder above; what a file says of its Python is read there too.
  const dirOf = (s) => { const d = dirname(s.from ?? join(top, 'x')); return basename(d) === 'requirements' ? dirname(d) : d; };
  const lowest = (d) => { const j = readToml(readPlain(join(d, 'pyproject.toml')) ?? ''), says = j?.project?.['requires-python'] ?? j?.tool?.poetry?.dependencies?.python; return lowestPython(typeof says === 'string' ? says : readPlain(join(d, '.python-version'), CONFIG_MAX) ?? /python-([\d.]+)/.exec(readPlain(join(d, 'runtime.txt'), CONFIG_MAX) ?? '')?.[1]); };
  await besidePy({ found: out.found, specs, pages, net, deadline, dirOf, lowest, vet: (name, v) => checkPy([{ name, spec: [['==', v, false]], extras: '' }], { fetch: net, ms: opts.ms, verdicts, deadline }).then(([r]) => !r) });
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

// A clash before the holes: npm refuses their fixes until it is solved.
const ORDER = ['malware', 'missing', 'noversion', 'clash', 'cve', 'undeclared', 'stale', 'lesser'];
const show = (t, n = 80) => sayText(t, n);
/** A range as npm writes one. Anyone may write words after the dash of a version, and what is said here is read by an agent. */
const showRange = (t) => plainRange(t) || 'another version';
const place = (at) => plainPath(at) || 'a folder inside';
const after = (from, to) => (/^\d/.test(from) && !sameStep(from, to) ? ' (a new major version: check what changed)' : '');
/** `>=1.0,<2` stays a range with a new floor, `==1.0` a pin. In Poetry's own table it is written Poetry's way. */
function pyLine(s, version) {
  const pin = pinned(s.had) || !s.had.length;
  if (s.poetry) return `set ${s.shown} to "${pin ? '' : '^'}${version}"`;
  const kept = s.had.filter((x) => /^(?:<=?|!=)$/.test(x[0]) && plainVersion(x[1]) && allows([x], version)).map(([op, v, wild]) => `,${op}${v}${wild ? '.*' : ''}`).join('');
  return `write ${s.shown}${s.extras.length > 60 ? '' : s.extras}${pin ? '==' : '>='}${version}${pin ? '' : kept}`;
}

/** One look at the project in `top`: what is wrong in its lists, and what its source needs that no list has. Shared by the hook, which
 *  speaks only of what the session changed, and `kleronic check` (check.mjs), for which everything counts. `had`: hashes of what isn't
 *  to be laid at anyone's door, `since`: when that was written down; none and 0 mean everything counts. */
export async function look(top, { had = new Set(), since = 0, session, opts = {} } = {}) {
  const env = opts.env ?? process.env, stateDir = opts.stateDir, deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS);
  refused.clear();
  const fresh = (name) => !had.has(nameKey(name));
  const net = opts.fetch || fetch, cache = opts.cache || visibilityCache(session, stateDir), verdicts = opts.verdicts || verdictCache(session, stateDir);
  const near = around(top), files = near.lists, ours = ownNames(near), away = saysElsewhere(top, files.map((f) => dirname(f))), at = (f) => relative(top, f).split(sep).join('/');
  // An answer that didn't come is asked for once more while there is time: most turns are the last one before the person reads the reply.
  const twice = async (side) => { const one = await side(); return one.late && deadline - Date.now() > RETRY_MS ? side() : one; };
  const [js, py] = await Promise.all([twice(() => npmSide({ top, env, session, opts, fetch: net, deadline, cache, verdicts, fresh, ours: ours.js, listed: away.js })), twice(() => pySide({ files: files.filter(isPyList), top, ours: ours.py, known: away.py, opts, fetch: net, deadline, verdicts, fresh }))]);
  verdicts.save();
  const found = [...js.found, ...py.found], maybe = [];

  // What the source needs and no list has. The names found in the source are compared here; not one is looked up.
  const s = sources(top, opts.walkMs ?? WALK_MS);
  // A source file too big to read can hide a need, never make one up: anything else that couldn't be read may be, or name, a list.
  const held = [...refused].filter((f) => !isSource(f));
  if (s && !held.length) {
    const listed = new Set(files.filter((f) => !isPyList(f)).flatMap(depNames));
    for (const d of js.ws?.members ?? []) listed.add(d.name);
    for (let d = top; dirname(d) !== d; d = dirname(d)) for (const n of depNames(join(d, 'package.json'))) listed.add(n);
    // Only what this session did: the file was written since it began, or the package was on a list then.
    const written = (f) => { try { return statSync(f).mtimeMs >= since - 50; } catch { return false; } }, lately = (f, names) => names.some((n) => had.has(nameKey(n))) || written(f);
    // By hand, nobody has just written these files: one may be left over from an older app, and then a package it uses is no fault
    // (26 Dec, 389 public apps). So a copy is passed over and any other is named with an "if". What this session wrote is taken as it is.
    const byHand = !since, skip = (f) => isCopy(top, f) && (byHand || !written(f));
    const APPS = ['next', 'react', 'vue', 'svelte', 'astro', 'nuxt', '@angular/core', 'expo', 'solid-js', 'express', 'fastify', 'hono'], first = depNames(join(top, 'package.json')).filter((n) => APPS.includes(n));
    const second = (d) => byHand && d !== top && !js.ws?.members?.some((m) => real(m.dir) === real(d)) && depNames(join(d, 'package.json')).some((n) => first.includes(n)), maybeOld = byHand ? { maybeOld: true } : {};
    // Preact and React Native for the web stand in for these without a line in any config.
    const standIn = (n) => (/^react(?:-dom)?$/.test(n) && listed.has('preact')) || (n === 'react-native' && listed.has('react-native-web'));
    const jsGone = (js.deps.size || files.some((f) => !isPyList(f)) ? jsUsed(s, skip) : []).filter((x) => !second(x.dir) && !listed.has(x.name) && !listed.has(`@types/${x.name}`) && !listedAbove(x, top) && !standIn(x.name) && lately(x.file, [x.name]) && !here(x.dir, x.name));
    if (jsGone.length) { const brings = js.brings ? await js.brings() : listed.size ? null : new Set(); if (!brings) maybe.push(...jsGone.map((x) => x.name)); else for (const x of jsGone) if (!brings.has(x.name)) found.push({ r: { kind: 'undeclared', name: x.name, file: at(x.file), ...maybeOld }, d: { at: x.dir === top ? undefined : [at(x.dir)] } }); }
    if (py.sure && py.groups.length) for (const x of pyUsed(s, files.filter(isPyList), skip)) {
      if (x.any.some((n) => py.names.has(n))) continue;
      if (!lately(join(top, x.file), x.any.map(pyKey)) || whichIndex([x.dir], { ...opts.py }).says === 'private') continue;
      const brings = py.brings ? await py.brings(x.any) : null;
      if (brings === null) maybe.push(x.name); else if (brings === false) found.push({ r: { kind: 'undeclared', name: x.name, file: x.file, how: x.how, ...(x.how === 'start' ? {} : maybeOld) }, py: { dir: x.dir } });
    }
  }
  return { found, maybe, away, big: !!away.big || js.ws?.sure === false, js, py, files, at, top, read: !!s, cache, held, late: js.late || py.late || held.length > 0 };
}
const rank = (r) => (r.maybeOld ? ORDER.indexOf('stale') + 0.5 : ORDER.indexOf(r.kind));
const WORST = (a, b) => rank(a.r) - rank(b.r) || Number(b.r.sev === 'CRITICAL') - Number(a.r.sev === 'CRITICAL');
/** A lesser advisory with no version that plainly clears it and fits the rest: not worth a word. */
export const notWorth = (r) => r.kind === 'lesser' && (r.fix.kind !== 'fix' || r.unsure || r.stuck || !!r.beside?.length);
/** What a look found that is worth saying, each once in each place it is in, worst first. */
export function worthSaying(found) {
  const seen = new Set(), same = new Map();
  // Nothing to write in either file: the same Python hole in two lists is one thing, with both named.
  const once = found.map((x) => {
    if (!x.py || x.r.kind !== 'cve' || x.r.fix?.kind === 'fix') return x;
    const k = `${x.r.name} ${x.r.version}`, one = same.get(k), files = [x.py.from, ...(x.py.also ?? [])];
    if (one) { for (const f of files) if (f !== one.py.from) one.py.also.add(f); one.asks = [...(one.asks ?? []), ...(x.asks ?? [])]; return null; }
    const y = { ...x, py: { ...x.py, also: new Set(x.py.also) } };
    same.set(k, y);
    return y;
  }).filter(Boolean);
  return once.filter((x) => { const k = JSON.stringify([!!x.py, x.r.kind, x.r.name, x.r.version, x.r.other, x.d?.at?.[0], x.d?.from, x.d?.catalog, x.r.kind === 'undeclared' && x.py?.dir, x.py?.from]); if (notWorth(x.r) || seen.has(k)) return false; seen.add(k); return true; }).sort(WORST);
}
/** A framework's new major version needs its code changed, and its own tool does that. Moved by hand to the versions named here, a new Angular 19
 *  app and a new SvelteKit 2 app installed and no longer built; with the framework's own command both did, with nothing left to fix (27 Dec).
 *  Each: whose packages it moves, and the command, or nothing where a plain install is enough. Tools are named in
 *  full: `npx ng`, before an install, runs whatever the unrelated npm package called ng holds. `rs`: that folder's findings on its packages. */
const majorOf = (v) => parseVer(v)?.major, DLX = { pnpm: 'pnpm dlx', bun: 'bunx' }, FRAMEWORKS = [
  { name: "Angular's", key: '@angular/core', of: /^@angular(?:-devkit)?\//, with: ['typescript', 'zone.js', 'rxjs'], here: (dir, top) => there(join(dir, 'angular.json')) && ![dir, top].some((d) => there(join(d, 'nx.json'))), command(rs, has, tool) {
    const from = majorOf(has('@angular/core')), to = Math.max(...rs.map((r) => majorOf(r.fix.version) ?? 0));
    if (!(from >= 17) || to < from || !has('@angular/cli') || !rs.some((r) => r.moves?.length || r.stuck || !sameStep(r.version, r.fix.version))) return null;
    const first = Math.min(from + 1, to), later = Array.from({ length: Math.max(0, to - first) }, (_, i) => first + 1 + i), ui = ['@angular/material', '@angular/cdk'].find(has);
    return { run: `${DLX[tool] ?? 'npx'} @angular/cli@${first} update ${['@angular/core', '@angular/cli', ...(ui ? [ui] : [])].map((n) => `${n}@${first}`).join(' ')}`,
      then: later.length ? `, commit, then the same with ${later.join(', then ')}: it goes up one major version at a time` : '', from, to, left: '. Then run this check again: a package built on Angular may have to follow' };
  } },
  { name: "SvelteKit's", key: '@sveltejs/kit', of: /^(?:@sveltejs\/.+|svelte|vite)$/, with: ['typescript', 'svelte-check'], here: () => true, command(rs, has, tool) {
    const kit = rs.find((r) => r.name === '@sveltejs/kit');
    if (!kit || majorOf(kit.version) !== 2 || majorOf(kit.fix.version) !== 3) return null;
    return { run: `${DLX[tool] ?? 'npx'} sv@latest migrate sveltekit-3 --tasks all --confirm --install ${tool}`, then: '', from: 2, to: 3, left: '; what is left to do by hand it writes in MIGRATION_TASKS.md' };
  } },
];
/** Every package an override of this folder names, at any depth, `a@1>b` and `**\/b` too, whatever version it sets, the listed one as well: the tool moves the
 *  package, the override holds it, and the install stops or leaves the old one in, with the code already changed. */
const overridden = (dir) => { const j = readJson(join(dir, 'package.json')), out = new Set(), walk = (o, n = 0) => { if (o && typeof o === 'object' && n < 6) for (const [k, v] of Object.entries(o)) { for (const x of k.split(/>|\*\*\//)) out.add(x.replace(/(?!^)@.*$/, '')); walk(v, n + 1); } };
  for (const o of [j?.overrides, j?.resolutions, j?.pnpm?.overrides, Object.fromEntries(yamlBlock(readPlain(join(dir, 'pnpm-workspace.yaml'), CONFIG_MAX) ?? '', 'overrides'))]) walk(o); return out; };
/** One of the framework's packages is another in its place here (`"vite": "npm:rolldown-vite@7"`): the tool would write over that choice. */
const swapped = (dir, of) => { const j = readJson(join(dir, 'package.json')); return ['dependencies', 'devDependencies'].some((k) => Object.entries(j?.[k] && typeof j[k] === 'object' ? j[k] : {}).some(([n, v]) => of.test(n) && /^npm:/.test(String(v)))); };
/** What a folder's list asks for, by the names installed: `"s5": "npm:svelte@5"` is svelte. */
const realNames = (dir) => { const f = join(dir, 'package.json'), j = readJson(f); return [...depNames(f), ...['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((k) => Object.values(j?.[k] && typeof j[k] === 'object' ? j[k] : {})).flatMap((v) => /^npm:((?:@[^/@]+\/)?[^@]+)/.exec(String(v))?.[1] ?? [])]; };
/** Those commands, by folder: [{ of, say }], only where they were seen to work (a second reader's trial, 27 Dec). In every other place the words are
 *  those of any other fix: where another folder lists the framework's packages too (the tool moves one folder, and the other's copies broke the
 *  build), where something it moves is held by an override, a catalog or a patch (it stopped halfway), and in an Nx project (it refuses to run). */
function frameworkMoves(now, toolAt, isHeld, top, { folders, ws }) {
  // Every folder of the workspace, the ones above and beside this check's own too: they install together.
  const by = new Map(), out = new Map(), mine = [{ at: '', dir: top }, ...(folders ?? [])], root = ws?.root ?? top;
  const names = new Map([...mine.map((x) => x.dir), root, ...(ws?.members ?? []).map((m) => m.dir)].map((d) => [real(d), d]).map(([k, d]) => [k, realNames(d)]));
  for (const { r, d, py } of now) if (!py && r.has && r.with && r.fix?.kind === 'fix') { const k = d?.at?.[0] ?? ''; by.set(k, [...(by.get(k) ?? []), r]); }
  for (const [at, all] of by) for (const f of FRAMEWORKS) {
    const rs = all.filter((r) => f.of.test(r.name)), tool = toolAt(at)[0], dir = mine.find((x) => x.at === at)?.dir;
    if (!rs.length || !dir || (at && !PLAIN_PATH.test(at)) || !f.here(dir, top) || [...names].some(([k, all]) => k !== real(dir) && all.some((n) => f.of.test(n))) || swapped(dir, f.of)) continue;
    const c = f.command(rs, (n) => rs[0].has.get(n)?.v, tool), set = [...new Set([root, top, dir])].flatMap((d) => [...overridden(d)]);
    if (!c || set.some((n) => f.of.test(n) || f.with.includes(n)) || [...rs[0].with.keys()].some((n) => (f.of.test(n) || f.with.includes(n)) && isHeld(n, rs[0], at))) continue;
    const up = c.to > c.from, first = [dir, top, root].some((d) => there(join(d, 'node_modules', f.key))) ? 'run' : 'install what is there first, then run';
    out.set(at, [...(out.get(at) ?? []), { of: f.of, name: f.name, said: false, say: `${first} ${at ? `cd ${at} && ` : ''}${c.run}${c.then}${majors(c.from, c.to)}; it moves ${f.name} packages together${up ? ' and makes the code changes they need' : ''}, and stops if there is work you haven't committed${c.left ?? ''}` }]);
  }
  return out;
}
/** What going from one major version to another is called: how many there are to check. One numbered by its year has no count worth saying. */
const majors = (a, b) => (b > a ? ` (${b - a > 1 && a > 0 && a < 1900 ? `${b - a} major versions up: check what changed in each` : 'a new major version: check what changed'})` : '');
/** Next.js 15 made params, cookies and headers promises: an app on 14 that reads them doesn't build after the install, and does after this (27 Dec). */
const nextCode = (r, d, tool) => (r.name === 'next' && [13, 14].includes(majorOf(r.version)) && majorOf(r.fix.version) === 15 ? `; commit, then run ${DLX[tool] ?? 'npx'} @next/codemod@15 next-async-request-api .${d?.at?.[0] ? ` in ${place(d.at[0])}` : ''}, which changes the code that reads params, cookies and headers` : '');
/** Each finding in words: [what is wrong, what to do about it]. `person`: read by the person, not by their agent. */
export function inWords(now, { js, files, at, top }, { person = false } = {}) {
  // The tool of the folder itself: one inside may have a lockfile of its own, of another tool than the top's.
  const tools = new Map(), toolAt = (at = '') => { if (!tools.has(at)) { const d = at ? join(top, at) : top, tool = projectTool(d); tools.set(at, [tool, topFlag(d, tool)]); } return tools.get(at); };
  const add = (name, d) => `${addIn(d?.as && !name.startsWith(`${d.as}@`) ? `${d.as}@npm:${name}` : name, d?.at?.[0], ...toolAt(d?.at?.[0]))}${d?.at?.length > 1 ? ', and the same in the others' : ''}`;
  const past = (r, d) => (r.holds && toolAt(d?.at?.[0])[0] === 'npm' ? ` --legacy-peer-deps, then npm i (npm may stop without it, as package-lock.json still holds ${show(isName(r.holds) ? r.holds : 'a package', 60)} for the old version)` : '');
  const run = (name, version, d) => byHand({ ...d, name }, version, top, js.held) ?? `run ${add(`${name}@${version}`, d)}`;
  const jumpOf = (from, to) => (sameStep(from, to) ? '' : ' (a new major version: check what changed)');
  // What has to move with it, in the same command where one command does it all.
  const spec = (name, version, d) => (d?.as ? `${d.as}@npm:${name}@${version}` : `${name}@${version}`);
  const together = (r, d) => { const all = [{ name: r.name, version: r.fix.version, d }, ...(r.moves ?? []).map((m) => ({ ...m, d: r.with?.get(m.name) }))]; return all.every((m) => !byHand({ ...m.d, name: m.name }, m.version, top, js.held)) ? `run ${addIn(all.map((m) => spec(m.name, m.version, m.d)).join(' '), d?.at?.[0], ...toolAt(d?.at?.[0]))}${past(r, d)}` : all.map((m) => run(m.name, m.version, { ...m.d, at: d?.at })).join(', and '); };
  // A constraints file that doesn't let the new version in: with the list alone changed, pip refuses.
  const capped = (p, v) => { const f = [...new Set((p.caps ?? []).filter((c) => !allows(c.spec, v)).map((c) => (c.path && plainPath(at(c.path))) || 'the constraints file'))]; return f.length ? `, and change it in ${f.slice(0, 3).join(' and ')} too` : ''; };
  const pyFile = (p) => [p.from, ...(p.also ?? [])].slice(0, 4).map((f) => (f && plainPath(at(f))) || 'the requirements file').join(' and ');
  const lists = files.filter(isPyList).length > 1, frames = frameworkMoves(now, toolAt, (n, r, at) => byHand({ ...r.with.get(n), at: at ? [at] : undefined, name: n }, 'the new version', top, js.held), top, js);
  return now.map(({ r, d, py: p }) => {
    const whereIn = `${d?.as ? ` (listed as ${show(d.as, 100)})` : ''}${d?.at?.length ? ` in ${d.at.slice(0, 3).map(place).join(' and ')}${d.at.length > 3 ? ` and ${d.at.length - 3} more folders` : ''}` : ''}${p?.from && lists && (r.kind === 'missing' || r.kind === 'malware' || (r.kind === 'cve' && r.fix?.kind !== 'fix')) ? ` in ${pyFile(p)}` : ''}`, pair = `${show(r.name, 100)} ${plainVersion(r.version)}`.trim();
    const use = r.fix?.kind === 'fix' ? (p ? `in ${pyFile(p)} ${pyLine(p, r.fix.version)}${p.locked ? ', then lock again' : ''}${p.set ? ' (tool.uv.override-dependencies sets its version: change it there)' : ''}${capped(p, r.fix.version)}` : r.moves?.length || r.holds ? together(r, d) : run(r.name, r.fix.version, d)) : '';
    const jump = ({ older: ' (an older version: nothing newer is safe)', major: majors(majorOf(r.version) ?? 0, majorOf(r.fix?.version) ?? 1) || ' (a new major version: check what changed)' }[r.fix?.tier] ?? (r.fix?.tier === 'same' && r.kind === 'cve' && !sameStep(r.version, r.fix.version) ? ' (before 1.0 that may break things: check what changed)' : '')) + (r.fix?.deprecated ? `; ${leftBy(r.fix)}` : '');
    // What goes with it: named with a version, or said to be needed, never left out.
    const others = r.beside?.slice(0, 2).join(' and '), extra = p ? (r.moves ?? []).map((m) => `${r.with?.get(m.name) ? pyLine(r.with.get(m.name), m.version) : `write ${m.name}==${m.version}`}${jumpOf(m.from, m.version)}`) : (r.moves ?? []).filter((m) => jumpOf(m.from, m.version)).map((m) => `${m.name} ${m.version} is a new major version too`);
    const rest = (r.python ? `; it needs Python ${r.python} or newer` : '') + (r.stuck && r.beside.at(-1)?.includes(' needs Python ') ? `; ${show(r.beside.at(-1), 200)}, so that has to go up first` : r.stuck ? `; ${others}, so other packages have to move too, and which wasn't worked out here` : r.moves?.length ? `; ${others}, so ${p ? `also ${extra.join(' and ')}` : `they move together${extra.length ? ` (${extra.join(', ')})` : ''}`}` : r.unsure ? `; ${r.blank ? show(r.blank, 200) : 'it may need other packages moved too'}` : '');
    const frame = !p && r.fix?.kind === 'fix' && frames.get(d?.at?.[0] ?? '')?.find((f) => f.of.test(r.name)), own = frame && (frame.said ? `the command above for ${frame.name} packages clears this too` : ((frame.said = true), frame.say));
    if (r.kind === 'malware') return [`${pair}${whereIn} is flagged as malware (${r.id})`, 'remove it'];
    if (r.kind === 'missing') return [`${r.name}${whereIn} doesn't exist on ${p ? 'PyPI' : 'npm'}, so installing fails`, r.suggestion ? (person ? `use ${r.suggestion}, if that is what was meant` : `did you mean ${r.suggestion}?`) : p && WITH_PYTHON.has(r.name) ? 'remove it: it comes with Python itself' : 'remove it or use the real name'];
    if (r.kind === 'noversion' && !p) return [`${r.name}${whereIn} has no ${plainRange(r.version) ? `version ${plainRange(r.version)}` : 'version that fits what is asked for'} on npm, so installing fails`, `use one that exists${plainVersion(r.newest) ? ` (the newest is ${plainVersion(r.newest)})` : ''}`];
    if (r.kind === 'noversion') return [`${r.name} has no ${plainVersion(r.version) ? `version ${plainVersion(r.version)}` : 'version that fits what is asked for'} on PyPI, so installing fails`, `in ${pyFile(p)} use one that exists`];
    if (r.kind === 'cve') return [`${pair}${whereIn} has a ${person ? `known security hole, rated ${sevName(r.sev)}` : `${sevName(r.sev)} advisory`} (${r.id})`, own || `${use ? `${use}${jump}` : r.fix.kind === 'none' ? `${noneYet(r.fix)}${person ? '' : ' (tell the builder)'}` : "the safe version couldn't be looked up, so pick a newer one"}${rest}${!p && use ? nextCode(r, d, toolAt(d?.at?.[0])[0]) : ''}`];
    if (r.kind === 'lesser') return [`${pair}${whereIn} has a ${person ? 'known security hole, rated below High' : 'lesser advisory'} (${r.id})`, own || use];
    if (r.kind === 'stale') {
      const names = r.names.filter(isName).map((n) => show(n, 60)), n = r.names.length, more = n - Math.min(names.length, 3);
      return [`${r.name}${whereIn} is behind package.json${names.length ? ` for ${names.slice(0, 3).join(', ')}${more ? ` and ${more} more` : ''}` : ''}, so npm ci stops`, `run npm install${d?.at?.[0] ? ` in ${place(d.at[0])}` : ''} and keep the ${r.name} it writes`];
    }
    if (r.kind === 'clash') {
      const what = `${`${r.name} ${plainVersion(r.version)}`.trim()} needs ${r.other} ${showRange(r.wants)}, but package.json${whereIn} asks for ${showRange(r.has)}, so ${r.locked ? 'npm install and npm ci both stop' : 'npm install fails'}`, { range, way, major } = wayTo(r.wants, r.has), m = r.move;
      const to = plainRange(range) || 'a version in that range', up = m?.newer && `${run(r.name, m.newer, d)}${after(r.version, m.newer)}`;
      const bad = r.bad && `what it asks for has ${r.bad.kind === 'malware' ? 'malware' : `a ${sevName(r.bad.sev)} ${person ? 'security hole' : 'advisory'}`}, ${r.bad.id}`;
      if (r.bad) return [what, up || (m && !m.older ? `replace ${r.name} or ${r.other}: no version of ${r.name} takes yours, and ${bad}` : `change ${r.name} to ${m?.older ? 'an older version' : 'one'} that takes yours (${bad})`)];
      if (way === 'newer') return [what, `change ${r.other} to ${to}${major ? ' (a new major version: check what changed)' : ''}${up ? `, or ${up}` : m?.older && major ? `, or ${r.name} to an older version that takes yours` : ''}`];
      // Going back is the last thing offered, and is called what it is.
      const back = `change ${r.other} to ${to} (an older version)`;
      return [what, up ? `${up}, or ${back}` : m ? `${back}; no newer ${r.name} takes the ${r.other} you have` : `change ${r.name} to a newer version that takes yours, if there is one; if not, ${back}`];
    }
    const file = plainPath(r.file) || 'the source';
    const old = r.maybeOld && `${file} uses ${r.name}, and no list has it`, iff = old ? 'if that file is part of the app, ' : '';
    if (!p) return [old || `${r.name} is imported in ${file}, but no package.json lists it`, `${iff}run ${add(r.name, d)}`];
    const toml = existsSync(join(p.dir, 'pyproject.toml')) && !files.some((f) => dirname(f) === p.dir && /\.txt$/.test(f)), txt = files.find((f) => dirname(f) === p.dir && /requirements\.txt$/i.test(f)), text = toml ? readPlain(join(p.dir, 'pyproject.toml')) ?? '' : '';
    return [old || `${r.name} is ${r.how === 'start' ? 'what starts the app' : 'imported'} in ${file}, but no requirements list has it`, iff + (toml ? (/^\[tool\.poetry[.\]]/m.test(text) ? `run poetry add ${r.name}` : `add "${r.name}" to dependencies in pyproject.toml`) : `add the line ${r.name} to ${(txt && plainPath(at(txt))) || 'requirements.txt'}`)];
  });
}

/** The hook: { decision: 'block', reason } once for each thing this session brought in and has to fix; { systemMessage } alone, which the
 *  agent isn't held for, when only the person should decide; else null. */
export async function finishCheck(input, opts = {}) {
  const what = opts.due, stateDir = opts.stateDir, session = input.session_id;
  if (!what || readState(stateDir).muted.includes('finish')) return null;
  if (what.first) { baseline(input, { stateDir, env: opts.env }); return null; }
  const top = real(what.top);
  const st = readFinish(session, stateDir), k = dirKey(what.top), was = st.dirs[k] ?? { print: '0'.repeat(16), tries: 0, had: [], at: 0, end: '' }, had = new Set(was.had);
  // Counted before it starts: a look that is stopped halfway (the hook's time ran out) isn't begun again at every turn.
  const begun = was.tries + 1;
  st.dirs[k] = { ...was, print: begun < 2 ? was.print : what.print, tries: begun < 2 ? begun : 0, end: what.print };
  if (!writeFinish(session, st, stateDir)) return null;
  const seenNow = await look(top, { had, since: was.at, session, opts }), { found, late } = seenNow;

  // Each thing once a session, by the package and not its version: one the builder keeps isn't raised again.
  const told = new Set(st.told), keyOf = ({ r, py: p }) => { const n = p ? pyKey(r.name) : r.name; return toldKey(r.kind === 'cve' ? 'flaw' : r.kind === 'clash' ? `clash-${r.other}` : r.kind === 'noversion' ? 'missing' : r.kind, n); };
  const say = worthSaying(found).filter((x) => {
    const key = keyOf(x), n = x.py ? pyKey(x.r.name) : x.r.name;
    if (told.has(key) || (x.r.kind === 'lesser' && told.has(toldKey('flaw', n)))) return false;
    // There before this session, and not touched: nobody asked for it. Malware alone is still told, to the person.
    x.theirs = !!x.asks?.length && x.asks.every((a) => had.has(nameKey(a)));
    if (x.theirs && x.r.kind !== 'malware') return false;
    return true;
  });
  const now = say.slice(0, SHOWN);
  const next = readFinish(session, stateDir);
  // A registry that didn't answer: one more try at the end of the next turn, then not until something changes.
  const again = late && begun < 2;
  next.dirs[k] = { ...was, print: again ? was.print : what.print, tries: again ? begun : 0, end: what.print };
  next.told = [...new Set([...next.told, ...now.map(keyOf)])];
  // Not remembered means it could be said again and again: then it isn't said.
  if (!writeFinish(session, next, stateDir) || !now.length) return null;

  const lines = inWords(now, seenNow).map(([what, fix]) => `${what}: ${fix}`);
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
