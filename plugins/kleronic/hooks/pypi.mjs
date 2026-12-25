// The package check for Python: what PyPI says a requirement installs, OSV's advisories for that version, and the version to use
// instead. The same rules as npm's (advisories.mjs), with Python's names, versions and advisory records. Only public names and
// versions leave, to PyPI and OSV; the caller has already kept back every name that may be private.
import { clearest, getJson, keep, lesserFix, osvAll, OSV, pool, sameStep, sayId, settled, inOrder, TIERS, whyTier } from './advisories.mjs';
import { allows, cmpPy, isPre, parsePy, parseSpec, pickPy, pinned, pyName } from './pep440.mjs';
import { suggestedPy } from './pypi-names.mjs';
import { slipsOf } from './spelling.mjs';

export const PYPI = 'https://pypi.org';
/** Python's keys in the verdict cache and in the fixes a block named: npm has no name with a colon in it, so the two never meet. */
export const pyKey = (name) => `pypi:${name}`;

// ---------- advisories ----------

/** CVSS 3's base score, from its vector: Python's own advisories (PYSEC) carry one where npm's carry a word. null when it can't be read. */
export function cvss3(vector) {
  if (!/^CVSS:3\.[01]\//.test(String(vector))) return null;
  const m = Object.fromEntries(String(vector).split('/').slice(1).map((x) => x.split(':')));
  const changed = m.S === 'C';
  const w = { AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }, AC: { L: 0.77, H: 0.44 }, PR: changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 }, UI: { N: 0.85, R: 0.62 }, C: { H: 0.56, L: 0.22, N: 0 } };
  const v = [w.AV[m.AV], w.AC[m.AC], w.PR[m.PR], w.UI[m.UI]], cia = ['C', 'I', 'A'].map((k) => w.C[m[k]]);
  if ([...v, ...cia].some((x) => x === undefined) || !/^[CU]$/.test(m.S ?? '')) return null;
  const iss = 1 - (1 - cia[0]) * (1 - cia[1]) * (1 - cia[2]);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const sum = (changed ? 1.08 : 1) * (impact + 8.22 * v[0] * v[1] * v[2] * v[3]), n = Math.round(Math.min(sum, 10) * 100000);
  return (n % 10000 === 0 ? n / 10000 : Math.floor(n / 10000) + 1) / 10;
}
/** 'CRITICAL', 'HIGH', 'LOWER', or null when the record says nothing that can be read. */
function rate(v) {
  const word = String(v?.database_specific?.severity ?? '').toUpperCase();
  if (/^(?:CRITICAL|HIGH)$/.test(word)) return word;
  if (/^(?:LOW|MODERATE|MEDIUM)$/.test(word)) return 'LOWER';
  const scores = (Array.isArray(v?.severity) ? v.severity : []).map((s) => cvss3(s?.score)).filter((s) => s !== null);
  return !scores.length ? null : Math.max(...scores) >= 9 ? 'CRITICAL' : Math.max(...scores) >= 7 ? 'HIGH' : 'LOWER';
}
const idsOf = (v) => [v?.id, ...(Array.isArray(v?.aliases) ? v.aliases : [])].map(String);
/** Each advisory that isn't withdrawn, with its rating: one with none takes the rating of another record of the same flaw (a PYSEC
 *  record and its GHSA one name each other). */
function rated(vulns) {
  const live = vulns.filter((v) => v && !v.withdrawn);
  return live.map((v) => ({ v, sev: String(v.id).startsWith('MAL-') ? 'MALWARE' : rate(v) ?? live.filter((o) => o !== v && idsOf(o).some((id) => idsOf(v).includes(id))).map(rate).find(Boolean) ?? null }));
}

