// Python versions and version ranges, as PEP 440 and pip read them: epochs, any number of parts, a1/b2/rc1, .post1, .dev0, +local.
// npm's are semver and live in advisories.mjs; the two never read each other's.

/** A project's name as PyPI compares them: case, and runs of - _ . are one. */
export const pyName = (n) => String(n).toLowerCase().replace(/[-_.]+/g, '-');

const VERSION = /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|a|beta|b|preview|pre|c|rc)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/i;
const PRE = { alpha: 'a', a: 'a', beta: 'b', b: 'b', preview: 'rc', pre: 'rc', c: 'rc', rc: 'rc' };

/** A version's parts, or null when it isn't one. */
export function parsePy(v) {
  const t = String(v ?? '').trim();
  const m = t.length > 100 ? null : VERSION.exec(t);
  if (!m) return null;
  return { epoch: +(m[1] ?? 0), release: m[2].split('.').map(Number), pre: m[3] ? [PRE[m[3].toLowerCase()], +(m[4] ?? 0)] : null,
    post: m[5] !== undefined ? +m[5] : m[6] ? +(m[7] ?? 0) : null, dev: m[8] ? +(m[9] ?? 0) : null, local: m[10] ? m[10].toLowerCase().split(/[-_.]/) : null };
}
const num = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
function cmpParts(a, b, local = true) {
  if (a.epoch !== b.epoch) return num(a.epoch, b.epoch);
  for (let i = 0; i < Math.max(a.release.length, b.release.length); i++) { const d = num(a.release[i] ?? 0, b.release[i] ?? 0); if (d) return d; }
  // 1.0.dev1 comes before 1.0a1, which comes before 1.0, which comes before 1.0.post1.
  const pre = (x) => (x.pre ? [x.pre[0], x.pre[1]] : x.post === null && x.dev !== null ? ['', 0] : ['z', 0]);
  const [pa, pb] = [pre(a), pre(b)];
  const d = num(pa[0], pb[0]) || num(pa[1], pb[1]) || num(a.post ?? -1, b.post ?? -1) || num(a.dev ?? Infinity, b.dev ?? Infinity);
  if (d || !local) return d;
  if (!a.local || !b.local) return num(!!a.local, !!b.local);
  for (let i = 0; i < Math.max(a.local.length, b.local.length); i++) {
    const x = a.local[i], y = b.local[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    const c = nx && ny ? num(+x, +y) : nx !== ny ? (nx ? 1 : -1) : num(x, y);
    if (c) return c;
  }
  return 0;
}
/** Order of two versions; one that can't be read sorts first. */
export function cmpPy(a, b) {
  const pa = parsePy(a), pb = parsePy(b);
  return pa && pb ? cmpParts(pa, pb) : pa ? 1 : pb ? -1 : num(String(a), String(b));
}
export const isPre = (v) => { const p = parsePy(v); return !!p && (p.pre !== null || p.dev !== null); };

/** The parts of `>=2.0,<3`: [[op, version, wildcard]], [] when there are none, null when it can't be read. */
export function parseSpec(text) {
  const t = String(text ?? '').trim().replace(/^\((.*)\)$/, '$1').trim();
  if (!t) return [];
  if (t.length > 300) return null;
  const out = [];
  for (const piece of t.replace(/,\s*$/, '').split(',')) {
    const m = /^\s*(===|~=|==|!=|<=|>=|<|>)\s*([^\s,]+)\s*$/.exec(piece);
    if (!m) return null;
    const wild = /^(?:==|!=)$/.test(m[1]) && m[2].endsWith('.*'), v = wild ? m[2].slice(0, -2) : m[2], p = parsePy(v);
    if (!p || (m[1] === '~=' && p.release.length < 2) || (wild && (p.local || p.dev !== null))) return null;
    out.push([m[1], v, wild]);
  }
  return out;
}
/** The one version a range allows (`==2.31.0`), or null. */
export const pinned = (spec) => { const one = spec?.find(([op, , wild]) => (op === '==' || op === '===') && !wild); return one ? one[1] : null; };

const holds = (p, [op, v, wild]) => {
  const q = parsePy(v);
  if (wild) {
    const same = p.epoch === q.epoch && q.release.every((n, i) => (p.release[i] ?? 0) === n) && (!q.pre || (p.pre && p.pre[0] === q.pre[0] && p.pre[1] === q.pre[1]));
    return op === '==' ? same : !same;
  }
  const d = cmpParts(p, q, !!q.local);
  const base = (x) => ({ ...x, pre: null, post: null, dev: null, local: null });
  switch (op) {
    case '==': return d === 0;
    case '!=': return d !== 0;
    case '>=': return cmpParts(p, q, false) >= 0;
    case '<=': return cmpParts(p, q, false) <= 0;
    // `<3` leaves out 3.0rc1, and `>1.7` leaves out 1.7.post1.
    case '<': return d < 0 && !((p.pre || p.dev !== null) && !(q.pre || q.dev !== null) && p.post === q.post && cmpParts(base(p), base(q)) === 0);
    case '>': return cmpParts(p, q, false) > 0 && !(p.post !== null && q.post === null && cmpParts(base(p), base(q)) === 0);
    default: return cmpParts(p, q, false) >= 0 && p.epoch === q.epoch && q.release.slice(0, -1).every((n, i) => (p.release[i] ?? 0) === n); // ~=
  }
};
export const allows = (spec, version) => { const p = parsePy(version); return !!p && spec.every((s) => (s[0] === '===' ? s[1].toLowerCase() === String(version).toLowerCase() : holds(p, s))); };

/** The version pip picks from `versions`: the highest the range allows, a pre-release only when one was asked for or nothing else fits. */
export function pickPy(spec, versions, { pre = false } = {}) {
  const fit = versions.filter((v) => allows(spec, v)).sort(cmpPy);
  const named = pre || spec.some(([op, v]) => op !== '!=' && isPre(v));
  return (named ? undefined : fit.filter((v) => !isPre(v)).pop()) ?? fit.pop();
}
