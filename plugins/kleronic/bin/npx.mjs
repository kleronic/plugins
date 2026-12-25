#!/usr/bin/env node
// `npx github:kleronic/plugins`: the check of the project it is run in, with nothing installed (hooks/check.mjs). Any other word goes to
// the `kleronic` command.
import { main } from '../hooks/cli.mjs';
const args = process.argv.slice(2);
process.exitCode = await main(!args.length || args[0].startsWith('-') ? ['check', ...args] : args, { npx: true, timed: true });
