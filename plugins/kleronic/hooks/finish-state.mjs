// What the check of the finished app (finish.mjs) remembers, and whether there is anything to check. This is all that runs at the end of
// a turn that changed no package list, so it loads next to nothing. One small file a session in ~/.kleronic: hashes and times only,
// never a name or a path, and it never leaves the machine.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { readPlain, real } from './safe.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const HASH = /^[0-9a-f]{16}$/;
const TOLD_MAX = 500, HAD_MAX = 4000, DAYS_MS = 3 * 86400e3, DIRS_MAX = 400, DEPTH = 3;
/** No real project keeps more lists than this, or more in them: a repo with thousands would be read at the end of every turn. */
const LISTS_MAX = 200, BYTES_MAX = 16 << 20;
/** One thing said, or one the person already decided about, for the rest of the session. `kind`: 'flaw', 'lesser', 'import' and so on. */
export const toldKey = (kind, name) => hash(`kleronic-told:${kind}:${name}`);
export const nameKey = (name) => hash(`kleronic-had:${name}`);

/** Folders that hold no source of the project's own: what was installed, built or copied in. */
export const NOT_OURS = new Set(`node_modules bower_components venv env virtualenv site-packages __pycache__ dist build out target coverage vendor vendors third_party
  htmlcov eggs wheels tmp temp logs`.split(/\s+/));
/** Folders whose package lists are there to be tried or copied, broken ones included (25 Dec: Poetry's own tests list versions that don't exist). */
const TRIALS = /^(?:(?:__)?(?:tests?|fixtures?)(?:__)?|testdata|examples?|samples?|templates?)$/i;
/** A file that lists packages, by its name. The same names as python.mjs's isPyFile, plus package.json. */
export const LIST = /^(?:package\.json|pyproject\.toml|[\w.-]*requirements[\w.-]*\.(?:txt|in)|(?:[\w.-]*[._-])?reqs?(?:[._-][\w.-]*)?\.(?:txt|in))$/i;

