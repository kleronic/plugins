#!/usr/bin/env node
// PostToolUse on Kleronic's own connect and brief tools: keeps ask dates and declines in ~/.kleronic/state.json.
import { runHook, recordAsk } from './lib.mjs';
await runHook(recordAsk);
