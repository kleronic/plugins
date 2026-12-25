// `npx github:kleronic/plugins` and `kleronic check`: the check of the finished app (finish.mjs), run once by hand in any project, with
// any agent or none. There is no session, so everything in the project counts, old problems included. It changes no file, keeps nothing,
// asks for no sign-in, and sends nothing to Kleronic, not even a count: names and versions go to npm, PyPI and OSV by the guard's own
// rules on private names. An answer that didn't come is said out loud, never taken for a good one.
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isName, plainPath, plainRange, plainSource, plainVersion, sayId, sayName, sayText } from './advisories.mjs';
import { around, unopened } from './finish-state.mjs';
import { inWords, look, notWorth, worthSaying } from './finish.mjs';
import { PLAIN_PATH } from './lib.mjs';
import { inTime } from './in-time.mjs';
import { readPlain, real, refused, there } from './safe.mjs';
import { readToml } from './toml.mjs';

const RUN = 'npx -y github:kleronic/plugins', PAGE = 'https://github.com/kleronic/plugins';
/** Findings shown before "and N more": two lines each. */
const SHOWN = 4;
/** Where apps usually sit in a project with no package list of its own at the top. */
const PARTS = /^(?:apps|packages|services|frontend|backend|client|server|web|website|site|api|app|mobile|src|functions|worker|requirements)$/i;

export const CHECK_HELP = `kleronic check: reads the project you are in and says what is wrong with its packages

  ${RUN}          the check, with nothing installed
  ${RUN} --all    everything it found, not only the worst
  ${RUN} --json   the same for a program or an agent

Finds: names npm or PyPI doesn't have, malware, versions with a known advisory, packages the source
needs that no list has, npm packages your lists name that can't be installed together, a package-lock.json
that is behind package.json. It looks at the packages your lists name, not at the ones those bring in.
Reads: package.json, requirements files, pyproject.toml, their lockfiles, the source next to them, and
the small setup files beside them, to see which names may be private. All of it stays on this machine.
Sends: package names and versions, to npm, PyPI and OSV (Google's open list of security holes).
Nothing to Kleronic. Changes no file.
Exit code: 0 nothing to fix in the packages it checked, 1 something to fix, 2 it couldn't do its job
(no answer from npm, PyPI or OSV, a list it couldn't read, no list here, a wrong option, or not
finished in 45 seconds).
The first line says how many packages it checked and how many it left alone, such as names that may
be private to you. Those don't change the code. "complete" in --json is true only when nothing was
left alone, unread or unopened, a list of another kind (Pipfile, setup.py) included; "incompleteWhy" says what was.`;

