// Python: what a pip, uv or pipx command, a requirements file or a pyproject.toml installs, and which index it asks. Everything here reads
// files on this machine and runs nothing. What it can't read for sure is never taken for a package name and never passed over: it
// comes back in `unread`, and the person is asked. Read: pip install, uv add, uv pip install, uvx, uv tool run and install, and
// pipx install, run and inject. Poetry, uv sync, uv tool upgrade, pipx upgrade and a project's own folder (`pip install .`) aren't.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { plainPath, plainSource } from './advisories.mjs';
import { parseSpec, pinned, pyName } from './pep440.mjs';
import { shellSets } from './registry-of.mjs';
import { CONFIG_MAX, inProject, readPlain, up } from './safe.mjs';
import { readToml } from './toml.mjs';

const words = (s) => new Set(s.trim().split(/\s+/));
/** PEP 503: one spelling for `Flask_SQLAlchemy` and `flask-sqlalchemy`. */
export { pyName };
export const isPip = (name) => /^pip(?:[23](?:\.\d+)?)?$/.test(name);
export const isPython = (name) => /^(?:python(?:[23](?:\.\d+)?)?w?|py|pypy3?)$/.test(name);
export const isPyTool = (name) => isPip(name) || isPython(name) || name === 'uv' || name === 'uvx' || name === 'pipx';
/** A file of Python requirements, by its name. */
export const isPyFile = (path) => /(?:^|[\\/])(?:pyproject\.toml|[\w.-]*requirements[\w.-]*\.(?:txt|in)|(?:[\w.-]*[._-])?reqs?(?:[._-][\w.-]*)?\.(?:txt|in)|requirements[\\/][\w.-]+\.(?:txt|in))$/i.test(path) && !/[\\/](?:site-packages|node_modules)[\\/]/.test(path);
const isToml = (path) => /(?:^|[\\/])pyproject\.toml$/i.test(path);

// ---------- one requirement ----------

/** One requirement (PEP 508): { name, shown, extras, spec } to check, { path } for a folder or file here, { remote } for a URL or a
 *  git repo, or null when it can't be read. The marker after `;` is left off: the package is still one the project asks for. */
export function parseReq(text) {
  const t = String(text).trim();
  if (!t || t.length > 500) return null;
  const at = /^([A-Za-z0-9][\w.-]*)\s{0,9}(?:\[[^\]]{0,500}\])?\s{0,9}@\s*(\S.*)$/.exec(t);
  const src = at ? at[2] : t;
  if (/^(?:file:|\.{1,2}(?:[\\/[]|$)|[\\/~]|[A-Za-z]:[\\/])/i.test(src)) return { path: src };
  if (/^(?:[a-z][\w+.-]*:\/\/|git\+|git@)/i.test(src)) return { remote: src };
  if (/\.(?:whl|zip|tgz|tar(?:\.\w+)?)(?:\[[^\]]*\])?$/i.test(src) || /^[^;<>=!~]*[\\/]/.test(src)) return { path: src };
  const body = t.split(';')[0].trim();
  const m = /^([A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?)\s*(\[[\w\s,.-]*\])?\s*(.*)$/.exec(body);
  if (!m) return null;
  // uv also reads `name@1.2.3`.
  const spec = parseSpec(m[3].replace(/^@\s*(?=\d)/, '=='));
  return spec && { name: pyName(m[1]), shown: m[1], extras: (m[2] ?? '').replace(/\s/g, ''), spec };
}

// ---------- indexes ----------

