// The `kleronic` command (apps/plugin/bin/kleronic; Claude Code puts a plugin's bin/ on the Bash tool's PATH). Node, no
// dependencies, shared state with the hooks (lib.mjs). Sign-in and customisation.
//
// What it sends: `login` sends nothing of the machine's to Kleronic; GitHub's device flow runs through kleronic-mcp, which
// keys the numeric IDs of the founder's public repos and drops the GitHub token. The first-minutes card and `sources`
// send the stack as category:vendor pairs, as every consult does. `check` asks npm, PyPI and OSV, and sends Kleronic
// nothing (check.mjs). Everything else is local, or the session alone.
import { readJson } from './safe.mjs';
import { sendsMarkdown } from './sends.mjs';
import { spawn } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { clearOld } from './finish-state.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fitScreen, readRecord, releasesScreen } from './history.mjs';
import { ageNow, APP_LABEL, authHeader, COUNTED_DAY, FIRST_DAY, bumpState, readAppLabels, withAppLabels, writeAppLabel, sessionAllowed, stackPairs, clearSession, creditPrograms, endpointUrl, MOMENT_WHAT, MOMENTS, PLUGIN_EVENTS, readSession, readState, setCreditAnswers, stateDirOf, writeSession } from './lib.mjs';
import { AGE_LABEL, AGES, EARNS_NOTHING, matchPrograms, savingsNote, STAGE_LABEL, STAGES } from './credits.mjs';

const pad = (l) => l.padEnd(11);
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
/** Claude Code's own in-app command: works in the desktop app, where a shell `claude` may not be on PATH (dogfood item 6). */
export const UNINSTALL = '/plugin uninstall kleronic@kleronic';

/** Where the Worker lives: the MCP endpoint's origin. */
export const originOf = (mcpUrl) => new URL(mcpUrl).origin;

/** The CLI names itself so its calls count as `cli` (kleronic-mcp's ops.service_daily, migration 0028); Kleronic's own
 *  checks set KLERONIC_INTERNAL=1 so theirs count apart as internal and stay out of every usage figure. Nothing else. */
export const CLIENT_HEADERS = { 'user-agent': 'kleronic-cli', ...(globalThis.process?.env?.KLERONIC_INTERNAL === '1' ? { 'x-kleronic-internal': '1' } : {}) };

async function req(io, path, init = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), io.ms ?? 15000);
  try {
    const r = await io.fetch(`${originOf(io.url)}${path}`, { ...init, signal: ctl.signal, headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...CLIENT_HEADERS, ...(init.headers || {}) } });
    let body = {};
    try { body = await r.json(); } catch { body = {}; }
    return { status: r.status, body };
  } finally { clearTimeout(t); }
}

/** One MCP tool call; the text answer, or null. */
async function tool(io, name, args, headers = {}) {
  const r = await req(io, new URL(io.url).pathname, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).catch(() => null);
  return r?.body?.result?.content?.[0]?.text ?? null;
}

/** The stack pairs of the app in cwd, as the session card's context line has them (taxonomy pairs only, hosting from config files). */
export function stackOf(cwd) {
  const pj = readJson(join(cwd, 'package.json'));
  if (!pj) return [];
  const deps = { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) };
  return stackPairs(Object.keys(deps), cwd).sort();
}

/** Kleronic's own confirm page, as kleronic_connect returns it for a connect or for pooling. */
export const CONFIRM_LINK = /^https:\/\/(kleronic-mcp\.kleronic\.workers\.dev|mcp\.kleronic\.com)\/confirm\?t=[A-Za-z0-9_-]{43}$/;

/** Opens GitHub's device page or Kleronic's confirm page in the browser where there is one; never a shell, only those URLs. */
export function openBrowser(url, env = process.env, platform = process.platform) {
  if (!(/^https:\/\/github\.com\/[A-Za-z0-9/_-]*$/.test(url) || CONFIRM_LINK.test(url)) || env.KLERONIC_NO_BROWSER || env.CI) return false;
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  const [cmd, args] = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  try { const p = spawn(cmd, args, { detached: true, stdio: 'ignore', cwd: homedir() }); p.on('error', () => {}); p.unref(); return true; } catch { return false; }
}

// ---------- commands ----------

