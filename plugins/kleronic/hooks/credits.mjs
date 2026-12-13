// Startup credits (docs/plans/founder-v1.md 3.4, package F7): official programs that pay Kleronic nothing, matched to
// the stack. Pure: no file, network or clock access of its own, so the plugin (credits.json read from disk) and the MCP
// Worker (the same JSON imported) run one rule. The list is data/credits/programs.json, bundled by
// tools/credits/bundle.mjs; a program shows only while visible() holds, and nothing here can read payment data
// beyond the list's own pays_kleronic fact, which can only hide a program.

export const STAGES = ['bootstrapped', 'pre_seed', 'seed', 'series_a', 'later'];
export const AGES = ['under_2y', '2_5y', '5_10y', 'over_10y'];
export const STAGE_LABEL = { bootstrapped: 'bootstrapped', pre_seed: 'pre-seed', seed: 'seed', series_a: 'Series A', later: 'Series B or later' };
export const AGE_LABEL = { under_2y: 'under 2 years old', '2_5y': '2 to 5 years old', '5_10y': '5 to 10 years old', over_10y: 'over 10 years old' };
/** Terms older than this hide the program until someone re-reads its page. */
export const MAX_CHECK_AGE_DAYS = 45;
/** An adoption within this many days of a credits prompt for that tool in that app is tagged induced (plan section 4). */
export const INDUCED_DAYS = 90;
export const EARNS_NOTHING = 'Kleronic earns nothing from this.';

// Query keys an official page may carry (language only). Anything else could be a referral or tracking tag.
const OK_QUERY = new Set(['lang', 'hl', 'locale']);
const DAY = 864e5;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The official URL is https, on a plain host, with no credentials, port, fragment or non-language query. */
export function cleanUrl(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol !== 'https:' || x.username || x.password || x.port || x.hash) return false;
    for (const k of x.searchParams.keys()) if (!OK_QUERY.has(k.toLowerCase())) return false;
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x.hostname);
  } catch { return false; }
}

const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
/** Days from a YYYY-MM-DD date to now (negative when the date is in the future). */
export const daysSince = (d, now) => Math.floor((now - Date.parse(`${d}T00:00:00Z`)) / DAY);

/** Whether a program may show at all: active, pays Kleronic nothing, terms read under 45 days ago, a clean https
 *  official URL, and the offer as the page words it. Everything else is hidden, never shown with a caveat. */
export function visible(p, now) {
  if (!p || p.status !== 'active' || p.pays_kleronic !== false) return false;
  if (!isDate(p.last_checked_on)) return false;
  const age = daysSince(p.last_checked_on, now);
  if (age < 0 || age >= MAX_CHECK_AGE_DAYS) return false;
  if (!cleanUrl(p.official_url)) return false;
  return typeof p.listed === 'string' && p.listed.length > 0;
}

/** Only the two enums, whatever was passed. */
export function cleanAnswers(a) {
  const o = a && typeof a === 'object' ? a : {};
  return { ...(STAGES.includes(o.stage) ? { stage: o.stage } : {}), ...(AGES.includes(o.age) ? { age: o.age } : {}) };
}

/** True only when a stored answer is outside a limit the program's page sets. No answer, or no limit, rules nothing out. */
export function ruledOut(p, answers) {
  const a = cleanAnswers(answers);
  const e = p?.eligibility ?? {};
  if (a.stage && Array.isArray(e.stages) && !e.stages.includes(a.stage)) return true;
  if (a.age && Array.isArray(e.ages) && !e.ages.includes(a.age)) return true;
  return false;
}

/** A stack entry is category:vendor; a program's stack_match entry is either a pair or a bare vendor (any category). */
const hits = (entry, pair) => (entry.includes(':') ? entry === pair : pair.split(':')[1] === entry);

/** Every visible program the stack matches and the answers don't rule out, once each, in stack order. Each match
 *  carries the stack pair it matched, whose category is the one an induced window covers. */
export function matchPrograms(programs, stack, answers, now) {
  const out = [], seen = new Set();
  for (const pair of Array.isArray(stack) ? stack : []) {
    if (typeof pair !== 'string' || !/^[a-z0-9-]+:[a-z0-9][a-z0-9_-]*$/.test(pair)) continue;
    for (const p of programs ?? []) {
      if (seen.has(p.id) || !Array.isArray(p.stack_match) || !p.stack_match.some((m) => hits(m, pair))) continue;
      if (!visible(p, now) || ruledOut(p, answers)) continue;
      seen.add(p.id);
      out.push({ program: p, pair, category: pair.split(':')[0] });
    }
  }
  return out;
}