const PYPI = /^https?:\/\/(?:pypi\.org|pypi\.python\.org)(?::443)?(?:\/simple|\/pypi)?\/*$/i;
/** What one index setting says: 'public' for PyPI itself, 'private' for any other place, 'unknown' when it can't be read. */
export function indexSays(value) {
  const v = String(value ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').replace(/^[\w.-]+=(?=https?:)/, '');
  if (PYPI.test(v)) return 'public';
  // A login written as a variable says nothing about the place; a host written as one says nothing at all.
  const host = /^https?:\/\/(?:[^/@]*@)?([^/]*)/i.exec(v)?.[1];
  return !v || (host === undefined ? /^\W*[$%]/.test(v) : !host || /[$%{]/.test(host)) ? 'unknown' : 'private';
}
const worst = (list) => (list.includes('private') ? 'private' : list.includes('unknown') ? 'unknown' : 'public');
const off = (v) => /^(?:0|false|no|off|)$/i.test(String(v).trim());

/** pip's own settings file (pip.conf, pip.ini). */
export function pipConfSays(text) {
  const out = [];
  let key = null;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*[#;]/.test(raw)) continue;
    if (!raw.trim() || /^\s*\[/.test(raw)) { if (raw.trim()) key = null; continue; }
    const m = /^([\w.-]+)\s*[=:]\s*(.*)$/.exec(raw);
    // A value may run on over indented lines.
    if (m) key = m[1].toLowerCase().replace(/_/g, '-');
    else if (!/^\s/.test(raw)) { out.push('unknown'); continue; }
    if (!key) continue;
    const v = (m ? m[2] : raw).trim();
    if (/^(?:index-url|extra-index-url|pypi-url)$/.test(key)) out.push(...v.split(/\s+/).filter(Boolean).map(indexSays));
    else if (key === 'find-links' && v) out.push('private');
    else if (key === 'no-index' && !off(v)) out.push('private');
    // More requirements than the command names.
    else if (key === 'requirement' && v) out.push('unknown');
  }
  return worst(out);
}
/** uv's settings: uv.toml itself, or a pyproject's [tool.uv]. An `explicit` index serves only the names `sources` gives it. */
function uvSays(t) {
  if (!t || typeof t !== 'object') return 'public';
  const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
  const one = (x) => [...list(x?.['index-url']), ...list(x?.['extra-index-url'])].map(indexSays)
    .concat(list(x?.['find-links']).length || x?.['no-index'] === true ? ['private'] : [], list(x?.index).filter((i) => i?.explicit !== true).map((i) => indexSays(i?.url)));
  return worst([...one(t), ...one(t.pip)]);
}
const VAR = /^(?:PIP_(?:INDEX_URL|EXTRA_INDEX_URL|PYPI_URL|FIND_LINKS|NO_INDEX|CONFIG_FILE|REQUIREMENT|REQUIREMENTS)|UV_(?:INDEX|DEFAULT_INDEX|INDEX_URL|EXTRA_INDEX_URL|FIND_LINKS|NO_INDEX|CONFIG_FILE))$/i;
/** What the variables say; '' for one the command sets to something that can't be told. */
function varsSay(env, set) {
  const out = [];
  for (const [k, v] of [...Object.entries(env), ...Object.entries(set)]) {
    if (!VAR.test(k) || v === undefined) continue;
    if (v === '') { if (Object.hasOwn(set, k)) out.push('unknown'); } else if (/NO_INDEX$/i.test(k)) out.push(off(v) ? 'public' : 'private');
    else if (/FIND_LINKS$/i.test(k)) out.push('private');
    else if (/REQUIREMENTS?$/i.test(k)) out.push('unknown');
    else if (!/CONFIG_FILE$/i.test(k)) out.push(...String(v).split(/\s+/).filter(Boolean).map(indexSays));
  }
  return worst(out);
}

const real = (p) => { try { return realpathSync(p); } catch { return p; } };
/** The Pythons this install may run in: a pip.conf in one of them counts, and its version decides what fits. */
function prefixes(at, exe, vars, env) {
  const named = [exe && dirname(dirname(exe)), vars.VIRTUAL_ENV, env.VIRTUAL_ENV, vars.CONDA_PREFIX, env.CONDA_PREFIX].filter(Boolean);
  const near = up(at).flatMap((d) => ['.venv', 'venv', 'env'].map((n) => join(d, n))).filter((d) => existsSync(join(d, 'pyvenv.cfg')));
  const found = [];
  for (const d of String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean).slice(0, 200)) {
    for (const n of ['pip', 'pip3', 'python3', 'python', 'python.exe']) { const p = join(d, n); if (existsSync(p)) found.push(dirname(d), dirname(dirname(real(p))), ...(n === 'python.exe' ? [d] : [])); }
  }
  return { named, near, all: [...new Set([...named, ...near, ...found])] };
}
/** The Python version a virtual environment holds ([3, 11, 4]), when the install clearly goes to one. */
function venvPython(dirs) {
  for (const d of dirs) { const m = /^version(?:_info)?\s*=\s*(\d+)\.(\d+)(?:\.(\d+))?/m.exec(readPlain(join(d, 'pyvenv.cfg'), CONFIG_MAX, { own: true }) ?? ''); if (m) return [m[1], m[2], m[3] ?? '0'].join('.'); }
  return undefined;
}

/** Which index an install in `dirs` asks: { says: 'public' | 'private' | 'unknown', why, python, elsewhere (names that come from another
 *  place) }. Any file that names another index makes it private, whichever tool reads that file; one that can't be read makes it
 *  unknown only for the tool that reads it (`tool`: 'pip', 'uv', 'pipx', which uses either, or undefined for an edit, which either may install). */
export function whichIndex(dirs, { tool, exe, vars = {}, env = process.env, home = homedir(), top = '' } = {}) {
  const says = [], why = [], elsewhere = new Set();
  const add = (s, name, forTool) => { if (s === 'private' || (s === 'unknown' && (!tool || tool === 'pipx' || !forTool || tool === forTool))) { says.push(s); if (s === 'unknown') why.push(name); } };
  const win = process.platform === 'win32', mac = process.platform === 'darwin', all = { ...env, ...vars };
  add(varsSay(env, vars), 'a PIP_ or UV_ variable');
  const etc = (p) => (top ? join(top, p) : p), xdg = env.XDG_CONFIG_HOME || join(home, '.config'), sys = (env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean).map(etc);
  const spots = prefixes(dirs[0], exe, vars, env);
  /** Settings files: undefined is no file, null one that can't be read. */
  const own = (p) => readPlain(p, CONFIG_MAX, { own: true });
  const pip = [...sys.map((d) => join(d, 'pip', 'pip.conf')), etc('/etc/pip.conf'), join(xdg, 'pip', 'pip.conf'), join(home, '.pip', 'pip.conf'),
    ...(mac ? [etc('/Library/Application Support/pip/pip.conf'), join(home, 'Library', 'Application Support', 'pip', 'pip.conf')] : []),
    ...(win ? [join(env.PROGRAMDATA || 'C:\\ProgramData', 'pip', 'pip.ini'), join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'pip', 'pip.ini'), join(home, 'pip', 'pip.ini')] : []),
    ...[...spots.all, ...pyenvs(env, home), ...(tool === 'pipx' ? pipxes(all, home) : [])].flatMap((d) => [join(d, 'pip.conf'), ...(win ? [join(d, 'pip.ini')] : [])])];
  if (all.PIP_CONFIG_FILE && !/^(?:\/dev\/null|nul)$/i.test(all.PIP_CONFIG_FILE)) pip.push(resolve(dirs[0], all.PIP_CONFIG_FILE));
  for (const p of new Set(pip)) { const t = own(p); if (t !== undefined) add(t === null ? 'unknown' : pipConfSays(t), p, 'pip'); }
  const uv = [...sys.map((d) => join(d, 'uv', 'uv.toml')), etc('/etc/uv/uv.toml'), join(xdg, 'uv', 'uv.toml'), ...(win ? [join(env.PROGRAMDATA || 'C:\\ProgramData', 'uv', 'uv.toml'), join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'uv', 'uv.toml')] : [])];
  if (all.UV_CONFIG_FILE) uv.push(resolve(dirs[0], all.UV_CONFIG_FILE));
  const folders = [...new Set(dirs.flatMap(up))];
  for (const p of [...uv, ...folders.map((d) => join(d, 'uv.toml'))]) { const t = own(p); if (t === undefined) continue; const j = t === null ? null : readToml(t); add(j ? uvSays(j) : 'unknown', p, 'uv'); }
  for (const d of folders) {
    const t = readPlain(join(d, 'pyproject.toml')), j = typeof t === 'string' ? readToml(t) : t;
    if (j === null) add('unknown', join(d, 'pyproject.toml'), 'uv');
    else if (j) { add(projectSays(j), join(d, 'pyproject.toml')); for (const n of sourced(j)) elsewhere.add(n); }
    // uv.lock says where each package it holds came from.
    const lock = existsSync(join(d, 'uv.lock')) ? readPlain(join(d, 'uv.lock'), 16 << 20) : undefined;
    for (const m of (lock ?? '').matchAll(/^name = "([^"\n]+)"\n(?:version = .*\n)?source = \{ (\w+) = "([^"\n]*)"/gm)) if (m[2] !== 'registry' || indexSays(m[3]) !== 'public') elsewhere.add(pyName(m[1]));
    const rc = own(join(d, '.envrc'));
    if (rc === null || /\b(?:PIP|UV)_\w*(?:INDEX|FIND_LINKS|CONFIG_FILE)/.test(rc ?? '')) add('unknown', join(d, '.envrc'));
  }
  // An edit: whoever installs it may use the project's requirements files, and the index they name.
  if (!tool) for (const p of beside(dirs[0])) for (const m of (readPlain(p) ?? '').matchAll(/^[ \t]*(-i|--index-url|--extra-index-url|-f|--find-links|--no-index)(?:[ \t=]+(\S+))?/gm)) add(/index-url|-i/.test(m[1]) ? indexSays(m[2]) : 'private', p);
  if (shellSets(home, /(?:PIP|UV)_\w*(?:INDEX\w*|FIND_LINKS|CONFIG_FILE)|XDG_CONFIG_HOME/, env)) add('unknown', "your shell's settings");
  return { says: worst(says), why: why[0], elsewhere, python: venvPython(exe ? [dirname(dirname(exe))] : tool === 'pip' ? spots.named : [...spots.named, ...spots.near]) };
}
/** The requirements files in a folder. */
const beside = (dir) => { try { return readdirSync(dir).filter((n) => isPyFile(n) && !isToml(n)).slice(0, FILES_MAX).map((n) => join(dir, n)); } catch { return []; } };
/** The environments pipx keeps: its own pip, and one for each program. */
const pipxes = (env, home) => [env.PIPX_HOME, env.PIPX_GLOBAL_HOME, join(home, '.local', 'share', 'pipx'), join(home, '.local', 'pipx'), join(home, 'Library', 'Application Support', 'pipx'), join(home, 'pipx'), join(home, 'AppData', 'Local', 'pipx')].filter(Boolean)
  .flatMap((d) => { let own = []; try { own = readdirSync(join(d, 'venvs')).slice(0, 100).map((n) => join(d, 'venvs', n)); } catch { /* none */ } return [join(d, 'shared'), ...own]; }).concat(env.PIPX_SHARED_LIBS || []);
