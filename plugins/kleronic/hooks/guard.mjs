#!/usr/bin/env node
// PreToolUse install guard. Thin entry; logic and its tests live in lib.mjs. It runs before every command and file edit, so
// one that can't add a package (no package manager, encoded command, package.json or Python requirements in it) ends here, before lib.mjs loads.
//
// The check runs in a process of its own with a limit on its memory, and this one keeps the time. A hook that crashes, or that
// Claude Code stops at its 10 s limit, lets the install through as if it were clean; so a check that can't start, fails, runs out of memory, or has
// no answer after 9 s whatever it is stuck on, is answered from here with a question. (Not a worker thread: one stuck in a single
// long JSON.parse can't be stopped, and its memory limit doesn't hold there.)
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
if (process.argv[2] === 'check') {
  const { guard } = await import('./lib.mjs');
  const out = await guard(JSON.parse(raw));
  if (out) delete out.ms;
  process.stdout.write(`${JSON.stringify(out ?? null)}\n`);
  // Not process.exit(): leaving while a request is closing crashes Node on Windows (lib.mjs runHook).
} else {
  let input = null;
  try { input = JSON.parse(raw); } catch { /* nothing to check */ }
  const t = input?.tool_input ?? {};
  const says = typeof t.command === 'string' ? t.command : String(t.input ?? t.patch ?? '');
  if (/^(?:Bash|PowerShell|Monitor)$/.test(input?.tool_name) ? /npm|npx|pnpx|yarn|bun|expo|package\.json|\bpipx?[\d.]*\b|\buvx?\b|(?:powershell|pwsh)\b[^\n]*\s-e/i.test(says)
    : input?.tool_name === 'apply_patch' ? /package\.json|pyproject\.toml|requirements/i.test(says) : /(?:^|[\\/])(?:package\.json|pyproject\.toml|[^\\/]*requirements[^\\/]*\.(?:txt|in)|(?:[^\\/]*[._-])?reqs?(?:[._-][^\\/]*)?\.(?:txt|in)|requirements[\\/][^\\/]+\.(?:txt|in))$/i.test(String(t.file_path ?? ''))) {
    let said = false, out = '';
    // More than two million characters is no package list anyone wrote: reading it took up to 9 s, and mostly ended in this answer anyway.
    // Only where a person can be asked: Codex goes ahead when told, so there it is read as far as the time allows.
    const huge = raw.length > 2 << 20 && typeof input.turn_id !== 'string';
    const say = (text) => { if (said) return; said = true; clearTimeout(timer); if (text !== 'null') process.stdout.write(text); };
    // Codex has no question to ask: it is told instead, and goes ahead (lib.mjs guard).
    const unsure = () => { const systemMessage = huge ? 'Kleronic: too big to check, so what it adds or installs wasn\'t checked' : "Kleronic: this check didn't finish, so what it installs wasn't checked"; return JSON.stringify(typeof input.turn_id === 'string' ? { systemMessage }
      : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: huge ? "Unchecked  this is too big to check; nothing was written or installed\nWhy        it couldn't be read in time, so nothing is known about the packages in it" : "Unchecked  the check didn't finish; nothing was installed\nWhy        a file here may be too big or unusual to read in time" }, systemMessage }); };
    let p;
    const answer = () => say(unsure());
    // Whatever goes wrong from here on has the same answer: an uncaught error would end this process with 1, and the install goes on.
    process.on('uncaughtException', answer);
    const timer = setTimeout(() => { answer(); p?.kill('SIGKILL'); }, Math.max(100, Math.min(9000, Number(process.env.KLERONIC_GUARD_MS) || 9000) - performance.now()));
    if (huge) answer();
    else try {
      // Too little memory or no permission throws; no node, or too many processes, is an 'error' event; too many open files is that
      // event and a child with no pipes at all.
      p = spawn(process.execPath, [...process.execArgv, '--max-old-space-size=768', fileURLToPath(import.meta.url), 'check'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      p.on('error', answer);
      p.on('close', answer);
      if (!p.stdin || !p.stdout) answer();
      else {
        // The whole answer is one line; it is passed on as soon as it is there, and the check left to close its connections.
        p.stdout.on('data', (d) => { out += d; if (out.endsWith('\n')) { say(out.trim()); p.unref(); p.stdout.unref?.(); setTimeout(() => p.kill('SIGKILL'), 700).unref(); } });
        p.stdout.on('error', answer);
        p.stdin.on('error', () => { /* it ended before reading: 'close' answers */ });
        p.stdin.end(raw);
      }
    } catch { answer(); }
  }
}
