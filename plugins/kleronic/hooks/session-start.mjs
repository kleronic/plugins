#!/usr/bin/env node
// SessionStart card from local manifests. Thin entry; logic and its tests live in lib.mjs. The live credits list is
// fetched here (at most once a day, refreshCredits), so the monthly re-read reaches the card without a plugin release.
import { refreshCredits, runHook, sessionCard } from './lib.mjs';
await runHook(sessionCard, { refreshCredits });
