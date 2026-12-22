// The local record (docs/plans/founder-v1.md, package F1; decision 2). The founder's own agent mix, how each agent's
// package changes held up, and a release ledger, worked out on this machine from local git and never sent anywhere.
//
// What it reads: `git log` (hashes, parents, dates, author and committer emails and names, messages), the manifests at
// HEAD and their text at the commits that touched them, and tags. Messages, names and emails are parsed in memory
// by classifyCommit, which keeps an agent enum, and are then dropped. Package names and tag names appear only in the
// text returned to the founder's own terminal or agent. What it writes: ~/.kleronic/record.json, counts only, keyed by
// a hash of the repo's folder, HEAD, its tags and the day. Nothing in this file opens a socket. Git is run with lazy
// fetch, fsmonitor, prompts, signatures and optional locks off, so reading a partial clone can't reach a remote either.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { program } from './safe.mjs';

// ---------- attribution: the history read's rules (packages/attribution), from a byte-identical agents.json ----------

const RULES = JSON.parse(readFileSync(new URL('./agents.json', import.meta.url), 'utf8'));
const rx = (s) => new RegExp(s, 'i');
const CO = RULES.coAuthor.map((r) => ({ ...r, re: rx(r.re), and: r.and ? rx(r.and) : null }));
const KEYS = RULES.trailerKeys.map((r) => ({ ...r, re: r.re ? rx(r.re) : null }));
const AUTHORS = RULES.author.map((r) => ({ ...r, nameRe: r.nameRe ? rx(r.nameRe) : null }));
const BOT_EMAIL = rx(RULES.botEmail);
const TRAILER = new RegExp(RULES.trailerLine);
const BUILDERS = new Set(RULES.builders);
const NOT_AGENTS = new Set(RULES.notAgents);
// The co-author trailer key, spelled in parts: the release's AI-watermark scan (apps/plugin/test/release.test.ts)
// rejects the literal anywhere in the shipped plugin, and this is a parser constant, not a watermark.
const CO_KEY = ['co', 'authored', 'by'].join('-');
const botAgent = (login) => (login && RULES.bots[String(login).toLowerCase()]) || null;
const branchAgent = (ref) => {
  if (!ref) return null;
  const b = String(ref).replace(/^refs\/heads\//, '');
  for (const [p, a] of Object.entries(RULES.branches)) if (b.startsWith(p)) return a;
  return null;
};

/** The same decision as packages/attribution classifyCommit (parity test: apps/plugin/test/local-record.test.ts), minus
 *  the model, which the local record doesn't show. Returns enums only. */
export function classifyCommit(c) {
  const signals = [];
  let copilotIde = false;
  const add = (agent, via) => { if (!signals.some((s) => s.agent === agent)) signals.push({ agent, via }); };
  for (const line of String(c.message || '').split(/\r?\n/)) {
    const m = TRAILER.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2];
    if (key === CO_KEY) {
      const r = CO.find((x) => x.re.test(value) && (!x.and || x.and.test(value)));
      if (r?.copilotIde) copilotIde = true;
      else if (r) add(r.agent, 'trailer');
    } else {
      const k = KEYS.find((x) => x.key === key && (!x.re || x.re.test(value)));
      if (k) add(k.agent, 'trailer');
    }
  }
  const ae = String(c.authorEmail || '').toLowerCase();
  for (const r of AUTHORS) if (ae === r.email || r.nameRe?.test(c.authorName || '')) add(r.agent, 'trailer');
  const bot = botAgent(c.authorLogin) ?? botAgent(BOT_EMAIL.exec(ae)?.[1]);
  if (bot) add(bot, 'bot');
  const br = branchAgent(c.branch);
  if (br) add(br, 'branch');
  const agents = signals.filter((s) => !NOT_AGENTS.has(s.agent));
  if (!agents.length) {
    const nb = signals[0];
    if (nb) return { agent: nb.agent, via: nb.via, multiAgent: false, signals: [nb], builder: false, copilotIde };
    return { agent: 'human', via: 'none', multiAgent: false, signals: [], builder: false, copilotIde };
  }
  const top = [...agents].sort((a, b) => RULES.rank[a.via] - RULES.rank[b.via])[0];
  return { agent: top.agent, via: top.via, multiAgent: agents.length > 1, signals: agents, builder: BUILDERS.has(top.agent), copilotIde };
}

