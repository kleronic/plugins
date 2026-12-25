#!/usr/bin/env node
// Stop: one look at the finished app before the agent says "done". Thin entry; logic in finish.mjs. A turn that changed no package list
// ends here, before any of the check loads. Whatever goes wrong, the turn ends as it would have.
import { due } from './finish-state.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const input = JSON.parse(raw || '{}'), what = due(input);
  if (what) {
    const { runHook } = await import('./lib.mjs'), { finishCheck } = await import('./finish.mjs');
    await runHook((x) => finishCheck(x, { due: what }), {}, raw);
  }
} catch { /* the turn ends */ }