const pyenvs = (env, home) => { const d = join(env.PYENV_ROOT || join(home, '.pyenv'), 'versions'); try { return readdirSync(d).slice(0, 50).map((n) => join(d, n)); } catch { return []; } };
/** The indexes a pyproject.toml names, for uv, Poetry or PDM. */
const projectSays = (j) => worst([uvSays(j.tool?.uv), ...[j.tool?.poetry?.source, j.tool?.pdm?.source].flatMap((s) => (Array.isArray(s) ? s : [])).map((s) => (s?.name === 'PyPI' && !s.url ? 'public' : indexSays(s?.url)))]);
/** The same, from a pyproject.toml's text: null when it isn't TOML. */
export const tomlSays = (text) => { const j = readToml(text); return j && { says: projectSays(j), elsewhere: sourced(j) }; };
/** Names a pyproject.toml gets from somewhere else ([tool.uv.sources]), and its own. */
const sourced = (j) => [...Object.keys(j.tool?.uv?.sources ?? {}), ...(typeof j.project?.name === 'string' ? [j.project.name] : [])].map(pyName);

// ---------- requirements files and pyproject.toml ----------

/** Every requirement string a pyproject.toml's standard tables hold, or null when it isn't TOML. Poetry's own tables aren't read. */
export function tomlReqs(text, { project = false } = {}) {
  const j = readToml(text);
  if (!j) return null;
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const tables = (t) => Object.values(t && typeof t === 'object' ? t : {}).flatMap(strings);
  return [...strings(j.project?.dependencies), ...(project ? [] : [...tables(j.project?.['optional-dependencies']), ...tables(j['dependency-groups']), ...strings(j.tool?.uv?.['dev-dependencies']), ...strings(j['build-system']?.requires)])];
}
/** A requirements.txt that is a page of words (what the app must do, or needs on the machine) and no list: pip stops at its first line.
 *  One word on a line can be a package or a heading, so only a line with a version, an extra, an option or an address speaks for a list, and only one of several words against it. */