/** neon.com/startups from https://neon.com/startups/ (no scheme, no www, no trailing slash). */
export const hostPath = (u) => { const x = new URL(u); return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}${x.search}`; };
/** 26 Nov from 2026-11-26. */
export const shortDate = (d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const nb = (s) => s.replace(/ /g, ' ');

/** What the stored answers say, or null when there are none. */
export function answersText(answers) {
  const a = cleanAnswers(answers);
  const parts = [a.stage && STAGE_LABEL[a.stage], a.age && nb(AGE_LABEL[a.age])].filter(Boolean);
  if (!parts.length) return null;
  return parts.length > 1 ? `your answers (${parts.join(', ')}) match its listed criteria` : `your answer (${parts[0]}) matches its listed criteria`;
}

export function wrap(text, width) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/ +/)) {
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= width) cur += ` ${word}`;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines.map((l) => l.replace(/ /g, ' '));
}

/** The credit lines for one match (fixture 08-money-credits.txt): what the program offers, the founder's answers or
 *  the one question, the official page with its check date, and the label. `added` is the guard's field line after an
 *  add; otherwise the session card's "your stack uses". `ask` puts the eligibility question in (once, ever). */
export function creditLines(m, { answers, added = false, ask = false, width = 14 } = {}) {
  const p = m.program;
  const head = `${added ? 'your agent just added' : 'your stack uses'} ${p.vendor}. ${p.listed}`;
  const said = answersText(answers);
  const text = said ? `${head}; ${said}.`
    : ask ? `${head}. Ask the founder: funded or bootstrapped, and how old? Then call kleronic_savings with stage and age.`
    : `${head}; its criteria are on the page.`;
  const apply = `${hostPath(p.official_url)} (terms checked ${shortDate(p.last_checked_on)})${Number.isInteger(p.apply_minutes) ? ` · about ${p.apply_minutes} minutes` : ''}`;
  const room = 78 - width;
  const row = (label, t) => wrap(t, room).map((l, i) => `${(i ? '' : label).padEnd(width)}${l}`.trimEnd());
  return [...row('Credit', text), ...row('Apply', apply), EARNS_NOTHING];
}

/** One line per match for the MCP answer's notes: the amount as listed, eligibility as listed, the page and date. */
export function savingsNote(m) {
  const p = m.program;
  const e = p.eligibility ?? {};
  const limits = [Array.isArray(e.stages) && `stages ${e.stages.map((s) => STAGE_LABEL[s]).join(', ')}`,
    Array.isArray(e.ages) && `company ${e.ages.map((a) => AGE_LABEL[a]).join(' or ')}`].filter(Boolean);
  return [`${p.program} (${p.vendor}): ${p.listed}.`, p.amount_text ? `Listed: ${p.amount_text}.` : null,
    limits.length ? `Page limits: ${limits.join('; ')}.` : null,
    `Apply at ${hostPath(p.official_url)} (official page, terms checked ${shortDate(p.last_checked_on)}). ${EARNS_NOTHING}`].filter(Boolean).join(' ');
}

// Words that would make a credit line read as paid placement, and price-like figures (a monthly or per-seat price).
const PROMO = /\b(?:sponsor(?:ed|s)?|promo(?:tion|tional)?|discount|deal|affiliate|referr(?:al|ed)|coupon|partner offer|limited time|exclusive offer|use code)\b/i;
const PRICE = /\$\s?\d[\d,.]*\s*(?:\/|per\s+)(?:mo|month|yr|year|user|seat)\b|\d+\s?% off\b/i;
const URL_RE = /\bhttps?:\/\/[^\s)]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s)]*\?[^\s)]+/gi;

/** Problems in rendered credit output: referral or tracking parameters, promo or sponsor words, prices, and any
 *  credit line without the label. Empty when clean. The tests run every rendered line through this. */
export function scanCredit(text) {
  const bad = [];
  for (const u of String(text).match(URL_RE) ?? []) if (/[?&](?!(?:lang|hl|locale)=)[a-z_]+=/i.test(u)) bad.push(`query parameter in ${u}`);
  if (PROMO.test(text)) bad.push(`promo word: ${PROMO.exec(text)[0]}`);
  if (PRICE.test(text)) bad.push(`price: ${PRICE.exec(text)[0]}`);
  if (/^Credit\b/m.test(text) && !text.includes(EARNS_NOTHING)) bad.push('credit without "Kleronic earns nothing from this"');
  return bad;
}

/** Fails if a program's own text would trip the scan (run on the list by the bundle step and the tests). */
export function programProblems(p) {
  const bad = [];
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(p.id))) bad.push('id');
  if (!cleanUrl(p.official_url)) bad.push('official_url must be https with no referral or tracking parameter');
  if (p.pays_kleronic !== false) bad.push('pays_kleronic must be false (only programs that pay Kleronic nothing are listed)');
  if (!Array.isArray(p.stack_match) || !p.stack_match.length || p.stack_match.some((s) => !/^(?:[a-z0-9-]+:)?[a-z0-9][a-z0-9_-]*$/.test(s))) bad.push('stack_match');
  for (const k of ['stages', 'ages']) {
    const v = p.eligibility?.[k], list = k === 'stages' ? STAGES : AGES;
    if (v !== undefined && (!Array.isArray(v) || !v.length || v.some((x) => !list.includes(x)))) bad.push(`eligibility.${k}`);
  }
  for (const k of Object.keys(p.eligibility ?? {})) if (!['stages', 'ages'].includes(k)) bad.push(`eligibility.${k} is not an enum`);
  if (p.status === 'active') {
    if (!isDate(p.last_checked_on)) bad.push('active without last_checked_on');
    if (!p.listed) bad.push('active without listed');
    if (!/^[0-9a-f]{64}$/.test(String(p.page_sha256))) bad.push('active without page_sha256');
  }
  const words = [p.vendor, p.program, p.listed, p.amount_text].filter(Boolean).join(' ');
  if (PROMO.test(words)) bad.push('promo word in program text');
  if (PRICE.test(words)) bad.push('price in program text');
  return bad;
}