const at = (version) => (version === '0' ? '0.dev0' : version);
/** Whether one range covers a version: null when an event can't be read. */
function inRange(events, version) {
  const evs = [];
  for (const e of events) {
    const kind = ['introduced', 'fixed', 'last_affected'].find((k) => e?.[k] !== undefined);
    if (!kind) { if (e?.limit !== undefined) continue; return null; }
    if (!parsePy(e[kind])) return null;
    evs.push({ kind, v: at(e[kind]) });
  }
  evs.sort((a, b) => cmpPy(a.v, b.v));
  let hit = false;
  for (const { kind, v } of evs) {
    const c = cmpPy(version, v);
    if (kind === 'introduced') { if (c >= 0) hit = true; } else if (kind === 'fixed' ? c >= 0 : c > 0) hit = false;
  }
  return hit;
}
/** Whether an OSV advisory covers a PyPI version: true, false, or null when that can't be read (never taken for clear). */
export function affectsPy(vuln, name, version) {
  if (!parsePy(version)) return null;
  let unknown = false;
  for (const a of vuln.affected || []) {
    if (a.package && (pyName(a.package.name) !== name || (a.package.ecosystem && a.package.ecosystem !== 'PyPI'))) continue;
    const listed = Array.isArray(a.versions) ? a.versions : [], ranges = (a.ranges || []).filter((r) => r.type !== 'GIT');
    if (listed.some((v) => v === version || (parsePy(v) && cmpPy(v, version) === 0))) return true;
    if (!ranges.length && !listed.length) unknown = true;
    for (const r of ranges) { const hit = inRange(r.events || [], version); if (hit === null) unknown = true; else if (hit) return true; }
  }
  return unknown ? null : false;
}

// ---------- which version ----------

const project = (f, name, ms) => getJson(f, `${PYPI}/pypi/${encodeURIComponent(name)}/json`, { headers: { accept: 'application/json' } }, ms);
/** The versions pip may pick: some file of theirs isn't yanked and, when the project's Python is known, runs on it. null: no list. */
function installable(doc, python, than) {
  if (!doc?.releases || typeof doc.releases !== 'object') return null;
  // One older than the version in use may be from before today's Pythons: with no ready-made file for them, pip has to build it, and mostly can't
  // (26 Dec, a real app: orjson 3.4.8 of 2020). Such a one is no answer.
  const newest = (v) => Math.max(0, ...(doc.releases[v] ?? []).filter((x) => x?.yanked !== true).flatMap((x) => { const m = /-((?:cp|py)[\w.]+)-(\w+)-[\w.]+\.whl$/.exec(String(x?.filename ?? '').slice(-200)); return !m ? [] : /py3/.test(m[1]) || m[2] === 'abi3' ? [Infinity] : [...m[1].matchAll(/cp3(\d+)/g)].map((y) => +y[1]); }));
  const need = than ? newest(than) : 0, built = (v) => !than || cmpPy(v, than) >= 0 || newest(v) >= need;
  const runs = (x) => { const s = python && x.requires_python ? parseSpec(x.requires_python) : null; return !s || allows(s, python); };
  return Object.entries(doc.releases).filter(([v, files]) => parsePy(v) && Array.isArray(files) && files.some((x) => x && x.yanked !== true && runs(x)) && built(v)).map(([v]) => v);
}
const majorOf = (v) => { const p = parsePy(v); return p ? `${p.epoch}!${p.release[0]}` : ''; };

/** The version to use instead, chosen as npm's `safeFix` does: the newest safe one of the same major, then the lowest of a newer
 *  major, an older one of the same major only when nothing newer is safe, and never an older major. One near it when that clears the lesser advisories too. Never a
 *  pre-release unless one was asked for. */