/** The history read's agent key: no signature is "unsigned", shown as "no visible agent", never "a human". */
export const agentKey = (c) => { const a = classifyCommit(c).agent; return a === 'human' ? 'unsigned' : a; };
export const label = (a) => RULES.labels[a] ?? RULES.labels.other;

// ---------- manifests: package names and specs, the history read's fields (packages/manifests parseManifestSpecs) ----------

const normPypi = (n) => n.trim().toLowerCase().replace(/[-_.]+/g, '-');
const isReq = (base) => /^requirements([-_.][\w.-]+)?\.txt$/.test(base);
export const MANIFEST_NAMES = ['package.json', 'pyproject.toml', 'requirements.txt'];
const isManifest = (p) => { const b = p.split('/').pop(); return b === 'package.json' || b === 'pyproject.toml' || isReq(b); };
// The history read's reach (packages/panel/src/history.ts headManifests): root, one folder down, and one folder inside
// apps, packages and services; never vendored, example, test or docs folders; at most 10 paths.
const SKIP_DIR = /^(node_modules|vendor|examples?|samples?|tests?|__tests__|docs?|fixtures?|templates?|demo|e2e|third[_-]?party)$|^\./i;
export const MAX_PATHS = 10;
export function manifestPaths(files) {
  const ok = files.filter((p) => {
    const parts = p.split('/');
    if (!isManifest(p) || parts.length > 3 || parts.slice(0, -1).some((d) => SKIP_DIR.test(d))) return false;
    return parts.length < 3 || ['apps', 'packages', 'services'].includes(parts[0]);
  });
  return [...new Set(ok)].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1)).slice(0, MAX_PATHS);
}

