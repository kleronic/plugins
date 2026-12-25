// Runs one of the plugin's own files in a process of its own and keeps the time from here. A file in somebody's project can hold a line
// that takes minutes to read, and nothing inside the process that reads it can stop that (guard.mjs does the same for itself).
import { spawn } from 'node:child_process';

/** { text, code } of what it printed, or null when it had no answer in `ms`, couldn't start or was stopped. */
export function inTime(file, args, { ms, stdin = '', cwd } = {}) {
  return new Promise((done) => {
    let p, text = '';
    const end = (x) => { clearTimeout(timer); done(x); }, timer = setTimeout(() => { end(null); p?.kill('SIGKILL'); }, ms);
    try {
      p = spawn(process.execPath, [...process.execArgv, '--max-old-space-size=2048', file, ...args], { cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      p.on('error', () => end(null));
      p.on('close', (code) => end(code === null ? null : { text, code }));
      p.stdout?.setEncoding('utf8').on('data', (d) => { text += d; });
      p.stdin?.on('error', () => { /* it ended before reading */ });
      p.stdin?.end(stdin);
    } catch { end(null); }
  });
}
