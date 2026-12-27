// What a line of a package.json really asks for. The name on the left isn't always the package (`"old": "npm:lodash@4"`), and the
// version isn't always on the right (`"lodash": "catalog:"`, kept in pnpm-workspace.yaml, .yarnrc.yml or the top package.json). One
// place works that out, for the guard, the session card, the check before "done" and the command: what can't be worked out is said to
// be so (`far`), never dropped.
import { dirname, join, relative } from 'node:path';
import { disjoint, isName, parseRange, plainPath } from './advisories.mjs';
import { fits, flowMap, workspaceOf } from './lib.mjs';
import { unquote, yamlKey } from './lockfiles.mjs';
import { specOf } from './managers.mjs';
import { toolsOf } from './registry-of.mjs';
import { CONFIG_MAX, inProject, readJson, readPlain, real, there } from './safe.mjs';
import { readdirSync } from 'node:fs';

const isMap = (o) => !!o && typeof o === 'object' && !Array.isArray(o), has = (o, k) => isMap(o) && Object.hasOwn(o, k);
/** `catalog:` and `catalogs:` of a YAML file: { default: { name: range }, <name>: {...} }. An anchor is followed; a value that can't be read is null. */
function yamlCatalogs(text) {
  const anchors = new Map();
  const plain = (v) => {
    if (typeof v !== 'string') return null;
    const a = /^&([\w-]+)\s+(.+)$/.exec(v), to = /^\*([\w-]+)$/.exec(v);
    if (a) { const x = plain(unquote(a[2])); anchors.set(a[1], x); return x; }
    return to ? anchors.get(to[1]) ?? null : /^(?:[|>][+-]?$|[&*!].)/.test(v) ? null : v;
  };
  const out = Object.create(null), put = (c, k, v) => { (out[c] ??= Object.create(null))[k] = plain(v); };
  const flow = (c, v) => { for (const [k, x] of Object.entries(flowMap(v) ?? {})) put(c, k, x); };
  let top = '', cat = '', deep = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const m = yamlKey(line);
    if (!m) continue;
    if (!/^catalogs?$/.test(m.depth ? top : m.key)) plain(m.val);
    if (!m.depth) { top = m.key; cat = ''; deep = 0; if (top === 'catalog' && m.val?.startsWith('{')) flow('default', m.val); continue; }
    if (top === 'catalog') put('default', m.key, m.val);
    if (top !== 'catalogs') continue;
    deep ||= m.depth;
    if (m.depth > deep) { if (cat) put(cat, m.key, m.val); } else { cat = m.key; if (m.val?.startsWith('{')) flow(cat, m.val); }
  }
  return out;
}
const jsonCatalogs = (pj) => {
  const out = Object.create(null);
  for (const o of [pj, isMap(pj?.workspaces) ? pj.workspaces : null]) { if (isMap(o?.catalog)) out.default = { ...out.default, ...o.catalog }; if (isMap(o?.catalogs)) for (const [k, v] of Object.entries(o.catalogs)) if (isMap(v)) out[k] = { ...out[k], ...v }; }
  return out;
};
let last = { text: null, out: null };
/** The catalogs `dir` may use: [{ file, all }], from the nearest folder up that has any. `pj`: what the package.json there will say, once an edit is made. */
export function catalogsOf(dir, pj) {
  for (let d = dir, n = 0; n < 12; d = dirname(d), n++) {
    const out = [];
    for (const f of ['pnpm-workspace.yaml', '.yarnrc.yml']) {
      const text = there(join(d, f)) ? readPlain(join(d, f), CONFIG_MAX) : undefined;
      if (typeof text !== 'string' || !text.includes('catalog')) continue;
      if (last.text !== text) last = { text, out: yamlCatalogs(text) };
      if (Object.keys(last.out).length) out.push({ file: join(d, f), all: last.out });
    }
    const all = jsonCatalogs(d === dir && pj ? pj : readJson(join(d, 'package.json')));
    if (Object.keys(all).length) out.push({ file: join(d, 'package.json'), all });
    if (out.length || there(join(d, 'pnpm-workspace.yaml')) || there(join(d, '.git')) || dirname(d) === d) return out;
  }
  return [];
}

/** { name, range } to look up, with `as` (the name it is listed under, when that is another) and `from`, `catalog` (where the version is
 *  written, when that isn't the package.json). Or { name, range, far }: 'local' (a folder on this machine), 'afar' (git, an address, a
 *  file, another registry), 'catalog' (a catalog that has no such entry), 'odd' (can't be read). */
