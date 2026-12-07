#!/usr/bin/env node
// PostToolUse on Bash: the guard's field line after an install (founder-plugin.md section 1). Logic in lib.mjs.
import { runHook, fieldLine } from './lib.mjs';
await runHook(fieldLine);
