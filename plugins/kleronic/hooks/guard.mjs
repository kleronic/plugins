#!/usr/bin/env node
// PreToolUse install guard. Thin entry; logic and its tests live in lib.mjs.
import { runHook, guard } from './lib.mjs';
await runHook(guard);
