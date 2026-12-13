# Owner decisions

Confirmed by Emilio in this program's pane on 2026-12-11 (evening, Central). These replace the "relayed, not confirmed"
rows in WAVE3.md section 3. The constants named there flip to the confirmed value in wave 4, and the default-value
code paths and their tests are removed where they no longer describe the product.

| Id | Decision | What changes |
|---|---|---|
| D-1 | **One-tap Approve also lets the helper fill the employer's form.** | `APPROVE_RECORDS_PERMISSIONS = true`. Label "Approve". The card says: "Approve lets a helper you start fill in this form with your profile, answers and files. It stops before Submit." Nothing is submitted without a further tap by the owner. |
| D-2 | **Nightly search on weekdays.** The search runs overnight, results are prepared overnight, and the inbox is sorted and ready in the morning. | New slice W1-S6 (wave 4): the timer starts the worker's nightly search before the prepare run, on weekday mornings only. Worker side built by the discovery session to `NIGHTLY-SEARCH-CONTRACT.md`. |
| D-3 | **The owner creates the Google "Desktop app" sign-in client.** | Owner task; steps in WAVE3.md section 6. Needed for the real sign-in check before 0.2.0. |
| D-4 | **The Google sign-in is kept on disk, encrypted with a key in the login keychain.** | `SIGN_IN_STORE = "keychain"`. Memory-only stays as the fallback when the keychain refuses. |
| D-5 | **The app may close another running copy of JobBored when the owner clicks.** | `OFFER_STOP_OTHER_COPY = true`. Dialog: "Another JobBored is open. Close it and use this one?" Only a process identified as a JobBored server by its fingerprint, only after the click. |

Earlier owner decisions in this session, for the record: ship the Daily Brief with the accepted check-then-write race
(since closed by W1-S0 verified saves); finish and ship the tabbed dossier (PR #172); publish desktop 0.1.1 to 0.1.3.
