// Installs the Kleronic plugin into Claude Code from a shell, for an agent: agents can't type /plugin commands, and in
// Claude Code's desktop app a shell `claude` is often not on PATH (dogfood 20 Dec, items 6 and 8). Node, no dependencies.
//
//   node install.mjs            find Claude Code's own executable, then `plugin marketplace add` and `plugin install`
//   node install.mjs --dry-run  print what it found and would run
//
// Where it looks, in order: PATH; the running process's ancestors (the agent's own Claude Code); CLAUDE_CODE_EXECPATH;
// the documented install locations (native installer ~/.local/bin, the old local install ~/.claude/local, Homebrew,
// npm's global bin). A candidate counts only if `<it> --version` says Claude Code. Nothing is sent anywhere by this file.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, posix, win32 } from 'node:path';

/** Exact names only: the desktop app's own window process is `Claude.exe`, which isn't Claude Code. */
const NAMES = { win32: ['claude.exe', 'claude.cmd'], other: ['claude'] };
const namesFor = (platform) => (platform === 'win32' ? NAMES.win32 : NAMES.other);

/** The ancestors of `pid`, nearest first, as { pid, exe }. */
export function ancestors(pid, platform, run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, cwd: homedir() }), read = readFileSync, link = readlinkSync) {
  const out = [];
  let p = Number(pid);
  for (let i = 0; i < 16 && p > 1; i++) {
    let ppid = 0, exe = '';
    try {
      if (platform === 'linux') {
        ppid = Number(String(read(`/proc/${p}/stat`, 'utf8')).replace(/^.*\)\s+\S+\s+/, '').split(' ')[0]);
        try { exe = link(`/proc/${p}/exe`); } catch { exe = ''; }
      } else if (platform === 'win32') {
        const t = run('powershell.exe', ['-NoProfile', '-Command', `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${p}"; "$($p.ParentProcessId)|$($p.ExecutablePath)"`]).trim();
        [ppid, exe] = [Number(t.split('|')[0]), t.split('|').slice(1).join('|')];
      } else {
        const t = run('ps', ['-o', 'ppid=,comm=', '-p', String(p)]).trim();
        const m = /^(\d+)\s+(.*)$/.exec(t);
        if (m) { ppid = Number(m[1]); exe = m[2]; }
      }
    } catch { break; }
    if (exe) out.push({ pid: p, exe });
    if (!ppid || ppid === p) break;
    p = ppid;
  }
  return out;
}

/** Candidate paths, in the order they're tried. */
export function candidates({ env = process.env, platform = process.platform, home = homedir(), pid = process.pid, chain } = {}) {
  const names = namesFor(platform);
  const sep = platform === 'win32' ? ';' : ':';
  const j = (...p) => (platform === 'win32' ? p.join('\\') : posix.join(...p));
  const fromPath = String(env.PATH ?? env.Path ?? '').split(sep).filter((d) => (platform === 'win32' ? win32 : posix).isAbsolute(d)).flatMap((d) => names.map((n) => j(d, n)));
  const fromChain = (chain ?? ancestors(pid, platform)).map((a) => a.exe).filter((e) => names.includes(basename(e.replace(/\\/g, '/'))));
  const known = platform === 'win32'
    ? [j(home, '.local', 'bin', 'claude.exe'), ...(env.APPDATA ? [j(env.APPDATA, 'npm', 'claude.cmd')] : [])]
    : [j(home, '.local', 'bin', 'claude'), j(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude'];
  return [...new Set([...fromPath, ...fromChain, ...(env.CLAUDE_CODE_EXECPATH ? [env.CLAUDE_CODE_EXECPATH] : []), ...known])];
}

const exec = (exe, args) => execFileSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 120000, cwd: homedir(), ...(/\.cmd$/i.test(exe) ? { shell: true } : {}) });

/** The first candidate that exists and says it is Claude Code, or null. */
export function findClaude(o = {}, exists = existsSync, run = exec) {
  for (const c of candidates(o)) {
    if (!exists(c)) continue;
    try { if (/Claude Code/i.test(run(c, ['--version']))) return c; } catch { /* not runnable: next */ }
  }
  return null;
}

export const USER_STEPS = ['/plugin marketplace add kleronic/plugins', '/plugin install kleronic@kleronic'];
export const ARGS = [['plugin', 'marketplace', 'add', 'kleronic/plugins'], ['plugin', 'install', 'kleronic@kleronic']];

export function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s + '\n'), o = {}, exists = existsSync, run = exec) {
  const exe = findClaude(o, exists, run);
  if (!exe) {
    out(['Claude Code\'s executable wasn\'t found from this shell. Ask the builder to type these in a Claude Code session:', ...USER_STEPS.map((s) => `  ${s}`)].join('\n'));
    return 1;
  }
  out(`Claude Code: ${exe}`);
  for (const a of ARGS) {
    out(`${argv.includes('--dry-run') ? 'would run' : 'running'}: "${exe}" ${a.join(' ')}`);
    if (argv.includes('--dry-run')) continue;
    try { out(run(exe, a).trim()); } catch (e) { out(`failed: ${String(e?.stderr || e?.message || e).trim().slice(0, 300)}`); return 1; }
  }
  out(argv.includes('--dry-run') ? 'Dry run: nothing installed.' : 'Installed. The plugin\'s tools load in this session or the next; then the builder signs in with `kleronic login`.');
  return 0;
}

if (process.argv[1] && basename(process.argv[1]) === 'install.mjs' && import.meta.url.endsWith('/install.mjs')) process.exitCode = main();
