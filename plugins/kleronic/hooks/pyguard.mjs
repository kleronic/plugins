// Python in the install guard: from what a command or an edit adds (python.mjs), the names that may be looked up, those kept back, and
// what couldn't be read. A name leaves only when everything that can name an index says PyPI. One other index anywhere: nothing is
// sent and, as with a private npm registry, nothing is said. One that can't be read: nothing is sent, and the person is asked. A step
// that can't be followed (sudo, a script run first): only names on the well-known list are looked up, and the rest are asked about.
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { isBestKnown } from './public-names.mjs';
import { isKnownPy } from './pypi-names.mjs';
import { notAList, parseReq, pyName, readReqs, SPECS_MAX, specsOf, tomlReqs, tomlSays, whichIndex } from './python.mjs';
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
  // `pipx run x`: a file called x here is what runs, and a name that ends in .py is no package's.
  let specs = p.specs;
  if (p.script) {
    const { says, path, text, lost } = p.script, here = path === null ? null : at(path);
    const file = text !== undefined || lost || (here !== null && !!statSync(here, { throwIfNoEntry: false })?.isFile()), py = /\.pyw?$/i.test(says);
    if (file || py) specs = specs.filter((s) => s.raw !== says);
    if (text !== undefined || lost || (py && !file)) unread.push(says);
  }
  const vars = { ...r.vars };
  for (const k of ['VIRTUAL_ENV', 'CONDA_PREFIX']) if (vars[k]) vars[k] = at(vars[k]) ?? '';
  return { tool: p.tool, own: p.own, exe: p.exe ? at(p.exe) : null, python: p.python, pre: p.pre, specs, files, limits, urls: p.urls, remote: p.remote, unread, vars,
    dirs: [...new Set([dir ?? cwd, ...(unsure ? visited : [])])], loose: dir === null || !!(r.foreign || r.alien || r.changes || r.seen) };
}

/** What an edit adds to a requirements file or a pyproject.toml. `top`: see readReqs. */
export function pyFromEdit({ file, before, after, top }) {
  const g = { edit: true, specs: [], files: [], limits: [], urls: [], remote: [], unread: [], vars: {}, dirs: [dirname(file)], name: basename(file) };
  const key = (t) => { const r = parseReq(t); return r?.name ? JSON.stringify([r.name, r.spec]) : t; };
  if (/\.toml$/i.test(file)) {
    const was = tomlReqs(before) ?? [], now = tomlReqs(after), says = tomlSays(after);
    if (now === null) return before === after ? null : { ...g, unread: [`${g.name} (it isn't valid TOML)`] };
    const had = new Set(was.map(key));
    return { ...g, reqs: now.filter((t) => !had.has(key(t))).map((t) => ({ t, file: g.name })), urls: [says.says], skip: says.elsewhere };
  }
  // Words, and no list: pip stops at it by itself.
  if (notAList(after)) return null;
  const none = () => ({ reqs: [], limits: [], urls: [], unread: [], edits: [], seen: new Set(), top }), was = readReqs(file, before, none()), now = readReqs(file, after, none()), had = new Set(was.reqs.map((x) => key(x.t)));
  return { ...g, reqs: now.reqs.filter((x) => !had.has(key(x.t))), caps: now.limits, edits: now.edits, lost: now.lost, urls: now.urls, unread: now.unread.filter((x) => !was.unread.includes(x)) };
}

/** Which of those may be looked up: { specs, withheld: [{ name, why }], unread, remote }. */
export function pyPlan(groups, opts = {}) {
  const out = { specs: [], withheld: [], unread: [], remote: [] };
  for (const g of groups) {
    const got = { reqs: [...(g.reqs ?? [])], limits: [...(g.caps ?? [])], urls: [...g.urls], unread: [...g.unread], seen: new Set() };
    // `echo x >> requirements.txt`: what is there now, and the line after it.
    for (const f of g.files) readReqs(f.path, f.more ? `${readPlain(f.path) ?? ''}\n${f.text}` : f.text, got);
    for (const f of g.limits) readReqs(f.path, f.text, got, 0, true);
    const read = specsOf(got.reqs, got.limits), own = specsOf(g.specs.map((s) => ({ t: s.text ?? s.raw, raw: s.raw })), got.limits);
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
    const python = g.python ?? (g.own ? undefined : where.python); // a tool doesn't run on the project's Python
    for (const s of mine.slice(0, SPECS_MAX)) {
      if (says === 'unknown' || (g.loose && !isKnownPy(s.name) && !isBestKnown(s.name, true))) out.withheld.push({ name: s.shown, why: says === 'unknown' ? where.why : undefined });
      else out.specs.push({ ...s, pre: g.pre, ...(python ? { python } : {}) });
    }
  }
  return out;
}

/** `command` with one requirement replaced, or undefined when it isn't there as a whole word. */
export function replacePy(command, raw, to) {
  const start = command.search(/\b(?:pipx?[\d.]*|uvx?)\b/);
  if (start < 0) return undefined;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), END = `(?=$|[\\s'"\`;|&)]|,\\s*[A-Za-z])`;
  const m = new RegExp(`(?<![\\w@/.=\\[-])${esc(raw)}${END}|(?<=\\s--[a-z-]+=)${esc(raw)}${END}`, 'g');
  const found = [...command.slice(start).matchAll(m)].map((x) => x.index + start);
  if (!found.length) return undefined;
  // `pipx inject black black`: the first is the environment's name.
  const i = found.length > 1 && /\bpipx\S*\s+inject(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+["']?$/.test(command.slice(0, found[0])) ? found[1] : found[0], name = (s) => /^[\w.-]*/.exec(s)[0];
  let after = command.slice(i + raw.length);
  // `uvx --from reqeusts reqeusts`, `pipx run --spec`: the program had the wrong name too.
  if (name(raw) !== name(to) && /\s--(?:from|spec)[\s=]+["']?$/.test(command.slice(0, i))) after = after.replace(new RegExp(`^(["']?\\s+["']?)${esc(name(raw))}(?=$|[\\s"';|&)])`), (_, gap) => gap + name(to));
  return command.slice(0, i) + to + after;
}
