# kleronic/plugins

The Kleronic plugin for Claude Code, Codex, Cursor and VS Code, and the Gemini CLI extension. Built from kleronic/kleronic `apps/plugin` by `node scripts/plugin/marketplace-tree.mjs`; don't edit here.

Claude Code, you in a session (terminal, desktop app, VS Code, JetBrains): `/plugin marketplace add kleronic/plugins`, then `/plugin install kleronic@kleronic`. Your agent, from its shell (works when `claude` isn't on PATH): `curl -fsSL https://raw.githubusercontent.com/kleronic/plugins/main/plugins/kleronic/hooks/install.mjs -o kleronic-install.mjs && node kleronic-install.mjs`. Every other client: https://kleronic.com/install

What's sent: registry-matched package names and versions only. Never file contents, prompts, chats, keys, git remotes or private-registry names. Read-only.

`kleronic status` shows what's on; `kleronic quiet on` leaves only the guard; `kleronic delete` removes everything Kleronic holds for you; `/plugin uninstall kleronic@kleronic` in a session removes the plugin.
