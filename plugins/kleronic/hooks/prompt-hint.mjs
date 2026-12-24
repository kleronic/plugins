#!/usr/bin/env node
// UserPromptSubmit: the automatic brief. A request that makes a stack choice gets the record's answer beside it. The match is
// local and the prompt never leaves this machine or is stored; only the category, the stack's fixed pairs and the framework are sent.
import { runHook, promptBrief } from './lib.mjs';
await runHook(promptBrief);