export function safeFixPy(name, version, vulns, versions) {
  const all = rated(vulns), bad = all.filter((x) => /^(?:MALWARE|HIGH|CRITICAL)$/.test(x.sev ?? '')), unrated = all.filter((x) => x.sev === null);
  const cands = versions.filter((v) => isPre(version) || !isPre(v)).sort(cmpPy);
  const tiers = { same: [], older: [], major: [] }, back = [];
  for (const v of cands) { const above = cmpPy(v, version) >= 0; (majorOf(v) === majorOf(version) ? tiers[above ? 'same' : 'older'] : above ? tiers.major : back).push(v); }
  inOrder(tiers, version, isPre);
  let passed = false;
  for (const tier of TIERS) {
    for (const v of tiers[tier]) {
      const hits = bad.map((x) => affectsPy(x.v, name, v));
      if (hits.includes(true)) continue;
      if (hits.includes(null)) return { kind: 'unknown', why: 'advisory ranges unreadable' };
      // One whose severity nobody gave may be as bad: passed over, and never the reason to say there is no fix.
      if (unrated.some((x) => affectsPy(x.v, name, v) !== false)) { passed = true; continue; }
      // One more look up the same list for a version no advisory covers at all, as npm's does.
      const clear = clearest(tiers[tier], v, tier, (c) => all.every((x) => affectsPy(x.v, name, c) === false));
      const to = clear ?? v, also = tier === 'older' ? [] : tiers[tier].filter((c) => c !== to && sameStep(c, to) && all.every((x) => affectsPy(x.v, name, c) === false || (x.sev !== null && !bad.includes(x)))).slice(0, 60);
      return { kind: 'fix', version: to, tier, ...(clear ? { clear: true } : {}), ...(also.length ? { also } : {}) };
    }
  }
  return passed ? { kind: 'unknown', why: 'an advisory has no severity' } : { kind: 'none', ...(back.some((v) => all.every((x) => affectsPy(x.v, name, v) === false)) ? { back: true } : {}) };
}
export const fixWhyPy = (version, fix) => whyTier(version, fix, parsePy(version)?.release[0]);

/** The well-known name a missing one is a plain slip of (spelling.mjs): from the bundled list only, never from a search. */
export function suggestPy(name) {
  const close = slipsOf(name, suggestedPy());
  return close.length === 1 ? close[0] : undefined;
}

/** What PyPI says about one requirement: { version } to check, or { done } when that settles it. */
async function resolvePy(s, { f, t, verdicts, lesser }) {
  const { name } = s, key = pyKey(name), pin = pinned(s.spec);
  const back = (k) => ({ done: k && { ...k, name } });
  // null is a clean verdict; undefined is none yet.
  let known = pin ? settled(verdicts, key, pin, name, lesser) : undefined;
  if (known === undefined) known = verdicts?.get(key, '*');
  if (known !== undefined) return back(known);
  const missing = () => { const suggestion = suggestPy(name), r = { kind: 'missing', name, ...(suggestion ? { suggestion } : {}) }; verdicts?.set(key, '*', r); return { done: r }; };
  if (pin) {
    // One version's own page is small, where a whole project's can run to megabytes.
    const one = await getJson(f, `${PYPI}/pypi/${encodeURIComponent(name)}/${encodeURIComponent(pin)}/json`, { headers: { accept: 'application/json' } }, t());
    if (one.status === 404) return (await project(f, name, t())).status === 404 ? missing() : { done: { kind: 'unchecked', name, why: 'version' } };
    const v = one.body?.info?.version;
    return parsePy(v) && cmpPy(v, pin) === 0 ? { version: v } : { done: { kind: 'unchecked', name, why: 'unreadable' } };
  }
  const doc = await project(f, name, t());
  if (doc.status === 404) return missing();
  const list = installable(doc.body, s.python);
  if (!list) return { done: { kind: 'unchecked', name, why: 'unreadable' } };
  const version = pickPy(s.spec, list, { pre: s.pre });
  if (!version) return { done: { kind: 'unchecked', name, why: 'version' } };
  const k = settled(verdicts, key, version, name, lesser);
  return k === undefined ? { version, doc: doc.body } : back(k);
}

