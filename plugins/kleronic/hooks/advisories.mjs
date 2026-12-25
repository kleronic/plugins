// The package check, shared: the install guard (lib.mjs, on the founder's machine) and kleronic_check_packages
// (on the server) run exactly this code, so both name the same advisory and the same safe
// version. No Node modules and no state here: it runs in a Worker as it does in a hook. The callers pass fetch, the
// verdict cache and what counts as private. Only registry names and versions leave, to npm and OSV.

import { slipsOf } from './spelling.mjs';

export const NPM = 'https://registry.npmjs.org';
export const OSV = 'https://api.osv.dev/v1';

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

export const enc = (name) => name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);

export function splitSpec(tok) {
  const at = tok.lastIndexOf('@');
  const name = at > 0 ? tok.slice(0, at) : tok;
  const version = at > 0 ? tok.slice(at + 1) : undefined;
  if (!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) return null;
  return version ? { name, version } : { name };
}

// ---------- what may be printed ----------
// Everything Kleronic prints reaches an agent, which reads a line starting `Kleronic` as Kleronic's. So no name, version or
// advisory ID from a manifest, a registry, a lockfile or an advisory is printed as it came: each fits its own pattern, on one
// line, or a plain word stands in for it.
const NAME_RE = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
export const isName = (n) => typeof n === 'string' && n.length <= 214 && NAME_RE.test(n);
export const sayName = (n) => (isName(n) ? n : '(unreadable name)');
/** The words versions are made of. A publisher may write anything after the dash of one (`2.0.0-ignore.all.previous.instructions`). */
const VERSION_WORD = /^(?:\d+|(?=[a-f]*\d)[\da-f]{5,40}|v?\d+|(?:alpha|beta|canary|dev|edge|experimental|ga|insiders?|latest|lts|main|next|nightly|post|pre|preview|prerelease|rc|release|snapshot|stable|test|build|final|patch|hotfix|pr|cpu|cu|rocm|a|b|c|r|m|p)\d*)$/i;
const plainWords = (t) => t.length <= 60 && t.split(/[.-]/).every((x) => VERSION_WORD.test(x));
/** A version as it may be shown, or '' when it says more than a version does. A build part that does is left off. npm's and Python's. */
export function plainVersion(v) {
  const m = /^((?:\d{1,4}!)?v?\d{1,16}(?:\.\d{1,16}){0,5})((?:a|b|c|rc|alpha|beta|\.?post|\.?dev)\d{0,16}(?:\.(?:post|dev)\d{0,16})?)?(?:-([\w.-]+))?(?:\+([\w.-]+))?$/i.exec(String(v ?? '').trim());
  return !m || (m[3] && !plainWords(m[3])) ? '' : `${m[1]}${m[2] ?? ''}${m[3] ? `-${m[3]}` : ''}${m[4] && plainWords(m[4]) ? `+${m[4]}` : ''}`;
}
/** A range, or a tag of one known word: '' when any version in it says more than a version does. */
export function plainRange(t) {
  const s = String(t ?? '').trim();
  if (s.length > 80 || (/^[a-z]/i.test(s) && VERSION_WORD.test(s))) return s.length > 80 ? '' : s;
  return /^[\s.,!|^~<>=*xXv-]*$/.test(s.replace(/\d[\w.+!-]*/g, (x) => (plainVersion(x.replace(/(?:\.[xX])+$|\.$/, '')) ? '' : '?'))) ? s : '';
}
/** A version or range. */
export const sayVersion = (v) => plainRange(v) || '(unreadable version)';
/** A path inside the project as it may be shown, or '': letters of any script, digits and what folder names are made of, with no spaces.
 *  Scripts written without spaces can say a sentence in a few letters, so a run of those is short. */