export function notAList(text) {
  let list = 0, words = 0;
  for (const raw of text.slice(0, 200_000).replace(/^\uFEFF/, '').replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    const line = raw.slice(0, 2000).replace(/\s+/g, ' ').replace(/(?:^|\s)#.*$/, '').trim();
    if (!line) continue;
    const bare = line.replace(/ --?[a-z].*$/i, ''), r = /^-/.test(line) ? null : parseReq(bare);
    if (/^--?[A-Za-z]/.test(line) || (r && !/^[\w.-]+$/.test(bare))) list++; else if (!r && /\S \S/.test(line)) words++;
  }
  return words > list;
}
const FILES_MAX = 20;
const DEPTH_MAX = 8;
/** What a requirements file holds, with the files it includes: { reqs, limits, urls, unread }. `text`: what the file will hold, when
 *  that is known and isn't on the disk yet. Each file is read once, so one that includes itself ends there. `got.top`: a folder no
 *  include may lead out of, for a caller nobody asked to install anything: a line of any other file isn't a package name. */
export function readReqs(file, text, got = { reqs: [], limits: [], urls: [], unread: [], seen: new Set() }, depth = 0, limit = false) {
  const base = file.replace(/^.*[\\/]/, ''), name = plainPath(base) || 'an included file';
  if (got.seen.has(real(file))) return got;
  const lose = (n = name) => { got.unread.push(n); (got.lost ??= []).push(n); return got; };
  if (got.seen.size >= FILES_MAX || depth > DEPTH_MAX) return lose();
  got.seen.add(real(file));
  const body = text ?? readPlain(file);
  // Not there: pip stops at that itself. Not plain text (PowerShell writes UTF-16): asked about.
  if (body === undefined) return depth ? lose() : got;
  if (body === null || body.includes('\0') || body.includes('\uFFFD')) return lose();
  if (isToml(file)) { const list = tomlReqs(body, { project: true }); if (list) got.reqs.push(...list.map((t) => ({ t, file: name, path: file }))); else lose(); return got; }
  for (const raw of body.replace(/^\uFEFF/, '').replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    // One space for any run of them: what reads a line below goes back over a long run once for each space in it.
    const line = raw.replace(/\s+/g, ' ').replace(/(?:^|\s)#.*$/, '').trim();
    if (!line) continue;
    const o = /^(--?[A-Za-z][\w-]*)(?:\s*=\s*|\s+|$)(.*)$/.exec(line.replace(/^(-[rcief])(?=[^\s=])/, '$1 '));
    if (!line.startsWith('-')) { (limit ? got.limits : got.reqs).push({ t: line.replace(/\s+--?[a-z][\s\S]*$/i, ''), file: name, path: file }); continue; }
    const v = (o?.[2] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
    if (/^(?:-r|--requirement|-c|--constraint)$/.test(o?.[1])) {
      if (/^\w+:\/\//.test(v) || /\$\{/.test(v)) lose(plainSource(v) || 'a list from a web address'); else if (got.top && !inProject(resolve(dirname(file), v), got.top)) lose('a file outside the project'); else readReqs(resolve(dirname(file), v), undefined, got, depth + 1, limit || /^(?:-c|--constraint)$/.test(o[1]));
    } else if (/^(?:-i|--index-url|--extra-index-url|--pypi-url)$/.test(o?.[1])) got.urls.push(indexSays(v));
    else if (/^(?:-f|--find-links|--no-index)$/.test(o?.[1])) got.urls.push('private');
    else if (/^(?:-e|--editable)$/.test(o?.[1])) got.edits?.push(v);
    else if (!/^(?:--(?:pre|trusted-host|prefer-binary|no-binary|only-binary|require-hashes|use-feature))$/.test(o?.[1])) got.unread.push(/^--?[a-z][a-z-]{0,24}$/.test(o?.[1]) ? `the option ${o[1]}` : "a line that isn't a package");
  }
  return got;
}

// ---------- a command ----------

// Options that take a value, and those that don't. One on neither list may take the next word, so that word isn't read as a name.
const VALUE = {
  pip: words(`-r --requirement -c --constraint -e --editable -t --target --platform --python-version --implementation --abi --root --prefix --src --upgrade-strategy -C --config-settings --global-option --no-binary --only-binary
    --progress-bar --root-user-action --report --group --build-constraint --requirements-from-script --uploaded-prior-to -i --index-url --pypi-url --extra-index-url -f --find-links --python --log --log-file --local-log --keyring-provider --proxy --retries
    --timeout --default-timeout --exists-action --trusted-host --cert --client-cert --cache-dir --use-feature --use-deprecated --resume-retries --install-option -b --build --build-dir --hash`),
  uv: words(`-r --requirement --requirements -c --constraint --constraints --group --optional --extra --index --default-index -i --index-url --extra-index-url -f --find-links --rev --tag --branch --bounds --script --package -m --marker -p --python
    --python-platform --python-version --resolution --prerelease --fork-strategy --exclude-newer --exclude-newer-package --index-strategy --keyring-provider --link-mode -C --config-setting --config-settings --config-settings-package --no-build-package
    --no-binary-package --no-build-isolation-package --no-sources-package --reinstall-package -P --upgrade-package --refresh-package --config-file --project --directory --cache-dir --color --allow-insecure-host --trusted-host -b --build-constraint --build-constraints --override --overrides
    --exclude --excludes -t --target --prefix --torch-backend --no-extra --no-group --only-group --upgrade-group --from -w --with --with-editable --with-requirements --with-executables-from --env-file --prerelease-package --tls-ca-store --no-install-package`),
};
const BARE = {
  pip: words(`--user --upgrade --pre --no-deps --force-reinstall --ignore-installed --no-build-isolation --use-pep517 --no-use-pep517 --break-system-packages --compile --no-compile --no-clean --require-hashes --prefer-binary --no-warn-script-location
    --no-warn-conflicts --dry-run --quiet --verbose --isolated --require-virtualenv --require-venv --no-input --no-cache-dir --disable-pip-version-check --no-color --no-python-version-warning --debug --check-build-dependencies --ignore-requires-python --no-index --process-dependency-links --all-releases`),
  uv: words(`--dev --raw --raw-sources --workspace --no-workspace --frozen --locked --active --no-active --no-sync --no-install-project --no-install-workspace --no-install-local --quiet --verbose --offline --native-tls --system-certs --no-config --no-progress --no-cache
    --no-cache-dir --managed-python --no-managed-python --no-python-downloads --no-index --no-build --no-sources --no-build-isolation --compile-bytecode --no-compile-bytecode --compile --no-compile --upgrade --reinstall --force-reinstall --refresh --lfs --system --no-system
    --break-system-packages --no-break-system-packages --no-deps --strict --no-strict --exact --require-hashes --no-require-hashes --verify-hashes --no-verify-hashes --dry-run --all-extras --user --pre --no-default-groups --isolated --only-binary-all --disable-pip-version-check --no-editable --all-groups --no-env-file --force --require-build-hashes --no-require-build-hashes -q -v -n -U`),
};
// pipx's differ by command, and it takes any start of an option that only one has (argparse).
const PIPX = { value: '-i --index-url --pip-args --cooldown --backend', bare: '-q --quiet -v --verbose --skip-maintenance --global -e --editable --system-site-packages -h --help' };
VALUE.pipx = { install: words(`${PIPX.value} --include-resources-from --upgrade-strategy --suffix --python --fetch-python --preinstall --app --lock --output`), run: words(`${PIPX.value} --python-args --with --spec --python --fetch-python`), inject: words(`${PIPX.value} -r --requirement --include-resources-from --output`) };
BARE.pipx = { install: words(`${PIPX.bare} --include-deps -f --force -U --upgrade --fetch-missing-python`), run: words(`${PIPX.bare} --no-cache --refresh --no-path-check --path --pypackages --fetch-missing-python`), inject: words(`${PIPX.bare} --include-apps --include-deps -f --force --with-suffix`) };
/** An option's value that is a command line of its own (`--pip-args "-i https://..."`), as words. */
const split = (t) => (t.match(/(?:"[^"]*"|'[^']*'|\\["'\s]|[^\s"'])+/g) ?? []).map((x) => ({ t: x.replace(/"([^"]*)"|'([^']*)'|\\(["'\s])/g, (_, a, b, c) => a ?? b ?? c), ok: true }));
/** `a,b[x,y],c>=1,<2`: three requirements (uv's --with). */
const listed = (t) => (t.length > 2000 ? [t] : t.split(/,(?![^[]*\])(?=\s*[A-Za-z0-9.~\/\\])/).map((x) => x.trim()).filter(Boolean));
/** The name a tool is run by, without its version or extras. */
const bareName = (t) => t.replace(/[@[<>=!~;\s][\s\S]*$/, '');
const cut = (t) => (!t.trim() ? 'an empty name' : t.length > 60 ? `${t.slice(0, 57)}...` : t);

/** What `pip <args>`, `uv add <args>` or `uv pip install <args>` installs: { tool, words, files, limits, urls, remote, unread, pre },
 *  { changes: true } when it changes pip's settings, or null when it installs nothing. `args` are the lexer's words.
 *  verb: 'add', 'pip', 'tool' (uv tool install), 'install' or 'inject' (pipx), or 'run' (uvx, uv tool run, pipx run). A tool gets an environment of its own (`own`). In 'run'
 *  the first word that isn't an option is the program, and every word after it is the program's: `then` is the two together. */
export function pyCall(tool, args, verb) {
  const out = { tool, specs: [], files: [], limits: [], urls: [], remote: [], unread: [], pre: false, ...(verb === 'add' ? { add: true } : {}) };
  const own = !!verb && verb !== 'add' && verb !== 'pip', runs = verb === 'run', pipx = tool === 'pipx';
  const VALUES = pipx ? VALUE.pipx[verb] : VALUE[tool], BARES = pipx ? BARE.pipx[verb] : BARE[tool];
  if (own) out.own = true;
  const value = (o) => (/^(?:-e|--editable|--(?:no|only)-binary)$/.test(o) ? !verb || verb === 'pip' : VALUES.has(o));
  let from = null, prog = null, local = false, env = verb === 'inject';
  /** One package a tool needs. `at`: where `name@1.2` and `name@latest` are versions; anywhere else uv reads what follows the @ as a file. */
  const need = (text, at) => {
    const t = at ? text.replace(/@latest$/, '') : text, r = !at && t.length <= 500 && /^[\w.-]+\s{0,9}(?:\[[^\]]{0,500}\])?\s{0,9}@\s*(?:\d|latest$)/.test(t) ? null : parseReq(t);
    if (!r) out.unread.push(cut(text)); else if (r.remote) out.remote.push(text); else if (r.name) out.specs.push({ ...r, raw: text, ...(t === text ? {} : { text: t }) });
  };
  const known = [...VALUES, ...BARES];
  let sub = tool === 'pip' ? null : 'install';
  const take = (o, v) => {
    if (!v) return;
    const seen = v.ok ? v.t : null;
    if (pipx && /^--(?:with|preinstall)$/.test(o)) { if (!v.ok) out.unread.push(cut(v.t)); else need(v.t, false); }
    else if (o === '--lock') out.unread.push(`${o} ${cut(v.t)}`);
    // pip's own options, handed on to it.
    else if (o === '--pip-args') {
      const r = v.ok ? pyCall('pip', [{ t: 'install', ok: true }, ...split(v.t)]) : null;
      if (!v.ok) out.urls.push('unknown');
      else if (r?.specs) { for (const k of ['specs', 'files', 'limits', 'urls', 'remote', 'unread']) out[k].push(...r[k]); if (r.pre) out.pre = true; }
    }
    else if (own && /^(?:-w|--with|--with-editable|--with-executables-from)$/.test(o)) { if (!v.ok) out.unread.push(cut(v.t)); else for (const x of listed(v.t)) need(x, false); }
    else if (runs && /^--(?:from|spec)$/.test(o)) from = v;
    // A script's own list, or what is piped in, isn't read.
    else if (o === '--with-requirements' || (own && /^(?:-r|--requirement)$/.test(o))) { for (const f of v.ok ? v.t.split(',') : [v.t]) if (!v.ok || /^(?:-|\/dev\/\S*|.*\.pyw?)$/i.test(f)) out.unread.push(cut(f)); else out.files.push({ ...v, t: f }); }
    else if (/^(?:-r|--requirements?)$/.test(o)) out.files.push(v);
    else if (/^(?:-c|--constraints?)$/.test(o)) out.limits.push(v);
    else if (/^(?:-i|--(?:index-url|extra-index-url|pypi-url|index|default-index))$/.test(o)) out.urls.push(indexSays(v.t));
    else if (/^(?:-f|--find-links)$/.test(o)) out.urls.push('private');
    else if (/^(?:-e|--editable)$/.test(o)) { const r = seen && parseReq(seen); if (!r) out.unread.push(cut(v.t)); else if (r.remote) out.remote.push(seen); }
    // Requirements from a place this doesn't read.
    else if (/^--(?:group|requirements-from-script)$/.test(o) && verb !== 'add') out.unread.push(`${o} ${cut(v.t)}`);
    else if (o === '--config-file') out.urls.push('unknown');
    else if (o === '--prerelease') out.pre = seen === 'allow';
    else if (/^(?:-p|--python|--python-version)$/.test(o) && /^\d+\.\d+(?:\.\d+)?$/.test(seen ?? '')) out.python = seen;
    // --directory moves uv there first, so its files are read from there; --project only names the project.
    else if (/^--(?:project|directory)$/.test(o)) { out.dir = v; if (o === '--directory') out.chdir = v; }
  };
  for (let i = 0, plain = false; i < args.length; i++) {
    const w = args[i], t = w.t;
    if (!plain && t === '--') { plain = true; continue; }
    if (!plain && t.startsWith('--')) {
      const eq = t.indexOf('=');
      let o = eq > 0 ? t.slice(0, eq) : t;
      // pip takes any start of an option that only one has.
      if ((tool === 'pip' || pipx) && !known.includes(o)) { const like = known.filter((k) => k.startsWith(o)); if (like.length === 1) o = like[0]; }
      if (o === '--no-index') out.urls.push('private');
      if (o === '--pre') out.pre = true;
      if (pipx && /^--(?:path|pypackages)$/.test(o)) local = true;
      if (eq > 0) take(o, { t: t.slice(eq + 1), ok: w.ok });
      else if (value(o)) take(o, args[++i]);
      else if (!BARES.has(o) && !/^--(?:editable|no-binary|only-binary|help|version)$/.test(o) && args[i + 1] && !args[i + 1].t.startsWith('-') && sub) { out.unread.push(`${cut(o)} ${cut(args[i + 1].t)}`); i++; if (runs) return out; } // what follows may be the program's
      if (/^--(?:help|version)$/.test(o)) return null;
      continue;
    }
    if (!plain && /^-[A-Za-z]/.test(t)) {
      for (let k = 1; k < t.length; k++) {
        const o = `-${t[k]}`;
        if (/^-[hV]$/.test(o)) return null;
        if (runs && !value(o) && !BARES.has(o)) { out.unread.push(cut(t)); return out; }
        if (value(o)) { take(o, k + 1 < t.length ? { t: t.slice(k + 1).replace(/^=/, ''), ok: w.ok } : args[++i]); break; }
      }
      continue;
    }
    if (sub === null) {
      sub = t;
      if (t === 'config') return args.slice(i).some((x) => /^(?:set|unset|edit)$/.test(x.t)) ? { changes: true } : null;
      if (t !== 'install' || !w.ok) return null;
      continue;
    }
    if (runs) { prog = w; out.then = [{ ...w, t: w.ok ? bareName(t) : t }, ...args.slice(i + 1)]; break; }
    if (env) { env = false; continue; } // `pipx inject ENV pkg`: a name on this machine
    if (!w.ok) { out.unread.push(cut(t)); continue; }
    if (own) { need(t, !pipx); continue; }
    const r = parseReq(t);
    if (!r) out.unread.push(cut(t));
    else if (r.remote) out.remote.push(t);
    else if (r.name) out.specs.push({ ...r, raw: t });
  }
  if (runs) {
    if (!prog) return out.unread.length ? out : null; // `uvx` alone lists what is there
    const src = from ?? prog;
    if (!src.ok) out.unread.push(cut(src.t));
    else if (local && !from) { /* a program that is here already */ }
    // Python itself, which is no package; a script, which uvx refuses.
    else if (/^(?:python|pypy)[\d.]*$/i.test(bareName(src.t))) { /* only what --with names */ }
    else if (!from && !pipx && /^[^\\/:]+\.pyw?$/i.test(src.t)) out.unread.push(cut(src.t));
    // pipx runs a file of that name here before it looks for a package (pyguard.mjs looks).
    else { need(src.t, true); if (pipx && !from && /^[\w.-]+$/.test(src.t)) out.script = src; }
  }
  return sub === null ? null : out;
}

/** The requirements of a list of strings, with a limit on how many: { specs, unread }. */
export function specsOf(reqs, limits = []) {
  const caps = new Map();
  for (const { t } of limits) { const r = parseReq(t); if (r?.name) caps.set(r.name, [...(caps.get(r.name) ?? []), ...r.spec]); }
  const specs = [], unread = [];
  for (const x of reqs) {
    const r = parseReq(x.t);
    if (!r) unread.push(x.file ? plainSource(x.t) || "a line that isn't a package" : cut(x.t)); else if (r.name) specs.push({ ...r, raw: x.raw ?? x.t, file: x.file });
  }
  // A constraint names no package to install: it narrows the ones that are.
  return { specs: specs.map((s) => (caps.has(s.name) && !pinned(s.spec) ? { ...s, spec: [...s.spec, ...caps.get(s.name)] } : s)), unread };
}
export const SPECS_MAX = 300;