/** The verdict for one version OSV matched: null when nothing High or Critical is in it. */
async function judgePy(s, version, ids, doc, { f, t, lesser }) {
  const { name } = s, mal = ids.find((id) => id.startsWith('MAL-'));
  if (mal) return { kind: 'malware', name, id: /^MAL-[\w.-]{1,60}$/.test(mal) ? mal : 'MAL, no readable ID' };
  const [all, page] = await Promise.all([osvAll(f, name, t(), 'PyPI').catch(() => null), doc ?? project(f, name, t()).then((r) => r.body ?? null, () => null)]);
  const matched = ids.map((id) => (all ?? []).find((v) => String(v?.id) === id)), missing = ids.filter((_, i) => !matched[i]);
  if (missing.length > 10) return { kind: 'unchecked', name, why: 'unreadable' };
  const got = await pool(missing, 6, (id) => getJson(f, `${OSV}/vulns/${encodeURIComponent(id)}`, {}, t()).then((v) => (String(v.body?.id) === id ? v.body : null), () => null));
  if (got.some((v) => !v)) return { kind: 'unchecked', name, why: 'unreadable' };
  const here = rated([...(all ?? []), ...got]).filter((x) => ids.includes(String(x.v.id)));
  const high = here.filter((x) => /^(?:HIGH|CRITICAL)$/.test(x.sev ?? '')).sort((a, b) => Number(b.sev === 'CRITICAL') - Number(a.sev === 'CRITICAL'))[0];
  // Nobody has said how bad it is: that is asked about, never passed as clear.
  if (!high && here.some((x) => x.sev === null)) return { kind: 'unchecked', name, why: 'unrated', id: sayId(here.find((x) => x.sev === null).v.id) };
  if (!high && !here.length) return null;
  const versions = installable(page, s.python, version);
  if (!high) {
    const r = { kind: 'lesser', name, version, id: sayId(idsOf(here[0].v).find((x) => /^CVE-[\w.-]{1,60}$/.test(x)) ?? here[0].v.id) };
    if (!lesser) return r;
    return all && versions ? { ...r, fix: lesserFix(version, safeFixPy(name, version, [...all, ...got], versions)) } : { kind: 'unchecked', name, why: 'npm' };
  }
  const fix = !all ? { kind: 'unknown', why: "OSV didn't answer" } : !versions ? { kind: 'unknown', why: "PyPI didn't answer" } : safeFixPy(name, version, [...all, ...got], versions);
  return { kind: 'cve', name, version, id: sayId(idsOf(high.v).find((x) => /^CVE-[\w.-]{1,60}$/.test(x)) ?? high.v.id), sev: high.sev, fix };
}

/** Checks Python requirements together, as checkAll does npm's: one result for each, in order, in the same shapes. `why` of an
 *  unchecked one is 'npm' when PyPI didn't answer (the word the guard's reader knows), 'osv', 'version', 'unreadable' or 'unrated'. */
export async function checkPy(specs, { fetch: f = fetch, ms = 2500, osvMs, verdicts, deadline, lanes = 16, maxDetails = Infinity, lesser = false } = {}) {
  const left = (n) => (deadline ? Math.max(1, Math.min(n, deadline - Date.now())) : n), o = { f, t: () => left(ms), verdicts, lesser };
  const keyOf = (s) => JSON.stringify([s.name, s.spec, !!s.pre, s.python ?? '']);
  const uniq = [...new Map(specs.map((s) => [keyOf(s), s])).values()];
  const res = await pool(uniq, lanes, (s) => resolvePy(s, o).catch(() => ({ done: { kind: 'unchecked', name: s.name, why: 'npm' } })));
  const ask = res.map((r, i) => ({ r, s: uniq[i] })).filter((x) => !('done' in x.r));
  if (ask.length) {
    const b = await getJson(f, `${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: ask.map(({ r, s }) => ({ package: { name: s.name, ecosystem: 'PyPI' }, version: r.version })) }) }, left(osvMs ?? ms)).catch(() => null);
    const list = Array.isArray(b?.body?.results) && b.body.results.length === ask.length ? b.body.results : null;
    let details = 0;
    await pool(ask, Math.min(6, lanes), async ({ r, s }, i) => {
      const e = list?.[i];
      const ids = e && typeof e === 'object' && (e.vulns === undefined || Array.isArray(e.vulns)) && !e.next_page_token ? [...new Set((e.vulns || []).map((v) => String(v?.id ?? '')))] : null;
      const d = !list ? { kind: 'unchecked', name: s.name, why: 'osv' } : !ids || ids.some((id) => !id) ? { kind: 'unchecked', name: s.name, why: 'unreadable' }
        : !ids.length ? null : !ids.some((id) => id.startsWith('MAL-')) && ++details > maxDetails ? { kind: 'unchecked', name: s.name, why: 'limit' } : await judgePy(s, r.version, ids, r.doc, o).catch(() => ({ kind: 'unchecked', name: s.name, why: 'unreadable' }));
      r.done = keep(verdicts, pyKey(s.name), r.version, d, lesser);
    });
  }
  const by = new Map(uniq.map((s, i) => [keyOf(s), res[i].done]));
  return specs.map((s) => by.get(keyOf(s)));
}