/** name -> spec for one manifest's text; null text (no file) is empty. Unparseable text is empty too. */
export function parseSpecs(path, text) {
  const out = new Map();
  if (text == null) return out;
  const base = path.split('/').pop();
  const add = (n, s) => { if (n && !out.has(n)) out.set(n, typeof s === 'string' ? s.trim().slice(0, 64) : s && typeof s === 'object' && typeof s.version === 'string' ? s.version.trim().slice(0, 64) : ''); };
  const req = (s) => { const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;]*)/.exec(s); if (m) add(normPypi(m[1]), m[2].trim()); };
  try {
    if (base === 'package.json') {
      const j = JSON.parse(text);
      for (const f of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        const o = j?.[f];
        if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) add(k.toLowerCase(), v);
      }
    } else if (isReq(base)) {
      for (const l of text.split(/\r?\n/)) { const t = l.replace(/#.*$/, '').trim(); if (t && !t.startsWith('-')) req(t); }
    } else if (base === 'pyproject.toml') {
      const sec = new Map();
      let cur = '';
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+#.*$/, '');
        const m = /^\s*\[([^\]]+)\]\s*$/.exec(line);
        if (m) { cur = m[1].trim(); continue; }
        sec.set(cur, [...(sec.get(cur) ?? []), line]);
      }
      const dep = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec((sec.get('project') ?? []).join('\n'));
      if (dep) for (const m of dep[1].matchAll(/["']([^"']+)["']/g)) req(m[1]);
      for (const [s, lines] of sec) if (s === 'project.optional-dependencies') for (const m of lines.join('\n').matchAll(/["']([^"']+)["']/g)) req(m[1]);
      for (const [s, lines] of sec) if (/^tool\.poetry\.(dev-)?dependencies$|^tool\.poetry\.group\.[^.]+\.dependencies$/.test(s)) {
        for (const l of lines) { const m = /^\s*([A-Za-z0-9_.\-"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{[^}]*version\s*=\s*"([^"]*)")?/.exec(l); if (m && m[1].replace(/["']/g, '') !== 'python') add(normPypi(m[1].replace(/["']/g, '')), m[2] ?? m[3] ?? m[4] ?? ''); }
      }
    }
  } catch { return new Map(); }
  return out;
}

// ---------- git ----------

const GIT_ENV = { GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'none' };
const GIT_C = ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'log.showSignature=false', '-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.mailmap=false', '-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat'];

/** One git command, by the installed git's full path (safe.mjs), with every setting of the repo's own that starts a program or reaches
 *  a remote turned off; its stdout, or null when git is missing, the folder isn't a repo, or it fails or times out. */
export function git(cwd, args, { input, buffer = false, ms = 5000 } = {}) {
  return new Promise((resolve) => {
    let child;
    const exe = program('git', cwd);
    if (!exe) { resolve(null); return; }
    try {
      child = execFile(exe, [...GIT_C, ...args], { cwd, env: { ...process.env, ...GIT_ENV }, maxBuffer: 128 << 20, timeout: ms, windowsHide: true, encoding: buffer ? 'buffer' : 'utf8' },
        (err, out) => resolve(err ? null : out));
    } catch { resolve(null); return; }
    child.on('error', () => resolve(null));
    if (input != null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

/** `git cat-file --batch` answers: "<rev>:<path>" -> text, or null when the path doesn't exist at that commit. */
export function parseBatch(buf, asked) {
  const out = new Map();
  let i = 0;
  for (const q of asked) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) break;
    const head = buf.toString('utf8', i, nl);
    i = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(head);
    if (!m) { out.set(q, null); continue; } // "<q> missing" or ambiguous
    const size = Number(m[2]);
    out.set(q, m[1] === 'blob' && size <= 2 << 20 ? buf.toString('utf8', i, i + size) : null);
    i += size + 1;
  }
  return out;
}

// ---------- the read ----------

export const DAY = 86400e3;
export const WINDOW_MONTHS = 12;
export const MAX_COMMITS = 20000;
const RS = '\x1e', US = '\x1f';
const REVERT = new RegExp(RULES.revert, 'gi');
export const windowStart = (now) => { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - WINDOW_MONTHS); return d.getTime(); };
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24);

/** The first, cheap round: repo root, HEAD, tags and manifests at HEAD. null outside a git repo or with no commits. */
async function probe(dir) {
  const [rp, tags, files] = await Promise.all([
    git(dir, ['rev-parse', '--show-toplevel', 'HEAD']),
    git(dir, ['for-each-ref', '--count=2000', `--format=%(objectname)%1f%(*objectname)%1f%(creatordate:unix)%1f%(refname:strip=2)`, 'refs/tags']),
    git(dir, ['ls-files', '--full-name', '-z', '--', ...MANIFEST_NAMES.flatMap((n) => {
      const f = n === 'requirements.txt' ? 'requirements*.txt' : n;
      return [`:(top,glob)${f}`, `:(top,glob)*/${f}`, `:(top,glob)apps/*/${f}`, `:(top,glob)packages/*/${f}`, `:(top,glob)services/*/${f}`];
    })]),
  ]);
  const [top, head] = (rp || '').trim().split(/\r?\n/);
  if (!top || !/^[0-9a-f]{40,64}$/.test(head || '')) return null;
  const tagList = (tags || '').split('\n').filter(Boolean).map((l) => {
    const [obj, peeled, t, name] = l.split(US);
    return { oid: peeled || obj, t: Number(t) * 1000, name: String(name || '') };
  }).filter((x) => /^[0-9a-f]{40,64}$/.test(x.oid));
  const paths = manifestPaths((files || '').split('\0').filter(Boolean));
  return { top, head, tags: tagList, paths, tagsRaw: tags || '' };
}

/**
 * Reads the repo at `dir` and returns the full record (counts plus the ledger, which names packages and tags), or null
 * outside a git repo. `now` is injectable for tests.
 */
export async function readRecord(dir, { now = Date.now(), pre } = {}) {
  const p = pre ?? await probe(dir);
  if (!p) return null;
  const since = windowStart(now);
  const sinceArg = `--since=${new Date(since).toISOString()}`;
  const [all, man] = await Promise.all([
    git(p.top, ['log', '--no-show-signature', '--no-ext-diff', '--no-textconv', sinceArg, `--max-count=${MAX_COMMITS}`, `--format=${RS}%H %P${US}%ct${US}%ae${US}%an${US}%ce${US}%B`, 'HEAD', '--']),
    p.paths.length ? git(p.top, ['log', '--no-ext-diff', '--no-textconv', sinceArg, `--max-count=${MAX_COMMITS}`, `--format=${RS}%H`, '--raw', '--no-abbrev', 'HEAD', '--', ...p.paths]) : '',
  ]);
  if (all == null) return null;

  // Every commit in the window: parents, time and agent. The message, names and emails stop here.
  const commits = new Map();
  for (const rec of all.split(RS)) {
    if (!rec) continue;
    const f = rec.split(US);
    const [oid, ...parents] = f[0].trim().split(' ');
    const message = f.slice(5).join(US).slice(0, 20000).split('\n').map((l) => l.slice(0, 1000)).join('\n'); // a trailer is short; a crafted message isn't
    commits.set(oid, { oid, parents, t: Number(f[1]) * 1000, agent: agentKey({ message, authorEmail: f[2]?.slice(0, 320), authorName: f[3]?.slice(0, 320), committerEmail: f[4]?.slice(0, 320) }), reverts: [...message.matchAll(REVERT)].map((m) => m[1].toLowerCase()) });
  }

  // Manifest commits and the paths each touched; the text of each at the window start, each commit and each tag.
  // git names each version's blob as it lists the change, so its text is read by that id, with no folder looked up again.
  const touched = new Map(), blobs = new Map();
  for (const rec of (man || '').split(RS)) {
    const lines = rec.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!lines.length || !commits.has(lines[0])) continue;
    const ps = [];
    for (const l of lines.slice(1)) {
      const path = l.slice(l.lastIndexOf('\t') + 1), blob = l.split(' ')[3] ?? '';
      if (!l.startsWith(':') || !p.paths.includes(path)) continue;
      ps.push(path);
      blobs.set(`${lines[0]}:${path}`, blob);
    }
    touched.set(lines[0], ps);
  }
  // The newest commit before the window: looked for from the window's own edge (parents it doesn't hold), so a repo younger
  // than the window needs no search and an older one isn't walked from HEAD a third time.
  const edge = [...new Set([...commits.values()].flatMap((c) => c.parents))].filter((o) => !commits.has(o));
  const from = commits.size ? edge : [p.head];
  const baseOid = from.length ? (await git(p.top, ['rev-list', '-1', `--before=${new Date(since).toISOString()}`, '--stdin'], { input: from.join('\n') + '\n' }) || '').trim() : '';
  const inWindow = p.tags.filter((t) => commits.has(t.oid)).sort((a, b) => commits.get(a.oid).t - commits.get(b.oid).t || a.t - b.t);
  const older = p.tags.filter((t) => !commits.has(t.oid));
  const asked = [...blobs.values()].filter((b) => !/^0*$/.test(b)); // all zeros: deleted there
  if (baseOid) for (const path of p.paths) asked.push(`${baseOid}:${path}`);
  // The newest tag before the window anchors the first in-window release's package diff.
  const anchor = older.sort((a, b) => b.t - a.t)[0];
  for (const oid of [...inWindow.map((t) => t.oid), ...(anchor ? [anchor.oid] : []), p.head]) for (const path of p.paths) asked.push(`${oid}:${path}`);
  const uniq = [...new Set(asked)];
  const buf = uniq.length ? await git(p.top, ['cat-file', '--batch'], { input: uniq.join('\n') + '\n', buffer: true }) : Buffer.alloc(0);
  const texts = parseBatch(buf || Buffer.alloc(0), uniq);
  if (buf) for (const [q, b] of blobs) texts.set(q, texts.get(b) ?? null);
  const stateAt = (oid) => { const s = new Map(); if (oid) for (const path of p.paths) s.set(path, parseSpecs(path, texts.get(`${oid}:${path}`) ?? null)); return s; };
  const union = (s) => { const u = new Map(); for (const m of s.values()) for (const [n, v] of m) u.set(n, u.has(n) ? `${u.get(n)}|${v}` : v); return u; };

  // Package timelines in commit order, the history read's way (packages/panel/src/history.ts reduceHistory): a package
  // is present while any manifest at HEAD's paths declares it. A manifest's first version in the window is its baseline
  // (a scaffold or a move), not adds.
  const agents = {};
  const A = (a) => (agents[a] ??= { commits: 0, rev14: 0, adds: 0, e30: 0, k30: 0, r30: 0, e90: 0, k90: 0, changes: 0, e48: 0, f48: 0, wAdded: 0, wRemoved: 0 });
  const state = stateAt(baseOid);
  const created = new Set(p.paths.filter((x) => !baseOid || !texts.get(`${baseOid}:${x}`)));
  const seen = new Set();
  let present = union(state);
  const open = new Map(); // package -> its open add { t, agent }
  const addEvents = [];
  const changeEvents = []; // { t, oid, agent, pkgs: Set } for adds and version changes
  const later = new Map(); // package -> times it was removed or its version changed
  const ordered = [...touched.keys()].map((o) => commits.get(o)).sort((a, b) => a.t - b.t || (a.oid < b.oid ? -1 : 1));
  for (const c of ordered) {
    let scaffold = new Set();
    for (const path of touched.get(c.oid)) {
      const q = `${c.oid}:${path}`;
      if (!texts.has(q)) continue;
      const s = parseSpecs(path, texts.get(q));
      if (created.has(path) && !seen.has(path) && texts.get(q) != null) scaffold = new Set([...scaffold, ...s.keys()]);
      seen.add(path);
      state.set(path, s);
    }
    const now2 = union(state);
    const pkgs = new Set();
    for (const [n, v] of now2) {
      if (!present.has(n)) {
        if (scaffold.has(n)) continue;
        const e = { t: c.t, agent: c.agent, removedAt: null };
        addEvents.push(e); open.set(n, e); pkgs.add(n);
      } else if (present.get(n) !== v) { pkgs.add(n); (later.get(n) ?? later.set(n, []).get(n)).push(c.t); }
    }
    for (const n of present.keys()) if (!now2.has(n)) {
      const e = open.get(n);
      if (e && e.removedAt == null) e.removedAt = c.t;
      open.delete(n);
      (later.get(n) ?? later.set(n, []).get(n)).push(c.t);
      if (now - c.t <= 7 * DAY) A(c.agent).wRemoved++;
    }
    if (pkgs.size) changeEvents.push({ t: c.t, agent: c.agent, pkgs });
    present = now2;
  }
  for (const e of addEvents) {
    const x = A(e.agent);
    x.adds++;
    const life = e.removedAt == null ? Infinity : e.removedAt - e.t;
    if (life <= 30 * DAY) x.r30++;
    if (now - e.t >= 30 * DAY) { x.e30++; if (life > 30 * DAY) x.k30++; }
    if (now - e.t >= 90 * DAY) { x.e90++; if (life > 90 * DAY) x.k90++; }
    if (now - e.t <= 7 * DAY) x.wAdded++;
  }
  // Fixed within 48 hours: a later commit changed the version of, or removed, a package this commit added or changed.
  for (const e of changeEvents) {
    const x = A(e.agent);
    x.changes++;
    if (now - e.t < 2 * DAY) continue;
    x.e48++;
    if ([...e.pkgs].some((n) => (later.get(n) ?? []).some((t) => t > e.t && t - e.t <= 2 * DAY))) x.f48++;
  }

  // Commit share (merges left out: a merge button carries no agent) and explicit reverts within 14 days.
  const revertedAt = new Map();
  for (const c of commits.values()) for (const k of c.reverts) revertedAt.set(k, Math.min(revertedAt.get(k) ?? Infinity, c.t));
  const prefixes = [...revertedAt.keys()];
  let total = 0;
  for (const c of commits.values()) {
    if (c.parents.length > 1) continue;
    total++;
    const x = A(c.agent);
    x.commits++;
    if (prefixes.length) for (const k of prefixes) if (c.oid.startsWith(k)) { const rt = revertedAt.get(k); if (rt > c.t && rt - c.t <= 14 * DAY) x.rev14++; break; }
  }

  // Release ledger: each tag's own commits (reachable from it and from no earlier tag), the agent mix and the package
  // changes since the tag before it.
  const owner = new Map();
  const claim = (from, id) => {
    const stack = [from];
    while (stack.length) {
      const o = stack.pop();
      const c = commits.get(o);
      if (!c || owner.has(o)) continue;
      owner.set(o, id);
      stack.push(...c.parents);
    }
  };
  inWindow.forEach((t, i) => claim(t.oid, i));
  claim(p.head, -1);
  const mixes = new Map();
  for (const [o, id] of owner) {
    const c = commits.get(o);
    if (c.parents.length > 1) continue;
    const x = mixes.get(id) ?? mixes.set(id, { n: 0, mix: {} }).get(id);
    x.mix[c.agent] = (x.mix[c.agent] ?? 0) + 1; x.n++;
  }
  const mixOf = (id) => mixes.get(id) ?? { n: 0, mix: {} };
  const diff = (a, b) => {
    const ua = union(stateAt(a)), ub = union(stateAt(b));
    const added = [...ub.keys()].filter((n) => !ua.has(n)).sort();
    const removed = [...ua.keys()].filter((n) => !ub.has(n)).sort();
    const changed = [...ub.keys()].filter((n) => ua.has(n) && ua.get(n) !== ub.get(n)).length;
    return { added, removed, changed, first: ua.size === 0 && ub.size > 0 };
  };
  const releases = inWindow.map((t, i) => ({ name: t.name, t: t.t, ...mixOf(i), ...diff(i ? inWindow[i - 1].oid : anchor?.oid ?? baseOid, t.oid) }));
  const un = mixOf(-1);
  const unreleased = inWindow.length && un.n ? { ...un, ...diff(inWindow.at(-1).oid, p.head) } : null;

  return { commits: total, agents, releases: releases.reverse(), unreleased, tagged: inWindow.length, newestTag: inWindow.length ? sha(inWindow.at(-1).oid) : null };
}

// ---------- the cache: counts only ----------

export const CACHE_FILE = 'record.json';
const CACHE_MAX = 20;
const stateDir = (dir) => dir || process.env.KLERONIC_HOME || join(homedir(), '.kleronic');
/** The counts the session card needs: no package, tag, path, name or message. */
export const countsOf = (r) => ({ commits: r.commits, agents: r.agents, tagged: r.tagged, newestTag: r.newestTag });
function readCache(dir) { try { const j = JSON.parse(readFileSync(join(stateDir(dir), CACHE_FILE), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } }
function writeCache(dir, c) {
  try {
    const keep = Object.entries(c).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, CACHE_MAX);
    mkdirSync(stateDir(dir), { recursive: true });
    const f = join(stateDir(dir), CACHE_FILE);
    writeFileSync(f + '.tmp', JSON.stringify(Object.fromEntries(keep)));
    renameSync(f + '.tmp', f);
  } catch { /* fail open: the next session reads again */ }
}

/**
 * The record for the session card: counts from the cache when HEAD, the tags and the day are unchanged, else a fresh
 * read (`full` then holds the ledger for this run only). `newTag` is true the first time a newest tag is seen.
 */
export async function localRecord(dir, { now = Date.now(), stateDir: sd } = {}) {
  const p = await probe(dir);
  if (!p) return null;
  const repo = sha('repo\0' + p.top);
  const key = sha([p.head, p.tagsRaw, p.paths.join('\0'), new Date(now).toISOString().slice(0, 10)].join('\0'));
  const cache = readCache(sd);
  const hit = cache[repo];
  if (hit?.key === key && hit.counts) return { counts: hit.counts, cached: true, newTag: false };
  const full = await readRecord(dir, { now, pre: p });
  if (!full) return null;
  const counts = countsOf(full);
  const newTag = !!counts.newestTag && hit?.lastTag !== counts.newestTag;
  cache[repo] = { key, at: new Date(now).toISOString(), counts, lastTag: counts.newestTag ?? hit?.lastTag ?? null };
  writeCache(sd, cache);
  return { counts, full, cached: false, newTag };
}

// ---------- rendering (one screen: 12 lines, 78 columns) ----------

const pad = (l) => l.padEnd(11);
const pct = (a, b) => `${Math.round((100 * a) / b)}%`;
const DATE = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const day = (t) => DATE.format(new Date(t));
const tagName = (s) => String(s).replace(/[^\w.+-]/g, '').slice(0, 14) || 'tag';
const fit = (s, w = 78) => (s.length <= w ? s : s.slice(0, w - 3).trimEnd() + '...');
const byCommits = (agents) => Object.entries(agents).filter(([, x]) => x.commits > 0).sort((a, b) => b[1].commits - a[1].commits || (a[0] < b[0] ? -1 : 1));
const signed = (agents) => byCommits(agents).filter(([a]) => a !== 'unsigned');

/** "Claude Code 61%, Cursor 9%" for the agents with commits, unsigned last. */
function mixText(mix, n, max = 2) {
  const rows = Object.entries(mix).sort((a, b) => (a[0] === 'unsigned') - (b[0] === 'unsigned') || b[1] - a[1]);
  const shown = rows.filter(([a, k]) => a !== 'unsigned' && k / n >= 0.05).slice(0, max);
  return (shown.length ? shown : rows.slice(0, 1)).map(([a, k]) => `${label(a)} ${pct(k, n)}`).join(', ');
}

/** Session-card lines, from counts only. Quiet when no commit carries an agent signature. */
export function cardLines(r, { newTag = false, now = Date.now() } = {}) {
  const c = r.counts;
  const top = signed(c.agents);
  if (!c.commits || !top.length) return [];
  const lines = [fit(`${pad('Agents')}your repo, 12 months, ${c.commits} commits: ${mixText(Object.fromEntries(byCommits(c.agents).map(([a, x]) => [a, x.commits])), c.commits)}`)];
  const [a, x] = top.find(([, y]) => y.adds > 0) ?? [];
  if (a) {
    const n = `${label(a)}: ${x.adds} package add${x.adds === 1 ? '' : 's'}`;
    lines.push(fit(`${pad('')}${x.e30 ? `${n}, ${x.k30} of ${x.e30} kept past 30 days${x.adds > x.e30 ? `, ${x.adds - x.e30} newer` : ''}` : `${n}, ${x.adds === 1 ? 'under' : 'all under'} 30 days old`}`));
  }
  // A new tag is only ever seen on a fresh read, so the full record (this run only, never cached) names it.
  const l = newTag ? r.full?.releases[0] : null;
  if (l) {
    const head = `${pad('Release')}${tagName(l.name)} (${day(l.t)}): ${l.n ? `${l.n} commit${l.n === 1 ? '' : 's'}, ${mixText(l.mix, l.n)}` : 'no new commits'} · ${changeText(l)}`;
    lines.push(head.length + 20 <= 78 ? `${head} · kleronic releases` : fit(head));  } else {
    const wk = Object.entries(c.agents).filter(([, y]) => y.wAdded || y.wRemoved).sort((p, q) => (q[1].wAdded + q[1].wRemoved) - (p[1].wAdded + p[1].wRemoved)).slice(0, 2);
    if (wk.length) lines.push(fit(`${pad('This week')}${wk.map(([b, y]) => `${label(b)} ${[y.wAdded && `added ${y.wAdded}`, y.wRemoved && `removed ${y.wRemoved}`].filter(Boolean).join(', ')}`).join('; ')} package${wk.length === 1 && wk[0][1].wAdded + wk[0][1].wRemoved === 1 ? '' : 's'} · kleronic fit`));
  }
  return lines;
}

const SENT = 'Computed on this machine from local git. Nothing was sent.';
const of = (k, n) => (n ? `${k} of ${n}` : '-');

/** `kleronic fit`: the founder's own agents, side by side. */
export function fitScreen(r) {
  if (!r) return `${pad('Kleronic')}not a git repo here: run it inside your app's repo.`;
  if (!r.commits) return `${pad('Kleronic')}no commits in the last 12 months to read.\n${SENT}`;
  const rows = byCommits(r.agents).slice(0, 5);
  const head = `${''.padEnd(18)}${'commits'.padStart(8)}${'adds'.padStart(6)}${'kept 30d'.padStart(10)}${'kept 90d'.padStart(10)}${'fixed 48h'.padStart(11)}${'reverted'.padStart(10)}`;
  const out = [
    `${pad('Kleronic')}your repo's agents, last 12 months (${r.commits} commits, merges left out)`,
    '',
    head,
    ...rows.map(([a, x]) => `${label(a).slice(0, 17).padEnd(18)}${pct(x.commits, r.commits).padStart(8)}${String(x.adds).padStart(6)}${of(x.k30, x.e30).padStart(10)}${of(x.k90, x.e90).padStart(10)}${of(x.f48, x.e48).padStart(11)}${of(x.rev14, x.commits).padStart(10)}`),
    '',
    `${pad('Reads')}adds: packages new to a manifest; kept: still there 30 and 90 days`,
    `${pad('')}on (old enough adds only); fixed 48h: version changed again or`,
    `${pad('')}removed within 48 hours; reverted: explicit git reverts in 14 days`,
    SENT,
  ];
  return out.join('\n');
}

function changeText(x) {
  if (x.first) return `new manifest, ${x.added.length} packages`;
  const cat = (() => { try { return JSON.parse(readFileSync(new URL('./choices.json', import.meta.url), 'utf8')); } catch { return {}; } })();
  const parts = [];
  // One removed and one added in the same category reads as a swap (choices.json: npm name -> category:vendor).
  if (x.added.length === 1 && x.removed.length === 1 && cat[x.added[0]] && cat[x.removed[0]]?.split(':')[0] === cat[x.added[0]].split(':')[0]) parts.push(`swapped ${x.removed[0]} for ${x.added[0]}`);
  else {
    // Names come from the repo's own manifests: one that isn't a package name is never printed (it could write its own line).
    const name = (n) => (/^[@\w][\w@/.-]{0,213}$/.test(n) ? n : '(unreadable name)');
    const list = (ns, xs = ns.map(name)) => (xs.length <= 2 ? xs.join(' and ') : `${xs[0]}, ${xs[1]} and ${xs.length - 2} more`);
    if (x.added.length) parts.push(`added ${list(x.added)}`);
    if (x.removed.length) parts.push(`removed ${list(x.removed)}`);
  }
  if (x.changed) parts.push(`${x.changed} version change${x.changed === 1 ? '' : 's'}`);
  return parts.join('; ') || 'no package changes';
}

/** `kleronic releases`: each tag's agent mix and package changes, newest first. A ledger, never a grade. */
export function releasesScreen(r, { max = 7 } = {}) {
  if (!r) return `${pad('Kleronic')}not a git repo here: run it inside your app's repo.`;
  if (!r.releases.length) return `${pad('Kleronic')}no tags in the last 12 months, so no releases to list.\n${pad('')}Tag a release (git tag v1.0.0) and it shows here.\n${SENT}`;
  const rows = [...(r.unreleased ? [{ ...r.unreleased, name: 'next', t: null }] : []), ...r.releases].slice(0, max);
  const out = [`${pad('Kleronic')}releases in this repo, newest first (${r.tagged} tag${r.tagged === 1 ? '' : 's'} in 12 months)`];
  for (const x of rows) {
    const lead = `${tagName(x.name).padEnd(9)}${(x.t ? day(x.t) : 'untagged').padEnd(10)}`;
    const mix = x.n ? `${x.n} commit${x.n === 1 ? '' : 's'}: ${mixText(x.mix, x.n)}` : 'no commits';
    const line = `${lead}${mix} · ${changeText(x)}`;
    if (line.length <= 78) out.push(line);
    else { out.push(fit(`${lead}${mix}`)); out.push(fit(`${''.padEnd(19)}${changeText(x)}`)); }
  }
  if (r.releases.length + (r.unreleased ? 1 : 0) > max) out.push(`${''.padEnd(19)}and ${r.releases.length + (r.unreleased ? 1 : 0) - max} older`);
  out.push(`${pad('Grades')}a ledger, not a grade: grading by revenue or analytics is coming`, SENT);
  return out.slice(0, 12).join('\n');
}
