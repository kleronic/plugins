// What the project's own source files import, for the check of the finished app (finish.mjs). It all stays on this machine: this file has
// no network in it, and what it returns is only compared with the project's package lists. One wrong "you forgot this package" costs
// more than one missed, so whatever may have another explanation is passed over: standard library, files of the project, aliases,
// workspaces, types, imports inside a function, a condition or a try, tests, examples and config files, and names that aren't
// well-known packages. Nothing here is run, and it stops after a fixed number of files and a fixed time.
import { readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, join, relative, sep } from 'node:path';
import { jsonc } from './lockfiles.mjs';
import { LIST, NOT_OURS } from './finish-state.mjs';
import { isPublicName } from './public-names.mjs';
import { CONFIG_MAX, readPlain, real } from './safe.mjs';

const FILES_MAX = 6000, SOURCES_MAX = 800, SOURCE_MAX = 512 << 10;
/** Source that isn't the app: a package only a test or an example needs is often left to the reader, or comes with the test runner. */
const ASIDE = /(?:^|[\\/])(?:tests?|__tests__|testdata|__mocks__|mocks?|spec|specs|e2e|cypress|playwright|fixtures?|__fixtures__|examples?|samples?|demos?|docs?|templates?|scaffold|stubs?|notebooks?|scripts?|tools?|bench(?:marks?)?|migrations|public|static|assets|(?:__)?generated(?:__)?|gen|playgrounds?|sandbox|supabase|functions)[\\/]/i;
const JS = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/, PAGE = /\.(?:vue|svelte|astro)$/, NOT_APP = /(?:\.d\.[cm]?ts|\.(?:test|spec|stories|story|config|setup|mock|min|bundle)\.[cm]?[jt]sx?)$|(?:^|[\\/])(?:conftest|setup|noxfile|tasks|fabfile|test_[^\\/]*|[^\\/]*_test)\.py$/;

/** Every file and folder name of the project, or null when there are too many to look through: then nothing can be said for sure. */
export function sources(top, ms = 700) {
  const until = Date.now() + ms, at = real(top), files = [], names = new Set(), todo = [at];
  let seen = 0;
  for (let n = 0; n < todo.length; n++) {
    let kids = [];
    try { kids = readdirSync(todo[n], { withFileTypes: true }); } catch { return null; }
    if ((seen += kids.length) > FILES_MAX || Date.now() > until) return null;
    for (const k of kids) {
      // A package copied in is imported by the name of its folder.
      if (k.isDirectory() && /^(?:vendors?|third_party)$/.test(k.name)) try { for (const x of readdirSync(join(todo[n], k.name))) { names.add(x.replace(/\.[^.]+$/, '')); seen++; } } catch { return null; }
      if (k.isDirectory()) { names.add(k.name); if (!k.name.startsWith('.') && !NOT_OURS.has(k.name)) todo.push(join(todo[n], k.name)); }
      // A link may be anything: only its name counts.
      else { names.add(k.name.replace(/\.[^.]+$/, '')); if (k.isFile()) files.push(join(todo[n], k.name)); }
    }
  }
  return { top: at, files, names, until };
}
/** Folders that say themselves they are a copy, not the app: `old`, `src-backup`, `app copy`. An archive, a reference or something legacy
 *  only at the top of the project: deeper it may be a page of the site (`app/archive`), as `src/copy` holds a site's words. */