/** Every package list in the project, down to three folders: paths in a fixed order. */
export const lists = (top) => around(top).lists;
/** The same walk, with what else it passed: { lists, setups (setup.py and setup.cfg), names (its folders') }. */
export function around(top) {
  const at = real(top), found = [], setups = [], names = new Set();
  // Home, or the top of a disk, isn't a project.
  if (at === real(homedir()) || dirname(at) === at) return { lists: found, setups, names };
  const todo = [[at, 0]];
  for (let n = 0; n < todo.length && n < DIRS_MAX && found.length < LISTS_MAX; n++) {
    const [d, depth] = todo[n];
    let kids = [];
    try { kids = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    const pip = /[\\/]requirements$/.test(d);
    for (const k of kids) {
      if (k.isDirectory()) { names.add(k.name); if (depth < DEPTH && !k.name.startsWith('.') && !NOT_OURS.has(k.name) && !TRIALS.test(k.name)) todo.push([join(d, k.name), depth + 1]); }
      else if (LIST.test(k.name) || (pip && /\.(?:txt|in)$/i.test(k.name))) found.push(join(d, k.name));
      else if (/^setup\.(?:py|cfg)$/.test(k.name) && setups.length < LISTS_MAX) setups.push(join(d, k.name));
    }
  }
  return { lists: found.slice(0, LISTS_MAX).sort(), setups, names };
}
/** Where tools keep what they built or fetched, beside NOT_OURS. */
export const KEPT = /^\.(?:git|hg|svn|venv|tox|nox|next|nuxt|output|svelte-kit|turbo|yarn|pnpm-store|cache|vercel|netlify|expo|angular|parcel-cache|pytest_cache|mypy_cache|ruff_cache|eggs)$/;
/** What was installed, as against built or copied in: a list there is somebody else's. */
const INSTALLED = /^(?:node_modules|bower_components|site-packages|__pycache__|eggs|wheels|htmlcov)$/, isVenv = (kids) => kids.some((k) => k.name === 'pyvenv.cfg');
/** Lists of packages of a kind that isn't read here. A setup.cfg is one only where it says what to install. */
const OTHER = /^(?:Pipfile|setup\.py|environment\.ya?ml|conda\.ya?ml|pixi\.toml|deno\.jsonc?|jsr\.json|bower\.json|Cargo\.toml|go\.mod|Gemfile|composer\.json|pubspec\.yaml|pom\.xml|build\.gradle(?:\.kts)?|Package\.swift|mix\.exs)$/;
/** Package lists in the project that aren't among `read` (real paths): deeper than `around` goes, past its limits, or in a folder of
 *  examples or tests, or in build/ or vendor/. { at: some of them, n, more: there may be others, other: lists of a kind it doesn't read }. Counted by name, never opened, and only for a while. */
export function unopened(top, read, { max = 200, folders = 20_000, ms = 1500 } = {}) {
  const at = real(top), todo = [at], until = Date.now() + ms, out = { at: [], n: 0, more: false, other: [] };
  for (let i = 0; i < todo.length; i++) {
    if (i >= folders || Date.now() > until) { out.more = true; break; }
    const d = todo[i], pip = /[\\/]requirements$/.test(d);
    let kids = [];
    try { kids = readdirSync(d, { withFileTypes: true }); } catch { out.more = true; continue; }
    if (i && isVenv(kids)) continue;
    for (const k of kids) {
      const p = join(d, k.name);
      if (k.isDirectory()) { if (!INSTALLED.test(k.name) && !KEPT.test(k.name)) todo.push(p); } else if (OTHER.test(k.name) || (k.name === 'setup.cfg' && /^[ \t]*install_requires[ \t]*=/m.test(readPlain(p) ?? 'install_requires='))) out.other.push(p); else if ((LIST.test(k.name) || (pip && /\.(?:txt|in)$/i.test(k.name))) && !read.has(p)) {
        if (out.n >= max) { out.more = true; return out; }
        if (out.n++ < 3) out.at.push(p);
      }
    }
  }
  return out;
}
/** One hash of what every package list says: a file only touched, or written again with the same text, changes nothing. */
export function print(top) {
  const at = real(top);
  let read = 0;
  // A version kept in a catalog changes there, and no list changes with it.
  const catalogs = ['pnpm-workspace.yaml', '.yarnrc.yml'].map((f) => join(at, f)).filter((f) => existsSync(f) && (readPlain(f) ?? '').includes('catalog'));
  return hash(JSON.stringify([...lists(top), ...catalogs].map((f) => { const t = read < BYTES_MAX ? readPlain(f) ?? '' : ''; read += t.length; return [relative(at, f), hash(t)]; })));
}

const homeOf = (stateDir) => stateDir || process.env.KLERONIC_HOME || join(homedir(), '.kleronic');
const FILE = /^finish-[0-9a-f]{16}\.json(?:\.\d+)?$/;
const fileOf = (session, stateDir) => join(homeOf(stateDir), `finish-${hash(`kleronic-session:${session}`)}.json`);
/** { dirs: { <folder>: { print, tries, had, at, end } }, told }: only the fixed shape is read back, whatever the file holds. `print`: the
 *  lists as they were at the last look. `had`: hashes of what they held that isn't this session's doing (each name, and each name with
 *  the version asked for). `at`: since when. `end`: the lists as the last turn left them. */
export function readFinish(session, stateDir) {
  const out = { dirs: {}, told: [] };
  if (!session) return out;
  try {
    const stateDirFile = fileOf(session, stateDir), j = JSON.parse(readFileSync(stateDirFile, 'utf8'));
    for (const [k, v] of Object.entries(j.dirs ?? {}).slice(-20)) if (HASH.test(k) && HASH.test(String(v?.print))) out.dirs[k] = { print: v.print, tries: Number.isInteger(v.tries) ? v.tries : 0, had: Array.isArray(v.had) ? v.had.filter((x) => HASH.test(String(x))).slice(0, HAD_MAX) : [], at: Number.isFinite(v.at) ? v.at : 0, end: HASH.test(String(v.end)) ? v.end : v.print };
    if (Array.isArray(j.told)) out.told = j.told.filter((x) => HASH.test(String(x))).slice(-TOLD_MAX);
  } catch { /* nothing yet */ }
  return out;
}
export function writeFinish(session, st, stateDir) {
  if (!session) return false;
  const file = fileOf(session, stateDir), part = `${file}.${process.pid}`;
  // Written beside and moved over: a full disk must not empty the memory of what was said.
  try { mkdirSync(homeOf(stateDir), { recursive: true }); writeFileSync(part, JSON.stringify(st), { mode: 0o600 }); renameSync(part, file); return true; } catch { try { rmSync(part, { force: true }); } catch { /* not there */ } return false; }
}
export const dirKey = (top) => hash(`kleronic-dir:${real(top)}`);
/** Adds to what isn't said again this session. */
export function noteTold(session, keys, stateDir) {
  if (!session || !keys.length) return;
  const st = readFinish(session, stateDir);
  st.told = [...new Set([...st.told, ...keys])].slice(-TOLD_MAX);
  writeFinish(session, st, stateDir);
}
/** Sessions that ended days ago. */
export function clearOld(stateDir, now = Date.now(), all = false) {
  try { for (const f of readdirSync(homeOf(stateDir))) if (FILE.test(f)) { const p = join(homeOf(stateDir), f); if (all || now - statSync(p).mtimeMs > DAYS_MS) rmSync(p, { force: true }); } } catch { /* none */ }
}

/** The project a hook runs for: where the session began, which stays put when the agent moves about. */
export const topOf = (input, env = process.env) => env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd();
/** Whether this is the end of a turn in Claude Code, with a package list changed since the last look. Any other client sends something
 *  else (Codex names its turn, Cursor its version), and is left alone: what it does with the answer hasn't been confirmed. A turn that
 *  is itself the answer to a stop hook is let end, so no two in a row are held. `first`: nothing is known of this session yet (the
 *  plugin came in halfway), so there is no telling what it changed: that is written down, and nothing is said. */
export function due(input, { stateDir, env } = {}) {
  if (input?.hook_event_name !== 'Stop' || typeof input.stop_hook_active !== 'boolean' || typeof input.session_id !== 'string' || !input.session_id || input.turn_id !== undefined || input.cursor_version !== undefined) return null;
  const top = topOf(input, env), now = print(top), st = readFinish(input.session_id, stateDir), was = st.dirs[dirKey(top)];
  if (!was) return input.stop_hook_active ? null : { top, print: now, first: true };
  if (!input.stop_hook_active && was.print !== now) return { top, print: now };
  if (was.end !== now) { was.end = now; writeFinish(input.session_id, st, stateDir); }
  return null;
}
