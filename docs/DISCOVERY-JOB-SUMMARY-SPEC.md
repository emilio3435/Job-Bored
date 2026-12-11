# Discovery job summary (Pipeline column AD) — spec

Status: implemented on `feat/discovery-job-summary`. Owner: discovery worker (`integrations/browser-use-discovery`).

## Goal

Give each newly discovered Pipeline row one plain-text line (at most 160 characters) that says what the job is, drawn from the posting's description. The line must never cost the user data: no write may land on a cell, row or column it was not meant for, and the existing H/K/AA score provenance rules must behave exactly as they do without this feature.

## Prior attempt and why it was cut

Commits `6162a2d1` and `acbdb964` (branch `feat/discovery-scan-fields`) added column AD "Summary" as a `fillIfEmpty` member of the AA–AC extension machinery. Independent review found these failures (F1–F9 below). The cause was structural: AD was folded into the same header read, grid growth and row width as AA–AC, and `fillIfEmpty` required a per-row occupancy read. This design removes both couplings rather than patching them.

## Decision 1 — where the summary lives

**Column AD "Summary" in the Pipeline tab, written only when the worker appends a new row, managed outside the A–AC column machinery.**

Alternatives considered:

| Option | Verdict |
| --- | --- |
| Not in the Sheet (worker store + dashboard fetch) | Rejected. The Sheet is the dashboard's only data source; a worker-side store needs a new endpoint, auth, a dashboard fetch path and card UI (owned by another lane), and is invisible to users without a running worker (Apps Script, n8n, etc.). More moving parts, not fewer. |
| An existing column (K Fit Assessment, Q Talking Points, O Notes) | Rejected. K is `overwrite` and tied to H/AA provenance; Q and O hold user-meaningful text with different semantics. Overloading them changes what existing data means. |
| AD as a new member of `PIPELINE_COLUMNS` / `headerRow` | Rejected. That raises `COLUMN_COUNT` to 30, which widens the header read, identity snapshot, Link revalidation, grid growth, the dashboard starter header and setup-doctor fallback. Every failure F1–F3 and F7 came from that widening. |
| **AD as an append-only auxiliary column** | **Chosen.** Every existing code path keeps reading and writing A–AC exactly as before. AD is touched in only two places: a one-time header adoption and the `values.append` request for new rows. |

Consequences, stated plainly:

- Re-discovered rows never gain or change a summary (AD merge rule: `preserve`; written only on append, like AC). Backfilling existing rows is out of scope; it would need a per-row write keyed by row number, which is exactly what F5 showed to be unsafe without a conditional-write primitive.
- The dashboard starter header, setup-doctor fallback and `schemas/pipeline-row.v1.json` `headerRow` stay A–AC. The schema describes AD under a new `workerAppendColumns` list. A Sheet that never sees an appended summary never gains AD.
- Showing the summary on dashboard cards is a follow-up for the cards owner (`pipeline.js`); it reads AD by header label "Summary" when present.

## Decision 2 — when AD may be written (header and grid rules)

The summary step runs only when all of these hold, evaluated in order. Any failure turns summaries off for this run, adds one warning where useful, and changes nothing else.

1. **At least one row to append carries a non-empty summary.** Otherwise the step does no reads and no writes.
2. **A–AC were fully writable this run** (`rowWidth === 29`): the AA–AC header phase finished, and no AA–AC column was dropped for want of grid. This is decided *before* and *independently of* anything about AD. The AD step reads and writes no AA–AC state, so a refused AD growth can never skip the AA header or the AA scorer write (F1).
3. **AD exists in the grid.** The step reads `AD1` with `valueRenderOption=FORMULA`. If Sheets answers 400 "exceeds grid limits", the step grows the grid to 30 columns with `appendDimension`. If growth is refused, summaries are off for the run (warning) and the rows are appended at A–AC.
4. **AD1 is confirmed "Summary"** using a read that sees real content (`FORMULA` render; a number, boolean, formula string or whitespace is content):
   - `AD1` is exactly the string `Summary` (after trimming) → enabled.
   - `AD1` is empty *and* the whole of `AD2:AD` is empty under `FORMULA` render → the worker writes `Summary` to `AD1`, then enabled.
   - `AD1` is anything else (a custom label, `2026`, `TRUE`, `=""`) → disabled silently, like a custom AA–AC label.
   - `AD1` is empty but `AD2:AD` holds anything → disabled with a warning; the worker never adopts a column that holds a user's data.
