#!/usr/bin/env node
// SessionStart card from local manifests. Thin entry; logic and its tests live in lib.mjs. The live credits list is
// fetched here (at most once a day, refreshCredits), so the monthly re-read reaches the card without a plugin release.
// The card is made in a process of its own, and this one keeps the time: no file in a project can hold up the start of a session.
import { fileURLToPath } from 'node:url';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
if (process.argv[2] === 'card') {
  const { baseline } = await import('./finish.mjs'), { refreshCredits, runHook, sessionCard } = await import('./lib.mjs');
  // What the package lists say now, so the check of the finished app (finish-check.mjs) knows what this session changed.
  await runHook((input, opts) => { baseline(input); return sessionCard(input, opts); }, { refreshCredits }, raw);
} else {
  const { inTime } = await import('./in-time.mjs'), got = await inTime(fileURLToPath(import.meta.url), ['card'], { ms: Math.min(12_000, Number(process.env.KLERONIC_CARD_MS) || 12_000), stdin: raw });
  process.stdout.write(got ? got.text : JSON.stringify({ systemMessage: "Kleronic: couldn't finish reading this project in time, so its packages weren't checked" }));
}
