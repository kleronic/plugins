// Python in the install guard: from what a command or an edit adds (python.mjs), the names that may be looked up, those kept back, and
// what couldn't be read. A name leaves only when everything that can name an index says PyPI. One other index anywhere: nothing is
// sent and, as with a private npm registry, nothing is said. One that can't be read: nothing is sent, and the person is asked. A step
// that can't be followed (sudo, a script run first): only names on the well-known list are looked up, and the rest are asked about.
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { isKnownPy } from './pypi-names.mjs';
import { parseReq, pyName, readReqs, SPECS_MAX, specsOf, tomlReqs, tomlSays, whichIndex } from './python.mjs';
import { readPlain } from './safe.mjs';

/** What a command's own pip or uv step installs, with the files it reads. `r` is shell.mjs's entry, `at` a function from its paths to
 *  this machine's (null when one can't be told). */
export function pyFromCommand(r, { dir, cwd, unsure, visited, at }) {
  const p = r.py, unread = [...p.unread], files = [], limits = [];
  for (const [list, out] of [[p.files, files], [p.limits, limits]]) for (const f of list) {
    const path = f.lost || f.path === null || /^\w+:\/\//.test(f.says) ? null : at(f.path);
    // An earlier step may have written it, or may yet.
    if (path === null || (f.text === undefined && !existsSync(path) && (r.seen || dir === null))) unread.push(f.says); else out.push({ path, text: f.text, more: f.more });
  }
  const vars = { ...r.vars };
  for (const k of ['VIRTUAL_ENV', 'CONDA_PREFIX']) if (vars[k]) vars[k] = at(vars[k]) ?? '';
  return { tool: p.tool, exe: p.exe ? at(p.exe) : null, python: p.python, pre: p.pre, specs: p.specs, files, limits, urls: p.urls, remote: p.remote, unread, vars,
    dirs: [...new Set([dir ?? cwd, ...(unsure ? visited : [])])], loose: dir === null || !!(r.foreign || r.alien || r.changes || r.seen) };
}

/** What an edit adds to a requirements file or a pyproject.toml. */
export function pyFromEdit({ file, before, after }) {
  const g = { edit: true, specs: [], files: [], limits: [], urls: [], remote: [], unread: [], vars: {}, dirs: [dirname(file)], name: basename(file) };
  const key = (t) => { const r = parseReq(t); return r?.name ? JSON.stringify([r.name, r.spec]) : t; };
  if (/\.toml$/i.test(file)) {
    const was = tomlReqs(before) ?? [], now = tomlReqs(after), says = tomlSays(after);
    if (now === null) return before === after ? null : { ...g, unread: [`${g.name} (it isn't valid TOML)`] };
    const had = new Set(was.map(key));
    return { ...g, reqs: now.filter((t) => !had.has(key(t))).map((t) => ({ t, file: g.name })), urls: [says.says], skip: says.elsewhere };
  }
  const was = readReqs(file, before), now = readReqs(file, after), had = new Set(was.reqs.map((x) => key(x.t)));
  return { ...g, reqs: now.reqs.filter((x) => !had.has(key(x.t))), caps: now.limits, urls: now.urls, unread: now.unread.filter((x) => !was.unread.includes(x)) };
}

/** Which of those may be looked up: { specs, withheld: [{ name, why }], unread, remote }. */
export function pyPlan(groups, opts = {}) {
  const out = { specs: [], withheld: [], unread: [], remote: [] };
  for (const g of groups) {
    const got = { reqs: [...(g.reqs ?? [])], limits: [...(g.caps ?? [])], urls: [...g.urls], unread: [...g.unread], seen: new Set() };
    // `echo x >> requirements.txt`: what is there now, and the line after it.
    for (const f of g.files) readReqs(f.path, f.more ? `${readPlain(f.path) ?? ''}\n${f.text}` : f.text, got);
    for (const f of g.limits) readReqs(f.path, f.text, got, 0, true);
    const read = specsOf(got.reqs, got.limits), own = specsOf(g.specs.map((s) => ({ t: s.raw })), got.limits);
    out.unread.push(...got.unread, ...read.unread);
    out.remote.push(...g.remote);
    const all = [...own.specs.map((s) => ({ ...s, file: undefined })), ...read.specs];
    if (!all.length) continue;
    const where = whichIndex(g.dirs, { tool: g.tool, exe: g.exe, vars: g.vars, ...opts });
    const says = [where.says, ...got.urls].includes('private') ? 'private' : [where.says, ...got.urls].includes('unknown') ? 'unknown' : 'public';
    if (says === 'private') continue;
    const skip = new Set([...where.elsewhere, ...(g.skip ?? []).map(pyName)]);
    const mine = all.filter((s) => !skip.has(s.name));
    if (mine.length > SPECS_MAX) out.unread.push(`${mine.length - SPECS_MAX} more requirements`);
    const python = g.python ?? where.python;
    for (const s of mine.slice(0, SPECS_MAX)) {
      if (says === 'unknown' || (g.loose && !isKnownPy(s.name))) out.withheld.push({ name: s.shown, why: says === 'unknown' ? where.why : undefined });
      else out.specs.push({ ...s, pre: g.pre, ...(python ? { python } : {}) });
    }
  }
  return out;
}

/** `command` with one requirement replaced, or undefined when it isn't there as a whole word. */
export function replacePy(command, raw, to) {
  const m = new RegExp(`(?<![\\w@/.=\\[-])${raw.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?=$|[\\s'"\`;|&)])`).exec(command.slice(command.search(/\b(?:pip[\d.]*|uv)\b/)));
  if (!m) return undefined;
  const i = m.index + command.search(/\b(?:pip[\d.]*|uv)\b/);
  return command.slice(0, i) + to + command.slice(i + raw.length);
}
