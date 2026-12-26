# Kleronic

**Your coding agent installs packages you've never heard of. This checks them before they land, and reads the finished app before your agent says "done".**

Free. Read-only: it never writes to your accounts or repos.

## See what your agent left behind

In your project's folder:

```
npx github:kleronic/plugins
```

It reads your npm and Python package lists and tells you, in seconds, what's wrong and how to fix it: packages that don't exist, versions nobody published, malware, known security holes, npm packages your lists name that can't be installed together, a `package-lock.json` that is behind `package.json`, and packages your code uses that no list has.

It changes no file and needs no account. Package names and versions go to npm, PyPI and OSV, the open list of security holes. Nothing goes to Kleronic.

What it can't see: problems in the packages your packages bring in, code nobody has reported yet, and names that may be private to you, which it leaves alone. The first line says how many packages it checked, and how many it left alone. What it left alone is under "Not checked", with the reason, and package lists it didn't open (in deep folders, or folders of examples and tests) are counted under "Not opened". You need Node 18 or newer, and git.

## Install

To have it happen by itself, in Claude Code:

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

When a turn changes your packages, Kleronic reads the finished lists once: what's missing, what's still flawed, which of the packages they name npm will refuse to install together. Your agent fixes it before it hands over. Claude Code only for now.

## And two things it knows

- **What agents really pick.** When yours is choosing a database, login or payments, it sees what public repos on your framework added, with the number of repos beside it. Never a paid placement.
- **The startup credits you can actually get.** Google advertises $350,000. With no investor it's $2,000. It tells you which number is yours.

## Why it's free

The companies that make developer tools are meant to pay, for counts of what agents choose, added up over thousands of public repos. Nothing you connect is in them unless you turn that on, and no recommendation is for sale.

## The small print, all of it

<details>
<summary><b>The one command</b></summary>

`npx github:kleronic/plugins` runs the check below on the project you are in, old problems included. `npx` comes with Node (18 or newer) and fetches this repo with git, so you need both. It asks before it fetches, and keeps its copy in npm's own cache, not in your project.

`--all` shows everything it found, `--json` is for a program or an agent. Exit code 0 is nothing to fix in the packages it checked, 1 something to fix, 2 it couldn't do its job: npm, PyPI or OSV didn't answer, a list couldn't be read, there is no list here, an option is wrong, or it didn't finish in 45 seconds. Packages it leaves alone, such as names that may be private to you, don't change the code: the first line counts them. In `--json`, `"complete"` is true only when nothing was left alone, unread or unopened (a Pipfile, a `setup.py` or a list in `build/` or `vendor/` counts), and `"incompleteWhy"` says what was. A version kept in a catalog (pnpm, yarn, bun) and an `npm:` alias are checked like any other. The version it checks is the one in your lockfile, also when an override set it, and where the lockfile holds two versions of a package you list, both; with an override and no lockfile, the package is left alone. For a package you patched, it tells you to carry the patch over to the safe version and gives no command that would drop it. With the plugin installed, `kleronic check` is the same thing.

</details>

<details>
<summary><b>What the guard checks, and what it can't</b></summary>

