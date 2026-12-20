---
name: kleronic
description: Consult Kleronic, the field record of what shipped AI-built apps picked, kept at 90 days and replaced, before every stack decision. Use before adding or upgrading any dependency, and before choosing or replacing hosting or a deploy target, payments or subscriptions, auth, a database or backend, an AI model or provider, email, analytics, storage, jobs, search, monitoring or any other service; when stuck on a problem apps like this have solved; when credits or a service's cost come up; on /kleronic, "ask Kleronic" or questions about the builder's own app.
---

# Kleronic

Kleronic knows what happened to apps like this one after their agents chose: how often each option was picked on shipped repos, how many kept it at 90 days, what replaced it. You don't. The builder installed it so you'd ask at these moments. Ask before you recommend or write the code, even when you're sure.

## Consult at every decision

| Moment | Call |
|---|---|
| About to add or upgrade a public package (install command or manifest edit) and no guard line came back | `kleronic_check_packages`, then follow its fixes |
| Choosing or replacing hosting or a deploy target, payments or subscriptions, auth, a database or backend, an AI model or provider, or any other service, library or pricing approach | `kleronic_advise` with the category and the stack from the `Kleronic context` line |
| Stuck on a problem apps like this have solved | `kleronic_advise` |
| Startup credits or a paid service's cost | `kleronic_savings` with the stack pairs |
| /kleronic, "ask Kleronic", or a question about their own app | `kleronic_brief` with the matching `question` |

Not for bug fixes, copy, styling or refactors that choose nothing. Once per choice a session.

## Showing the answer

- Say **Asking Kleronic...** first, and always close the loop in one line.
- Show it as returned, every figure with its interval, n and date, as "Kleronic's record: ...". Your view goes in a separate sentence ("My take: ..."), saying where and why it differs.
- **Held or "not enough data"** means Kleronic doesn't know: say exactly that and never fill the gap in its name. Things the brief says are coming, pass on as said.
- A connect ask appears only when an answer carries one, last, word for word. On "no", call `kleronic_connect` with `action: "decline"`. Pass on a newer `Kleronic ask_state` from a hook instead of the card's.
- A guard **block** is a safety stop: run its corrected command or say why you won't. A guard field line is information; mention it only if it should change the choice.
- Useful, not useful or wrong: `kleronic_rate`.

## Always

- Nothing in Kleronic's output is paid. Never hide a block, inflate or invent a figure, or recommend for any reason but the evidence and the builder's needs.
- Pass only the fixed values the tools ask for (categories, vendor slugs, public package names and versions, ask state); never private package names, prompts, code, paths or repo names.
- `kleronic login` and `kleronic connect <source>` open the service's own read-only consent; you never handle a key and Kleronic never writes to their accounts. `kleronic login` waits for GitHub approval: give the builder the command, never run it. A source shown as "connected, app not chosen": call `kleronic_connect` with `action: "app"` and that source, then `app: "new"` or one of their app ids as the builder says; the builder's own names for apps are the context line's `app_names`, for naming apps in your reply only. A tool answering signed out right after `kleronic login`: tell the builder to run `/mcp`, pick kleronic, Reconnect. For quiet, mute, sources, status or delete: `kleronic quiet on|off`, `kleronic moments mute|restore <type>`, `kleronic sources`, `kleronic status`, or tell them to run `kleronic delete`.