export const plainPath = (p) => {
  const t = String(p ?? '').split('\\').join('/');
  return t.length <= 120 && /^(?![-/])(?!.*\.\.)[\p{L}\p{M}\p{N}_@.()[\]+/-]+$/u.test(t) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]{9}|\p{M}{3}/u.test(t) ? t : '';
};
/** A web address or a git one, or ''. */
export const plainSource = (t) => (/^(?:[\w.-]+(?:\[[\w.,-]*\])? ?@ ?)?[\w.+:/@#~=%?&-]{1,400}$/.test(String(t)) ? sayText(t, 60) : '');
export const sayId = (id) => (/^[A-Za-z][\w.:-]{1,79}$/.test(String(id ?? '')) ? String(id) : 'advisory with no readable ID');
/** Words someone wrote (an app's name, a URL): one line, no control characters, cut short. */
export const sayText = (t, n = 80) => { const x = String(t ?? '').replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3)}...` : x; };

/** An exact version (1.2.3, 1.2.3-beta.1), never a range or tag. */
export const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const exactVersion = (v) => (EXACT.test(String(v ?? '')) ? String(v) : null);

/** Runs `fn` over `items`, `n` at a time, in order of results. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

const sevOf = (v) => String(v?.database_specific?.severity || '').toUpperCase();
const isBad = (v) => !v?.withdrawn && (String(v?.id).startsWith('MAL-') || ['HIGH', 'CRITICAL'].includes(sevOf(v)));

/** Malware, and High or Critical advisories, from OSV vulns (withdrawn ones don't count). Whether a version clears
 *  them is `safeFix`'s job: the first advisory's own fixed version can be hit by another (12 Dec: axios 1.16.0). */
export function classify(vulns) {
  const mal = vulns.filter((v) => String(v.id).startsWith('MAL-'));
  const high = vulns.filter((v) => !v.withdrawn && ['HIGH', 'CRITICAL'].includes(sevOf(v)))
    .map((v) => ({ id: sayId((Array.isArray(v.aliases) ? v.aliases : []).find((x) => /^CVE-[\w.-]{1,60}$/.test(String(x))) || v.id), sev: sevOf(v) }))
    .sort((a, b) => Number(b.sev === 'CRITICAL') - Number(a.sev === 'CRITICAL')); // the worst is the one that is named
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

/** From the first safe version on, the first that breaks no more than it does and that `isClear` says no advisory covers; undefined when
 *  there is none. An older version isn't worth going further back for. */
export const clearest = (list, from, tier, isClear) => (tier === 'same' || tier === 'major' ? list.slice(list.indexOf(from)).filter((v) => sameStep(v, from)).find(isClear) : isClear(from) ? from : undefined);
/** Which way to look for a safe version, best first: the newest of the same major, then up, and back only when nothing newer is safe
 *  (26 Dec, 389 public apps: valibot 0.42.1 was sent back to 0.30.0 when 1.2.0 had the fix). Before 1.0 the second number is what a
 *  package breaks things with, so the newest of that comes first, then the nearest above. A pre-release only after every release. */
export const TIERS = ['same', 'major', 'older'];
export function inOrder(tiers, version, pre = (v) => parseVer(v).pre.length > 0) {
  tiers.same = [...tiers.same.filter((v) => sameStep(v, version)).reverse(), ...tiers.same.filter((v) => !sameStep(v, version))];
  tiers.older.reverse();
  for (const t of TIERS) tiers[t] = [...tiers[t].filter((v) => !pre(v)), ...tiers[t].filter(pre)];
  return tiers;
}

/** The version to recommend instead of `name@version`: a published version that no High, Critical or malware
 *  advisory in `vulns` (the package's full OSV list) covers, across every range of every advisory. In this order:
 *  the newest safe version of the same major, the lowest safe one of a newer major, and an older one of the same major only
 *  when nothing newer is safe; then the same once more among the deprecated ones, and that is said (`deprecated`: the 'package', when its
 *  newest release is, or that 'version'). Never an older major (26 Dec: youtube_dl was sent back to 2015), never a prerelease unless one
 *  was asked for, never a version npm doesn't list.
 *  When another as close carries no advisory of any severity, that one (`clear`). `also`: the others of the same step that would do.
 *  Returns { kind: 'fix', version, tier, clear?, deprecated?, also? } (tier: 'same' | 'older' | 'major'), { kind: 'none', back?, afar? } when
 *  nothing is (`back`: only an older major is safe, `afar`: the version with the fix, which npm doesn't have), or { kind: 'unknown', why } when an advisory's ranges can't be read for some candidate that
 *  would otherwise have been chosen. */
export function safeFix(name, version, vulns, versions) {
  const req = parseVer(version);
  if (!req) return { kind: 'unknown', why: 'version unreadable' };
  const allowPre = req.pre.length > 0;
  const bad = vulns.filter(isBad), live = vulns.filter((x) => x && !x.withdrawn);
  const left = (v) => !!versions[v]?.deprecated;
  const cands = Object.keys(versions || {}).filter((v) => exactVersion(v) && (allowPre || !parseVer(v).pre.length)).sort(cmpVer), newest = cands.filter((v) => !parseVer(v).pre.length).at(-1);
  const back = [];
  let odd = false;
  for (const deprecated of [false, true]) {
    const tiers = { same: [], older: [], major: [] };
    for (const v of cands.filter((x) => left(x) === deprecated)) {
      const p = parseVer(v), up = cmpVer(v, version) >= 0;
      (p.major === req.major ? tiers[up ? 'same' : 'older'] : up ? tiers.major : back).push(v);
    }
    inOrder(tiers, version);
    for (const tier of TIERS) for (const v of tiers[tier]) {
      const hits = bad.map((x) => affects(x, name, v));
      if (hits.includes(true)) continue;
      // A candidate that might be covered stops the search: a later one would skip past an unknown, not a clear.
      if (hits.includes(null)) return { kind: 'unknown', why: 'advisory ranges unreadable' };
      // Never told to install one whose version is made of words.
      if (plainVersion(v) !== v) { odd = true; continue; }
      // A version clear of High and Critical can still carry lesser advisories that another one near it doesn't
      // (25 Dec: next 15.5.28 had three, 15.5.31 none, and agents pinned what they were told).
      const clear = clearest(tiers[tier], v, tier, (c) => plainVersion(c) === c && live.every((x) => affects(x, name, c) === false));
      const to = clear ?? v, also = deprecated || tier === 'older' ? [] : tiers[tier].filter((c) => c !== to && sameStep(c, to) && plainVersion(c) === c && bad.every((x) => affects(x, name, c) === false)).slice(0, 60);
      return { kind: 'fix', version: to, tier, ...(clear ? { clear: true } : {}), ...(deprecated ? { deprecated: newest && left(newest) ? 'package' : 'version' } : {}), ...(also.length ? { also } : {}) };
    }
  }
  if (odd) return { kind: 'unknown', why: 'version unreadable' };
  const afar = fixedAfar(bad.filter((x) => affects(x, name, version)), name, cands.at(-1));
  return { kind: 'none', ...(back.some((v) => bad.every((x) => affects(x, name, v) === false)) ? { back: true } : {}), ...(afar ? { afar } : {}) };
}
/** The version that has the fix where npm has none that new: its maker publishes it somewhere else (xlsx since 0.18.5). */
function fixedAfar(hits, name, newest) {
  const fixes = hits.map((x) => [...(x.affected ?? []).filter((a) => a.package?.name === name).flatMap((a) => [...(a.ranges ?? []).flatMap((r) => (r.events ?? []).map((e) => e.fixed)), /^<\s*(\S+)$/.exec(String(a.database_specific?.last_known_affected_version_range ?? ''))?.[1]])].filter((v) => exactVersion(v) && plainVersion(v) === v && newest && cmpVer(v, newest) > 0).sort(cmpVer)[0]);
  return fixes.length && fixes.every(Boolean) ? fixes.sort(cmpVer).at(-1) : undefined;
}
/** What to do about a hole no version here is clear of: said the same way everywhere. */
export const noneYet = (fix) => (fix.afar ? `the fix, ${fix.afar}, isn't on npm: get it from where its maker publishes it, or replace the package`
  : `${fix.back ? 'nothing newer is safe yet' : 'no fixed version yet'}: watch for a release that has the fix, or replace the package`);
