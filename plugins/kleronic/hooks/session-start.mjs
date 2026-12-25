#!/usr/bin/env node
// SessionStart card from local manifests. Thin entry; logic and its tests live in lib.mjs. The live credits list is
// fetched here (at most once a day, refreshCredits), so the monthly re-read reaches the card without a plugin release.
import { baseline } from './finish.mjs';
import { refreshCredits, runHook, sessionCard } from './lib.mjs';
// What the package lists say now, so the check of the finished app (finish-check.mjs) knows what this session changed.
await runHook((input, opts) => { baseline(input); return sessionCard(input, opts); }, { refreshCredits });