async function login(io) {
  if (readSession(io.home)) { io.out(`${pad('Kleronic')}already signed in. \`kleronic status\` shows the session; \`kleronic logout\` ends it.`); return 0; }
  const s = await req(io, '/auth/github/start', { method: 'POST' }).catch(() => null);
  if (!s || s.body.status !== 'started') {
    io.out(s?.body?.status === 'not_ready' ? `${pad('Kleronic')}sign-in isn't switched on yet. Nothing was sent; try again later.`
      : `${pad('Kleronic')}couldn't reach Kleronic to start sign-in. Nothing was sent.`);
    return 1;
  }
  const { device_code, user_code, verification_uri } = s.body;
  let interval = Number(s.body.interval) || 5;
  const opened = io.open(verification_uri);
  io.out([
    `${pad('Kleronic')}sign in with GitHub (read-only)`,
    `${pad('Code')}${user_code}`,
    `${pad('Open')}${verification_uri}${opened ? '  (opened in your browser)' : ''}`,
    `${pad('Reads')}your GitHub ID and public repo IDs, once; kept only as keyed pseudonyms.`,
    `${pad('')}Then up to 5 of your public repos' dependency history and release tags, for your release ledger (only you see it).`,
    `${pad('')}The GitHub token is dropped after that read. Nothing is written to GitHub.`,
    `${pad('Waiting')}for you to approve on GitHub...`,
  ].join('\n'));
  const until = io.now() + Math.min(Number(s.body.expires_in) || 900, 900) * 1000;
  let misses = 0;
  while (io.now() < until) {
    await io.sleep(interval * 1000);
    const p = await req(io, '/auth/github/poll', { method: 'POST', body: JSON.stringify({ device_code }) }).catch(() => null);
    if (!p) { if (++misses >= 5) { io.out(`${pad('Kleronic')}lost touch with Kleronic; run \`kleronic login\` again.`); return 1; } continue; }
    misses = 0;
    const st = p.body.status;
    if (st === 'pending') { if (p.body.interval) interval = Number(p.body.interval); continue; }
    if (st === 'denied') { io.out(`${pad('Kleronic')}sign-in cancelled on GitHub. Nothing was kept.`); return 1; }
    if (st === 'expired') { io.out(`${pad('Kleronic')}the code expired. Run \`kleronic login\` for a new one.`); return 1; }
    if (st !== 'signed_in') { io.out(`${pad('Kleronic')}sign-in didn't finish (${String(st || p.status).replace(/[^a-z_0-9]/g, '')}). Nothing was kept; try again.`); return 1; }
    writeSession(io.home, p.body.session, Number(p.body.expires_in_days) || 30, io.now());
    const n = Number(p.body.matched) || 0, apps = Number(p.body.apps) || 0;
    io.out(`${pad('Signed in')}${apps ? `${apps} of your public repos ${apps === 1 ? 'is an app' : 'are apps'} Kleronic measures${n && n !== apps ? ` (${n} new)` : ''}` : 'none of your public repos is in the record yet; your stack still is'}`);
    // The first-minutes card (founder-plugin.md section 1), from the record, for the app in this folder.
    const card = await tool(io, 'kleronic_brief', { first: true, stack: stackOf(io.cwd), connected: ['github'] }, authHeader(io.home, io.url));
    if (card) io.out('\n' + card);
    io.out(`\n${pad('Next')}your agent uses the sign-in from its next session (or /mcp, then reconnect kleronic).`);
    return 0;
  }
  io.out(`${pad('Kleronic')}the code expired. Run \`kleronic login\` for a new one.`);
  return 1;
}

async function logout(io) {
  const h = authHeader(io.home, io.url);
  if (h.authorization) await req(io, '/auth/session', { method: 'DELETE', headers: h }).catch(() => null);
  clearSession(io.home);
  io.out(`${pad('Kleronic')}signed out on this machine${h.authorization ? ' and on Kleronic\'s side' : ''}. The plugin keeps working signed out.`);
  return 0;
}