Before your agent runs an install (npm, pnpm, yarn, bun, npx and the like, and `pip install`, `uv add`, `uv pip install`, `uvx`, `uv tool run`, `uv tool install` and pipx's `install`, `run` and `inject` for Python, written for bash, cmd or PowerShell) or edits a `package.json`, a requirements file or a `pyproject.toml`, the guard checks the packages it adds against npm or PyPI, and OSV. With a private registry, packages Kleronic doesn't know aren't checked: a name is looked up only when npm says this install asks the public registry, or it is one of the exact names known to be public (see "Everything it sends", below).

| | Claude Code | Codex |
| --- | --- | --- |
| Malware, a High or Critical advisory with a safe version, or an install of a name public npm or PyPI doesn't have | Blocked, with what to run instead where there is one | Blocked, with what to run instead where there is one |
| The same missing name run with `npx`, or written into a `package.json` | Blocked when it looks like a slip for a well-known package. Any other passes: npm refuses it, and one in a `package.json` is also caught by the check before "done" | Blocked when it looks like a slip for a well-known package; any other passes, and npm refuses it |
| Something it can't check: a URL, a name written as a variable or a range (`pkg{1..3}`), no safe version, an advisory with no severity, npm, PyPI or OSV not answering, a project file that isn't a plain file or is too big to read, an edit or command of more than 2 MB (not on Codex), a check that can't start or doesn't finish in time | You are asked first | Codex plugins can't ask: it says what wasn't checked, and the command goes ahead |
| A package your private registry serves | Not checked; nothing is said | Not checked; nothing is said |
| A name that may be private, as your project also installs from another registry or which one can't be told | It isn't sent, and you are asked, each time (for npm, until it is in your package.json) | It isn't sent; Codex says so, and the command goes ahead |
| Edits to `package.json`, `requirements*.txt` and `pyproject.toml` | Checked before they are written | Checked when made with Codex's patch tool |
| Before it works | Nothing to do | Codex asks you to trust the plugin's hooks; until you do, none of this runs |

An edit to a shared version list itself (the catalogs in `pnpm-workspace.yaml` or `.yarnrc.yml`) isn't stopped as it is written: in Claude Code, the check before "done" reads it.

It doesn't see inside a script file, `make`, `npm run`, a container or a remote machine, and it doesn't cover cargo or other languages. For Python it doesn't check Poetry (its commands or its own tables in `pyproject.toml`), `uv sync`, `uv tool upgrade`, `pipx upgrade`, Conda, or what a project's own folder brings in (`pip install .`), and the session card doesn't read Python projects yet. A name that may be private is held back when a setting names another registry. Your package manager's own settings (in the folder, the ones above it and your home folder) count everywhere. A lockfile whose packages came from another registry, a script in `package.json`, and any small text file (up to 256 KB) beside your lists, above them, or in a setup folder (`.github`, `.circleci`, `docker`, `scripts`, `bin` and the like, and most whose name starts with a dot, but not an editor's or a build's, such as `.vscode` or `.next`, except for VS Code's `tasks.json`), but for source code, prose, lockfiles and `.env` files, count for edits to a list, the session card, the check before "done" and the one command. They don't count for an install command: npm or pip itself asks its registry for that name a second later, so the guard asks too, and if public npm or PyPI doesn't have it, says it may be a private one of yours. It can't see a registry that is only set somewhere else: in your CI provider's own settings, by a program that isn't one of those files (a Node or Python script, Ansible, Terraform, Nix), in a folder with another name, in another repo or on a machine that isn't this one. It doesn't read JFrog CLI's settings, an Azure `customFeed`, an `.npmrc` under another name, secrets mounted into a Docker build, or Rush's `common/config/rush/.npmrc`. If yours is set only there, put it in the project's `.npmrc` or `pip.conf` too.

A `package.json` changed some other way is checked at the next plain `npm install` in its folder, if the project has a lockfile: the packages the lockfile doesn't have, or has at a version outside the range asked for. That check doesn't read the other packages of a workspace. Gemini CLI and other MCP clients have no guard: there your agent asks Kleronic to check packages.

</details>

<details>
<summary><b>The check before "done"</b></summary>

The guard sees packages one at a time. When your agent is about to say it is done, and a `package.json`, requirements file or `pyproject.toml` changed, Kleronic reads the finished lists once and hands the agent a short list of what to fix:

- a direct dependency, npm or PyPI, with a known advisory (malware, Critical and High first; a lesser one only when a version of the same major clears it), or one that doesn't exist, or not at the version asked for (unless `overrides` or `resolutions` set another: then the version in the lockfile is the one checked)
- a well-known package your source imports, or a server your README, Procfile or Dockerfile starts, that no list has
- two npm packages, both named in your lists, that `npm install` refuses to put together
- a `package-lock.json` that is behind what `package.json` asks for, where `npm ci` stops (a lockfile that is behind only for packages your dependencies bring in isn't seen)

Each thing is said once a session, a turn that changed no list costs no request, and nothing about your source leaves your machine. It says nothing when all is well, and nothing when a registry didn't answer. A fix is meant to work when it is followed as it is written: the command is that of the tool the folder uses (its own lockfile or `packageManager`, else its workspace's), another package that has to move with it is named with a version, a deprecated version is called that, and a fix for a security hole never sends you back to an older major version. Where it couldn't tell, it says "it may need other packages moved too". It doesn't read packages your dependencies bring in, so a clash between those is missed, and with lockfiles of two tools in one folder and nothing that says which counts, it checks both. `kleronic moments mute finish` turns it off.

</details>

<details>
<summary><b>Everything it sends, and private registries</b></summary>

This is all of it (`kleronic sends` prints the same list):

- **To npm (registry.npmjs.org):** the names of the packages an install, an npx run or a package.json edit adds, and of the direct dependencies in your project and the app folders inside it when a session starts, and again at the end of a turn that changed a package list, to see whether they are public and what version they resolve to. A name goes only when npm itself says this install asks the public registry (the guard runs your installed `npm config get registry` in an empty folder, with your settings and the project's registry lines) and nothing that pnpm, yarn or bun reads besides names another registry (one exception: a yarn release or yarn plugin that a project brings along can choose a registry in code, which the guard doesn't read), or when it is one of the exact names known to be public (the packages Kleronic tracks, the 10,000 most downloaded on npm, listed in the plugin, and what your lockfile got from public npm) and nothing says your registry is private. A name npm doesn't have is also searched for, to suggest the right spelling. `npx github:kleronic/plugins` and `kleronic check` send the names of the direct dependencies in the project you run them in, by the same rule, with the version of one written out in full, to see whether it exists. To stop it: uninstall the plugin.
- **To PyPI (pypi.org):** the names of the Python packages that a pip install, uv add, uv pip install, uvx, uv tool run, uv tool install, pipx install, pipx run or pipx inject adds, or an edit to a requirements file or a pyproject.toml, with the version when one is pinned, to see whether they exist and what version they resolve to. Nothing goes when a session starts. At the end of a turn that changed a package list, the names of the direct dependencies in your requirements files and pyproject.toml go too, and when your source needs a package no list has, those of the packages they bring in (the missing one is never sent). `npx github:kleronic/plugins` and `kleronic check` send the same. A name goes only when every pip and uv setting the guard can find asks PyPI itself: the options, the PIP_ and UV_ variables, pip.conf, uv.toml, pyproject.toml and the requirements files. After a step it can't follow (such as sudo or a script run first), only the names on a list of well-known packages that ships with the plugin go. To stop it: uninstall the plugin.
- **To OSV (api.osv.dev, Google's open vulnerability database):** the same names and their versions, once npm or PyPI has shown the name is public, and the IDs of advisories to read. To stop it: uninstall the plugin.
- **To Kleronic, after an install:** the stack choices in it (such as stripe): name, version and the version it replaced. To stop it: `kleronic moments mute guard_line` or `kleronic quiet on`.
- **To Kleronic, when a session starts:** totals of what the plugin did since they were last sent: session cards shown, and how many had a line from your git history; startup credits shown; lines shown after an install; installs let through, blocked and left for you to decide; safe versions or right names from a block then installed; and how often a request got Kleronic's record or a hint beside it, and your agent followed the hint. At most once a day, how long ago the plugin was first used on this machine, as one of six answers and nothing finer: today, 1 to 7 days, 8 to 14, 15 to 28, longer, or not known. The first day itself, and which day was last counted, stay on your machine, and CI and Claude Code's cloud sessions send no such answer. With them goes whether Claude Code ran it, and on Kleronic's own machines a mark that it is us. No name, version, path, date or ID goes with any of it, so nothing in it ties one day to the next. Once a day it also fetches the list of startup credits, and sends nothing with that. To stop it: `kleronic counts off` or DO_NOT_TRACK=1 stops the totals.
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