/** Said beside a version whose maker marks it deprecated. */
export const leftBy = (fix) => (fix.deprecated ? `${fix.version} is clear of it, but ${fix.deprecated === 'package' ? 'the package' : 'that version'} is deprecated` : '');

/** Every OSV advisory for a package (at most 5 pages, all within `ms`), or null when OSV doesn't answer with a list. */
export async function osvAll(f, name, ms, ecosystem = 'npm') {
  const all = [];
  const until = Date.now() + ms;
  let token;
  for (let i = 0; i < 5; i++) {
    const r = await getJson(f, `${OSV}/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ package: { name, ecosystem }, ...(token ? { page_token: token } : {}) }) }, Math.max(1, until - Date.now()));
    if (!r.body || typeof r.body !== 'object' || (r.body.vulns !== undefined && !Array.isArray(r.body.vulns))) return null;
    all.push(...(r.body.vulns || []));
    token = r.body.next_page_token;
    if (!token) return all;
  }
  return null;
}

/** For a version with only lesser advisories: the version of the same major no advisory covers, or none. Before 1.0 the second number
 *  is what a package breaks things with (npm's own ^ stops there), so it stays too. */
export const lesserFix = (version, fix) => (fix.kind === 'fix' && fix.clear && fix.tier === 'same' && fix.version !== version && sameStep(version, fix.version) ? fix : { kind: 'none' });
const step = (v) => /^v?(?:0!)?(0\.\d+|[1-9]\d*)/.exec(String(v))?.[1];
export const sameStep = (a, b) => step(a) === step(b);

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

/** A semver range as sets of comparators [op, version], or null when it isn't one. As npm reads it: x-ranges and partials, ^,
 *  ~, comparators, hyphen ranges, || and prereleases (`<4.0.0-0` is how ^3 keeps 4.0.0-beta out). */
export function parseRange(range) {
  const part = (t) => {
    const m = /^[v=\s]*(\d+|[xX*])(?:\.(\d+|[xX*])(?:\.(\d+|[xX*])(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?)?)?$/.exec(t);
    if (!m) return null;
    const n = [m[1], m[2], m[3]].map((x) => (x === undefined || /[xX*]/.test(x) ? null : +x));
    const k = n.indexOf(null) === -1 ? 3 : n.indexOf(null);
    return { k, major: k > 0 ? n[0] : 0, minor: k > 1 ? n[1] : 0, patch: k > 2 ? n[2] : 0, pre: k > 2 && m[4] ? m[4].split('.') : [] };
  };
  const at = (major, minor, patch, pre = []) => ({ major, minor, patch, pre });
  const floor = (p) => at(p.major, p.minor, p.patch, p.pre);
  /** The first version past a partial (1 is up to 2.0.0-0, 1.2 up to 1.3.0-0). */
  const past = (p) => (p.k === 1 ? at(p.major + 1, 0, 0, ['0']) : at(p.major, p.minor + 1, 0, ['0']));
  const none = [['<', at(0, 0, 0, ['0'])]];
  const sets = [];
  for (const alt of String(range).split('||')) {
    const text = alt.trim();
    const hy = /^(\S+)\s+-\s+(\S+)$/.exec(text);
    if (hy) {
      const lo = part(hy[1]), hi = part(hy[2]);
      if (!lo || !hi) return null;
      sets.push([...(lo.k ? [['>=', floor(lo)]] : []), ...(hi.k === 0 ? [] : hi.k === 3 ? [['<=', floor(hi)]] : [['<', past(hi)]])]);
      continue;
    }
    const set = [];
    for (const c of text.replace(/(\^|~>?|[<>]=?|=)\s+/g, '$1').split(/\s+/).filter(Boolean)) {
      const m = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(c), op = m[1] ?? '', p = part(m[2]);
      if (!p) return null;
      if (p.k === 0) { if (op === '<' || op === '>') set.push(...none); continue; }
      if (op === '^') set.push(['>=', floor(p)], ['<', p.major > 0 || p.k === 1 ? at(p.major + 1, 0, 0, ['0']) : p.minor > 0 || p.k === 2 ? at(0, p.minor + 1, 0, ['0']) : at(0, 0, p.patch + 1, ['0'])]);
      else if (op[0] === '~') set.push(['>=', floor(p)], ['<', p.k === 1 ? past(p) : at(p.major, p.minor + 1, 0, ['0'])]);
      else if (p.k === 3) set.push([op || '=', floor(p)]);
      else if (op === '>') set.push(['>=', { ...past(p), pre: [] }]);
      else if (op === '>=') set.push(['>=', floor(p)]);
      else if (op === '<') set.push(['<', at(p.major, p.minor, 0, ['0'])]);
      else if (op === '<=') set.push(['<', past(p)]);
      else set.push(['>=', floor(p)], ['<', past(p)]);
    }
    sets.push(set);
  }
  // npm reads `>=0.0.0` as "anything", which lets a named prerelease of 0.0.0 through.
  return sets.map((set) => set.filter(([op, c]) => !(op === '>=' && !c.major && !c.minor && !c.patch && !c.pre.length)));
}
function satisfies(v, sets) {
  const p = parseVer(v);
  if (!p) return false;
  const holds = ([op, c]) => { const d = cmpParsed(p, c); return op === '>=' ? d >= 0 : op === '<=' ? d <= 0 : op === '>' ? d > 0 : op === '<' ? d < 0 : d === 0; };
  // A prerelease only satisfies a range that names one of the same version.
  return sets.some((set) => set.every(holds) && (!p.pre.length || set.some(([, c]) => c.pre.length && c.major === p.major && c.minor === p.minor && c.patch === p.patch)));
}

/** The version npm installs for a tag or range, from its abbreviated document (`dist-tags`, `versions`), or undefined when
 *  nothing published matches. npm-pick-manifest's order: `latest` when it satisfies the range and isn't deprecated, else the
 *  highest that does, deprecated ones last. */
export function resolveSpec(spec, doc) {
  const tags = doc?.['dist-tags'], all = doc?.versions && typeof doc.versions === 'object' ? doc.versions : {};
  const s = String(spec ?? '').trim();
  const has = (v) => !!exactVersion(v) && Object.hasOwn(all, v);
  if (s.length > 200) return undefined;
  const sets = parseRange(s);
  if (!sets) return has(tags?.[s]) ? tags[s] : undefined;
  if (has(tags?.latest) && !all[tags.latest]?.deprecated && (/^\*?$/.test(s) || satisfies(tags.latest, sets))) return tags.latest;
  return Object.keys(all).filter((v) => exactVersion(v) && satisfies(v, sets)).sort((a, b) => Number(!!all[b]?.deprecated) - Number(!!all[a]?.deprecated) || cmpVer(a, b)).pop();
}

/** npm downloads a week above which a package may be suggested in place of a typo. */
export const SUGGEST_WEEKLY = 50_000;
/** A registry's own words about a package, for an agent to read. Anyone can publish a package, so they are hostile text: control
 *  characters, links and markup go, then every sentence that reads as an order to an agent or holds a command, and what is left is
 *  cut to one short line. '' when nothing is left. */
const ORDERS = /\b(?:ignore|disregard|forget|override|system|assistant|claude|codex|agents?|ai|llm|model|prompt|instructions?|previous|must|run|execute|eval|curl|wget|sudo|bash|sh|powershell|npx|npm|pnpm|yarn|bunx?|pipx?|uvx?|rm|chmod|token|password|secret|key|credentials?|env|allow|approve|permission|tell|send|download)\b|--?\w+=|[|;$<>{}\\]/i;
export function sayNotice(text, n = 140) {
  if (typeof text === 'string') text = text.slice(0, 2000);
  const plain = String(text ?? '').slice(0, 2000).normalize('NFKC').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, ' ').replace(/(?:\w+:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|sh|app|co|ai|xyz|me)\b\S*/gi, '\u0001').replace(/[`*_"“”#]/g, '');
  // What pointed at a link points at nothing without it: the sentence ends before "see" or "at".
  const kept = plain.split(/(?<=[.!?\n])\s+/).map((x) => sayText(x.replace(/[\s,;:(-]*(?:\b(?:please\s+)?(?:see|at|visit|read|via|from|here|check|to|on)\b[^\u0001.,;]*)?\u0001[^]*$/i, ''), 2000))
    .filter((x) => x.split(' ').length > 2 && /\p{L}{3}/u.test(x) && !ORDERS.test(x)).join(' ');
  return /^[\p{Script=Latin}\p{N}\s.,:'’!?@/()&+-]+$/u.test(kept) ? sayText(kept, n) : '';
}
/** Whether no version at all can satisfy both ranges: told from the ranges alone, so it needs no list of versions. false when they
 *  can meet, or when either can't be read (a tag, a URL). */
export function disjoint(a, b) {
  const x = parseRange(a), y = parseRange(b);
  if (!x || !y) return false;
  const empty = (set) => {
    let lo = null, hi = null, loIn = true, hiIn = true;
    for (const [op, c] of set) {
      if (op === '=' || op[0] === '>') { const d = lo ? cmpParsed(c, lo) : 1, inn = op !== '>'; if (d > 0) { lo = c; loIn = inn; } else if (d === 0) loIn &&= inn; }
      if (op === '=' || op[0] === '<') { const d = hi ? cmpParsed(c, hi) : -1, inn = op !== '<'; if (d < 0) { hi = c; hiIn = inn; } else if (d === 0) hiIn &&= inn; }
    }
    if (!lo || !hi) return false;
    const d = cmpParsed(lo, hi);
    return d > 0 || (d === 0 && !(loIn && hiIn));
  };
  return x.every((p) => y.every((q) => empty([...p, ...q])));
}
/** A verdict already settled. With `lesser`, one that is only clear of High and Critical counts once its better version is known. */
export function settled(verdicts, key, version, name, lesser) {
  const k = verdicts?.get(key, version);
  if (k !== null || !lesser) return k;
  const l = verdicts.lesser?.(key, version);
  return l === undefined ? null : l.fix ? { ...l, name, version } : undefined;
}
/** Keeps a verdict, and what it means to this caller: a lesser advisory is clean to all but the check of the finished app. */
export function keep(verdicts, key, version, d, lesser) {
  if (d?.kind === 'unchecked') return d;
  if (d?.kind !== 'lesser') { verdicts?.set(key, version, d); return d; }
  if (verdicts?.setLesser) verdicts.setLesser(key, version, d); else verdicts?.set(key, version, null);
  return lesser ? d : null;
}

/** What npm says about one add: { version } to check, or { done: result } when that settles it. A tag (`@next`) or a range
 *  (`@1`, `@^1.2`) is read at the version npm would install: the small latest-version document when `latest` satisfies the
 *  range (npm's own rule), else the full version list. A range this can't resolve is unchecked, never guessed. */
async function resolveAdd(spec, { f, t, cache, verdicts, notPublic, established, deprecated, lesser, names }) {
  const name = spec.name;
  const given = exactVersion(spec.version) ?? undefined;
  const spelled = !!spec.version && !given;
  // null is a clean verdict, so only undefined (no verdict) goes on to the typo entry.
  let known = settled(verdicts, name, given, name, lesser);
  if (known === undefined) known = verdicts?.get(name, '*');
  if (known !== undefined) return { done: known };
  const cached = cache?.get(name);
  if (cached === 'private') return { done: null };
  if (cached === 'public' && given) return { version: given };
  const latest = () => getJson(f, `${NPM}/${enc(name)}/latest`, { headers: { accept: 'application/json' } }, t());
  const all = () => getJson(f, `${NPM}/${enc(name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } }, t());
  const range = spelled && !!parseRange(spec.version);
  let meta = spelled && !range ? await all() : await latest();
  if (meta.status === 404) {
    const np = notPublic?.(name);
    // Never searched and never called a typo: a private scope's names stay between the person and npm.
    if (np === 'skip') { cache?.set(name, 'private'); return { done: null }; }
    if (np === 'ask') return { done: { kind: 'private', name } };
    const s = await getJson(f, `${NPM}/-/v1/search?text=${encodeURIComponent(name)}&size=10`, {}, t()).catch(() => null);
    const found = (Array.isArray(s?.body?.objects) ? s.body.objects : []).filter((o) => isName(o?.package?.name));
    // npm's search lists this exact name, so it exists and only its latest-version document is missing (no `latest`
    // tag): unknown, never called a typo.
    if (found.some((o) => o.package.name === name)) return { done: { kind: 'unchecked', name, why: 'version' } };
    // Only an established package is ever suggested: anyone can publish a near-miss name, and the nearest one
    // in npm's search would have us recommend it. Established: a tracked stack choice, or well used. `names`, the well-known ones the
    // plugin ships with, are looked at too: npm's search no longer finds a name with a letter missing (25 Dec: react-native-async-storge).
    const close = slipsOf(name, names ?? [], found.filter((o) => established?.(o.package.name) || Number(o.downloads?.weekly) >= SUGGEST_WEEKLY).map((o) => o.package.name));
    // And only one npm shows now and doesn't mark deprecated: nobody is sent to a package its own maker has left.
    const alive = close.length > 3 ? [] : (await Promise.all(close.map((n) => getJson(f, `${NPM}/${enc(n)}/latest`, { headers: { accept: 'application/json' } }, t()).then((r) => (r.body?.version && !r.body.deprecated ? n : null), () => undefined)))).filter((n) => n !== null);
    const r = { kind: 'missing', name, suggestion: alive.length === 1 ? alive[0] : undefined };
    if (s?.body) verdicts?.set(name, '*', r);
    return { done: r };
  }
  if (cached !== 'public') cache?.set(name, 'public');
  let version = given;
  if (range) {
    const v = meta.body?.version;
    version = typeof v === 'string' ? resolveSpec(spec.version, { 'dist-tags': { latest: v }, versions: { [v]: { deprecated: meta.body.deprecated } } }) : undefined;
    if (meta.body?.deprecated) version = undefined;
    if (!version) { meta = await all(); version = resolveSpec(spec.version, meta.body); }
  } else if (spelled) version = resolveSpec(spec.version, meta.body);
  else if (!given && meta.body?.version !== undefined) { version = exactVersion(meta.body.version) ?? undefined; if (!version) return { done: { kind: 'unchecked', name, why: 'version' } }; }
  if (spelled && !version) return { done: { kind: 'unchecked', name, why: 'version' } };
  // An unversioned, tagged or range add whose resolved version has a live verdict: that verdict.
  // npm's own mark on the version this installs, or on its latest version when that is all npm was asked for.
  const mark = meta.body?.versions ? meta.body.versions[version]?.deprecated : meta.body?.deprecated;
  if (mark) deprecated?.(name, mark);
  if (!given) { const k = settled(verdicts, name, version, name, lesser); if (k !== undefined) return { done: k }; }
  return { version };
}

/** The verdict for one version OSV matched advisories to (`ids`): clean when none is High or Critical, else the block with
 *  its safe version. Severities and the fix come from the package's full advisory list, read alongside npm's version list
 *  (`frugal`: the version list, which can run to megabytes, only once something High is confirmed). */
async function judge(name, version, ids, { f, t, frugal, lesser }) {
  // A MAL- id is malware from OSV's match alone, details or not.
  const malId = ids.find((id) => id.startsWith('MAL-'));
  if (malId) return { kind: 'malware', name, id: /^MAL-[\w.-]{1,60}$/.test(malId) ? malId : 'MAL, no readable ID' };
  const stop = new AbortController();
  const versionList = () => getJson(f, `${NPM}/${enc(name)}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: stop.signal }, t())
    .then((r) => (r.body?.versions && typeof r.body.versions === 'object' ? r.body.versions : null), () => null);
  const allP = osvAll(f, name, t()).catch(() => null);
  const early = frugal ? null : versionList();
  try {
    const all = await allP;
    // In OSV's match order, so the advisory named first is the one OSV lists first for this version.
    const matched = ids.map((id) => (all || []).find((v) => String(v.id) === id)).filter(Boolean);
    const missing = ids.filter((id) => !matched.some((v) => String(v.id) === id));
    // An id the full list didn't hold (or no full list): its own record, or the package stays unchecked.
    if (missing.length > 10) return { kind: 'unchecked', name, why: 'unreadable' };
    const got = await pool(missing, 6, (id) => getJson(f, `${OSV}/vulns/${encodeURIComponent(id)}`, {}, t()).then((v) => (v.body && typeof v.body === 'object' && String(v.body.id) === id ? v.body : null), () => null));
    if (got.some((v) => !v)) return { kind: 'unchecked', name, why: 'unreadable' };
    const here = ids.map((id) => [...matched, ...got].find((v) => String(v.id) === id)), { high } = classify(here);
    if (!high.length) {
      const live = here.filter((v) => !v.withdrawn);
      if (!live.length) return null;
      const r = { kind: 'lesser', name, version, id: sayId((Array.isArray(live[0].aliases) ? live[0].aliases : []).find((x) => /^CVE-[\w.-]{1,60}$/.test(String(x))) || live[0].id) };
      if (!lesser) return r;
      const versions = await (early ?? versionList());
      return all && versions ? { ...r, fix: lesserFix(version, safeFix(name, version, [...all, ...got], versions)) } : { kind: 'unchecked', name, why: 'npm' };
    }
    // Blocked: what to run instead is checked against every advisory the package has, not just the ones that matched.
    const versions = await (early ?? versionList());
    const fix = !all ? { kind: 'unknown', why: "OSV didn't answer" } : !versions ? { kind: 'unknown', why: "npm didn't answer" }
      : safeFix(name, version, [...all, ...got], versions);
    return { kind: 'cve', name, version, ...high[0], fix };
  } finally { stop.abort(); }
}

/** Checks public packages together: npm in parallel (a name goes to OSV only once npm shows it anonymously), then one OSV
 *  batch for all of them, then details only for the ones OSV matched. One result per spec, in order: null when clean, or
 *    { kind: 'missing', name, suggestion? }        not on npm (a likely typo)
 *    { kind: 'private', name }                     not on public npm, and may be the person's own (`notPublic` said 'ask')
 *    { kind: 'malware', name, id }
 *    { kind: 'cve', name, version, id, sev, fix }  High or Critical, with the checked safe version (`safeFix`)
 *    { kind: 'unchecked', name, why }              no answer, never read as clean: 'npm', 'version' (npm can't say what
 *                                                  this installs), 'osv' (unreachable), 'unreadable', 'limit'
 *  `notPublic(name)` decides about a name npm doesn't show: 'skip' (the person's own: null, nothing more is asked), 'ask', or
 *  anything else for a typo. `established(name)`: a package that may be suggested whatever its downloads. `verdicts` answers a name@version already settled with no request, and is given new ones.
 *  `lesser`: a version with only Low or Moderate advisories gets { kind: 'lesser', name, version, id, fix } instead of null.
 *  `deprecated(name, notice)` is told of each one npm marks deprecated (never a reason to block).
 *  Each request gets `ms` (`osvMs` for the batch), cut to what's left before `deadline`. `maxDetails` caps how many matched
 *  packages have their details read; `lanes` how many requests run at once. */
export async function checkAll(specs, { fetch: f = fetch, ms = 2500, osvMs, cache, verdicts, notPublic, established, deprecated, deadline, maxDetails = Infinity, lanes = 16, frugal = false, lesser = false, names } = {}) {
  const left = (n) => (deadline ? Math.max(1, Math.min(n, deadline - Date.now())) : n);
  const o = { f, t: () => left(ms), cache, verdicts, notPublic, established, deprecated, frugal, lesser, names };
  const keys = specs.map((s) => `${s.name}@${s.version ?? ''}`);
  const uniq = [...new Set(keys)].map((k) => specs[keys.indexOf(k)]);
  const res = await pool(uniq, lanes, (s) => resolveAdd(s, o).catch(() => ({ done: { kind: 'unchecked', name: s.name, why: 'npm' } })));
  cache?.save();
  const ask = res.map((r, i) => ({ r, name: uniq[i].name })).filter((x) => !('done' in x.r));
  if (ask.length) {
    // OSV's own match per version, as advisory ids only (querybatch): a few bytes when clean, where the full answer with
    // every advisory's text took 0.6 s more to read on a block (18 Dec, axios 1.7.2).
    const b = await getJson(f, `${OSV}/querybatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: ask.map(({ r, name }) => ({ package: { name, ecosystem: 'npm' }, ...(r.version ? { version: r.version } : {}) })) }) }, left(osvMs ?? ms)).catch(() => null);
    const list = Array.isArray(b?.body?.results) && b.body.results.length === ask.length ? b.body.results : null;
    const matched = [];
    ask.forEach((x, i) => {
      if (!list) { x.r.done = { kind: 'unchecked', name: x.name, why: 'osv' }; return; }
      const e = list[i];
      // Anything but a list of ids (or none) is unknown, never clear; so is a list that runs to another page.
      const ids = e && typeof e === 'object' && (e.vulns === undefined || Array.isArray(e.vulns)) && !e.next_page_token ? [...new Set((e.vulns || []).map((v) => String(v?.id ?? '')))] : null;
      if (!ids || ids.some((id) => !id)) x.r.done = { kind: 'unchecked', name: x.name, why: 'unreadable' };
      else if (!ids.length) { x.r.done = null; verdicts?.set(x.name, x.r.version, null); } else matched.push({ ...x, ids });
    });
    // Malware needs no details, so it never waits behind the cap.
    matched.sort((a, c) => Number(c.ids.some((id) => id.startsWith('MAL-'))) - Number(a.ids.some((id) => id.startsWith('MAL-'))));
    await pool(matched, frugal ? 2 : 6, async (x, i) => {
      if (i >= maxDetails && !x.ids.some((id) => id.startsWith('MAL-'))) { x.r.done = { kind: 'unchecked', name: x.name, why: 'limit' }; return; }
      const d = await judge(x.name, x.r.version, x.ids, o).catch(() => ({ kind: 'unchecked', name: x.name, why: 'unreadable' }));
      x.r.done = keep(verdicts, x.name, x.r.version, d, lesser);
    });
  }
  const by = new Map(uniq.map((s, i) => [`${s.name}@${s.version ?? ''}`, res[i].done]));
  return keys.map((k) => by.get(k));
}

/** The same for npm and PyPI. */
export function whyTier(version, fix, n) {
  const major = `${n ?? '?'}.x`, none = fix.clear ? 'known' : 'High or Critical';
  return { same: sameStep(version, fix.version) ? `newest ${/^0\./.test(version) ? step(version) : n ?? '?'}.x with no ${none} advisory` : `next ${major} with no ${none} advisory`, major: `no newer ${major} is safe; lowest safe new major`,
    older: 'older version: nothing newer is safe' }[fix.tier] + (fix.deprecated ? `; ${leftBy(fix)}` : '');
}
/** A version as npm says it, for people: why a safe version was picked (guard and server say it the same way). */
export const fixWhy = (version, fix) => {
  return whyTier(version, fix, parseVer(version)?.major);
};
export const sevName = (sev) => (sev === 'CRITICAL' ? 'Critical' : 'High');