5. **AD1 is re-confirmed in the same request as the pre-append Link read**, on every append attempt including retries: one `values:batchGet` of `E2:E` and `AD1`. If `AD1` is no longer `Summary` (renamed, cleared) or the read fails with a grid-limit error (column deleted), AD is dropped from this and later attempts and the rows are appended at A–AC.

No other request in the worker reads or writes AD. The patcher and expired-job cleanup continue to read only through Y; the update phase continues to revalidate and write only through AC.

## Decision 3 — occupancy semantics

- **Header adoption** (rule 4) is the only occupancy decision, and it is column-wide, not per-row. A cell counts as occupied when the `FORMULA` render returns anything other than an absent cell or the empty string: numbers, booleans, formulas (including ones that display nothing, like `=""`) and whitespace-only text (including U+00A0) are occupied.
- **Row cells** need no occupancy check. AD is written only through `values.append` with `insertDataOption=INSERT_ROWS`, which inserts fresh rows; the AD cell of an inserted row is empty by construction. There is no read-by-row-number and no write-by-row-number for AD, so a user sort cannot redirect a summary to another job (F5).

## Decision 4 — literal-text writes

The append request uses `USER_ENTERED` (as all worker writes do). Each AD cell is sent as `'` + summary. Sheets stores a leading apostrophe as a text marker, not as part of the value, so `2026`, `1/2/2026`, `3e5`, `TRUE`, `=1+1` and `'tis` are all stored as the literal summary text (F9). The shared formula escaper leaves the already-prefixed value alone.

## Decision 5 — how the summary is generated

`buildJobSummary(description, { company })` in `src/normalize/job-summary.ts` produces the line. It runs where the source's description is still structured (ATS HTML before flattening, or plain text with line breaks); the lead normalizer falls back to the flattened `descriptionText` when a source did not supply one.

