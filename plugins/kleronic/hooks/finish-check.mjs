#!/usr/bin/env node
// Stop: one look at the finished app before the agent says "done". Thin entry; logic in finish.mjs. A turn that changed no package list
// ends here, before any of the check loads. Whatever goes wrong, the turn ends as it would have.
import { fileURLToPath } from 'node:url';
import { due } from './finish-state.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  if (process.argv[2]) {
    const { runHook } = await import('./lib.mjs'), { finishCheck } = await import('./finish.mjs');
    await runHook((x) => finishCheck(x, { due: JSON.parse(process.argv[2]) }), {}, raw);
  } else {
    const what = due(JSON.parse(raw || '{}'));
    // In a process of its own, with the time kept here: it has 10 s before Claude Code stops it without a word.
    if (what) {
      const { inTime } = await import('./in-time.mjs'), got = await inTime(fileURLToPath(import.meta.url), [JSON.stringify(what)], { ms: Math.min(9000, Number(process.env.KLERONIC_FINISH_MS) || 9000), stdin: raw });
      process.stdout.write(got ? got.text : JSON.stringify({ systemMessage: "Kleronic: couldn't finish checking the finished package lists in time" }));
    }
  }
} catch { /* the turn ends */ }
