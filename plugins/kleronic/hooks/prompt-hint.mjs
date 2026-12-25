#!/usr/bin/env node
// UserPromptSubmit: the automatic brief. A request that makes a stack choice gets the record's answer beside it. The match is
// local and the prompt never leaves this machine or is stored; only the category, the stack's fixed pairs and the framework are sent.
import { baseline } from './finish.mjs';
import { runHook, promptBrief } from './lib.mjs';
// A package list changed since the last turn ended was changed by the person: the check of the finished app leaves it be.
await runHook((input, opts) => { baseline(input, { asked: true }); return promptBrief(input, opts); });
