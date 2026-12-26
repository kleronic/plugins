// What the files beside a project's package lists say about where its packages come from. The install guard, the session card and the
// check of the finished app all ask, before a name in a list leaves this machine.
import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { KEPT } from './finish-state.mjs';
import { indexSays } from './python.mjs';
import { CONFIG_MAX, inProject, kindOf, MANIFEST_MAX, projectTop, readJson, readPlain, real, there, up } from './safe.mjs';

/** Beside the lists and in the setup folders every small text file is read, whatever its name (26 Dec: a list of names always missed one),
 *  but for these: source code, pictures, archives and data, lockfiles, prose, and the files another reader asks about by their own rules. */
const NOT_SETUP = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|markdown|rst|adoc|html?|css|s[ac]ss|less|pyi?|ipynb|rb|go|rs|java|kts?|swift|c|cc|cpp|h|hpp|cs|php|dart|ex|exs|lua|sql|prisma|graphql|proto|map|snap|patch|diff|log|tsbuildinfo|csv|tsv|jsonl|lock|lockb|sum|png|jpe?g|gif|svg|ico|icns|webp|avif|woff2?|ttf|otf|eot|zip|t?gz|bz2|xz|tar|jar|whl|pdf|mp[34]|webm|wasm|node|exe|dll|so|dylib|db|sqlite3?|pem|crt|key|p12)$|^(?:(?:readme|licen[cs]e|copying|notice|authors|contributors|contributing|changelog|changes|history|security|code_of_conduct|codeowners|todo|cname)(?:[.-].*)?|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|pyproject\.toml|[\w.-]*(?:requirements|constraints)[\w.-]*\.(?:txt|in)|\.npmrc|\.yarnrc(?:\.ya?ml)?|\.?bunfig\.toml|uv\.toml|poetry\.toml|\.env(?:\..*)?|[\w.-]*\.env|\.netrc|\.pypirc|\.DS_Store|\.eslintcache|\.stylelintcache)$/i;
/** One of those left out for its size alone says nothing: data. Any other may be setup. */
const DATA = /\.(?:json5?|txt|xml|dat|ya?ml|toml|geojson)$/i;
/** Folders beside the lists whose name starts with a dot hold a tool's settings (.woodpecker, .husky), but for those that hold what it built or fetched. */
const isSetupDir = (n) => /^\.[\w-]/.test(n) && n !== '.github' && !KEPT.test(n) && !/^\.(?:vscode|idea|vs|storybook|pnpm|bun|npm|gradle|terraform|serverless|wrangler|astro|docusaurus|vitepress|contentlayer|velite|sst|data|tmp|temp|coverage|nyc_output|ipynb_checkpoints|nx|open-next|firebase|dart_tool)$/.test(n);
/** Files that may name another index or registry, read whatever their size or ending says: what builds the image, runs in CI or installs for the team. */
const SETUP = /^(?:[\w.-]*(?:Dockerfile|Containerfile)[\w.-]*|[\w.-]*compose[\w.-]*\.ya?ml|(?:GNU)?makefile|[\w.-]+\.mk|justfile|taskfile\.ya?ml|Pipfile|pip\.(?:conf|ini)|[\w.-]+\.(?:sh|ps1|bat|cmd)|\.gitlab-ci\.yml|[\w.-]*(?:pipelines?|cloudbuild|buildspec|render)[\w.-]*\.ya?ml|(?:tox|setup)\.(?:ini|cfg)|noxfile\.py|Jenkinsfile[\w.-]*|README(?:\.\w+)?)$/i;
/** In a folder kept for setup, also what it copies into an image or a runner, and an action's own steps. */
const COPIED = /^(?:\.npmrc|\.yarnrc(?:\.ya?ml)?|\.?bunfig\.toml|uv\.toml|action\.ya?ml)$/i;
/** Folders where every file is setup, whatever its name, but for pictures and archives. */
const ALL = /[\\/](?:\.github[\\/]workflows|\.circleci|\.devcontainer|\.gitlab|\.buildkite|\.azure-pipelines)(?:[\\/]|$)/, NOT_TEXT = /\.(?:png|jpe?g|gif|svg|ico|webp|woff2?|ttf|zip|t?gz|tar|pdf|mp4)$/i;
/** GitHub reads no folder inside .github/workflows, so that one is flat. */
const FLAT = '.github/workflows', DEEP = ['.github/actions', '.circleci', '.gitlab', '.buildkite', '.azure-pipelines', '.devcontainer', '.docker', 'docker', 'deploy', 'ci', 'scripts', 'bin'];
const DEPTH = 4, FOLDERS_MAX = 500, FILES_MAX = 1000;
/** A tool's own folder (.claude, .agents) can hold whole copies of a project, and says little about its packages: it is looked through to
 *  the same depth and to this many folders and files, and what is past that doesn't make the project one that is too big to tell. */
