#!/usr/bin/env node
// SessionStart card from local manifests. Thin entry; logic and its tests live in lib.mjs.
import { runHook, sessionCard } from './lib.mjs';
await runHook(sessionCard);