export function asksFor(name, value, catalogs) {
  const said = { name, range: String(value) };
  if (typeof value !== 'string' || !isName(name)) return { ...said, far: 'odd' };
  let range = value.trim(), where = {};
  if (range.startsWith('catalog:')) {
    const c = range.slice(8).trim() || 'default', all = typeof catalogs === 'function' ? catalogs() : catalogs ?? [], hit = all.find((x) => has(x.all, c) && typeof (has(x.all[c], name) ? x.all[c][name] : null) === 'string');
    if (!hit) return { ...said, far: all.some((x) => has(x.all, c) && has(x.all[c], name)) ? 'odd' : 'catalog' };
    range = hit.all[c][name].trim(); where = { from: hit.file, catalog: c };
    if (range.startsWith('catalog:')) return { ...said, far: 'catalog' };
  }
  // Yarn's patch of a package from npm: `patch:lodash@npm%3A4.17.20#~/x.patch`.
  const patch = /^patch:((?:@[^/@]+\/)?[^/@]+)@(?:npm(?::|%3A))?([^#:]+)(?:#|$)/i.exec(range);
  if (patch) { where.patched = true; let v = patch[2]; try { v = decodeURIComponent(v); } catch { /* as it is written */ } if (!/[:/]/.test(v)) range = patch[1] === name ? v : `npm:${patch[1]}@${v}`; }
  if (/^(?:workspace|link|portal):/.test(range) || (/^(?:file:|\.{0,2}[/\\]|~[/\\]|[A-Za-z]:[/\\])/.test(range) && !/\.(?:tgz|tar|tar\.gz)$/i.test(range))) return { ...said, ...where, far: 'local' };
  if (range.startsWith('npm:')) {
    const s = specOf(`${name}@${range}`);
    if (!s || !isName(s.name)) return { ...said, ...where, far: 'odd' };
    return { name: s.name, range: s.version ?? '', ...(s.name === name ? {} : { as: name }), ...where };
  }
  if ((range.length <= 200 || /^[a-z+]+:/i.test(range)) && (/[:/\\]/.test(range) || /\.(?:tgz|tar|tar\.gz)$/i.test(range))) return { ...said, ...where, far: 'afar' };
  return { name, range, ...where };
}

const DEPS = ['dependencies', 'devDependencies', 'optionalDependencies'];
/** Every line of a package.json that installs something, as asksFor says it, with `key`: the name it is listed under. One listed twice at
 *  two versions is two lines: npm installs the one in devDependencies, pnpm and yarn 1 the one in dependencies (26 Dec, real installs).
 *  optionalDependencies stands in for dependencies in all of them. */
export function asksIn(pj, dir) {
  let cats;
  const catalogs = () => (cats ??= catalogsOf(dir, pj));
  const seen = new Set(), lines = DEPS.flatMap((k) => Object.entries(isMap(pj?.[k]) ? pj[k] : {}).filter(([n]) => k !== 'dependencies' || !has(pj.optionalDependencies, n)));
  return lines.filter(([n, v]) => { const k = JSON.stringify([n, v]), yes = !seen.has(k); seen.add(k); return yes; }).map(([key, v]) => ({ key, ...asksFor(key, v, catalogs) }));
}
/** The same as { name: range }: a catalog's range in place of `catalog:`, all else as it is written. */
export const rangesIn = (pj, dir) => Object.fromEntries(asksIn(pj, dir).filter((x) => typeof x.range === 'string').map((x) => [x.key, x.as ? `npm:${x.name}@${x.range}` : x.range]));
/** Names it asks its user to have (`peerDependencies`) and doesn't install itself. */
export const peersIn = (pj) => Object.keys(isMap(pj?.peerDependencies) ? pj.peerDependencies : {}).filter((n) => !DEPS.some((k) => has(pj[k], n)));

/** Where a version that isn't in the package.json is to be changed, in words. null when it is in the package.json. */
export function inCatalog(d, version, top) {
  if (!d?.from) return null;
  const rel = relative(top, d.from).split(/[\\/]/), file = plainPath(rel.join('/')) || rel.at(-1), named = d.catalog === 'default' ? '' : ` ${/^[\w.-]{1,40}$/.test(d.catalog) ? `"${d.catalog}"` : 'it uses'}`;
  return `in ${file} set ${d.as ?? d.name} to ${d.as ? `npm:${d.name}@` : ''}${version} (the catalog${named}), then install`;
}

/** The lines of one block at the top level of a YAML file: [[key, value]]. */
export function yamlBlock(text, name) {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const m = yamlKey(line);
    if (m && !m.depth) { on = m.key === name; if (on && m.val?.startsWith('{')) out.push(...Object.entries(flowMap(m.val) ?? {})); } else if (m && on) out.push([m.key, m.val]);
  }
  return out;
}
/** Whether the project is installed with yarn 1. */
const yarn1 = (top, pj) => { const pin = /^yarn@(\d+)/.exec(String(pj?.packageManager ?? ''))?.[1]; return pin ? pin === '1' : !there(join(top, '.yarnrc.yml')) && there(join(top, 'yarn.lock')) && !/^__metadata:/m.test(readPlain(join(top, 'yarn.lock'), 32 << 20) ?? '__metadata:'); };
const topValue = (text, name) => { for (const line of text.split(/\r?\n/)) { const m = yamlKey(line); if (m && !m.depth && m.key === name) return m.val; } };
/** What the project sets for a package on purpose, past what `dir`'s own list says: { set, patched }, each by the package's name. `set`:
 *  { file, refused }, the file whose overrides or resolutions set its version, so what the list asks for says nothing of what is
 *  installed. 26 Dec, with real installs: npm reads only the top folder's `overrides`, and for the top folder's own packages refuses the
 *  install all the same (`refused`); pnpm reads the top's `pnpm.overrides`, `resolutions` and pnpm-workspace.yaml; none of them reads
 *  another's, or a member's own. A key for another package's copy (`debug>ms`) says nothing of this one's, and neither does one for other
 *  versions of it (`ms@^1` where the list asks for ^2): npm and pnpm apply those where the two ranges meet, Yarn 4 where they are the same
 *  text. A key with ** in front never sets the project's own (pnpm refuses it, Yarn 4 and bun pass over it), and yarn 1 sets none of the project's own
 *  by any key (26 Dec, npm 10, pnpm 9, 10 and 12, yarn 1 and 4, bun 1.4). */
function holds(dir, root) {
  const top = root ?? dir, isTop = real(top) === real(dir), pj = readJson(join(top, 'package.json')) ?? {}, mine = isTop ? pj : readJson(join(dir, 'package.json')) ?? {}, own = mine.name, tools = toolsOf(dir, isTop ? undefined : top), any = (...t) => t.some((x) => tools.includes(x));
  const keys = (o) => (isMap(o) ? Object.entries(o) : []), set = new Map(), patched = new Map(), bare = (k) => k.replace(/(.)@.*$/, '$1');
  let mineAsks;
  const asked = (n) => (mineAsks ??= asksIn(mine, dir)).filter((x) => x.key === n).map((x) => x.range), meets = (n, only) => asked(n).some((r) => parseRange(r) && parseRange(only) && !disjoint(r, only));
  const patch = (key) => { const n = bare(key), v = key.slice(n.length + 1); patched.set(n, [...(patched.get(n) ?? []), v]); };
  const take = (key, value, file, refused = false, same = false) => {
    const p = key.replace(/([^/>])@(?:npm:)?[<>=~^]*[^>/]*/g, '$1').match(/(?:@[^/>]+\/)?[^/>]+/g) ?? [], from = p.at(-2), n = p.at(-1);
    if (!n || (from && from !== own)) return;
    const only = /[^/>]@(?:npm:)?([^@]+)$/.exec(key)?.[1];
    if (only && !(same ? asked(n).includes(only) : meets(n, only))) return;
    // The same version again (`$name`, or word for word) sets nothing else.
    if (value === `$${n}` || DEPS.some((k) => has(mine[k], n) && mine[k][n] === value)) return;
    if (!set.has(n)) set.set(n, { file, refused });
    if (/^patch:/.test(value)) patched.set(n, ['']);
  };
  const yaml = any('pnpm') ? readPlain(join(top, 'pnpm-workspace.yaml'), CONFIG_MAX) ?? '' : '';
  if (any('pnpm')) for (const [k, v] of [...yamlBlock(yaml, 'overrides')]) take(k, v, 'pnpm-workspace.yaml');
  if (any('pnpm')) for (const [k, v] of keys(pj.pnpm?.overrides)) take(k, v, 'package.json');
  if (any('pnpm', 'bun') || (any('yarn') && !yarn1(top, pj))) for (const [k, v] of keys(pj.resolutions)) take(k, v, 'package.json', false, !any('pnpm'));
  if (any('npm', 'bun')) for (const [k, v] of keys(pj.overrides)) { const only = isTop && tools.length === 1 && any('npm'); if (typeof v === 'string' || typeof v?.['.'] === 'string') take(k, v?.['.'] ?? v, 'package.json', only); if (bare(k) === own) for (const [n, x] of keys(v)) take(n, x, 'package.json', only); }
  for (const [k] of [...keys(pj.patchedDependencies), ...keys(pj.pnpm?.patchedDependencies), ...yamlBlock(yaml, 'patchedDependencies')]) patch(k);
  // patch-package: patches/lodash+4.17.20.patch, patches/@scope+name+1.0.0.patch, or the folder a script gives it. pnpm's `patchesDir`
  // holds lodash@4.17.20.patch and @scope__name@1.0.0.patch.
  for (const [d, j] of new Map([[top, pj], [dir, mine]])) {
    const run = Object.values(isMap(j.scripts) ? j.scripts : {}).filter((s) => typeof s === 'string' && s.length <= 20_000);
    // A shell file one of them runs says it as well as the script itself would: npm starts both in this folder.
    const shell = [...new Set(run.flatMap((s) => s.match(/[\w@./-]{1,200}\.(?:ba|z)?sh\b/g) ?? []))].slice(0, 20).map((f) => join(d, f)).filter((f) => inProject(f, top) && there(f)).map((f) => readPlain(f, CONFIG_MAX) ?? '');
    const said = [...run, ...shell].filter((s) => s.includes('--patch-dir')).flatMap((s) => [...s.matchAll(/--patch-dir[= ] {0,20}(?:"([^"]{1,300})"|'([^']{1,300})'|([^\s"';&|]{1,300}))/g)].map((m) => m[1] ?? m[2] ?? m[3]));
    const theirs = d === top && any('pnpm') ? [pj.pnpm?.patchesDir, topValue(yaml, 'patchesDir')] : [];
    for (const f of new Set(['patches', ...said, ...theirs].filter((x) => typeof x === 'string' && x).map((x) => join(d, x)))) {
      let kids = [];
      if (inProject(f, top)) try { kids = readdirSync(f); } catch { /* none */ }
      for (const k of kids) { const m = /^((?:@[^+]{1,200}\+)?[^+@]{1,200})\+\d.*\.patch$/.exec(k), p = /^(?:(@[^@]{1,200}?)__)?([^@+]{1,200})@(\d.*)\.patch$/.exec(k); if (m) patched.set(m[1].replace('+', '/'), ['']); else if (p) patch(`${p[1] ? `${p[1]}/` : ''}${p[2]}@${p[3]}`); }
    }
  }
  return { set, patched };
}
/** Whether a patch made for `v` (a version, a range, or '' for any) is one for the version this line installs. One that can't be told counts. */
const patches = (v, d) => { const mine = d?.version ?? d?.range; return !v || !parseRange(v) || !mine || !parseRange(mine) || (d.version ? fits(d.version, v) : !disjoint(mine, v)); };
/** The same for a line of a project's list (`at`: the folders it is in), each folder read once: { set, patched }. */
export function heldIn(top, ws = workspaceOf(top)) {
  const read = new Map(), inWs = new Set([...(ws?.folders ?? []), ...(ws ? [ws.root] : [])].map((d) => real(d)));
  const of = (at) => { const dir = join(top, at); if (!read.has(at)) read.set(at, holds(dir, inWs.has(real(dir)) ? ws.root : undefined)); return read.get(at); };
  return (d) => { const all = (d?.at?.length ? d.at : ['']).map(of), n = d?.as ?? d?.name, sets = all.map((x) => x.set.get(n)); return { set: sets.every(Boolean) ? sets[0] : null, patched: !!d?.patched || all.some((x) => (x.patched.get(n) ?? []).some((v) => patches(v, d))) }; };
}
/** What to do about a version with a hole where a command would drop the person's patch, or change nothing: an override or a catalog sets
 *  the version. In words; null when a plain command does it. */
export function byHand(d, version, top, held) {
  const { set, patched } = held?.(d) ?? {}, name = d?.as ?? d?.name;
  if (patched || d?.patched) return `carry your patch of ${name} over to ${version}: it is patched here, and the hole is in the version the patch is based on`;
  return set ? `in ${set.file} set the override for ${name} to ${version}, then install` : inCatalog(d, version, top);
}
