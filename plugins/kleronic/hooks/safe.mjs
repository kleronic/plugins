// What a cloned repo may not decide: what is read without a limit, and which program runs (a .npmrc
// committed as a link to /dev/zero hung the guard, and a hung guard lets the install through). Every file a project holds is
// read here and nowhere else (safe.test.ts checks the plugin's source for any other read), and every program the plugin starts is
// found here, on PATH, outside the project.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';

const WIN = process.platform === 'win32';
export const MANIFEST_MAX = 2 << 20;
export const CONFIG_MAX = 256 << 10;

/** Files that were there and couldn't be read since the last `refused.clear()`: the guard asks about each, never passes over it. */
export const refused = new Set();

/** PowerShell's `pip freeze > requirements.txt` writes UTF-16, and pip reads it (25 Dec: a list of 20 packages read as none). npm doesn't
 *  read a package.json written so. */
function asText(b, path) {
  if (b.length < 2 || path.endsWith('.json') || !((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return b.toString('utf8');
  const even = b.subarray(2, b.length - (b.length % 2));
  return (b[0] === 0xff ? even : Buffer.from(even).swap16()).toString('utf16le');
}

/** A plain file's text: undefined when there is none, null when it can't be read (a device, a pipe, a folder, no permission, over `max`
 *  bytes, a link that leads out of the project or nowhere). A link to a plain file of the same project is read as that file. `own`: one of the person's own settings files, which may be a link to a plain file. Never blocks: a pipe is
 *  opened without waiting, and what was opened is looked at again before it is read. */
export function readPlain(path, max = MANIFEST_MAX, { own = false, from = path } = {}) {
  const no = () => { if (!own) refused.add(from); return null; };
  let fd;
  try {
    const at = own ? statSync(path) : lstatSync(path);
    if (at.isSymbolicLink()) {
      let to;
      try { to = realpathSync(path); } catch { return no(); }
      if (!within(to, projectTop(dirname(path)))) return no();
      return readPlain(to, max, { from: path });
    }
    if (!at.isFile() || at.size > max) return no();
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (own ? 0 : constants.O_NOFOLLOW ?? 0));
    if (!fstatSync(fd).isFile()) return no();
    // Read to the end or to the limit, whichever is first: a file can say one size and give more.
    const parts = [];
    for (let n = 0; ;) {
      const b = Buffer.allocUnsafe(Math.min(max + 1 - n, Math.max(at.size + 1 - n, 65536)));
      const got = readSync(fd, b, 0, b.length, null);
      if (!got) return asText(Buffer.concat(parts), path);
      parts.push(b.subarray(0, got));
      if ((n += got) > max) return no();
    }
  } catch (e) { return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? undefined : no(); } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ } }
}
/** What a file beside the lists is, before it is read: 'none' (gone, or no plain file), 'binary', 'big' (over `max` bytes) or 'small'. */
export function kindOf(path, max = CONFIG_MAX) {
  let fd;
  try {
    const at = statSync(path);
    if (!at.isFile()) return 'none';
    if (at.size <= max) return 'small';
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const b = Buffer.alloc(4096), n = readSync(fd, b, 0, b.length, 0);
    return b.subarray(0, n).includes(0) ? 'binary' : 'big';
  } catch { return 'none'; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ } }
}
/** Whether a text is made of more parts than any real lockfile: 32 MB of `{},` is ten million objects and gigabytes of memory. */
export function crowded(text, max = 3_000_000) {
  if (text.length <= max) return false;
  let n = 0;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if ((c === 44 || c === 10 || c === 91 || c === 123) && ++n > max) return true; }
  return false;
}
/** A project file as JSON, or undefined when there is none, it can't be read, or it isn't JSON. */
export function readJson(path, max) { try { return JSON.parse((readPlain(path, max) ?? '').replace(/^\uFEFF/, '')); } catch { return undefined; } }

export const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
export const up = (dir) => { const out = []; for (let d = resolve(dir); ; d = dirname(d)) { out.push(d); if (dirname(d) === d) return out; } };
const within = (p, top) => p === top || p.startsWith(top.endsWith(sep) ? top : top + sep);
/** Whether there is anything by that name, a broken link included. */
export const there = (p) => { try { lstatSync(p); return true; } catch { return false; } };

/** The top of the project a folder is in: the highest folder above it, short of the home folder, that has a package.json or a .git. */
export function projectTop(dir) {
  const home = real(homedir());
  let top = real(dir);
  // Someone working in their home folder, or at the root of a container, isn't in a cloned project: nothing around them is one.
  if (top === home || dirname(top) === top) return join(top, '.no-project');
  for (const d of up(top)) { if (d === home || dirname(d) === d) break; if (there(join(d, 'package.json')) || there(join(d, '.git'))) top = d; }
  return top;
}
export const inProject = (path, top) => within(resolve(path), top) || within(real(path), top);

/** PATH without anything a project could put there: relative entries, node_modules, and folders inside this project. */
export const cleanPath = (dir) => { const top = projectTop(dir); return (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter((d) => isAbsolute(d) && !/[\\/]node_modules(?:[\\/]|$)/.test(d) && !inProject(d, top)); };
/** An installed program's full path, or null. Always started by that path: given a bare name, Windows looks in the current folder
 *  first, so a git.exe committed to a repo would be the git that runs. */
export function program(name, dir) {
  const top = projectTop(dir);
  for (const d of cleanPath(dir)) for (const ext of WIN ? ['.exe', '.cmd'] : ['']) { const p = join(d, name + ext); try { if (statSync(p).isFile() && !inProject(p, top)) return p; } catch { /* not here */ } }
  return null;
}

/** Whether `text` matches a glob with * and ?, in time linear in both: a pattern from a repo is never made a regular expression. */
export function wild(pattern, text) {
  let p = 0, t = 0, star = -1, mark = 0;
  while (t < text.length) {
    if (pattern[p] === '*') { star = p++; mark = t; } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) { p++; t++; } else if (star >= 0) { p = star + 1; t = ++mark; } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}
/** `{a,b}` in workspace globs, each written out; null past 200 of them. */
export function alternatives(glob) {
  const done = [], todo = [glob];
  while (todo.length) {
    if (todo.length + done.length > 200) return null;
    const g = todo.pop(), close = g.indexOf('}'), open = close < 0 ? -1 : g.lastIndexOf('{', close);
    if (open < 0) done.push(g); else todo.push(...g.slice(open + 1, close).split(',', 201).map((x) => g.slice(0, open) + x + g.slice(close + 1)));
  }
  return done;
}
/** The same for a whole path, segment by segment, with ** for any number of them. */
export function wildPath(glob, path) {
  const g = glob.split('/').filter((x) => x && x !== '.'), t = path.split('/').filter(Boolean);
  let p = 0, i = 0, star = -1, mark = 0;
  while (i < t.length) {
    if (g[p] === '**') { star = p++; mark = i; } else if (p < g.length && wild(g[p], t[i])) { p++; i++; } else if (star >= 0) { p = star + 1; i = ++mark; } else return false;
  }
  while (g[p] === '**') p++;
  return p === g.length;
}
