# Kleronic

**Your coding agent installs packages you've never heard of. This checks them before they land, and reads the finished app before your agent says "done".**

Free. Read-only: it never writes to your accounts or repos.

## Install

In Claude Code:

```
/plugin marketplace add kleronic/plugins
/plugin install kleronic@kleronic
```

Codex, Cursor, VS Code, Gemini CLI, ChatGPT, or let your agent do it: **[mcp.kleronic.com/install](https://mcp.kleronic.com/install)**. Needs Node 18 or newer.

## It stops the bad ones at the door

<img src="assets/blocked.jpg" alt="npm install react-native-async-storge. Blocked: it does not exist on npm, likely a typo. Run npm install @react-native-async-storage/async-storage. Made-up names are how malware gets in; nothing was installed." width="750">

Made-up names, malware, and versions with a known High or Critical hole, on npm and PyPI. Your agent gets the right command to run instead, and you get on with your day. Nothing wrong means nothing said.

## It doesn't take "done" for an answer

<img src="assets/done.jpg" alt="Agent: Done. Your PDF API is ready to run. Not yet: uvicorn is what starts the app in Procfile, but no requirements list has it. Add uvicorn." width="750">

When a turn changes your packages, Kleronic reads the finished lists once: what's missing, what's still flawed, what npm will refuse to install together. Your agent fixes it before it hands over. Claude Code only for now.

## And two things it knows

- **What agents really pick.** When yours is choosing a database, login or payments, it sees what public repos on your framework added, with the number of repos beside it. Never a paid placement.
- **The startup credits you can actually get.** Google advertises $350,000. With no investor it's $2,000. It tells you which number is yours.

## Why it's free

The companies that make developer tools are meant to pay, for counts of what agents choose, added up over thousands of public repos. Nothing you connect is in them unless you turn that on, and no recommendation is for sale.

## The small print, all of it

<details>
<summary><b>What the guard checks, and what it can't</b></summary>

Before your agent runs an install (npm, pnpm, yarn, bun, npx and the like, and `pip install`, `uv add`, `uv pip install`, `uvx`, `uv tool run`, `uv tool install` and pipx's `install`, `run` and `inject` for Python, written for bash, cmd or PowerShell) or edits a `package.json`, a requirements file or a `pyproject.toml`, the guard checks the packages it adds against npm or PyPI, and OSV. With a private registry, packages Kleronic doesn't know aren't checked: a name is looked up only when npm says this install asks the public registry, or it is one of the exact names known to be public (see "Everything it sends", below).

| | Claude Code | Codex |
| --- | --- | --- |
| Malware, a name public npm or PyPI doesn't have, a High or Critical advisory with a safe version | Blocked, with what to run instead | Blocked, with what to run instead |
| Something it can't check: a URL, a name written as a variable or a range (`pkg{1..3}`), no safe version, an advisory with no severity, npm, PyPI or OSV not answering, a project file that isn't a plain file or is too big to read, a check that can't start or doesn't finish in time | You are asked first | Codex plugins can't ask: it says what wasn't checked, and the command goes ahead |
| A package your private registry serves | Not checked; nothing is said | Not checked; nothing is said |
| A name whose registry can't be told | It isn't sent, and you are asked, each time (for npm, until it is in your package.json) | It isn't sent; Codex says so, and the command goes ahead |
| Edits to `package.json`, `requirements*.txt` and `pyproject.toml` | Checked before they are written | Checked when made with Codex's patch tool |
| Before it works | Nothing to do | Codex asks you to trust the plugin's hooks; until you do, none of this runs |

It doesn't see inside a script file, `make`, `npm run`, a container or a remote machine, and it doesn't cover cargo or other languages. For Python it doesn't check Poetry (its commands or its own tables in `pyproject.toml`), `uv sync`, `uv tool upgrade`, `pipx upgrade`, Conda, or what a project's own folder brings in (`pip install .`), and the session card doesn't read Python projects yet. A `package.json` changed some other way is checked at the next plain `npm install` in its folder, if the project has a lockfile: the packages the lockfile doesn't have, or has at a version outside the range asked for. That check doesn't read the other packages of a workspace. Gemini CLI and other MCP clients have no guard: there your agent asks Kleronic to check packages.

</details>

<details>
<summary><b>The check before "done"</b></summary>

The guard sees packages one at a time. When your agent is about to say it is done, and a `package.json`, requirements file or `pyproject.toml` changed, Kleronic reads the finished lists once and hands the agent a short list of what to fix:

- a direct dependency, npm or PyPI, with a known advisory (malware, Critical and High first; a lesser one only when a version of the same major clears it), or one that doesn't exist
- a well-known package your source imports, or a server your README, Procfile or Dockerfile starts, that no list has
- two npm packages that `npm install` refuses to put together

Each thing is said once a session, a turn that changed no list costs no request, and nothing about your source leaves your machine. It says nothing when all is well, and nothing when a registry didn't answer. It doesn't read packages your dependencies bring in, or tell whether Python packages fit each other. `kleronic moments mute finish` turns it off.

</details>

<details>
<summary><b>Everything it sends, and private registries</b></summary>

This is all of it (`kleronic sends` prints the same list):

- **To npm (registry.npmjs.org):** the names of the packages an install, an npx run or a package.json edit adds, and of the direct dependencies in your project and the app folders inside it when a session starts, and again at the end of a turn that changed a package list, to see whether they are public and what version they resolve to. A name goes only when npm itself says this install asks the public registry (the guard runs your installed `npm config get registry` in an empty folder, with your settings and the project's registry lines) and nothing that pnpm, yarn or bun reads besides names another registry (one exception: a yarn release or yarn plugin that a project brings along can choose a registry in code, which the guard doesn't read), or when it is one of the exact names known to be public (the packages Kleronic tracks, a short list that ships with the plugin such as react and @types/node, and what your lockfile got from public npm) and nothing says your registry is private. A name npm doesn't have is also searched for, to suggest the right spelling. To stop it: uninstall the plugin.
- **To PyPI (pypi.org):** the names of the Python packages that a pip install, uv add, uv pip install, uvx, uv tool run, uv tool install, pipx install, pipx run or pipx inject adds, or an edit to a requirements file or a pyproject.toml, with the version when one is pinned, to see whether they exist and what version they resolve to. Nothing goes when a session starts. At the end of a turn that changed a package list, the names of the direct dependencies in your requirements files and pyproject.toml go too, and when your source needs a package no list has, those of the packages they bring in (the missing one is never sent). A name goes only when every pip and uv setting the guard can find asks PyPI itself: the options, the PIP_ and UV_ variables, pip.conf, uv.toml, pyproject.toml and the requirements files. After a step it can't follow (such as sudo or a script run first), only the names on a list of well-known packages that ships with the plugin go. To stop it: uninstall the plugin.
- **To OSV (api.osv.dev, Google's open vulnerability database):** the same names and their versions, once npm or PyPI has shown the name is public, and the IDs of advisories to read. To stop it: uninstall the plugin.
- **To Kleronic, after an install:** the stack choices in it (such as stripe): name, version and the version it replaced. To stop it: `kleronic moments mute guard_line` or `kleronic quiet on`.
- **To Kleronic, when a session starts:** totals of what the plugin did (such as 2 installs blocked) and whether Claude Code ran it; no name, version, path or ID goes with them. Once a day it also fetches the list of startup credits, and sends nothing with that. To stop it: `kleronic counts off` or DO_NOT_TRACK=1 stops the totals.
- **To Kleronic, when a request of yours chooses a tool:** the category (such as database), your stack as category:vendor pairs, with any tool you named that is on our public list, and your framework when it is one of four (expo, nextjs, vite_react or python_web, worked out on your machine from the package names in package.json, requirements.txt or pyproject.toml; any other sends nothing), so its answer is there when your agent starts. The request itself is read on your machine and never sent. To stop it: `kleronic moments mute advise` or `kleronic quiet on`.
- **To Kleronic, when your agent asks it something:** fixed values only: the category or public packages in question, your stack as category:vendor pairs (such as auth:clerk), your framework as one of the same four values, which question, which sources are connected, when you were last asked to connect one and which you declined, how many installs were blocked, your company stage and age if you gave them for credits, and your rating of an answer. To stop it: remove the kleronic MCP server, or tell your agent not to ask.
- **To Kleronic, when you sign in or run a `kleronic` command:** signed in, your Kleronic session with each of the requests to Kleronic above except the totals and the credits list; the stack pair and those two answers when a startup credit is shown; and what the command needs: a sign-in code, your stack pairs, the source and app you chose, or that you applied for a credit. To stop it: `kleronic logout`; `kleronic delete` removes what Kleronic holds for you.
- **Never:** prompts, chats, code, file contents, file paths, repo names, git remotes, keys, a package name in a scope your config maps to a private registry or that your lockfile got from one, or any other name the rule above keeps back.

With a private registry, packages Kleronic doesn't know aren't checked, for malware or anything else: their names stay on your machine, and nothing is said. When which registry a name comes from can't be told, it isn't sent either, and you are asked each time, until the package is in your package.json. That is so when pnpm's or yarn's own files or variables name another registry or can't be read, or the project has a pnpm hook file (.pnpmfile.cjs), which can change the registry in code (the guard never starts pnpm, yarn or bun, since that could run code a project brings); when npm gives no answer in 1.5 seconds; after a step in the same command that changes the registry, logs in or can't be read; and under sudo or another Node version. For Python, one index other than PyPI in any of those settings means no name is sent and nothing is said; a setting that can't be read means no name is sent and you are asked. Poetry, uv sync, uv tool upgrade, pipx upgrade and a project's own folder (`pip install .`) aren't checked. A private package that nothing marks as private (hosted on npm itself, with no scope mapping) has its name sent to npm, which already holds it, to learn that it is private; it goes no further. And as with any web request, whoever receives one sees the IP address it came from.

</details>

<details>
<summary><b>Commands, and how to remove it</b></summary>

`kleronic status` shows what's on; `kleronic quiet on` leaves only the guard; `kleronic delete` removes everything Kleronic holds for you; `/plugin uninstall kleronic@kleronic` in a session removes the plugin.

</details>

Something wrong? [Open an issue](https://github.com/kleronic/plugins/issues).

<sub>Built from Kleronic's own repo by a script, so changes made here are overwritten.</sub>
