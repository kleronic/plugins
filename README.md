# kleronic/plugins

The Kleronic plugin for Claude Code, Codex, Cursor and VS Code, and the Gemini CLI extension. Built from kleronic/kleronic `apps/plugin` by `node scripts/plugin/marketplace-tree.mjs`; don't edit here.

Claude Code, you in a session (terminal, desktop app, VS Code, JetBrains): `/plugin marketplace add kleronic/plugins`, then `/plugin install kleronic@kleronic`. Your agent, from its shell (works when `claude` isn't on PATH): `curl -fsSL https://raw.githubusercontent.com/kleronic/plugins/main/plugins/kleronic/hooks/install.mjs -o kleronic-install.mjs && node kleronic-install.mjs`. Every other client: https://mcp.kleronic.com/install

Needs Node 18 or newer on your PATH: the install guard and session card are Node scripts.

It is read-only: it never writes to your accounts or repos.

## What the guard does

Before your agent runs an install (npm, pnpm, yarn, bun, npx and the like, written for bash, cmd or PowerShell) or edits a `package.json`, the guard checks the packages it adds against npm and OSV. With a private registry, packages Kleronic doesn't know aren't checked: a name is looked up only when npm says this install asks the public registry, or it is one of the exact names known to be public (see [What it sends](#what-it-sends)).

| | Claude Code | Codex |
| --- | --- | --- |
| Malware, a name public npm doesn't have, a High or Critical advisory with a safe version | Blocked, with what to run instead | Blocked, with what to run instead |
| Something it can't check: a URL, a name written as a variable or a range (`pkg{1..3}`), no safe version, npm or OSV not answering, a project file that isn't a plain file or is too big to read, a check that can't start or doesn't finish in time | You are asked first | Codex plugins can't ask: it says what wasn't checked, and the command goes ahead |
| A package your private registry serves | Not checked; nothing is said | Not checked; nothing is said |
| A name whose registry can't be told | It isn't sent, and you are asked, each time until it is in your package.json | It isn't sent; Codex says so, and the command goes ahead |
| Edits to `package.json` | Checked before they are written | Checked when made with Codex's patch tool |
| Before it works | Nothing to do | Codex asks you to trust the plugin's hooks; until you do, none of this runs |

It doesn't see inside a script file, `make`, `npm run`, a container or a remote machine, and it doesn't cover pip, cargo or other languages. A `package.json` changed some other way is checked at the next plain `npm install` in its folder, if the project has a lockfile: the packages the lockfile doesn't have, or has at a version outside the range asked for. That check doesn't read the other packages of a workspace. Gemini CLI and other MCP clients have no guard: there your agent asks Kleronic to check packages.

## What it sends

This is all of it (`kleronic sends` prints the same list):

- **To npm (registry.npmjs.org):** the names of the packages an install, an npx run or a package.json edit adds, and of your direct dependencies when a session starts, to see whether they are public and what version they resolve to. A name goes only when npm itself says this install asks the public registry (the guard runs your installed `npm config get registry` in an empty folder, with your settings and the project's registry lines) and nothing that pnpm, yarn or bun reads besides names another registry (one exception: a yarn release or yarn plugin that a project brings along can choose a registry in code, which the guard doesn't read), or when it is one of the exact names known to be public (the packages Kleronic tracks, a short list that ships with the plugin such as react and @types/node, and what your lockfile got from public npm) and nothing says your registry is private. A name npm doesn't have is also searched for, to suggest the right spelling. To stop it: uninstall the plugin.
- **To OSV (api.osv.dev, Google's open vulnerability database):** the same names and their versions, once npm has shown the name is public, and the IDs of advisories to read. To stop it: uninstall the plugin.
- **To Kleronic, after an install:** the stack choices in it (such as stripe): name, version and the version it replaced. To stop it: `kleronic moments mute guard_line` or `kleronic quiet on`.
- **To Kleronic, when a session starts:** totals of what the plugin did (such as 2 installs blocked) and whether Claude Code ran it; no name, version, path or ID goes with them. Once a day it also fetches the list of startup credits, and sends nothing with that. To stop it: `kleronic counts off` or DO_NOT_TRACK=1 stops the totals.
- **To Kleronic, when a request of yours chooses a tool:** the category (such as database) and your stack as category:vendor pairs, so its answer is there when your agent starts. The request itself is read on your machine and never sent. To stop it: `kleronic moments mute advise` or `kleronic quiet on`.
- **To Kleronic, when your agent asks it something:** fixed values only: the category or public packages in question, your stack as category:vendor pairs (such as auth:clerk), which question, which sources are connected, when you were last asked to connect one and which you declined, how many installs were blocked, your company stage and age if you gave them for credits, and your rating of an answer. To stop it: remove the kleronic MCP server, or tell your agent not to ask.
- **To Kleronic, when you sign in or run a `kleronic` command:** signed in, your Kleronic session with each of the requests to Kleronic above except the totals and the credits list; the stack pair and those two answers when a startup credit is shown; and what the command needs: a sign-in code, your stack pairs, the source and app you chose, or that you applied for a credit. To stop it: `kleronic logout`; `kleronic delete` removes what Kleronic holds for you.
- **Never:** prompts, chats, code, file contents, file paths, repo names, git remotes, keys, a package name in a scope your config maps to a private registry or that your lockfile got from one, or any other name the rule above keeps back.

With a private registry, packages Kleronic doesn't know aren't checked, for malware or anything else: their names stay on your machine, and nothing is said. When which registry a name comes from can't be told, it isn't sent either, and you are asked each time, until the package is in your package.json. That is so when pnpm's or yarn's own files or variables name another registry or can't be read, or the project has a pnpm hook file (.pnpmfile.cjs), which can change the registry in code (the guard never starts pnpm, yarn or bun, since that could run code a project brings); when npm gives no answer in 1.5 seconds; after a step in the same command that changes the registry, logs in or can't be read; and under sudo or another Node version. A private package that nothing marks as private (hosted on npm itself, with no scope mapping) has its name sent to npm, which already holds it, to learn that it is private; it goes no further. And as with any web request, whoever receives one sees the IP address it came from.

## Commands

`kleronic status` shows what's on; `kleronic quiet on` leaves only the guard; `kleronic delete` removes everything Kleronic holds for you; `/plugin uninstall kleronic@kleronic` in a session removes the plugin.
