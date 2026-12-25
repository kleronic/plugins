// What the files beside a project's package lists say about where its packages come from. The install guard and the check of the finished
// app both ask, before a name in a list leaves this machine.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { indexSays } from './python.mjs';
import { CONFIG_MAX, readPlain } from './safe.mjs';

/** Files beside the lists that may name another index or registry: what builds the image, runs in CI or installs for the team. */
const SETUP = /^(?:[\w.-]*(?:Dockerfile|Containerfile)[\w.-]*|[\w.-]*compose[\w.-]*\.ya?ml|[Mm]akefile|[Jj]ustfile|[Tt]askfile\.ya?ml|Pipfile|pip\.(?:conf|ini)|[\w.-]+\.(?:sh|ps1|bat|cmd)|\.gitlab-ci\.yml|[\w.-]*(?:pipelines?|cloudbuild|buildspec|render)[\w.-]*\.ya?ml|(?:tox|setup)\.(?:ini|cfg)|noxfile\.py|README(?:\.\w+)?)$/;
const SETUP_DIRS = ['', '.github/workflows', '.circleci', '.devcontainer', '.docker', 'docker', 'deploy', 'ci', 'scripts', 'bin'];
/** Whether any of them says so: { py, js }. The guard asks the person when it can't tell; there is nobody to ask here, so then only
 *  well-known names are looked up. */
export function saysElsewhere(top, dirs) {
  const out = { py: false, js: false };
  let left = 200;
  for (const d of new Set([...SETUP_DIRS.map((x) => join(top, x)), ...dirs].slice(0, 100))) {
    let kids = [];
    try { kids = readdirSync(d).filter((n) => SETUP.test(n) || /[\\/](?:workflows|\.circleci|\.devcontainer)$/.test(d)); } catch { continue; }
    for (const n of kids) {
      if (--left < 0) return { py: true, js: true };
      const text = existsSync(join(d, n)) ? readPlain(join(d, n), CONFIG_MAX) : undefined;
      if (typeof text !== 'string') continue;
      const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ')), url = (l) => /https?:\/\/[^\s"',;]+/i.exec(l)?.[0];
      if (n === 'Pipfile') { if (lines.some((l) => /^\s*url\b/.test(l) && indexSays(url(l)) !== 'public')) out.py = true; continue; }
      for (const l of lines) {
        if (/index[-_]?url|extra[-_]?index|find[-_]links|default[-_]index|(?:PIP|UV)_\w{0,30}INDEX|--index\b|(?:^|\s)-i[ =]?["']?https?:/i.test(l) && indexSays(url(l)) !== 'public') out.py = true;
        if (/npm_config_\w{0,30}registry|registry-url|npmRegistryServer|\bregistry\b ?[=: ] ?["']?https?:|--registry\b/i.test(l) && !/^https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/.test(url(l) ?? '')) out.js = true;
      }
    }
  }
  return out;
}