async function status(io) {
  const s = readSession(io.home);
  const st = readState(io.home);
  let who = 'signed out · `kleronic login` connects GitHub (read-only)';
  if (s) {
    const r = await req(io, '/auth/session', { headers: authHeader(io.home, io.url) }).catch(() => null);
    if (r?.status === 200) who = `signed in · ${Number(r.body.apps) || 0} app${Number(r.body.apps) === 1 ? '' : 's'} matched · session until ${s.expires}`;
    else if (r?.status === 401) { clearSession(io.home); who = 'signed out (the session ended on Kleronic\'s side) · `kleronic login` to sign in again'; }
    else who = `signed in on this machine until ${s.expires} (Kleronic didn't answer just now)`;
  }
  io.out([
    `${pad('Kleronic')}${who}`,
    `${pad('Quiet')}${st.quiet ? 'on: only the guard speaks' : 'off'}`,
    `${pad('Moments')}${MOMENTS.map((m) => `${m} ${st.muted.includes(m) ? 'muted' : 'on'}`).join(' · ')}`,
    `${pad('Guard')}on · blocks fakes, malware, fixable High CVEs (never muted)`,
    `${pad('Counts')}${st.countsOff ? 'off' : 'on'} · \`kleronic counts\` shows exactly what's sent`,
    `${pad('Sent')}package names and versions, usage counts. No code, no chats. Full list: kleronic sends`,
  ].join('\n'));
  return 0;
}

/** The files named for a day the age band was counted (lib.mjs takeAge). */
const countedIn = (dir) => { try { return readdirSync(dir).filter((f) => COUNTED_DAY.test(f)); } catch { return []; } };

/** `kleronic counts [on|off]`: the usage counts waiting to be sent, exactly as they'll be sent (fixed event names and
 *  totals, nothing else), and the switch. Off stops counting and sending; DO_NOT_TRACK=1 does the same. */
function countsCmd(io, [arg]) {
  if (arg !== undefined && arg !== 'on' && arg !== 'off') { io.out('usage: kleronic counts [on|off]'); return 1; }
  if (arg) bumpState(io.home, (st) => { if (arg === 'off') { st.countsOff = true; st.counts = {}; } else delete st.countsOff; });
  const st = readState(io.home);
  const pending = PLUGIN_EVENTS.filter((e) => st.counts[e]).map((e) => `${e} ${st.counts[e]}`).join(', ') || 'none', age = ageNow(io.home);
  io.out([
    `${pad('Counts')}${st.countsOff ? 'off: nothing is counted or sent' : 'on'}`,
    `${pad('Waiting')}${st.countsOff ? 'none' : pending}`,
    ...(st.countsOff ? [] : [`${pad('Age')}${age.band ? `${age.band} 1` : age.none} (one band a day, never the date)`]),
    `${pad('Sent as')}{"counts":{"<event>":<total>}} at the next session start`,
    `${pad('')}nothing else: no package, repo, path, version or ID`,
    `${pad('')}kleronic counts off · kleronic counts on`,
  ].join('\n'));
  return 0;
}

/** For the MCP config's headersHelper: the bearer when signed in, `{}` otherwise. Local only, never fails. */
/** Claude Code sends these to the plugin's own .mcp.json endpoint, never to KLERONIC_MCP, so the session is read as is. */
function headers(io) { const s = readSession(io.home); io.out(JSON.stringify(s ? { Authorization: `Bearer ${s.token}` } : {})); return 0; }

function quiet(io, [arg]) {
  if (arg !== 'on' && arg !== 'off') { io.out('usage: kleronic quiet on|off'); return 1; }
  bumpState(io.home, (st) => { st.quiet = arg === 'on'; });
  io.out(arg === 'on' ? `${pad('Quiet')}on. Field lines and hints are off; the guard still blocks risky installs.` : `${pad('Quiet')}off.`);
  return 0;
}

function moments(io, [verb, type]) {
  if (verb === 'mute' || verb === 'restore') {
    if (!MOMENTS.includes(type)) { io.out(`usage: kleronic moments ${verb} <${MOMENTS.join('|')}>`); return 1; }
    bumpState(io.home, (st) => { st.muted = verb === 'mute' ? [...new Set([...st.muted, type])] : st.muted.filter((m) => m !== type); });
  } else if (verb) { io.out('usage: kleronic moments [mute|restore <type>]'); return 1; }
  const st = readState(io.home);
  io.out(MOMENTS.map((m, i) => `${pad(i ? '' : 'Moments')}${(st.muted.includes(m) ? 'muted' : 'on').padEnd(6)} ${m.padEnd(11)} ${MOMENT_WHAT[m]}`).concat(`${pad('')}kleronic moments mute <type> · kleronic moments restore <type>`).join('\n'));
  return 0;
}

async function sources(io) {
  const connected = readSession(io.home) ? ['github'] : [];
  const t = await tool(io, 'kleronic_connect', { action: 'status', stack: stackOf(io.cwd), connected }, authHeader(io.home, io.url));
  io.out(t ? withAppLabels(t, readAppLabels(io.home)) : `${pad('Sources')}github: ${connected.length ? 'connected' : 'kleronic login'} (Kleronic didn't answer for the rest just now)`);
  return 0;
}