1. **Blocks from structure.** HTML (including Greenhouse's entity-encoded `&lt;p&gt;`) is split at block tags (`p`, `div`, `li`, `h1`–`h6`, `br`, `tr`, `section`, `ul`/`ol`). A block is a *heading* when it is an `h1`–`h6`, or when its whole text sits inside `strong`/`b`. Plain text is split at line breaks; a line is a heading only when it matches a known section label (for example `About the role`, `Responsibilities:`, `About us`, `Benefits`). Short lines are never treated as headings by length alone (F7a).
2. **Section-aware skipping.** Blocks under employer, benefits, pay, legal or application headings (`About us`, `Who we are`, `Our mission`, `Life at …`, `Benefits`, `Perks`, `Compensation`, `Equal opportunity`, `How to apply`, …) are skipped. A role heading (`About the role`, `The role`, `What you'll do`, `Responsibilities`, `Overview`, `Job summary`, …) re-opens content.
3. **Boilerplate blocks.** Outside a role section, a block is skipped when it describes the employer rather than the job: it starts with `At <Company>`, `<Company> is/was/has/builds/…`, `Founded in`, `We are a/an/the`, `We're a/an/the`, `Our mission`, `Join us`, or is an EEO, privacy or cookie statement. `We're looking for…`, `We are hiring…` and `You will…` are role text, not boilerplate (F7b).
4. **Choice.** The first block in a role section wins; otherwise the first non-heading, non-boilerplate block. If only boilerplate remains, the summary is empty — no summary is better than an employer blurb.
5. **Cleanup.** Leading bullets and a glued label (`Overview: …`) are removed, whitespace (including newlines and control characters) is collapsed to single spaces.
6. **Length.** At most 160 Unicode code points including the ellipsis. The text is cut on grapheme boundaries (`Intl.Segmenter`), so no surrogate pair or emoji sequence is split (F7c); the cut prefers the last word boundary past half the limit, trims trailing punctuation, and appends `…`.

Examples:

| Input | Summary |
| --- | --- |
| `<h2>About Acme</h2><p>Acme is the leading platform for widgets.</p><h2>The role</h2><p>Build accessible tools for designers.</p>` | `Build accessible tools for designers.` |
| `<p><strong>Who we are</strong></p><p>We are a fintech startup.</p><p><strong>What you'll do</strong></p><ul><li>Build accessible tools</li></ul>` | `Build accessible tools` |
| `&lt;p&gt;At Acme, we love widgets.&lt;/p&gt;&lt;p&gt;You will own the billing API.&lt;/p&gt;` (Greenhouse) | `You will own the billing API.` |
| `About us\nAcme builds rockets.\nResponsibilities:\nDesign flight software.` (plain text) | `Design flight software.` |
| `<p>Acme is an equal opportunity employer.</p>` | *(empty)* |
| 300 characters ending in emoji | ≤160 code points, ends in `…`, no lone surrogate |

## Failure scenarios and how each is prevented and tested

All tests are deterministic and use the worker's fake Sheets (`tests/sheets/fake-sheets.ts`), extended with grid width, `FORMULA` rendering of typed cells (numbers, booleans, formulas) and the existing read/write hooks. Test file: `tests/sheets/summary-column.test.ts`; summary quality: `tests/discovery/job-summary.test.ts`.

| # | Failure (source) | Prevention | Test |
| --- | --- | --- | --- |
| F1 | Refused AD growth skipped the AA header/scorer write, so a later heuristic run overwrote an LLM H/K (R1 B3, R2 #1) | AD step runs after, and separately from, the AA–AC phase and cannot change `rowWidth` or the blanked-column set; AD needs `rowWidth === 29`. | 29-column grid, blank `AA1`, `AA2=heuristic`, growth refused: LLM run writes H/K and `AA2=llm:…`, AA1 gets its header; a later heuristic run (growth allowed) keeps H/K/AA. Also: A–Z grid whose AA–AC growth is refused never requests AD or a 30-column grid. |
| F2 | A FORMULA occupancy read by row number raced a user sort plus a 429 retry, writing job A's values on job B's row (R2 #2) | No per-row AD read or write exists; AD is written only by `INSERT_ROWS` append. Update phase unchanged (Link revalidated in the same read as the row). | Replay: two re-discovered rows plus a new lead; the sheet is sorted during the AD header read, which first answers 429. Every row keeps its own title, salary, score and scorer; existing rows' AD stays empty; only the appended row has a summary. |
| F3 | `FORMATTED_VALUE` reads treated numbers, booleans and blank-result formulas as empty, so AD1/AD cells were overwritten (R1 B1) | Header adoption reads with `FORMULA` and treats any non-empty raw value as content; row cells are never overwritten (append only). | `AD1` = `2026`, `TRUE`, `=""` or `My column` → no AD write, row appended at A–AC. `AD1` blank with `AD2` = `=""`, `0`, `FALSE` or U+00A0 → no adoption, warning. Rediscovered row with existing AD value → AD unchanged. |
| F4 | Patcher reads past the grid broke "mark Applied" on 29-column sheets (R1 B2) | Patcher and cleanup still read only through Y (unchanged on main); the AD step adds no reads to them. | Patcher marks Applied on a 29-column grid, and on a 30-column grid after summaries were adopted; no request reaches past Y. |
| F5 | A concurrent AD1 rename left a summary under a custom header (R1 #6) | AD1 re-read in the same batchGet as the pre-append Link read, on every attempt. | Rename during the adoption phase → append at A–AC, no summary. First append answers 503, AD1 renamed before retry → retry drops AD. |
| F6 | Pending pre-upgrade starter sheet stuck on a 30-column header PUT (R1 #7) | Starter header and setup-doctor stay A–AC; only the worker adds AD. | Contract test: starter header and schema `headerRow` remain 29 columns; `workerAppendColumns` documents AD. |
| F7a | Short role lines (`Build accessible tools`) dropped as headings (R1 #8) | Headings come from markup or known labels, never from length. | HTML list item and plain-text short line both kept. |
| F7b | Summaries started with company boilerplate | Section-aware and pattern-based boilerplate skipping; empty when only boilerplate. | Greenhouse entity-encoded "At Acme…" intro, "About us" section, `<strong>` headings, EEO-only text. |
| F7c | Truncation split surrogate pairs | Grapheme-safe cut, code-point limit. | Emoji and ZWJ sequences at the boundary: no lone surrogate, ≤160 code points. |
| F8 | ATS text flattened before heading detection (R2 ship-later) | Summary computed from raw HTML in providers and public fetchers before `toPlainText`. | Provider-level test: Greenhouse/Lever/Ashby raw HTML → summary from the role section. |
| F9 | Numeric or date-like text coerced by `USER_ENTERED` (R1 #10) | Every AD cell sent as `'` + text. | Wire-body assertions for `2026`, `1/2/2026`, `=1+1`, `'tis`. |

## Review round 1 (PR #182) fixes

| # | Finding | Fix | Test (`summary-column.test.ts` / `job-summary.test.ts`) |
| --- | --- | --- | --- |
| R1-B1 | A 429 on the AD1 header write was retried blindly and overwrote a value typed meanwhile | The header write is sent without transport retries; before each retry `AD1:AD` is read again under `FORMULA` and adoption re-decided. A write lost in transit that landed is recognised by the re-read. | `R1-B1: a header write answered 429 …`, `R1-B1: a header write lost in transit …` |
| R1-B2 | `A:AD` let Sheets pick a later table (notes at `AD4:AE5`) and write the row from AD | The summary append is anchored on the header row, `Pipeline!A1:AD1`, so Sheets appends to the table that holds the header and the row starts in A. The A–AC append keeps main's `A:AC` range unchanged. The fake Sheets models Google's table detection (`modelAppendTables`). | `R1-B2: with another table under AD …`, `R1-B2: the A–AC append (no summaries) behaves as on main …` |
| R1-B3 | A definitive AD rejection (protected AD, HTTP 403/400) aborted the whole append | On a 400/403 response while AD is on (a response means nothing was written), AD is dropped with a warning and the loop re-reads the Links and appends at A–AC, at most once. Transport errors keep the existing re-check-then-retry path. | `R1-B3: a definitive rejection …`, `R1-B3: when the A–AC retry is rejected too …` |
| R1-#4 | The final AD1 check accepted `="Summary"` | A `FORMULA` read of AD1 must return the literal string immediately before the unchanged Link + AD1 batchGet. | `R1-#4: a formula that displays Summary …` |
| R1-#6 | `In this role you will build APIs.` was taken as a heading | Plain-text headings are whole-line labels, or short (≤4 words) unpunctuated lines led by one. | `R1-#6` |
| R1-#7 | Quoted `>` in attributes and `>` in comments leaked into text | The tokenizer tracks quoted attribute values and skips `<!-- … -->` through `-->`, still visiting each character once. | `R1-#7` |
| R1-#8 | The 50 KB cap could split a surrogate pair | The cap backs off one code unit when it would end on a high surrogate. | `R1-#8` |
| R1-#10 | AD1 was claimed although the only summary row was deduplicated late | A Link read right before adoption must leave at least one summary-bearing row still new. | `R1-#10` |

Follow-ups, not fixed here: R1-#5 (a benefits-only posting can fall back to the flattened benefits text; a bold sub-heading inside Benefits re-opens content) and R1-#9 (Lever `lists` responsibilities are not fed to the summary).

Behaviour note for R1-B2: anchoring on `A1:AD1` appends after the table that contains the header. If a Pipeline has a fully blank row in the middle, new summary rows are inserted at that gap (INSERT_ROWS shifts later rows down) rather than after the last block. No data is overwritten; the dashboard reads every row.

## Residual risks (accepted)

- Between the adoption read and the `AD1` header write, or between the pre-append `AD1` re-read and the append, a user edit to `AD1` can race the worker. The Sheets values API has no conditional write; the window is one request long, the same as the existing AA–AC header and Link-dedupe windows. Rule 5 bounds it to one append.
- Existing rows are not backfilled. A future backfill needs its own spec.
- The dashboard does not render AD yet.

## Contract changes

- `schemas/pipeline-row.v1.json`: new `workerAppendColumns` entry for AD Summary. `headerRow` and `columns` unchanged.
- `AGENT_CONTRACT.md` Pipeline section and `README.md` Sheet Structure: AD described.
- `docs/CONTRACT-CHANGELOG.md`: additive entry.
- `scripts/test-pipeline-contract.mjs`: checks AD in schema, README and the worker constant.