const TOOL_FOLDERS = 200, TOOL_FILES = 400, COPIES = /[\\/]\.\w+[\\/]worktrees$/;

/** Any mention of a registry that is set, given or named by address, and the hosts of those that companies run. What follows it has to be
 *  plainly public npm or PyPI; anything else, a variable too, means "may be private" (26 Dec: each rule that tried to tell a harmless
 *  mention from the rest let another file through). What makes that bearable is the list in best-known.txt. */
const HOSTED = 'codeartifact|artifactory|jfrog|nexus|verdaccio|cloudsmith|gemfury|(?<!badge\\.)fury\\.io|pkgs\\.dev\\.azure|pkgs\\.visualstudio|npm\\.pkg\\.github|-(?:npm|python)\\.pkg\\.dev|packages/(?:npm|pypi)\\b|devpi|pypiserver';
const JS = new RegExp(`registry[-_]?(?:url|server|host|uri)?["']?\\]? ?(?:[=:]|\\?=)|registry[-_](?:url|server)|(?:^|[^\\w-])npm_registry\\w*|(?:npm|yarn|bun|pnpm)_config_\\w{0,30}registry|\\b(?:set|config|c)\\b(?=.{0,60}registry)|--\\S{0,60}registry|\\bregistry ?["']?https?:|npmRegistryServer|${HOSTED}`, 'gi');
const PY = new RegExp(`index[-_]?url|extra[-_]?index|find[-_]links|default[-_]index|(?:PIP|UV)_\\w{0,30}INDEX|--index\\b|(?:^|\\s)-i[ =]?["']?(?:https?:|[$%{])|\\b(?:set|config)\\b(?=.{0,60}\\bindex\\b)|${HOSTED}`, 'gi');
const NPMJS = /^(?:https?:)?\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/;
const address = (t) => { const at = t.indexOf('//'); if (at < 0 || /[$%;|]/.test(t.slice(0, at))) return undefined; const head = /https?:$/i.exec(t.slice(0, at))?.[0] ?? ''; return head + /^[^\s"',;)`<>\\]*/.exec(t.slice(at))[0]; };
/** Whether any mention in a line names somewhere else. Each is held to the first address after it, with no variable and no other command
 *  between the two, so a public address elsewhere in the line doesn't speak for it. One further on than any
 *  command puts it isn't looked for (26 Dec: a 200 KB line held a session for minutes). */
const NEAR = 2000;
const elsewhere = (line, re, isPublic, not) => [...line.matchAll(re)].some((m) => { if (not?.(m)) return false; const rest = line.slice(m.index, m.index + NEAR); return !isPublic(address(rest.split(' && ')[0]), rest.length < NEAR ? rest.slice(m[0].length) : ''); });
/** Where container images are kept: no package manager installs from there. Only where the address is what the mention is set to, on a line with no package tool. */
const IMAGES = /^["'\s=:]*(?:https?:\/\/)?(?:ghcr\.io|(?:[\w-]+\.)*docker\.(?:io|com)|quay\.io|(?:[\w-]+\.)?gcr\.io|[\w-]+-docker\.pkg\.dev|public\.ecr\.aws|[\w.-]+\.dkr\.ecr\.[\w-]+\.amazonaws\.com|[\w-]+\.azurecr\.io|registry\.gitlab\.com)(?::\d+)?(?:\/[\w./-]*)?["']?\s*(?:#.*)?$/i;
const TOOL = /\b(?:npm|pnpm|yarn|bun|npx|pnpx|bunx|corepack|pip3?|pipx|uvx?|poetry|npmrc|yarnrc)\b|npm_|yarn_|bun_/i;
const jsElsewhere = (line) => { let tool; return elsewhere(line, JS, (u, rest) => NPMJS.test(u ?? '') || (IMAGES.test(rest) && !(tool ??= TOOL.test(line)))); };
/** `-i` is no index where the command it belongs to is plainly one of these (`ffmpeg -i "$x"`, `curl -i https://`) and nothing on the line has to do
 *  with pip or uv. Everywhere else it counts, a variable or a name not known here too (26 Dec: a list of what makes it an index let 48 of 77 files
 *  through). Far into a line, or past its 20th, it isn't looked into. */
const OTHER_I = /(?:^|[;&|(]|\brun:)\s?(?:- |\$ )?(?:@|sudo )?(?:(?:ffmpeg|ffprobe|curl|scp|rsync|sed|perl)\s[^;&|()`]*|ssh\s[^;&|()`'"]*)$/i, PIPS = /pip(?!e)|(?<![a-z])uvx?(?![a-z])|poetry|(?<![a-z])pdm(?![a-z])|install/i;
const pyElsewhere = (line) => { let pip, n = 0; return elsewhere(line, PY, (u) => indexSays(u) === 'public', (m) => /^\s?-i/.test(m[0]) && n++ < 20 && m.index < 300 && OTHER_I.test(line.slice(0, m.index + 1)) && !(pip ??= PIPS.test(line))); };
/** Dependabot is told of a private registry in blocks of `type:` and `url:`; those of npm and Python packages count, and images don't. */
const dependabot = (text) => {
  const out = { js: false, py: false }, lines = text.split(/\r?\n/), from = lines.findIndex((l) => /^["']?registries["']?\s*:/.test(l)), blocks = [];
  if (from < 0) return out;
  if (/[{&*]/.test(lines[from])) return { js: true, py: true };
  let deep = null;
  for (const l of lines.slice(from + 1)) {
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const n = l.search(/\S/);
    if (!n) break;
    deep ??= n;
    if (n <= deep) blocks.push(l); else blocks[blocks.length - 1] += `\n${l}`;
  }
  for (const b of blocks) {
    const url = /\burl["']?\s*:\s*["']?([^\s"',}]+)/.exec(b)?.[1];
    if (/npm-registry/.test(b) && !NPMJS.test(url ?? '')) out.js = true;
    if (/python-index/.test(b) && indexSays(url) !== 'public') out.py = true;
  }
  return out;
};
/** `registry: ${{ env.REGISTRY }}` in a step that only signs in to, tags or pushes an image: nothing installs from there. That one line, in a step
 *  of one of three actions by Docker and with no command of its own; every other line is read as it was. */
const imageSteps = (text) => {
  const lines = text.split(/\r?\n/), indent = (l) => l.search(/\S/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*- /.test(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > indent(lines[i]))) end++;
    const step = lines.slice(i, end);
    if (step.some((l) => /^\s*(?:- )?["']?uses["']?: *["']?docker\/(?:login|build-push|metadata)-action@/.test(l)) && !step.some((l) => /\brun["']?\s*:/.test(l))) for (let j = i; j < end; j++) if (/^\s*registry: *\$\{\{ *env\.\w+ *\}\}\s*$/.test(lines[j])) lines[j] = '';
  }
  return lines.join('\n');
};
const scriptSays = (dir) => Object.values(readJson(join(dir, 'package.json'))?.scripts ?? {}).some((s) => typeof s === 'string' && (s.length > 20_000 || s.split(/\n/).some(jsElsewhere)));

/** Whether any of them says so: { py, js }. What can't be read, or is more than is looked through, may say anything. The guard asks the
 *  person then; where nobody can be asked, only well-known names are looked up. `big`: there was more than is looked through. */
export function saysElsewhere(top, dirs) {
  const out = { py: false, js: false }, all = { py: true, js: true }, big = { py: true, js: true, big: true }, seen = new Set(), todo = [];
  const add = (d, deep = -1, tool = false) => { const at = real(d); if (!seen.has(at)) { seen.add(at); todo.push([d, deep, tool]); } };
  // The folders that hold a list, and those above them to the top of the repo: a Makefile or an image is often built from there.
  const lists = [...new Set([top, ...dirs])];
  const flat = new Set(lists.flatMap((d) => { const end = projectTop(d); return inProject(d, end) ? up(real(d)).filter((x) => inProject(x, end)) : [d]; }));
  // Those kept for setup come first, so that a folder which is also one of the others is gone into.
  for (const d of flat) { add(join(d, FLAT)); for (const x of DEEP) add(join(d, x), DEPTH); }
  for (const d of flat) {
    let kids = [];
    try { kids = readdirSync(d, { withFileTypes: true }); } catch { /* said below */ }
    for (const k of kids) if (isSetupDir(k.name) && (k.isDirectory() || k.isSymbolicLink())) add(join(d, k.name), DEPTH, true);
    add(join(d, '.github'));
    add(join(d, '.vscode'));
  }
  for (const d of flat) add(d);
  let folders = 0, files = 0, toolFolders = 0, toolFiles = 0;
  for (let i = 0; i < todo.length; i++) {
    const [d, deep, tool] = todo[i], every = ALL.test(d), kept = every || deep >= 0;
    let kids;
    if (tool && ++toolFolders > TOOL_FOLDERS) continue;
    try { kids = readdirSync(d, { withFileTypes: true }); } catch (e) { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') continue; return all; }
    if (!tool && ++folders > FOLDERS_MAX) return big;
    const was = out.js || out.py;
    if (!kept && scriptSays(d)) out.js = true;
    if (!was && out.js) out.at = join(d, 'package.json');
    if (out.js && !out.atJs && scriptSays(d)) out.atJs = join(d, 'package.json');
    for (const k of kids) {
      const n = k.name, p = join(d, n), named = every ? !NOT_TEXT.test(n) : SETUP.test(n) || (kept && COPIED.test(n)), wanted = named || !NOT_SETUP.test(n);
      let dir = k.isDirectory();
      if (k.isSymbolicLink() && (kept || wanted)) try { dir = statSync(p).isDirectory(); } catch { if (named) return all; continue; }
      if (/[\\/]\.vscode$/.test(d) && (dir || n !== 'tasks.json')) continue;
      if (dir) {
        if (deep < 0 || n === 'node_modules' || n === '.git') continue;
        if (tool && (!deep || COPIES.test(p))) continue;
        if (!deep) return big;
        if (k.isSymbolicLink() && !inProject(real(p), projectTop(top))) return all;
        add(p, deep - 1, tool);
        continue;
      }
      if (!wanted) continue;
      const kind = named ? 'small' : kindOf(p);
      if (kind === 'none' || kind === 'binary' || (kind === 'big' && DATA.test(n))) continue;
      if (tool ? ++toolFiles > TOOL_FILES : ++files > FILES_MAX) { if (tool) break; return big; }
      const text = there(p) ? readPlain(p, /^readme/i.test(n) ? MANIFEST_MAX : CONFIG_MAX) : undefined;
      if (text === null) return all;
      if (text === undefined) continue;
      if (/^dependabot\.ya?ml$/i.test(n)) { const x = dependabot(text); out.js ||= x.js; out.py ||= x.py; }
      // A command written over several lines is one command, and so is one of VS Code's tasks: a list of words.
      const lines = (/\.ya?ml$/i.test(n) && text.includes('docker/') ? imageSteps(text) : n === 'tasks.json' ? text.replace(/"\s*,\s*"/g, ' ') : text).replace(/(?:\\|[ \t][`^])[ \t]*\r?\n/g, ' ').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' '));
      if (n === 'Pipfile') { if (lines.some((l) => /^\s*url\b/.test(l) && indexSays(/https?:\/\/[^\s"',;]+/i.exec(l)?.[0]) !== 'public')) out.py = true; continue; }
      if (/^\.yarnrc$/i.test(n) && lines.some((l) => /^"?(?:@[\w.-]+:)?registry"? /.test(l) && !NPMJS.test(/https?:\/\/[^\s"']+/.exec(l)?.[0] ?? ''))) out.js = true;
      if (/bunfig/i.test(n) && lines.some((l) => /registry|scopes|https?:/i.test(l) && !/registry\.npmjs\.org/.test(l))) out.js = true;
      out.py ||= lines.some(pyElsewhere); out.js ||= lines.some(jsElsewhere);
      if (out.py || out.js) out.at ??= p;
      if (out.py) out.atPy ??= p;
      if (out.js) out.atJs ??= p;
      if (out.py && out.js) return out;
    }
  }
  return out;
}
