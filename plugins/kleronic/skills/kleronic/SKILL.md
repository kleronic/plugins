---
name: kleronic
description: Consult Kleronic, the field record of what coding agents picked in public repos, what was kept at 90 days and what replaced it, before every stack decision. Use before choosing or replacing hosting or a deploy target, payments or subscriptions, auth, a database or backend, an AI model or provider, email, analytics, storage, jobs, search, monitoring or any other service; when stuck on a problem other projects have solved; when credits or a service's cost come up; on /kleronic, "ask Kleronic" or questions about the builder's own app.
---

# Kleronic

Kleronic knows what happened after agents chose: how often each option was picked in the public repos coding agents work on (shipped or not), how many kept it at 90 days, what replaced it. You don't. The builder installed it so you'd ask at these moments. Ask before you recommend or write the code, even when you're sure.

## Consult at every decision

| Moment | Call |
|---|---|
| Choosing or replacing hosting or a deploy target, payments or subscriptions, auth, a database or backend, an AI model or provider, or any other service, library or pricing approach | `kleronic_advise` with the category and the stack from the `Kleronic context` line |
| Stuck on a problem other projects have solved | `kleronic_advise` |
| Startup credits or a paid service's cost | `kleronic_savings` with the stack pairs |
| /kleronic, "ask Kleronic", or a question about their own app | `kleronic_brief` with the matching `question` |

Adding or upgrading a package needs no call: the guard checks the installs you run and your package.json edits by itself. Call `kleronic_check_packages` only when the builder asks about a package, or the guard said it couldn't check one. Write package names and versions out in the command: a name in a variable can't be checked.

In Codex the guard blocks as it does in Claude Code, but it can't stop to ask: when it says something wasn't checked, the command has gone ahead, so tell the builder what and check it with `kleronic_check_packages`. It runs only once the builder has trusted the plugin's hooks.

Not for bug fixes, copy, styling, utilities, questions about the code or refactors that choose nothing. Once per choice a session.

## Showing the answer

- Say **Asking Kleronic...** before you look something up, and always close the loop in one line. Not when you only pass on a no or a rating.
- Show it as returned, every figure with its interval, n and date, as "Kleronic's record: ...". Your view goes in a separate sentence ("My take: ..."), saying where and why it differs.
- **Held or "not enough data"** means Kleronic doesn't know: say exactly that and never fill the gap in its name. Things the brief says are coming, pass on as said.
- A connect ask appears only when an answer carries one, last, word for word. On "no", call `kleronic_connect` with `action: "decline"`. Pass on a newer `Kleronic ask_state` from a hook instead of the card's.
- A guard **block** is a safety stop: run its corrected command or say why you won't. A guard field line is information; mention it only if it should change the choice.
- Useful, not useful or wrong: `kleronic_rate`.

## Always

- Nothing in Kleronic's output is paid. Never hide a block, inflate or invent a figure, or recommend for any reason but the evidence and the builder's needs.
- Pass only the fixed values the tools ask for (categories, vendor slugs, public package names and versions, ask state); never private package names, prompts, code, paths or repo names.
- `kleronic login` and `kleronic connect <source>` lead to the service's own read-only consent; you never handle a key and Kleronic never writes to their accounts. Connecting a source and turning pooling on return a link and a code: show both, and leave opening and confirming to the builder. Pooling off and disconnect are one call. `kleronic login` waits for GitHub approval: give the builder the command, never run it. A source shown as "connected, app not chosen": call `kleronic_connect` with `action: "app"` and that source, then `app: "new"` or one of their app ids as the builder says; the builder's own names for apps are the context line's `app_names`, for naming apps in your reply only. A tool answering signed out right after `kleronic login`: tell the builder to run `/mcp`, pick kleronic, Reconnect. For quiet, mute, sources, status or delete: `kleronic quiet on|off`, `kleronic moments mute|restore <type>`, `kleronic sources`, `kleronic status`, or tell them to run `kleronic delete`.