/** Connected sources (signed in): `connect <source>` opens Kleronic's confirm page, then the source's own read-only consent;
 *  `disconnect <source>` revokes Kleronic's access and deletes everything read from it; `pool <source> off` stops pooling at
 *  once, and `on` opens the page where the person decides (an agent can run this command, so it can't be the yes). */
async function sourceCmd(io, verb, args) {
  const [source, choice] = args;
  if (!/^[a-z]{3,16}$/.test(source ?? '') || source === 'github' || (verb === 'pool' && !['on', 'off'].includes(choice))) {
    io.out(verb === 'pool' ? 'usage: kleronic pool <source> on|off' : `usage: kleronic ${verb} <source>   (GitHub: kleronic login and kleronic logout)`); return 1;
  }
  const h = authHeader(io.home, io.url);
  if (!h.authorization) { io.out(`${pad('Kleronic')}sign in first: \`kleronic login\` (GitHub, read-only). Sources belong to your sign-in.`); return 1; }
  const action = verb === 'connect' ? 'start' : verb;
  const t = await tool(io, 'kleronic_connect', { action, source, ...(verb === 'pool' ? { pool: choice === 'on' } : {}) }, h);
  if (!t) { io.out(`${pad('Kleronic')}couldn't reach Kleronic just now. Nothing changed; try again in a minute.`); return 1; }
  const link = t.split('\n').find((l) => CONFIRM_LINK.test(l.trim()))?.trim();
  io.out(link && io.open(link) ? `${t}\n${pad('')}(opened in your browser)` : t);
  return 0;
}

/** `kleronic app <source> [--project <n>] [--new <name> | --use <name or app id>]`: list a connected source's projects and
 *  your apps, or choose the app a project feeds. A new app's name is kept only on this machine (apps.json); Kleronic
 *  stores the app's id alone, so this works for private repos. */
async function appCmd(io, args) {
  const [source] = args;
  const flag = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const name = flag('new'), use = flag('use'), project = flag('project');
  const usage = 'usage: kleronic app <source> [--project <n>] [--new <name> | --use <name or app id>]';
  if (!/^[a-z]{3,16}$/.test(source ?? '') || source === 'github' || (name !== undefined && use !== undefined) || (project !== undefined && !/^[1-9][0-9]?$/.test(project))) { io.out(usage); return 1; }
  if (name !== undefined && !APP_LABEL.test(name)) { io.out(`${pad('Kleronic')}a name is 1 to 40 letters, numbers, spaces, dots, dashes or underscores.`); return 1; }
  const h = authHeader(io.home, io.url);
  if (!h.authorization) { io.out(`${pad('Kleronic')}sign in first: \`kleronic login\` (GitHub, read-only). Sources belong to your sign-in.`); return 1; }
  const labels = readAppLabels(io.home);
  let app;
  if (name !== undefined) app = 'new';
  else if (use !== undefined) {
    app = Object.entries(labels).find(([, l]) => l.toLowerCase() === use.toLowerCase())?.[0] ?? (/^[0-9a-f-]{36}$/.test(use) ? use : undefined);
    if (!app) { io.out(`${pad('Kleronic')}no app named "${use.replace(/[^\w .-]/g, '').slice(0, 40)}" on this machine. \`kleronic app ${source}\` lists your apps by id.`); return 1; }
  }
  const t = await tool(io, 'kleronic_connect', { action: 'app', source, ...(app ? { app } : {}), ...(project ? { project: Number(project) } : {}) }, h);
  if (!t) { io.out(`${pad('Kleronic')}couldn't reach Kleronic just now. Nothing changed; try again in a minute.`); return 1; }
  // A new app's id comes back once, in the answer; its name is stored here, beside it, and never sent.
  const id = name !== undefined ? /App id ([0-9a-f-]{36})\./.exec(t)?.[1] : undefined;
  if (id) writeAppLabel(io.home, id, name);
  io.out(withAppLabels(t, readAppLabels(io.home)));
  return 0;
}

