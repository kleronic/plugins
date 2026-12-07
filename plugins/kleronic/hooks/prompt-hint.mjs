#!/usr/bin/env node
// UserPromptSubmit decision-time hint: local match only, no network, prompt never stored.
import { runHook, promptHint } from './lib.mjs';
await runHook(promptHint);
