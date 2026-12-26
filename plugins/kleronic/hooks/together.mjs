// Whether the version to use instead goes with the project's other packages, and what has to move with it when it doesn't. One way for npm
// and PyPI: the caller says what each version asks of the others and which newer versions there are, and only packages the lists already
// name are ever looked at. No network and no state here.
import { pool } from './advisories.mjs';
import { allows, cmpPy, parseSpec, parsePy } from './pep440.mjs';

// ---------- Python's markers ----------

const PLATFORMS = [['linux', 'Linux', 'posix'], ['darwin', 'Darwin', 'posix'], ['win32', 'Windows', 'nt']], PYTHONS = ['3.9', '3.10', '3.11', '3.12', '3.13', '3.14'];
const WORDS = /\s*(?:(\()|(\))|(and|or)\b|(not\s+in|in)\b|(===?|~=|!=|[<>]=?)|'([^']{0,200})'|"([^"]{0,200})"|([a-z_][\w.]{0,40}))/iy;
/** Whether a requirement counts: true, false, or null when it does on some of the machines or Pythons the project may run on. `python`: the
 *  project's own, when it is known. `extras`: those asked for. */
export function markerSays(text, { python, extras = [] } = {}) {
  const t = String(text ?? '').trim();
  if (!t) return true;
  const toks = [];
  if (t.length > 1000) return null;
  WORDS.lastIndex = 0;
  while (WORDS.lastIndex < t.length) {
    const m = WORDS.exec(t);
    if (!m) return null;
    toks.push(m[1] ? { k: '(' } : m[2] ? { k: ')' } : m[3] ? { k: m[3].toLowerCase() } : m[4] ? { k: 'op', v: m[4].replace(/\s+/g, ' ').toLowerCase() } : m[5] ? { k: 'op', v: m[5] } : m[8] ? { k: 'var', v: m[8] } : { k: 'str', v: m[6] ?? m[7] });
  }
  const read = (env) => {
    let i = 0;
    const side = () => { const x = toks[i++]; if (x?.k === 'str') return { v: x.v }; if (x?.k !== 'var' || !(x.v in env)) throw new Error('marker'); return { v: env[x.v], ver: /^(?:python_|implementation_version$)/.test(x.v), name: x.v }; };
    const one = () => {
      if (toks[i]?.k === '(') { i++; const v = any(); if (toks[i++]?.k !== ')') throw new Error('marker'); return v; }
      const a = side(), op = toks[i++], b = side();
      if (op?.k !== 'op') throw new Error('marker');
      if (a.name === 'extra' || b.name === 'extra') { const want = a.name === 'extra' ? b.v : a.v, yes = env.extra.includes(want.toLowerCase().replace(/[-_.]+/g, '-')); return op.v === '==' ? yes : op.v === '!=' ? !yes : null; }
      if (op.v === 'in' || op.v === 'not in') return (a.ver || b.ver ? b.v.split(/[\s,]+/).includes(a.v) : b.v.includes(a.v)) === (op.v === 'in');
      const flip = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
      if (a.ver || b.ver) { const [v, o, r] = a.ver ? [a.v, op.v, b.v] : [b.v, flip[op.v] ?? op.v, a.v], s = parseSpec(`${o}${r}`); if (!s) throw new Error('marker'); return allows(s, v); }
      return op.v === '==' || op.v === '===' ? a.v === b.v : op.v === '!=' ? a.v !== b.v : null;
    };
    const and = (x, y) => (x === false || y === false ? false : x === null || y === null ? null : true), or = (x, y) => (x || y ? true : x === null || y === null ? null : false);
    const all = () => { let v = one(); while (toks[i]?.k === 'and') { i++; v = and(v, one()); } return v; };
    const any = () => { let v = all(); while (toks[i]?.k === 'or') { i++; v = or(v, all()); } return v; };
    const v = any();
    if (i !== toks.length) throw new Error('marker');
    return v;
  };
  const got = new Set(), own = extras.map((x) => x.toLowerCase().replace(/[-_.]+/g, '-'));
  try {
    for (const p of python ? [python] : PYTHONS) for (const [sys_platform, platform_system, os_name] of PLATFORMS) for (const platform_machine of ['x86_64', 'aarch64']) {
      const [a, b, c] = p.split('.');
      got.add(read({ python_version: `${a}.${b ?? 0}`, python_full_version: `${a}.${b ?? 0}.${c ?? 0}`, sys_platform, platform_system, os_name, platform_machine, platform_release: '1', implementation_name: 'cpython', platform_python_implementation: 'CPython', implementation_version: `${a}.${b ?? 0}.0`, extra: own }));
    }
  } catch { return null; }
  return got.size === 1 ? [...got][0] : null;
}
/** The lowest Python a project says it runs on, from `>=3.9,<4`, `^3.10` or `3.12.1`; null when it doesn't. */
export function lowestPython(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 200 || t.includes('||')) return null;
  const low = [...t.matchAll(/(?:^|[\s,])(>=|\^|~=?|===?|)\s*(\d+(?:\.\d+){1,2})(?:\.\*)?/g)].map((m) => m[2]).filter(parsePy).sort(cmpPy);
  return low.at(-1) ?? null;
}

// ---------- what moves together ----------

/** Newer versions of a package worth trying, nearest first: the newest of its own step, then the newest `per` of each later one, the nearest and the last of those. Two where
 *  each costs a request, more where one answer has them all: a family pinned to one exact version may not be at the newest of each. */