/** Which folder to read: { top } or { stop: why }. Never the home folder, a folder above it, the top of a disk, or a folder of projects. */
export function projectAt(cwd, home = homedir()) {
  const at = real(cwd), me = real(home), holdsHome = (d) => me === d || me.startsWith(d.endsWith(sep) ? d : d + sep);
  if (holdsHome(at) || dirname(at) === at) return { stop: 'home' };
  for (let d = at; !holdsHome(d) && dirname(d) !== d; d = dirname(d)) {
    const lists = around(d).lists, repo = there(join(d, '.git'));
    if (lists.length) {
      if (!repo && !lists.some((f) => dirname(f) === d)) {
        const parts = [...new Set(lists.map((f) => relative(d, f).split(sep)[0]))];
        if (parts.some((p) => there(join(d, p, '.git'))) || (parts.length > 1 && !parts.every((p) => PARTS.test(p)))) return { stop: 'several', parts };
      }
      return { top: d, lists };
    }
    if (repo) return { stop: 'none', top: d };
  }
  return { stop: 'none', top: at };
}
/** A list that is there and can't be read as what it is: a pyproject.toml that isn't TOML, a package.json with blanks to be filled in. */
const unreadable = (file) => { const t = readPlain(file); return typeof t === 'string' && (basename(file) === 'pyproject.toml' ? !readToml(t) : basename(file) === 'package.json' && !!broken(file, true) && !broken(file)); };
/** A package.json that isn't JSON: nothing installs from it, and nothing in it could be checked. */
function broken(file, blanks = false) {
  const text = readPlain(file)?.replace(/^\uFEFF/, '');
  if (typeof text !== 'string') return null;
  try { JSON.parse(text); return null; } catch (e) {
    // One that is there to be filled in.
    if (!blanks && /\{\{|<%|\{%/.test(text)) return null;
    if (/^<{7} /m.test(text)) return 'still has merge conflict marks in it';
    const pos = /position (\d+)/.exec(e.message)?.[1], line = pos ? text.slice(0, Number(pos)).split('\n').length : null;
    return text.trim() ? `isn't valid JSON${line ? ` (near line ${line})` : ''}` : 'is empty';
  }
}
/** A name out of somebody's file, as it may be shown: a package's name or an address, never words. */
const plainName = (x) => (isName(x) ? sayText(x, 60) : plainSource(x) || 'one with a name it can\'t read');
const some = (names, n = 3) => { const all = [...new Set(names)].map(plainName); return `${all.slice(0, n).join(', ')}${all.length > n ? ` and ${all.length - n} more` : ''}`; };
/** Paths in brackets: the ones that may be shown, and how many can't be. '' when none can. */
const where = (paths, n = 3) => { const all = [...new Set(paths)], ok = all.map(plainPath).filter(Boolean), rest = all.length - Math.min(ok.length, n); return ok.length ? ` (${ok.slice(0, n).join(', ')}${rest ? ` and ${rest} more` : ''})` : ''; };
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What is true of the project in `cwd`: { verdict: 'clean' | 'found' | 'unchecked', found, checked, notChecked, asked, exit }. `late`: part
 *  of an answer is missing, so nothing wrong isn't the same as clean. */
export async function check(cwd, opts = {}) {
  const none = (say, why) => ({ verdict: 'unchecked', say, why, found: [], minor: [], packages: { listed: 0, checked: 0, own: 0, leftAlone: 0 }, aside: [], notes: [], open: [], complete: false, checked: { npm: 0, pypi: 0, lists: [] }, notChecked: [], notOpened: '', asked: [], exit: 2 });
  const p = projectAt(cwd, opts.home);
  if (p.stop === 'home') return none("This isn't a project folder, so nothing was read.", 'Go into a project first (cd my-app), then run it again.');
  if (p.stop === 'several') return none(`This folder holds several projects${where(p.parts)}, so nothing was read.`, 'Go into one of them first, then run it again.');
  if (p.stop === 'none') {
    let kids = []; try { kids = readdirSync(p.top); } catch { /* can't be listed */ }
    const other = [['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['Gemfile', 'Ruby'], ['composer.json', 'PHP'], ['pubspec.yaml', 'Dart'], ['pom.xml', 'Java'], ['build.gradle', 'Java'], ['Package.swift', 'Swift'], ['Pipfile', 'Pipfile'], ['environment.yml', 'Conda'], ['deno.json', 'Deno']].find(([f]) => kids.includes(f))?.[1];
    return none('No package.json, requirements file or pyproject.toml here, so there is nothing to check.', other ? `It reads npm and Python package lists, not ${other} ones.` : 'It reads npm and Python package lists. Run it in the folder that has one.');
  }
  const top = p.top, at = (f) => relative(top, f).split(sep).join('/'), hosts = new Set(), raw = opts.fetch ?? fetch;
  const net = (url, init) => { hosts.add(new URL(url).host); return raw(url, init); };
  // Without a workspace, every package.json there is, wherever it is: here nobody is kept waiting for a turn to end.
  const isJs = (f) => basename(f) === 'package.json', globs = p.lists.filter(isJs).map((f) => at(dirname(f))).filter((d) => d && PLAIN_PATH.test(d));
  const seen = await look(top, { opts: { ms: 6000, budgetMs: 15000, walkMs: 2000, askMs: 4000, exact: true, ...opts, fetch: net, folders: { globs, max: 2000, ms: 5000 } } });
  const { js, py, files, cache } = seen, garbled = files.filter(unreadable), unread = [...new Set([...refused, ...garbled])], lists = [...new Set([...seen.held.filter((f) => !/^readme/i.test(basename(f))), ...garbled])];
  const found = worthSaying(seen.found), words = inWords(found, seen, { person: true });
  const read = new Set([top, ...js.folders.map((x) => real(x.dir))]), jsFiles = files.filter(isJs), pyFiles = files.filter((f) => !isJs(f));
  const out = found.map(({ r, d }, i) => ({ kind: r.kind, serious: r.kind !== 'lesser' && !r.maybeOld, package: sayName(r.name), ...((r.kind === 'noversion' ? plainRange : plainVersion)(r.version) ? { version: (r.kind === 'noversion' ? plainRange : plainVersion)(r.version) } : {}), ...(r.id ? { advisory: r.id } : {}), ...(d?.at?.[0] ? { folder: plainPath(d.at[0]) || 'a folder inside' } : {}), what: words[i][0], fix: words[i][1] }));
  for (const f of jsFiles.filter((x) => read.has(dirname(x)))) { const bad = broken(f); if (bad) out.unshift({ kind: 'broken', serious: true, package: '', what: `${plainPath(at(f)) || 'a package.json'} ${bad}, so nothing installs`, fix: 'fix that first, then run this again: what it lists could not be read' }); }

  // Known, not serious, and no version plainly puts it right: not a thing to fix, and not nothing either.
  const few = (keep) => [...new Set(seen.found.filter((x) => notWorth(x.r) && keep(x.r)).map(({ r }) => `${`${sayName(r.name)} ${plainVersion(r.version)}`.trim()} (${sayId(r.id)})`))];
  // Looked at and there is none, or it takes more than one package; or it couldn't be told here, which is no word on whether there is one.
  const untold = (r) => r.fix?.kind === 'unknown' || (r.fix?.kind === 'fix' && r.unsure && !r.beside?.length), open = few(untold), minor = few((r) => !untold(r));
  const un = (side, ...why) => side.un.filter((x) => why.includes(x.why)).map((x) => x.name), notChecked = [];
  const npmDown = un(js, 'npm'), pyDown = un(py, 'npm'), osvDown = [...un(js, 'osv', 'unreadable', 'limit'), ...un(py, 'osv', 'unreadable', 'limit')], odd = [...un(js, 'version'), ...un(py, 'version')];
  if (npmDown.length) notChecked.push(`npm didn't answer for ${some(npmDown)}`);
  if (pyDown.length) notChecked.push(`PyPI didn't answer for ${some(pyDown)}`);
  const settled = new Set([...osvDown, ...npmDown, ...pyDown, ...odd, ...out.filter((x) => /^(?:missing|noversion)$/.test(x.kind)).map((x) => x.package)]);
  if (osvDown.length) notChecked.push(`malware and known security holes${[...js.asked, ...py.specs.map((s) => s.name)].every((n) => settled.has(n)) ? '' : ` in ${some(osvDown)}`} (OSV, the open list of them, didn't answer)`);
  if (unread.length) notChecked.push(`${count(unread.length, 'file')} that couldn't be read${where(unread.map(at))}`);
  const pyUnread = py.unread ?? [], aside = [], prose = [...(py.prose ?? [])];
  if (prose.length) notChecked.push(`${count(prose.length, 'file')} it can't read as a list${where(prose.map(at))}`);
  const kept = [...js.kept, ...py.kept], afar = [...js.afar, ...py.afar];
  // Which file made it think so: with it, a person can see at once whether that is right.
  const cause = (side, file) => { const rc = ['.npmrc', '.yarnrc.yml', '.yarnrc', 'bunfig.toml'].find((f) => there(join(top, f))), f = file ? plainPath(at(file)) : side === js && rc; return f && !f.startsWith('..') ? ` (because of ${f})` : ''; };
  if (kept.length && seen.big) notChecked.push(`${some(kept)}: not looked up, as this project is too big to tell which names are private`);
  else for (const [side, file] of [[js, seen.away?.atJs], [py, seen.away?.atPy]]) if (side.kept.length) notChecked.push(`${some(side.kept)}: not looked up, as ${side.kept.length > 1 ? 'they' : 'it'} may be private to you${cause(side, file)}`);
  if (afar.length) notChecked.push(`${some(afar)}: from git, a web address or a file, not from npm or PyPI`);
  if (js.noCatalog.length) notChecked.push(`${some(js.noCatalog)}: listed as "catalog:", and it found no version for ${js.noCatalog.length > 1 ? 'them' : 'it'} in a catalog here`);
  const unclear = [...js.odd, ...py.odd];
  if (unclear.length) notChecked.push(`${some(unclear)}: written in a way it can't read`);
  if (js.peers.length) notChecked.push(`${some(js.peers)}: only asked of whoever uses this package (peerDependencies)`);
  if (pyUnread.length) notChecked.push(`${pyUnread.slice(0, 3).map((x) => sayText(x, 90)).join(', ')}${pyUnread.length > 3 ? ` and ${pyUnread.length - 3} more` : ''}: in a Python list, and not read`);
  const guessed = js.guessed.filter((n) => js.asked.includes(n) && !out.some((x) => x.package === n));
  if (guessed.length) notChecked.push(`${some(guessed)}: the lockfile doesn't say which version in a way it can read, so the newest one package.json allows was checked`);
  const hidden = js.asked.filter((n) => cache.get(n) === 'private');
  if (hidden.length) notChecked.push(`${some(hidden)}: npm doesn't show ${hidden.length > 1 ? 'them' : 'it'} to strangers, so private or gone`);
  if (odd.length) notChecked.push(`${some(odd)}: no published version fits what is asked for`);
  const set = [...new Set([...un(js, 'set'), ...un(py, 'set')])].filter((n) => !out.some((x) => x.package === n));
  if (set.length) notChecked.push(`${some(set)}: an override sets ${set.length > 1 ? 'their versions' : 'its version'}, and no lockfile it can read says which one is installed`);
  const unrated = un(py, 'unrated');
  if (unrated.length) notChecked.push(`${some(unrated)}: an advisory nobody has rated`);
  // Lists that are there and weren't opened: deeper, past the limits, outside the workspace, or in a folder of examples or tests.
  const shut = unopened(top, new Set([...[...read].map((d) => join(d, 'package.json')), ...pyFiles, ...py.groups.flatMap((g) => (g.reqs ?? []).map((x) => x.from))].map((f) => real(f))), opts.unopened);
  const notOpened = shut.n || shut.more ? `${shut.more ? 'at least ' : ''}${shut.n} more package list${shut.n === 1 ? '' : 's'} in deeper folders${where(shut.at.map((f) => at(dirname(f))))}` : '';
  if (!seen.read || seen.held.length) notChecked.push(`whether the source needs a package no list has${seen.read ? '' : ' (too many files)'}`);
  else if (py.groups.length && !py.sure) notChecked.push('whether the source needs a Python package no list has (part of the list is kept in a way it can\'t read)');
  if (shut.other.length) notChecked.push(`${count(shut.other.length, 'list')} of a kind it doesn't read${where(shut.other.map(at))}`);
  if (seen.maybe.length) notChecked.push(`whether ${some(seen.maybe)}, which the source uses and no list has, ${seen.maybe.length > 1 ? 'come' : 'comes'} with another package`);

  // Each package there is, once: looked at, one of the project's own, or left alone. The three add up.
  const sides = [js, py].map((side) => { const quiet = new Set([...side.un.map((x) => x.name), ...(side === js ? hidden : [])]), all = side === js ? js.names : py.names, did = new Set((side === js ? js.asked : py.specs.map((s) => s.name)).filter((n) => !quiet.has(n))), own = [...side.mine].filter((n) => all.has(n) && !did.has(n)); return { all: all.size, did: did.size, own: own.length }; });
  const packages = { listed: sides[0].all + sides[1].all, checked: sides[0].did + sides[1].did, own: sides[0].own + sides[1].own }, alone = packages.listed - packages.checked - packages.own;
  packages.leftAlone = alone;
  if (packages.own) aside.push(`${count(packages.own, 'package')} from folders of your own`);
  const checked = { npm: sides[0].did, pypi: sides[1].did, lists: [...[top, ...js.folders.map((x) => x.dir)].map((d) => join(d, 'package.json')).filter(there), ...pyFiles.filter((f) => !prose.includes(f))].map((f) => plainPath(at(f)) || 'a package list') };
  // bun.lockb is binary: beside another lockfile, what it has installed isn't known, and that is said as left out.
  const both = ([d, a, b]) => `${a} and ${b} are both ${d ? `in ${plainPath(d) || 'a folder inside'}` : 'here'}, and nothing says which one counts`, blind = (x) => x.includes('bun.lockb'), two = js.two ?? [];
  const notes = [...new Set(two.filter((x) => !blind(x)).map((x) => `${both(x)}, so what each has installed was checked: delete the one you don't use`))];
  notChecked.push(...new Set(two.filter(blind).map((x) => `what bun.lockb has installed, as it can't be read (${both(x)}: delete the one you don't use)`)));
  const answered = packages.checked, down = npmDown.length + pyDown.length + osvDown.length > 0;
  const part = down || lists.length > 0 || py.lost?.size > 0 || out.some((x) => x.kind === 'broken'), complete = isComplete({ part, alone, notChecked, notOpened, broken: lists.length });
  const verdict = out.length ? 'found' : down && !answered ? 'unchecked' : 'clean';
  return { verdict, ...(verdict === 'unchecked' ? { say: `Kleronic couldn't check this project: ${[npmDown.length && 'npm', pyDown.length && 'PyPI', !npmDown.length && !pyDown.length && 'OSV, the open list of security holes,'].filter(Boolean).join(' and ')} didn't answer.`, why: 'Check that you are online, then run it again.' } : {}),
    part, complete, packages, aside, notes, found: out, minor, open, checked, notChecked, notOpened, asked: [['registry.npmjs.org', 'npm'], ['pypi.org', 'PyPI'], ['api.osv.dev', 'OSV']].filter(([h]) => hosts.has(h)).map(([, n]) => n), exit: out.length ? 1 : part ? 2 : 0 };
}

/** Whether everything was looked at. Decided from what the report itself says it left out, and from nothing else: a new kind of thing
 *  left out has to be said there, and then it counts here. */
export const isComplete = ({ part, alone, notChecked, notOpened, broken }) => !part && !alone && !notChecked.length && !notOpened && !broken;

const listed = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
/** The report for a person: the verdict, the worst first, what was looked at and what wasn't, and what to do next. */
export function report(x, { color = false, all = false, run = RUN, npx = true } = {}) {
  const paint = (n) => (t) => (color ? `\u001b[${n}m${t}\u001b[0m` : t), bold = paint(1), red = paint(31), yellow = paint(33), green = paint(32), dim = paint(2);
  const to = x.asked.map((n) => (n === 'OSV' ? 'OSV (the open list of security holes)' : n));
  const sent = dim(`${to.length ? `Sent: package names and versions, to ${listed(to)}` : 'Sent: nothing'}. Nothing went to Kleronic, and no file was changed.`);
  const next = npx ? [`Kleronic can do this by itself, before your agent installs anything: ${PAGE}`] : [];
  if (x.verdict === 'unchecked') return [bold(x.say), x.why, '', sent].join('\n');
  // The number it checked, always, and how many it didn't: the verdict covers those packages and no others.
  const left = x.packages.leftAlone, rest = left ? `; ${left} left alone` : '', among = `in the ${count(x.packages.checked, 'package')} it checked`;
  const n = x.found.length, bad = x.found.filter((f) => f.serious).length, out = [];
  const total = x.checked.npm + x.checked.pypi;
  if (!n && !total) out.push(bold(left || x.part ? `None of the packages here could be checked${left ? `: ${left} left alone` : ''}.` : 'There are no packages here to check yet.'));
  else if (!n && (x.minor.length || x.open.length)) out.push(bold(green(`Nothing serious found ${among}${rest}.`)));
  else if (!n) out.push(bold(green(`Nothing wrong found ${among}${rest}.`)));
  else out.push(bold((bad ? red : yellow)(`${count(n, 'thing')} to fix ${among}${bad === n ? '' : bad ? `, ${bad} of them serious` : `, ${n > 1 ? 'none of them' : 'not'} serious`}${rest}.`)));
  out.push('');
  const now = all || n <= SHOWN + 1 ? x.found : x.found.slice(0, SHOWN);
  for (const f of now) out.push(`${(f.serious ? red : yellow)('-')} ${f.what}`, `  ${bold(`Fix: ${f.fix}`)}`);
  if (now.length < n) out.push(`  and ${n - now.length} more: ${run} --all`);
  if (n) out.push('');
  const { npm, pypi, lists } = x.checked, what = [npm || !pypi ? count(npm, 'npm package') : '', pypi ? count(pypi, 'Python package') : ''].filter(Boolean);
  if (total) out.push(`Checked: the ${listed(what)} named in ${lists.length > 3 ? `${lists.length} package lists` : listed(lists)}.`);
  if (x.aside.length) out.push(`Not looked up: ${x.aside.join(', ')}.`);
  if (x.minor.length) out.push(`Known security holes rated below High, with no simple fix: ${[...x.minor.slice(0, all ? undefined : 3), ...(all || x.minor.length < 4 ? [] : [`and ${x.minor.length - 3} more`])].join(', ')}.`);
  if (x.open.length) out.push(`Known security holes rated below High, where a fix that goes with your other packages was not worked out here: ${[...x.open.slice(0, all ? undefined : 3), ...(all || x.open.length < 4 ? [] : [`and ${x.open.length - 3} more`])].join(', ')}.`);
  for (const t of x.notes.slice(0, all ? undefined : 2)) out.push(`${t}.`);
  const not = all ? x.notChecked : x.notChecked.slice(0, 3);
  if (not.length) out.push(`Not checked: ${not.join('; ')}${not.length < x.notChecked.length ? `; ${x.notChecked.length - not.length} more with --all` : ''}.`);
  if (x.notOpened) out.push(`Not opened: ${x.notOpened}.`);
  if (n) out.push('', 'To fix it, paste this to your coding agent:', `  Run \`${run} --all\` here and fix what it lists, worst first. Ask me before a new major version, an older version, or removing anything I use.`);
  out.push('', ...next, sent);
  return out.join('\n');
}

/** The longest the command may take, whatever is in the files: its own time limits add up to about half of this. */
const LIMIT_MS = 45_000;
/** The command in a process of its own, with this one keeping the time: nothing a file holds can hang a terminal or an agent. */
export async function checkTimed(io, args, { npx = false } = {}) {
  const env = io.env ?? process.env, out = await inTime(fileURLToPath(import.meta.url), ['run', npx ? 'npx' : 'own', io.tty ? 'tty' : 'pipe', ...args], { ms: Math.min(LIMIT_MS, Number(env.KLERONIC_CHECK_MS) || LIMIT_MS), cwd: io.cwd });
  if (out && out.code !== null) { io.out(out.text.replace(/\n$/, '')); return out.code; }
  const say = "Kleronic couldn't finish checking this project.", why = 'A file here may be too big or unusual to read in time, so nothing is known about its packages.';
  if (io.tty && !args.includes('--json')) io.wait?.('');
  io.out(args.includes('--json') ? JSON.stringify({ verdict: 'unchecked', complete: false, why: `${say} ${why}`, found: [] }, null, 2) : `${say}\n${why}`);
  return 2;
}

/** The command. `npx`: run without the plugin installed. */
export async function checkCmd(io, args = [], { npx = false } = {}) {
  if (args.some((a) => /^(?:-h|--help|help)$/.test(a))) { io.out(CHECK_HELP); return 0; }
  const odd = args.find((a) => !['--all', '--json'].includes(a));
  if (odd !== undefined && args.includes('--json')) { io.out(JSON.stringify({ verdict: 'unchecked', complete: false, why: `no option "${odd.replace(/[^\w-]/g, '').slice(0, 20)}"; there are --all, --json and --help`, found: [] }, null, 2)); return 2; }
  if (odd !== undefined) { io.out(`kleronic check: no option "${odd.replace(/[^\w-]/g, '').slice(0, 20)}"\n\n${CHECK_HELP}`); return 2; }
  const env = io.env ?? process.env, json = args.includes('--json');
  if (io.tty && !json) io.wait?.('Reading the package lists, asking npm, PyPI and OSV...');
  let x;
  try { x = await check(io.cwd, { ...(io.fetch ? { fetch: io.fetch } : {}), ...io.check }); } finally { if (io.tty && !json) io.wait?.(''); }
  if (json) { const { say, why, part, asked, exit, aside, ...rest } = x, left = [...x.notChecked, ...(x.notOpened ? [`not opened: ${x.notOpened}`] : [])]; io.out(JSON.stringify({ ...rest, ...(say ? { why: `${say} ${why}` } : {}), ...(!x.complete && left.length ? { incompleteWhy: left.join('; ') } : {}), sentTo: asked }, null, 2)); return x.exit; }
  io.out(report(x, { all: args.includes('--all'), color: !!io.tty && !env.NO_COLOR && env.TERM !== 'dumb', npx, run: npx ? RUN : 'kleronic check' }));
  return x.exit;
}

// Started by checkTimed above.
if (process.argv[2] === 'run' && process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const [npx, tty, ...args] = process.argv.slice(3);
  process.exitCode = await checkCmd({ out: (t) => process.stdout.write(`${t}\n`), wait: (t) => process.stderr.write(t ? `${t}\r` : '\u001b[2K'), tty: tty === 'tty', cwd: process.cwd() }, args, { npx: npx === 'npx' });
}
