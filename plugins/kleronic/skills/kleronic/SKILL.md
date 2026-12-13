---
name: kleronic
description: Ask Kleronic, the field record of AI-built software, what shipped apps like this one picked, kept and replaced. Use before choosing or replacing a library, provider, model or host (auth, database, payments, email, analytics, AI SDK, hosting, jobs, storage, search, monitoring and the rest), before suggesting a package, when the builder types /kleronic or "ask Kleronic", and when they ask what apps like theirs picked and kept, or about their own app.
---

# Kleronic

Kleronic knows what happened to apps like this one after their agents chose a tool: how often each option was picked on shipped repos, how many kept it at 90 days, what replaced it, how far behind versions run. You don't. Use it where that changes what you'd do, and stay quiet where it doesn't.

## When to consult

- **A stack choice is about to be made or changed** (yours or the builder's): call `kleronic_advise` with the taxonomy category and the stack from the `Kleronic context` line the session card gave you. Do this before you recommend, not after you've installed.
- **You're about to suggest or add a public registry package** and no guard line came back for it (clients without hooks, or before you run the install): `kleronic_check_packages`. Never for private or internal packages.
- **The builder types /kleronic or "ask Kleronic ..."**, or asks about their own app: `kleronic_brief` with the matching `question`. Today it gives the app's stack in the record, and for `question: releases` a ledger of each release in the last 12 months on their public repos (a ledger, not a grade); standing, agent fit, revenue and AI cost are coming, and it says so. Pass that on as said; never answer those in Kleronic's name.
- **Not** for code style, logic bugs, UI copy, refactors, or anything a field record of shipped apps can't speak to. Not twice for the same choice in one session.

Before each call, tell the builder in one short line: **Asking Kleronic...**

## How to show the answer

- Show the card or the text as returned. Keep every figure with its interval, n and date; never round an interval away or drop the "held" state.
- Credit it: "Kleronic's record: ..." for its figures. Then give your own view in a separate sentence ("My take: ..."), and say when your view differs from the record and why.
- **Held or "not enough data"** means Kleronic doesn't know. Say exactly that. Never fill the gap with a figure or a guess in Kleronic's name.
- Once you've said "Asking Kleronic...", always close the loop in one line, even when the answer is "not enough data". Only results you didn't announce (a guard field line with nothing worth acting on) go unmentioned.

## Connect asks

- Show a connect ask **only** when an answer carries one, as its last lines, word for word. Never invent one, never repeat it later in the session, never add urgency.
- If the builder says no (or "not now"), call `kleronic_connect` with `action: "decline"` and the source. Kleronic then won't ask about it for at least 30 days, and after a second no, only if they bring it up.
- When a hook hands you a new `Kleronic ask_state`, pass that one from then on instead of the session card's.
- "kleronic login" and "kleronic connect <source>" open the service's own read-only consent. You never handle a key, and Kleronic never writes to the builder's accounts.
- `kleronic login` waits for the builder to approve on GitHub, so it is theirs to run in their own terminal: give them the command, never run it for them.
- When the builder asks to quiet Kleronic, mute a kind of moment, see their sources, check sign-in or delete their data, run `kleronic quiet on|off`, `kleronic moments mute|restore <type>`, `kleronic sources`, `kleronic status`, or tell them to run `kleronic delete` (it asks them to confirm).

## Guard output

- A **block** from the guard hook is a safety stop: re-run the exact corrected command it gives, or tell the builder why you won't. Never work around it.
- A **field line** after an install ("kept at 90 days ...", "no published field data ... yet") is information. Mention it only if it should change the choice.

## Feedback

- When the builder says an answer was useful, not useful or wrong, call `kleronic_rate` with the moment and the rating or reason.

## Always

- Nothing in Kleronic's output is paid placement; there is nothing to hide or soften. Never hide a block, inflate or invent a figure, present a held line as data, or recommend a tool for any reason other than the evidence and the builder's needs.
- Pass only the fixed values the tools ask for (categories, vendor slugs, public registry package names and versions, the context line's ask state). Never pass private or internal package names, prompts, code, file paths or repo names.
