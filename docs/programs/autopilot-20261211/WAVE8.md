# Wave 7 result and Wave 8 orders (sessions that end without a sign-out)

Written by the program host after wave 7. **This file wins over the earlier wave files where they disagree.**

## 1. Wave 7 result

Trains: `feat/autopilot-w4-release-check` `cfc1ee54`, `feat/autopilot-w3-mac-app` `b657f993`, `feat/autopilot-w2-morning-page`
`0e6c2f95`, `feat/autopilot-w1-approvals-inbox` `284d8d84`. Top: `npm test` 9463 tests, 9455 pass, 1 fail (known red), the same in
three runs in a row with no native exit crash; release check RC-1 to RC-8 (source), RC-1 to RC-9 (packaged); canary catches every break.

Fixed and held against the adversary: the poll after sign-out, the blank-identity approval, the run log wording, the exit flake, worker
`own`, the contract test ports; and a session ended by token expiry or a 401 now clears the same things as the Sign out button.

Still open (same cause): a session that ends by **closing the tab or reloading** runs no clean-up. A queued stage move (with the role's
title) and the wrong-row incident record stay in `localStorage`, and are posted or drawn when a **different account** signs in next.

## 2. The rule (host decision; the owner can change it)

Private records kept in browser storage belong to the Google account that made them.

- **Explicit Sign out** and a session ended by expiry or a 401 keep doing what they do now: everything is dropped.
- **Tab close, reload, app quit:** records stay, so work queued while the helper was down is not lost. Every stored record that holds
  role text or a queued action carries an owner tag (a stable id of the signed-in Google account; not the email in clear if a hash will
  do). This covers at least `jobBored:workflowAction:v1:*`, `jobBored:writeIncident:v1`, `jb-v2-flowing-recents`, and every other key
  the audit in item 3 finds.
- **At boot and at every sign-in, before anything is drawn, read by a module or posted:** records whose tag is not the account now
  signed in are deleted. Records with no tag (written by an older build) are deleted. While nobody is signed in, nothing from these
  records is drawn or posted.
- The account id must be known before the first post or draw. If the app cannot learn it, it treats the records as not its own and
  deletes them.

## 3. Wave 8 lane J1 (`feat/autopilot-w1-sol-fixes-4`, from train 4)

1. Implement the rule. Reproduce the adversary's cases first with the real modules: (a) queue a move as A with the helper down, start a
   new page (new module instances over the same storage), sign in as B: nothing of A's is posted or drawn; (b) the same with A's
   wrong-row incident and the recents list; (c) the same page sequence signing in as A again: A's queued move IS posted once, and the
   incident is still shown.
2. A session ended by expiry also ends the Sheet loader's read in flight (`sheetsRead.endSession()`), so a late answer neither paints
   while signed out nor joins the next account's load.
3. The `role-workflow.js` poll does not read `/roles` for a Sheet the signed-in account has not read in this session (the same gate
   the inbox uses).
4. Audit: list every `localStorage`, `sessionStorage` and IndexedDB key any script in this repository writes that can hold role text
   (title, company, link, notes, résumé or letter text), who writes it, whether it is owner-tagged, and what happens to it at sign-out,
   at expiry and at a different account's sign-in. Fix the ones this program or the workflow dossier writes. Report the rest (for
   example `jobbored.favorites.pending`, `jb_enrichment_v1`, `jb_ats_scorecard_v1`) with a recommendation; they predate this program.