/** Removes everything Kleronic holds for the founder (server first, then this machine). Asks first unless --yes. */
async function del(io, args) {
  if (!args.includes('--yes') && !(await io.confirm('Delete everything Kleronic holds for you, and its files on this machine? [y/N] '))) {
    // Never names --yes: an agent reading this must hand the choice back to the builder, not skip it.
    io.out(`${pad('Kleronic')}nothing deleted. Deleting can't be undone, so the builder confirms it: run \`kleronic delete\` in your own terminal.`);
    return 1;
  }
  const h = authHeader(io.home, io.url);
  let server = 'you weren\'t signed in, so Kleronic held nothing of yours';
  if (h.authorization) {
    const r = await req(io, '/auth/delete', { method: 'POST', headers: h }).catch(() => null);
    if (r?.status === 200) server = `deleted on Kleronic's side: your sign-in, every session, and ${Number(r.body.apps) || 0} app${Number(r.body.apps) === 1 ? '' : 's'} with everything linked to them`;
    else if (r?.status === 401) server = 'the session had already ended on Kleronic\'s side; sign in and run this again to delete server-side data';
    else { io.out(`${pad('Kleronic')}couldn't reach Kleronic, so nothing was deleted. Run it again in a minute.`); return 1; }
  }
  const dir = stateDirOf(io.home);
  // Turning counts off is a choice, not data: deleting everything must not turn them back on.
  const keepOff = readState(io.home).countsOff === true;
  for (const f of ['session.json', 'state.json', 'pending.json', 'record.json', 'verdicts.json', 'npm-visibility.json', 'osv-down.json', 'apps.json', FIRST_DAY, ...countedIn(dir)]) { try { rmSync(join(dir, f), { force: true }); } catch { /* gone */ } }
  clearOld(dir, Date.now(), true);
  try { if (!readdirSync(dir).length) rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
  if (keepOff) bumpState(io.home, (st) => { st.countsOff = true; });
  io.out([`${pad('Deleted')}${server}.`, `${pad('')}This machine's Kleronic files are gone${keepOff ? ' (counts stay off)' : ''}. Public repos stay measured as public software, keyed, like any other.`,
    `${pad('Plugin')}still installed; \`kleronic uninstall\` shows how to remove it.`].join('\n'));
  return 0;
}

/** Startup credits for the app in cwd, from the bundled list on this machine (nothing is sent). `--stage` and `--age`
 *  store the founder's two answers as enums; `applied <id>` and `received <id>` record the outcome on the founder's
 *  timeline when signed in (kleronic_rate), the only part that leaves the machine. */
async function credits(io, args) {
  const flag = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const stage = flag('stage'), age = flag('age');
  if (stage !== undefined || age !== undefined) {
    if ((stage !== undefined && !STAGES.includes(stage)) || (age !== undefined && !AGES.includes(age))) {
      io.out(`usage: kleronic credits --stage <${STAGES.join('|')}> --age <${AGES.join('|')}>`); return 1;
    }
    setCreditAnswers(io.home, { stage, age });
  }
  const [verb, id] = args;
  if (verb === 'applied' || verb === 'received') {
    if (!creditPrograms().some((p) => p.id === id)) { io.out(`usage: kleronic credits ${verb} <program id from \`kleronic credits\`>`); return 1; }
    const h = authHeader(io.home, io.url);
    if (!h.authorization) { io.out(`${pad('Credits')}noted. Sign in (\`kleronic login\`) to have it counted for your account.`); return 0; }
    const t = await tool(io, 'kleronic_rate', { moment: verb === 'applied' ? 'credit_applied' : 'credit_received' }, h);
    io.out(t ? `${pad('Credits')}recorded: ${verb} for ${id}.` : `${pad('Credits')}couldn't reach Kleronic; run it again in a minute.`);
    return t ? 0 : 1;
  }
  const st = readState(io.home);
  const found = matchPrograms(creditPrograms(), stackOf(io.cwd), st.credits, io.now());
  const said = Boolean(st.credits.stage || st.credits.age);
  const mine = [STAGE_LABEL[st.credits.stage], AGE_LABEL[st.credits.age]].filter(Boolean).join(', ');
  const head = `${pad('Answers')}${mine || 'none stored: kleronic credits --stage <stage> --age <age>'}`;
  if (!found.length) { io.out([`${pad('Credits')}no official startup program on Kleronic's list matches this app's stack${said ? ' and your answers' : ''}.`, head].join('\n')); return 0; }
  io.out([...found.slice(0, 6).map((m, i) => `${pad(i ? '' : 'Credits')}${m.program.id}: ${savingsNote(m).replace(` ${EARNS_NOTHING}`, '')}`), head, EARNS_NOTHING].join('\n'));
  return 0;
}

/** `kleronic fit` and `kleronic releases`: the local record (history.mjs), read from git in this folder; nothing is sent. */
async function fitCmd(io) { io.out(fitScreen(await readRecord(io.cwd, { now: io.now() }))); return 0; }
async function releasesCmd(io) { io.out(releasesScreen(await readRecord(io.cwd, { now: io.now() }))); return 0; }

function uninstall(io) {
  io.out([`${pad('Remove')}${UNINSTALL}`, `${pad('First')}kleronic delete  (removes what Kleronic holds for you; uninstalling alone doesn't)`].join('\n'));
  return 0;
}

export const HELP = `kleronic: Kleronic in your coding agent
  check              what is wrong with this project's packages, now (--all, --json)
  login              sign in with GitHub (read-only): your stack in the record
  logout             sign out
  status             sign-in, quiet mode and moments
  quiet on|off       only the guard speaks
  moments            list moments; mute or restore one
  counts [on|off]    the usage counts sent (event totals only); turn them off
  sends              everything the plugin sends, to whom, and how to stop it
  sources            sources detected for this app and what each unlocks
  connect <source>   connect one: check the code on Kleronic's page, then its own consent
  app <source>       choose the app a connected source feeds (--new <name>, --use <name>)
  disconnect <source>  revoke Kleronic's access and delete what it read
  pool <source> on|off  pool a source's daily totals in aggregates: on opens a page you confirm
  credits            official startup credits for this app's stack
  fit                your repo's agents and how their changes held up (local git)
  releases           each tag's agents and package changes (local git)
  delete             delete everything Kleronic holds for you
  uninstall          how to remove the plugin`;

/** Runs one command; returns the exit code. io is injectable for tests. */
export async function main(argv, over = {}) {
  const io = {
    url: endpointUrl(), fetch: globalThis.fetch, home: undefined, cwd: process.cwd(), now: () => Date.now(), sleep: sleepMs,
    out: (s) => process.stdout.write(s + '\n'), tty: !!process.stdout.isTTY, wait: (s) => { if (process.stderr.isTTY) process.stderr.write(`\r\u001b[K${s}`); }, open: (u) => openBrowser(u),
    confirm: async (q) => {
      if (!process.stdin.isTTY) return false;
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return /^y(es)?$/i.test((await rl.question(q)).trim()); } finally { rl.close(); }
    },
    ...over,
  };
  const [cmd, ...rest] = argv;
  // Sign-in and the session talk only to Kleronic's own endpoint (lib.mjs sessionAllowed). A KLERONIC_MCP pointing elsewhere
  // (a cloned project's settings can set it) could relay GitHub's device code and keep the founder's session.
  if (['login', 'logout', 'sign-out', 'status', 'delete', 'connect', 'disconnect', 'pool', 'app'].includes(cmd) && !sessionAllowed(io.url)) {
    io.out(`${pad('Kleronic')}KLERONIC_MCP points at ${String(io.url).replace(/[^\w.:/-]/g, '').slice(0, 80)}, not Kleronic. Sign-in, status and delete run only against Kleronic's own endpoint: unset KLERONIC_MCP and run it again.`);
    return 1;
  }
  switch (cmd) {
    case 'login': return login(io);
    case 'logout': case 'sign-out': return logout(io);
    case 'status': return status(io);
    case 'headers': return headers(io);
    case 'quiet': return quiet(io, rest);
    case 'moments': return moments(io, rest);
    case 'counts': return countsCmd(io, rest);
    case 'sends': io.out(sendsMarkdown().replace(/\*\*/g, '')); return 0;
    case 'sources': return sources(io);
    case 'connect': case 'disconnect': case 'pool': return sourceCmd(io, cmd, rest);
    case 'app': return appCmd(io, rest);
    case 'credits': return credits(io, rest);
    case 'check': return import('./check.mjs').then((m) => (over.timed ? m.checkTimed(io, rest, { npx: over.npx }) : m.checkCmd({ ...io, fetch: over.fetch }, rest, { npx: over.npx })));
    case 'fit': return fitCmd(io);
    case 'releases': return releasesCmd(io);
    case 'delete': return del(io, rest);
    case 'uninstall': return uninstall(io);
    case undefined: case 'help': case '--help': case '-h': io.out(HELP); return 0;
    default: io.out(`kleronic: no command "${String(cmd).replace(/[^\w-]/g, '').slice(0, 20)}"\n${HELP}`); return 1;
  }
}