export function newerOf(versions, from, { cmp, same, per = 2 }) {
  const up = versions.filter((v) => cmp(v, from) > 0).sort(cmp), steps = [];
  for (const v of up.filter((x) => !same(x, from))) { if (steps.length && same(steps.at(-1)[0], v)) steps.at(-1).push(v); else steps.push([v]); }
  return [...up.filter((x) => same(x, from)).reverse().slice(0, 3 * per), ...steps.filter((_, i) => i < 2 * per || i >= steps.length - 2 * per).flatMap((s) => s.slice(-per).reverse())];
}
const TURNS = 24;
/** `name` goes to `to`: what else has to, for all that is asked to hold again. `have`: Map of name to { v, takes? } (`takes(v)`: the list lets
 *  the tool take that version by itself, so nobody has to be told). `asks(name, v)`: [{ name, ok(v), say }], ok true, false or null
 *  for "on some machines", or, with `blank`, for a version whose own list of needs is missing; null when it couldn't be read. `options(name, ok)`: the newer versions `ok` lets through, best first. `safe(name, v)`.
 *  Returns { ok, moves: [{ name, from, version }], say, unsure, blank }. What didn't hold before isn't this version's doing. */
export async function whatMoves({ name, to, have, asks, options, safe }) {
  const at = new Map([...have].map(([n, h]) => [n, h.v])), was = new Map(at), moved = new Set([name]), quiet = new Set(), say = [];
  at.set(name, to);
  let unsure = false, blank;
  const said = new Map(), wrong = async (map) => {
    // In the order of the lists, whichever answer comes first: what is moved next is picked from it.
    const each = [...map].map(() => ({ out: [], maybe: [] }));
    await pool([...map], 16, async ([n, v], i) => {
      const { out, maybe } = each[i];
      const list = await asks(n, v);
      if (!list) { maybe.push(n); return; }
      for (const q of list) { if (q.name === n || !map.has(q.name)) continue; const ok = q.ok(map.get(q.name)); if (ok === false) out.push({ by: n, on: q.name, say: q.say }); else if (ok !== true) { const k = q.blank ? `${n} ${v}|${q.name} ${map.get(q.name)}` : `${n}|${q.name}`; maybe.push(k); if (q.blank) said.set(k, q.say(map.get(q.name))); } }
    });
    return { out: each.flatMap((x) => x.out), maybe: each.flatMap((x) => x.maybe) };
  };
  const before = await wrong(was), key = (x) => `${x.by}|${x.on}`, old = new Set(before.out.map(key)), oldMaybe = new Set(before.maybe);
  const done = (ok) => ({ ok, moves: (ok ? [...moved] : []).filter((n) => n !== name && !quiet.has(n)).map((n) => ({ name: n, from: was.get(n), version: at.get(n) })), say, unsure, ...(blank ? { blank } : {}) });
  for (let i = 0; i < TURNS; i++) {
    const { out, maybe } = await wrong(at), now = out.filter((x) => !old.has(key(x)) || moved.has(x.by) || moved.has(x.on)).filter((x) => !(old.has(key(x)) && at.get(x.by) === was.get(x.by) && at.get(x.on) === was.get(x.on)));
    const newly = maybe.filter((m) => !oldMaybe.has(m) || !m.includes('|'));
    unsure = newly.length > 0; blank = said.get(newly.find((m) => said.has(m)));
    if (!now.length) return done(true);
    const x = now.find((y) => !moved.has(y.by) || !moved.has(y.on));
    if (!x) { say.push(...now.slice(0, 2).map((y) => y.say)); return done(false); }
    const n = moved.has(x.by) ? x.on : x.by, h = have.get(n), mine = [];
    for (const [o, v] of at) if (o !== n) for (const q of (await asks(o, v)) ?? []) if (q.name === n) mine.push({ q, firm: moved.has(o) });
    // What the ones that moved ask holds. One that hasn't may be moved next: a family that pins each other goes up together (Angular).
    const firm = await options(n, (v) => mine.every((m) => !m.firm || m.q.ok(v) !== false)), easy = (v) => mine.every((m) => m.q.ok(v) !== false || m.q.ok(h.v) === false), list = [...firm.filter(easy), ...firm.filter((v) => !easy(v))];
    let pick = null;
    for (const v of [...list.filter((y) => h.takes?.(y)), ...list.filter((y) => !h.takes?.(y))]) {
      const own = await asks(n, v);
      if (!own || own.some((q) => moved.has(q.name) && q.ok(at.get(q.name)) === false) || !(await safe(n, v))) continue;
      pick = v;
      break;
    }
    if (!pick) { say.push(x.say); return done(false); }
    if (h.takes?.(pick)) quiet.add(n); else say.push(x.say);
    moved.add(n); at.set(n, pick);
  }
  return done(false);
}
/** A fix with the rest of the project beside it: another safe version of the same step when that one goes with everything as it is,
 *  else the first with what has to move. Returns what `whatMoves` does, with the `version` it is about. */
export async function goesWith({ name, fix, ...rest }) {
  const also = fix.also ?? [], tries = [fix.version, ...new Set([...also.slice(0, 3), ...[0.25, 0.5, 0.75, 1].map((x) => also[Math.floor((also.length - 1) * x)])])].filter(Boolean);
  let first = null;
  for (const to of tries) {
    const got = { version: to, ...await whatMoves({ name, to, ...rest }) };
    if (got.ok && !got.moves.length && (!got.unsure || (!got.blank && first?.unsure !== false))) return got;
    if (!first || (got.ok && !first.ok)) first = got;
  }
  return first;
}