const COPY = /(?:^|[-_. ])(?:old|bak|backups?|deprecated)(?:$|[-_. \d])|[-_. ]cop(?:y|ies)(?:$|[-_. \d(])|^cop(?:y|ies)[-_ ]of\b/i, ASIDE_AT_TOP = /(?:^|[-_. ])(?:archived?|archives|references?|legacy)(?:$|[-_. \d])/i;
export const isCopy = (top, f) => relative(top, dirname(f)).split(sep).some((d, i) => COPY.test(d) || (i === 0 && ASIDE_AT_TOP.test(d)));
const ours = (s, f) => { const r = relative(s.top, f); return !NOT_APP.test(f) && !ASIDE.test(r.includes(sep) ? r : ''); };

// ---------- JavaScript and TypeScript ----------

/** The longest regular expression looked for the end of, and the most text one import takes once its braces are emptied. Every reader here
 *  is linear in the file: what it reads may have been written to hold it up. */
const REGEX_MAX = 500, IMPORT_MAX = 400;
/** The text with comments, templates and regular expressions blanked, and only what is outside every bracket kept: the imports a file
 *  can't do without. Strings stay. null when a string or a bracket doesn't close, as then what is code can't be told. */
export function outside(text) {
  let out = '', depth = 0, last = '';
  // Up to where a quote is known not to close, so a line full of them is read once and not once for each.
  const open = { "'": 0, '"': 0 };
  for (let i = 0; i < text.length; i++) {
    const c = text[i], two = text.slice(i, i + 2);
    if (two === '//' || (i === 0 && two === '#!')) { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (two === '/*') { const e = text.indexOf('*/', i + 2); if (e < 0) return null; i = e + 1; out += ' '; continue; }
    if (c === '"' || c === "'") {
      let j = i < open[c] ? open[c] : i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      // An apostrophe in the words of a page: not a string.
      if (i < open[c] || text[j] !== c) { open[c] = Math.max(open[c], j); if (depth) continue; return null; }
      if (!depth) out += text.slice(i, j + 1);
      i = j; last = c; continue;
    }
    if (c === '`') {
      // A template may hold code that holds templates.
      const ends = ['`'];
      for (i++; i < text.length && ends.length; i++) {
        const t = ends.at(-1);
        if (text[i] === '\\') { i++; continue; }
        if (t === '`') { if (text[i] === '`') ends.pop(); else if (text[i] === '$' && text[i + 1] === '{') { ends.push('{'); i++; } } else if (text[i] === '`') ends.push('`'); else if (text[i] === '{') ends.push('{'); else if (text[i] === '}') ends.pop();
      }
      if (ends.length) return null;
      i--; last = '`'; continue;
    }
    // `</p>` and `<br />` are markup.
    if (c === '/' && text[i + 1] !== '>' && (/^[(,=:[!&|?{;+\-*%>~^]?$/.test(last) || /\b(?:return|typeof|case)\s*$/.test(text.slice(Math.max(0, i - 12), i)))) {
      let j = i + 1, set = false;
      for (; j < text.length && j - i < REGEX_MAX && text[j] !== '\n' && (set || text[j] !== '/'); j++) { if (text[j] === '\\') j++; else if (text[j] === '[') set = true; else if (text[j] === ']') set = false; }
      if (text[j] === '/') { i = j; last = ')'; continue; }
    }
    if ('({['.includes(c)) { if (!depth) out += c; depth++; } else if (')}]'.includes(c)) { if (--depth < 0) return null; if (!depth) out += c; } else if (!depth) out += c;
    if (!/\s/.test(c)) last = c;
  }
  return depth ? null : out;
}
/** The specifiers a file can't start without. What is inside `{ }` is gone from `outside`, so an import of types only is told from the text. */
export function jsImports(text) {
  const kept = outside(text), out = new Set();
  if (kept === null) return out;
  const types = new Set();
  for (const m of text.matchAll(/^[ \t]*(?:import|export)\s*\{([^{}]*)\}\s*from\s*(['"])([^'"\n]+)\2/gm)) if (m[1].trim() && m[1].split(',').every((x) => !x.trim() || /^type\s/.test(x.trim()))) types.add(m[3]);
  const TYPE = `(?!\\s+type\\b(?!\\s*(?:,|from\\s*['"])))`;
  const one = new RegExp(`^(?:import${TYPE}\\s*[\\w$*\\s,{}]*?\\bfrom\\s*|import\\s*|export${TYPE}\\s*(?:\\*(?:\\s*as\\s+[\\w$]+)?|\\{\\s*\\})\\s*from\\s*)(['"])([^'"\\n]+)\\1`);
  for (const m of kept.matchAll(/^[ \t]*(?=(?:im|ex)port\b)/gm)) { const at = m.index + m[0].length, x = one.exec(kept.slice(at, at + IMPORT_MAX)); if (x) out.add(x[2]); }
  // `outside` drops what brackets hold, `require('x')` too: read it from the text, on a line of its own at the margin.
  for (const m of text.matchAll(/^(?:(?:const|let|var)\s+(?:[\w$]+|\{[^{}]*\})\s*=\s*)?require\(\s*(['"])([^'"\n]+)\1\s*\)/gm)) if (new RegExp(`^(?:(?:const|let|var)\\s+(?:[\\w$]+|\\{\\s*\\})\\s*=\\s*)?require\\(`, 'm').test(kept)) out.add(m[2]);
  for (const t of types) out.delete(t);
  return out;
}
/** The code of a .vue, .svelte or .astro file: its script parts and, in Astro, what stands between the two lines of dashes at the top. What
 *  is commented out of the page is left out. Goes through the text once. */
export function scriptsIn(text, file) {
  const out = [];
  let rest = text.replace(/^\uFEFF/, '');
  if (/\.astro$/.test(file)) {
    const m = /^\s{0,200}---[ \t]{0,20}\r?\n/.exec(rest), end = m ? rest.indexOf('\n---', m[0].length - 1) : -1;
    if (m && end < 0) return '';
    if (m) { out.push(rest.slice(m[0].length, end)); rest = rest.slice(end + 4); }
  }
  const low = rest.toLowerCase();
  for (let at = 0; ;) {
    const s = low.indexOf('<script', at), c = low.indexOf('<!--', at);
    if (s < 0) break;
    if (c >= 0 && c < s) { const e = low.indexOf('-->', c); if (e < 0) break; at = e + 3; continue; }
    const open = low.indexOf('>', s), end = low.indexOf('</script', open);
    if (open < 0 || end < 0) break;
    const tag = low.slice(s, open).slice(0, 1000);
    if (/^<script(?:\s|$)/.test(tag) && !/\s(?:src|is:inline)\b/.test(tag) && !/\btype\s*=\s*(?!["']?(?:module|text\/(?:java|type)script|application\/javascript))/.test(tag)) out.push(rest.slice(open + 1, end));
    at = end + 8;
  }
  return out.join('\n;\n');
}
/** Each script by itself: one that can't be read says nothing of the others. */
const pageImports = (text, f) => new Set(scriptsIn(text, f).split('\n;\n').flatMap((x) => [...jsImports(x)]));
const BUILTIN = new Set([...builtinModules, 'test', 'sqlite', 'sea', 'bun']);
/** The package a specifier names, or null for a file, an alias or something the runtime has. */
export function packageOf(spec) {
  const m = /^(@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*|[a-z0-9][\w.-]*)(?:\/[^:]*)?$/.exec(spec);
  return !m || BUILTIN.has(m[1]) ? null : m[1];
}
/** Files that can send a name somewhere other than node_modules. */
const BUNDLER = /^(?:\.babelrc(?:\.\w+)?|\.swcrc|babel\.config\.json|[\w.-]+\.config\.[cm]?[jt]s|webpack[\w.-]*\.[cm]?[jt]s|config-overrides\.js)$/;
/** Names a build setting could send elsewhere, in any folder of the project: what tsconfig's `paths` say, and every word of a bundler's
 *  own file that also speaks of aliases or of packages left out of the bundle. null when a page's import map, or a setting that can't be
 *  read, could send any of them. */
function aliases(s) {
  if (s.names.has('importmap') || s.names.has('import_map')) return null;
  const texts = [], base = new Set();
  let left = 300;
  for (const f of s.files) {
    const k = basename(f), ts = /^[tj]sconfig[\w.-]*\.json$/.test(k), page = /\.html?$/.test(k);
    if (!ts && !page && !BUNDLER.test(k)) continue;
    if (--left < 0 || Date.now() > s.until) return null;
    const t = readPlain(f, CONFIG_MAX);
    // A page too big to be one that starts an app.
    if (typeof t !== 'string') { if (page) continue; return null; }
    if (ts) {
      let j; try { j = JSON.parse(jsonc(t.replace(/^\uFEFF/, ''))); } catch { return null; }
      for (const key of Object.keys(j?.compilerOptions?.paths ?? {})) base.add(key);
    } else if (page) { if (/importmap/i.test(t)) return null; } else if (/alias|external|fallback|shared|resolver/i.test(t)) texts.push(t);
  }
  const all = [...base].slice(0, 2000);
  return (name, spec) => all.some((p) => (p.endsWith('*') ? spec.startsWith(p.slice(0, -1)) : p === spec || p === name))
    || texts.some((t) => t.includes(`'${name}'`) || t.includes(`"${name}"`) || t.includes(`\`${name}\``) || t.includes(`^${name}`) || (/^[\w$]+$/.test(name) && new RegExp(`\\b${name}\\s{0,20}:`).test(t)));
}
/** Folders a function in the cloud lives in: AWS brings its own SDK to what runs there, so leaving it off the list is the usual way. */
const inCloud = (s) => ['serverless', 'samconfig', 'template', 'cdk', 'sst.config', 'chalicelib', 'zappa_settings'].some((x) => s.names.has(x));

/** Well-known packages the source imports: [{ name, file, dir }], `dir` the nearest folder with a package.json. */
export function jsUsed(s, skip = () => false) {
  const lists = new Set(s.files.filter((f) => basename(f) === 'package.json').map(dirname)), out = new Map(), declared = new Set(), found = [];
  // A folder that is Deno's has its own way to name packages.
  const deno = new Set(s.files.filter((f) => /^deno\.(?:jsonc?|lock)$/.test(basename(f))).map(dirname));
  const nearest = (f) => { for (let d = dirname(f); d.startsWith(s.top); d = dirname(d)) if (deno.has(d)) return null; else if (lists.has(d)) return d; return null; };
  let n = 0, cloud = inCloud(s);
  for (const f of s.files) {
    if (!JS.test(f)) continue;
    const own = ours(s, f), dts = /\.d\.[cm]?ts$/.test(f);
    if (!own && !dts) continue;
    if (++n > SOURCES_MAX || Date.now() > s.until) return [];
    const text = readPlain(f, SOURCE_MAX);
    if (typeof text !== 'string') continue;
    for (const m of text.matchAll(/^[ \t]*declare\s+module\s+['"]([^'"\n]+)['"]/gm)) declared.add(m[1]);
    cloud ||= /\bexports\.handler\b|\bexport\s+(?:const|(?:async\s+)?function)\s+handler\b/.test(text);
    const dir = own && nearest(f);
    if (dir && !skip(f)) for (const spec of PAGE.test(f) ? pageImports(text, f) : jsImports(text)) found.push({ spec, file: f, dir });
  }
  let alias;
  for (const { spec, file, dir } of found) {
    const name = packageOf(spec);
    if (!name || !isPublicName(name) || declared.has(spec) || declared.has(name) || s.names.has(name.split('/')[0]) || (cloud && name.startsWith('@aws-sdk/')) || out.has(`${dir}\0${name}`)) continue;
    if (alias === undefined) alias = aliases(s);
    if (!alias) return [];
    if (!alias(name, spec)) out.set(`${dir}\0${name}`, { name, file, dir });
  }
  return [...out.values()];
}

// ---------- Python ----------

/** Modules an app imports by choice, and the packages that carry them, the usual one first. Only these are ever said to be missing:
 *  a module that mostly comes with another package (starlette, click, urllib3) or with the place it runs (streamlit) is left out. */
export const MODULES = Object.fromEntries(`fastapi flask django requests httpx aiohttp uvicorn gunicorn hypercorn sqlalchemy sqlmodel alembic asyncpg aiosqlite psycopg pymongo motor redis celery
  stripe openai anthropic boto3 pandas numpy matplotlib seaborn plotly scipy gradio selenium playwright pypdf pdfplumber reportlab openpyxl lxml feedparser schedule apscheduler tenacity loguru typer
  flask_cors:flask-cors flask_login:flask-login flask_sqlalchemy:flask-sqlalchemy flask_migrate:flask-migrate flask_wtf:flask-wtf rest_framework:djangorestframework corsheaders:django-cors-headers environ:django-environ
  whitenoise dj_database_url:dj-database-url bs4:beautifulsoup4 PIL:pillow yaml:pyyaml dotenv:python-dotenv sklearn:scikit-learn cv2:opencv-python,opencv-python-headless,opencv-contrib-python,opencv-contrib-python-headless
  jwt:pyjwt jose:python-jose passlib bcrypt argon2:argon2-cffi psycopg2:psycopg2-binary,psycopg2 docx:python-docx pptx:python-pptx fitz:pymupdf PyPDF2:pypdf2 telegram:python-telegram-bot discord:discord-py,py-cord supabase twilio
  sendgrid resend pydantic_settings:pydantic-settings langchain tiktoken qrcode markdown nltk spacy torch transformers`.split(/\s+/).map((x) => { const [m, d] = x.split(':'); return [m, (d ?? m).split(',')]; }));
/** Python text without what its strings say and its comments, line by line, so a docstring's example is never read as code. */
export function pyCode(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c !== '"' && c !== "'") { out += c; continue; }
    const three = text.slice(i, i + 3) === c.repeat(3), end = three ? c.repeat(3) : c;
    let j = i + end.length;
    while (j < text.length && !text.startsWith(end, j) && (three || text[j] !== '\n')) j += text[j] === '\\' ? 2 : 1;
    if (!text.startsWith(end, j)) return null;
    // What a string holds is dropped, but one short word is kept for `__name__ == '__main__'`.
    out += `${c}${text.slice(i + end.length, j) === '__main__' ? '__main__' : ''}${c}`;
    i = j + end.length - 1;
  }
  return out;
}
/** The modules a file can't start without: imports at the margin, and those a file run by itself does first (`if __name__ == ...`). */
export function pyImports(text) {
  const code = pyCode(text.replace(/\r\n?/g, '\n')), out = new Set();
  // A script that carries its own list (PEP 723).
  if (code === null || /^# \/\/\/ script/m.test(text)) return out;
  const flat = code.replace(/\\\n/g, ' '), main = /^if __name__ == ["']__main__["']:[ \t]*\n((?:[ \t]+(?:import|from) [^\n]*\n|[ \t]*\n)+)/m.exec(flat)?.[1] ?? '';
  for (const raw of [...flat.split('\n'), ...main.split('\n').map((x) => x.trim())]) {
    const line = raw.replace(/\s+/g, ' ');
    const a = /^import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)\s*;?\s*$/.exec(line), b = /^from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line);
    for (const m of a ? a[1].split(',') : b ? [b[1]] : []) out.add(m.trim().split(/[.\s]/)[0]);
  }
  return out;
}
const SERVERS = { uvicorn: 'uvicorn', gunicorn: 'gunicorn', hypercorn: 'hypercorn', daphne: 'daphne', 'waitress-serve': 'waitress', granian: 'granian', streamlit: 'streamlit' };
/** The server a line starts, when it is plainly that: `uvicorn main:app`, `python -m uvicorn main:app`, `streamlit run app.py`. */
export function serverIn(line) {
  const t = line.trim().replace(/^(?:[$>%]\s+|web:\s*|(?:CMD|ENTRYPOINT|exec)\s+)+/, '').replace(/^\[(.*)\]$/, (_, x) => x.replace(/["',]+\s*["']?/g, ' ')).trim()
    .replace(/^(?:\w+=\S*\s+)+/, '').replace(/^(?:(?:uv|poetry|pdm|pipenv)\s+run\s+)?(?:python3?\s+-m\s+)?/, '');
  const m = /^([a-z][a-z-]*)\s+(.*)$/.exec(t);
  if (!m || !Object.hasOwn(SERVERS, m[1])) return null;
  return (m[1] === 'streamlit' ? /^run\s+\S+\.py\b/ : /(?:^|\s)[A-Za-z_][\w.]*:[A-Za-z_]\w*(?:\(\))?(?:\s|$|`)|(?:^|\s)[A-Za-z_]\w*\.wsgi(?:\s|$)/).test(m[2].replace(/["']/g, '')) ? SERVERS[m[1]] : null;
}
const STARTS = /^(?:Procfile|(?:[\w-]+\.)?Dockerfile|README(?:\.\w+)?|start\.sh|run\.sh|entrypoint\.sh)$/i;

/** Files read only for what they install. */
const INSTALLS = /^(?:[\w.-]*compose[\w.-]*\.ya?ml|Makefile|[Jj]ustfile|Taskfile\.ya?ml|render\.yaml|[\w.-]+\.(?:sh|ps1|bat))$/;
/** Other ways to keep a list, none of them read here: with one in the project, nothing is known to be missing. */
const OTHER_LIST = /^(?:[\w.-]*(?:conda|environment)[\w.-]*\.ya?ml|env[\w-]*\.ya?ml|pixi\.toml|(?:flake|shell|default)\.nix|devbox\.json|apt\.txt|packages\.txt)$/i;
/** Images with nothing of Python's packages in them: any other may bring some. */
const PLAIN_IMAGE = /^(?:docker\.io\/|mirror\.gcr\.io\/|public\.ecr\.aws\/docker\/)?(?:library\/)?(?:python|debian|ubuntu|alpine|node|nginx|scratch|busybox)(?:[:@]\S*)?$|^ghcr\.io\/astral-sh\/uv(?:[:@]\S*)?$|^gcr\.io\/distroless\/\S+$/i;
/** Whether every image a Dockerfile starts from is one of those, or one of its own stages. */
function plainImage(text) {
  const stages = new Set();
  for (const l of text.split(/\r?\n/)) {
    const m = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(l.slice(0, 500));
    if (!m) continue;
    if (!PLAIN_IMAGE.test(m[1]) && !stages.has(m[1].toLowerCase())) return false;
    if (m[2]) stages.add(m[2].toLowerCase());
  }
  return true;
}
/** Whether a line installs packages: the tool's name, and further on what it is told to do. */
const installsIn = (l) => { const at = l.search(/\b(?:pip3?|uv|pipx|poetry|conda|mamba|apt(?:-get)?|apk|brew)\b/); return (at >= 0 && /\b(?:install|add|with|tool)\b/.test(l.slice(at))) || /\buvx\b/.test(l); };

/** Python packages the source imports or a start line runs: [{ name (the package), any (all that would do), file, how, dir }]. */
/** What Streamlit needs itself. It is left out of many lists, as its own cloud has it (above), and these then come with it. */
const WITH_STREAMLIT = new Set(['altair', 'gitpython', 'numpy', 'packaging', 'pandas', 'pillow', 'protobuf', 'pyarrow', 'requests', 'tenacity', 'toml', 'tornado', 'watchdog']);
export function pyUsed(s, lists, skip = () => false) {
  const home = (f) => (/[\\/]requirements$/.test(dirname(f)) ? dirname(dirname(f)) : dirname(f)), dirs = new Set(lists.map(home)), out = new Map();
  if (!dirs.size || s.files.some((f) => OTHER_LIST.test(basename(f)))) return [];
  // A folder with a list nobody read, or with a list of another kind, answers for its own files.
  const known = new Set(lists), apart = new Set(s.files.filter((f) => /^(?:setup\.(?:py|cfg)|Pipfile)$/.test(basename(f)) || (LIST.test(basename(f)) && basename(f) !== 'package.json' && !known.has(f))).map(home));
  const nearest = (f) => { for (let d = dirname(f); d.startsWith(s.top); d = dirname(d)) if (apart.has(d)) return null; else if (dirs.has(d)) return d; return null; };
  let n = 0, installed = '', cloud = inCloud(s), lit = false;
  const add = (any, f, how, module) => { const dir = nearest(f); if (dir && !out.has(any[0])) out.set(any[0], { name: any[0], any, file: relative(s.top, f).split(sep).join('/'), how, dir, module }); };
  const read = s.files.filter((f) => (STARTS.test(basename(f)) || INSTALLS.test(basename(f)) || /Dockerfile/i.test(basename(f))) && !ASIDE.test(relative(s.top, f).replace(/^(?:.*[\\/])?(?:scripts?|tools?)[\\/]/, '')));
  if (read.length > 60) return [];
  for (const f of read) {
    const text = readPlain(f, CONFIG_MAX);
    // It may install what looks missing.
    if (typeof text !== 'string' || Date.now() > s.until) return [];
    if (/Dockerfile/i.test(basename(f)) && !plainImage(text)) return [];
    // A Space on Hugging Face says in its readme which of these it comes with.
    if (/^---\r?\n(?:[^\n]*\n){0,40}?sdk:\s*(?:gradio|streamlit)\b/.test(text)) installed += ' gradio streamlit';
    // A package a start file or the readme installs by itself is taken care of.
    for (const l of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) if (installsIn(l)) installed += ` ${l.toLowerCase()}`;
    if (!STARTS.test(basename(f)) || ASIDE.test(relative(s.top, f))) continue;
    // A readme often names a server for production that nobody has chosen yet: only one the app can't start without counts there.
    for (const l of text.split(/\r?\n/)) { const server = serverIn(l); if (server && !(/^README/i.test(basename(f)) && /^(?:gunicorn|waitress)$/.test(server))) add([server], f, 'start'); }
  }
  for (const f of s.files) {
    if (!f.endsWith('.py') || !ours(s, f) || skip(f)) continue;
    if (++n > SOURCES_MAX || Date.now() > s.until) return [];
    const text = readPlain(f, SOURCE_MAX);
    if (typeof text !== 'string') continue;
    cloud ||= /^(?:async )?def \w*handler\(\s*_?event\b/m.test(text);
    // Google's functions run on Flask without anyone listing it.
    const google = /\bfunctions_framework\b/.test(text);
    const mods = [...pyImports(text)];
    lit ||= mods.includes('streamlit');
    for (const m of mods) if (Object.hasOwn(MODULES, m) && !s.names.has(m) && !(google && m === 'flask')) add(MODULES[m], f, 'import', m);
  }
  installed = installed.replace(/_/g, '-');
  // `python3-opencv` from the system's own packages is cv2 all the same.
  const system = [...installed.matchAll(/\bpython3?-([a-z0-9-]{2,40})/g)].map((m) => m[1]);
  return [...out.values()].filter((x) => !(cloud && x.name === 'boto3') && !(lit && WITH_STREAMLIT.has(x.name)) && !x.any.some((d) => new RegExp(`(?<![\\w-])${d}(?![\\w-])`).test(installed) || system.some((y) => d.includes(y) || y === x.module?.toLowerCase())))
    .map(({ module, ...x }) => x);
}
