# W2: One morning page

Program: autopilot-20261211. Workstream W2 of four (W1 agent inbox, W2 morning page, W3 real Mac app, W4 packaged-app release check).
Branch: `feat/autopilot-program`. Read against commit `50687454`. One draft PR for the whole workstream; each slice below is one commit in it.

Status of this document: design, not built. Line numbers were verified by reading the files at that commit. No tests were run while writing it. Anything not verified is listed under "Unverified" at the end of the Risks section.

---

## 1. Outcome

When Emilio opens JobBored he lands on one page, top to bottom:

1. **What changed** since he last looked: new roles found, new replies, what the overnight run did (or that it failed).
2. **Ready for your approval**: drafts the agent prepared, each with Approve, Edit, Skip. Nothing on this page sends anything to an employer.
3. **Needs you today**: replies to answer, interviews to prep, follow-ups due or slipped, open offers, applications gone quiet.
4. **Fresh roles** worth applying to.
5. **Your week**: moves against his own goals.
6. **Let these go**: cold applications to close in one tap.

Every role appears in exactly one of sections 2, 3, 4 or 6. A number shown anywhere on the page equals the number of cards he can reach by following it.

Opening a role replaces the page with the dossier. Closing it (the Close button, the Today tab, Escape, or the browser's Back) puts him back at the same scroll position with focus on the button he used. Pipeline and Leads stay one click away as quieter tabs. "Dossier" is no longer a tab, because it is not a place you go to; it is what a role opens into.

The page works before W1 exists: the approval section stays hidden until something registers as its data source, and every other section runs on the Sheet alone, as it does today.

---

## 2. Current state

Paths are relative to the repo root.

### 2.1 Two regions, one view, two engines

- The "Today" view already shows two sibling regions on one scrolling page: `VIEW_REGIONS.today = ["today", "dawn"]` (`flowing-chrome.js:35-40`). Hosts are `index.html:365` (`[data-region="today"]`) and `index.html:374` (`[data-region="dawn"]`).
- Today queue: `today-data.js` ranks, `today.js` draws. Bands in order: reply, prep, follow-up, due, offer, stale, fit (`today-data.js:46`). A row lands in the first band it matches (`classify`, `today-data.js:262`).
- Daily Brief: `dawn-data.js` `getDawnViewModel` (`:935`) builds the view-model, `dawn.js` `buildHtml` (`:775`) draws masthead, recap, fresh-roles carousel, weekly moves and the let-go list.
- View switching is CSS: `flowing-chrome.css:634-649` hides other views' regions under `html body.jb-v2[data-jb-view=...]:has(#dashboard)` with `!important`. Regions are revealed after sign-in by `jb-v2-legacy-hide.css:67-86` (`body.jb-v2.jb-authed`).

### 2.2 The ownership rule today, and where it leaks

- Today draws only its first 7 items: `VISIBLE_ITEMS: 7` (`today-data.js:664`), `getTodayQueue({ limit: MAX_ITEMS })` (`today.js:321`).
- The Brief removes exactly those 7 keys from fresh roles and let-go: `todayQueueFor` (`dawn-data.js:882-902`), `notOnToday` (`dawn-data.js:965`). Today hands cold applications to the Brief: `isColdForBrief` (`today-data.js:245`, used at `:352`), one rule with `isColdApplication` (`dawn-data.js:676`).
- So ownership depends on a display cap. Three consequences, verified in code:
  1. **Rows that need the owner can be invisible.** The 8th and later non-fit items (for example ten quiet applications) are sliced off (`today-data.js:645-646`) and appear nowhere. The counts line still counts them (`today.js:269`), so "9 gone quiet" can sit above 7 rows with no way to see the rest.
  2. **Untouched roles are split across two surfaces.** New/Researching roles fill Today's leftover slots as "Worth a look" and the rest go to the Brief carousel, with different buttons on each (Today: Start researching / Pass; Brief: Open dossier / Draft cover letter / Mark expired).
  3. **A latent double listing.** `buildLeads` takes every New/Researching row (`dawn-data.js:531`). A New row with a logged reply is Today's "reply" item; if it is ranked 8th or later it is not in the excluded set and also shows in the carousel.
- Recap counts cover every row while its chips skip rows Today shows (`dawn-data.js:828-830`), so the count and the chips disagree by design.

### 2.3 The dossier is a view

- `role` is a view with its own tab "Dossier 04" (`flowing-chrome.js:28-33`). Every surface opens a role through `JobBoredFlowing.openRole.set(key)` (`flowing-store.js:290`), which pushes `#role=<key>` as one history entry so Back closes it (`flowing-store.js:145-184`).
- The chrome follows `jb:role:opened`: records the opener (`captureOpener`, `flowing-chrome.js:501`), shows the role view (`onRoleOpened`, `:543`). On close it shows the opener's view and refocuses the opener (`onRoleClosed`, `:574`).
- Not restored on close: scroll position. `showView` scrolls to the top on every view change (`flowing-chrome.js:461-463`).
- Leaving the dossier by a tab keeps the role open in the store, which is why `wrapOpenRole` exists (`flowing-chrome.js:556`).
- The default place to return to, when nothing was captured (a deep link), is Pipeline (`flowing-chrome.js:575`, `:531`).
- The dossier layout contract requires the dossier frame to be as wide as the page and not inside a scroll container, or the sticky docket breaks (`tests/e2e-smoke/dossier-layout.spec.mjs:11-20`). The docket parks under the measured height of `.page-top` (`role.js:279`).
- The tabbed "workflow" dossier is independent of where the dossier mounts. It needs `roleWorkflowEnabled` plus the local API (`role-workflow.js:15-33`). Its tabs are `data-case-tab` buttons (`role-case.js:1775-1787`); there is no public way to open a role on a given tab.

### 2.4 Chrome

- Four equal tabs numbered 01 to 04 (`flowing-chrome.js:28-33`, built at `:187-215`).
- The first Tab stop is "Skip to Pipeline", which switches view (`flowing-chrome.js:658-665`).
- Cmd/Ctrl+K forces the Pipeline view and focuses its search (`flowing-chrome.js:698`).
- Fixture mode (`COMMAND_CENTER_CONFIG.roleWorkflowFixture`) starts on Pipeline, not Today (`flowing-chrome.js:667-671`).

### 2.5 What an inbox could read today

- Nothing in Today or the Brief models "a draft is ready".
- The local workflow API already lists roles with their packet and applying state: `GET /api/workflow/roles?sheetId=` (`server/workflow-api.mjs:194`), and the client caches that list per sheet (`role-workflow.js:190-202`, `getRole` at `:291`). Approval and receipt are existing action types (`server/workflow-state.mjs:19`). W1 owns turning this into an inbox; W2 only defines what it needs from it (section 6).

### 2.6 Writes

- Today's actions are intents on the bus (`jb:role:writeback`, `jb:pipeline:move`), resolved to a Sheet row by index or link in `flowing-writes.js:429-459`.
- The Brief's let-go flow captures a job reference at render (`dawn.js:506`), reads the live Sheet before writing (`checkSheetRow`, `dawn.js:457`), and writes through `sheetsWrite.applyCells(..., { jobRef })` which refuses when the job is gone (`sheets-writeback.js:1896-1925`). `jobRefAt` / `indexOfJobRef` are the stable-identity helpers (`sheets-writeback.js:1950-1951`).

### 2.7 Stale documentation

`DAWN.md` describes a hero / funnel / activity layout that no longer ships. `dawn-data.js` still scrapes hidden legacy DOM for `hero`, `funnel`, `activity`, `noticings`, `headline` (`:89`, `:195`, `:940-946`); the renderer ignores those fields.

---

## 3. Design

### 3.1 Principles

1. **One classification, one ownership function.** `today-data.js` already decides what every row means. Ownership becomes a second pure function in the same file. No third engine.
2. **Ownership by kind, never by cap.** A cap decides how many cards are drawn before "Show more". It never decides which surface owns a row.
3. **Keep the region hosts.** `[data-region="today"]` and `[data-region="dawn"]` keep their ids, attributes and existing class names. One new host is added above them. New markup gets new class names (`morning-*`), per the split with the repaint session.
4. **Takeover, not a side panel**, for the dossier (reasons in 3.6; it is also open decision D1).
5. **No UI flags.** The approval section appears when a data source registers. That is a capability check that behaves the same in dev and in the packaged app.
6. **Nothing is sent.** W2 calls no endpoint that contacts an employer and refuses to draw an Approve button for any item that could.

### 3.2 Ownership model

Added to `today-data.js`, published on `JobBoredToday.data`:

```
NEEDS_BANDS = ["reply", "prep", "follow-up", "due", "offer", "stale"]
OWNERS      = ["ready", "needs", "fresh", "letgo"]

getOwnership({ jobs?, now?, readyKeys? }) -> {
  generatedAt: ISO string,
  byKey:  { "<jobKey>": "ready" | "needs" | "fresh" | "letgo" },
  needs:  { items: Item[], counts: { reply, prep, "follow-up", due, offer, stale } },
  freshKeys: string[], letGoKeys: string[], readyKeys: string[],
  totals: { ready, needs, fresh, letgo }
}
```

`jobKey` is the pipeline index as a string, the key every existing surface uses. `Item` is the unchanged `getTodayQueue` item shape (`today-data.js:613-634`), including `action` and `more`.

Rule, first match wins, for each row that is not dismissed and not in an archived stage:

| Order | Owner | Condition | Section |
|---|---|---|---|
| 1 | `ready` | `readyKeys[jobKey]` is true (the inbox holds an item for this role) | Ready for your approval |
| 2 | `needs` | `classify` returns a reason in `NEEDS_BANDS` | Needs you today |
| 3 | `fresh` | `classify` returns reason `fit` (stage New or Researching with nothing more urgent) | Fresh roles |
| 4 | `letgo` | `classify` returns null and `isColdForBrief` is true | Let these go |
| 5 | none | everything else (for example Interviewing with a date three weeks out) | Pipeline only |

Notes:

- Rules 2 to 4 are already mutually exclusive because `classify` returns one verdict per row. The function only makes that the single source both renderers read.
- `needs.items` is the full ranked list (existing sort: band rank, then `_order`, then row order). It is never sliced by this function.
- `getTodayQueue` keeps its signature and default behaviour, so `nextStepFor`, the recruiter strip and `app.js` callers are untouched. It gains two optional inputs: `bands` (keep only these reasons; `counts` still cover every band) and `excludeKeys`.
- When the inbox owns a role that also has an urgent Today reason, the role shows once, in Ready, and its card carries that reason as a line (`JobBoredToday.data.nextStepFor(row).headline`, for example "They replied — you owe an answer"). See open decision D4.
- "What changed" and "Your week" own no roles. They show counts only.

Consumers:

- `today.js` draws `needs.items`.
- `dawn-data.js` replaces `todayQueueFor(...).visible` and `notOnToday` with `byKey`: `leads = buildLeads(rows owned by fresh)`, `letGo = buildLetGo(rows owned by letgo)`. `getDawnViewModel` accepts `opts.readyKeys` and passes it through. `vm.today` stays and becomes `needs.items`. New field `vm.owned = totals`.
- When `today-data.js` is absent (some unit harnesses), `dawn-data.js` falls back to what it does today in that case: no exclusions.

### 3.3 Page structure and DOM contract

Three sibling region hosts make the page, in this DOM order. Only the first is new.

```
<section data-region="morning" id="region-morning" aria-label="This morning">   NEW host (index.html, before region:today)
<section data-region="today"   id="region-today"   aria-label="Today">           existing host, becomes "Needs you today"
<section data-region="dawn"    id="region-dawn"    aria-label="Daily Brief">     existing host, becomes fresh + week + let go
```

`VIEW_REGIONS.today` becomes `["morning", "today", "dawn"]`. The view id stays `today`; `body[data-jb-view="today"]` keeps meaning "the home page".

Sections, in order, with the attributes every section root carries:

| # | `data-morning-section` | Root element | Rendered by | Heading (h2) |
|---|---|---|---|---|
| 1 | `changed` | `section.morning-section.morning-changed` inside the morning region | `morning.js` | What changed |
| 2 | `ready` | `section.morning-section.morning-ready` inside the morning region | `morning.js` | Ready for your approval |
| 3 | `needs` | the today region element itself | `today.js` | Needs you today |
| 4 | `fresh` | `.brief-leads-section` (existing) | `dawn.js` | Apply while it's fresh (existing text) |
| 5 | `week` | `.brief-momentum-card` (existing) | `dawn.js` | Your week |
| 6 | `letgo` | the let-go card root (existing) | `dawn.js` | Let these go (existing text) |

Attributes on every section root:

- `data-morning-section="<id>"`
- `data-morning-state="ready | empty | loading | failed | unavailable"`
- `data-morning-count="<n>"` (cards the section owns in total, not only the ones drawn; omitted for `changed` and `week`)
- `aria-labelledby="morning-section-<id>-title"`, and the h2 carries that id plus class `morning-section__title` (added beside any existing class) and `tabindex="-1"`.

On the morning region:

- `data-morning-page-state="loading | ready | first-run | failed"`.

Role cards. Every element that represents one role as a card carries, in addition to its existing attributes:

- `data-morning-card`
- `data-morning-owner="ready | needs | fresh | letgo"`
- `data-morning-role="<jobKey>"` (empty string for an inbox item that cannot be matched to a loaded row)

That means: `article.today-item` (keeps `data-today-key`, `data-today-reason`), `article.brief-lead` (keeps `data-lead-key`), each let-go row, each inbox card. Carousel queue rows are pointers to a lead already tagged, so they are not tagged.

**The invariant W4 and the unit tests assert:** among all `[data-morning-card]` elements in the three regions, no non-empty `data-morning-role` value occurs twice.

New markup in the morning region:

```html
<header class="morning-head">
  <h1 class="morning-head__title" id="jb-view-morning-title" tabindex="-1">Friday, Dec 11</h1>
  <p class="morning-head__summary" data-morning-summary>
    <button type="button" class="morning-head__jump" data-morning-jump="ready">2 ready for approval</button>
    <button type="button" class="morning-head__jump" data-morning-jump="needs">3 need you</button>
    <button type="button" class="morning-head__jump" data-morning-jump="fresh">12 fresh roles</button>
  </p>
</header>

<section class="morning-section morning-changed" data-morning-section="changed" ...>
  <h2 class="morning-section__title" id="morning-section-changed-title" tabindex="-1">
    What changed <span class="morning-section__since">since yesterday</span>
  </h2>
  <ul class="morning-changed__list">
    <li class="morning-changed__item" data-morning-change="new-roles">
      <button type="button" class="morning-changed__jump" data-morning-jump="fresh">4 new roles, 2 strong fits</button></li>
    <li class="morning-changed__item" data-morning-change="replies">
      <button type="button" class="morning-changed__jump" data-morning-jump="needs">1 new reply</button></li>
    <li class="morning-changed__item" data-morning-change="drafted">
      <button type="button" class="morning-changed__jump" data-morning-jump="ready">2 applications drafted</button></li>
    <li class="morning-changed__item" data-morning-change="run" data-tone="ok">
      Overnight run finished 2:14 am: found 6, researched 3, drafted 2.</li>
  </ul>
</section>

<section class="morning-section morning-ready" data-morning-section="ready" ... hidden>
  <h2 class="morning-section__title" id="morning-section-ready-title" tabindex="-1">
    Ready for your approval <span class="morning-section__n">2</span></h2>
  <p class="morning-ready__rule">Nothing here is sent to an employer. Approving only marks a draft as approved.</p>
  <div class="morning-ready__list" role="list">
    <article class="morning-card" role="listitem"
             data-morning-card data-morning-owner="ready" data-morning-role="14"
             data-morning-item="<item id>" data-morning-kind="application"
             data-morning-item-state="ready">
      <div class="morning-card__lede">
        <span class="morning-card__eyebrow">Northwind Studio</span>
        <h3 class="morning-card__title">Growth Analyst</h3>
        <p class="morning-card__summary">Résumé and cover letter tailored to the posting.</p>
        <p class="morning-card__detail">Fit 9/10 · two claims need your eye</p>
        <p class="morning-card__urgent">They replied — you owe an answer</p>      <!-- only when the row has a Today reason -->
        <p class="morning-card__effect">Approve marks this draft approved. Nothing is sent.</p>
      </div>
      <div class="morning-card__acts">
        <button type="button" class="morning-card__action morning-card__action--primary"
                data-morning-action="approve" data-morning-item="<item id>">Approve</button>
        <button type="button" class="morning-card__action" data-morning-action="edit" data-morning-item="<item id>">Edit</button>
        <button type="button" class="morning-card__action" data-morning-action="skip" data-morning-item="<item id>">Skip</button>
      </div>
      <p class="morning-card__status" data-morning-status></p>
    </article>
  </div>
  <button type="button" class="morning-more" data-morning-more="ready" aria-expanded="false">Show 3 more</button>
</section>
```

`data-morning-jump="<section>"` scrolls that section into view (instant under reduced motion) and focuses its h2. It never opens a role and never names one, which is how "What changed" avoids repeating a card.

`data-morning-more="<section>"` expands a capped list in place. Display caps: ready 5, needs 7 (the existing `VISIBLE_ITEMS`), let-go 5 (existing). Fresh keeps its carousel of the top 5 plus a new link `button.morning-more[data-morning-more="fresh"]` reading "See all 12 in Leads", which shows the Leads view.

Changes inside the two existing regions:

- Today region head: the "TODAY" eyebrow goes; `h2.today-head__title#jb-view-today-title` stays and its text becomes "Needs you today"; `.today-head__counts` stays. No `fit` band is drawn. A `data-morning-more="needs"` button follows the last band when there are more than 7.
- Brief region: the masthead (`.brief-masthead-row`, `.brief-masthead`, the "The Daily Brief" h1, deck, edition, read time) and the recap strip (`.brief-recap*`, `data-brief-open`) are removed. Fresh, week and let-go keep their markup and gain the section attributes. The week card's eyebrow text becomes an h2 "Your week" (new element beside the existing eyebrow class). The fresh card gains one button, `data-lead-action="pass"` (see D3).

Heading outline of the page: one h1 (the date), six h2 (sections), h3 for Today bands and inbox card titles, h4 for Today item titles. The carousel's lead headline is currently an h2 (`dawn.js:119`); it becomes an h3.

### 3.4 Data flow

```
Sheet rows (JobBored.getPipelineJobs)
        |
        v
today-data.js  getOwnership({ readyKeys })  <---- JobBoredMorning.readyKeys()  <---- JobBoredInbox.getState()  (W1, optional)
        |                  |
        v                  v
   today.js            dawn-data.js getDawnViewModel({ readyKeys, seen, goals, sheet })
 (needs section)           |
                           v
                        dawn.js (fresh, week, letgo)  --- fires jb:brief:rendered, keeps JobBoredDawn.getLastViewModel()
                           |
                           v
                  morning-data.js buildMorning({ ownership totals, recap, inbox state, dataState, pipelineSize })
                           |
                           v
                       morning.js (head, changed, ready)  --- fires jb:morning:rendered
```

- `dawn.js` stays the owner of the "since you last looked" baseline (`jb-brief-seen`, saved only after a successful read, cleared on sign-out) and the goals (`jb-brief-goals`). It no longer draws the recap; it publishes the view-model through `JobBoredDawn.getLastViewModel()` and fires `jb:brief:rendered` on `document` after each render. `morning.js` reads `recap` from there. This keeps the baseline logic and its tests where they are.
- `JobBoredMorning.readyKeys()` is a pure getter: it maps the inbox provider's items to pipeline indexes each time it is called (memoised on the provider's `updatedAt` and the rows array identity). It is not updated by an event handler, so listener order on `jb:inbox:changed` cannot produce a stale read.
- Matching an inbox item to a row, in order: `sheetsWrite.indexOfJobRef(item.jobRef)` when the item carries a ref; else the row whose `JBRoleWorkflow.roleIdFor(row)` equals `item.roleId`; else unmatched. An item whose `sheetId` differs from the open Sheet is dropped.
- Re-render triggers stay state signals only: `jb:data:loading|loaded|failed|load-failed` (generation-guarded as in `today.js:640`), `jb:pipeline:rendered`, `jb:write:succeeded`, `jb:write:failed`, `jb:workflow:changed`, plus two new ones, `jb:inbox:changed` and `jb:brief:rendered`. No renderer observes a DOM subtree.
- Every renderer restores focus by data attributes after a rebuild, as `today.js:309-318` and `dawn.js:1009-1053` do now. New attributes added to the focus lists: `data-morning-action` + `data-morning-item`, `data-morning-jump`, `data-morning-more`.

### 3.5 "What changed"

Lines, each shown only when it has something to say:

| `data-morning-change` | Source | Text | Jumps to |
|---|---|---|---|
| `new-roles` | `recap.newCount`, `recap.strongCount` (existing `buildRecap`) | "4 new roles, 2 strong fits" | fresh |
| `replies` | `recap.replyCount` | "1 new reply" | needs |
| `drafted` | inbox `lastRun.drafted` when a provider exists | "2 applications drafted" | ready |
| `run` | inbox `lastRun` | "Overnight run finished 2:14 am: found 6, researched 3, drafted 2." or, with `data-tone="warn"`, "Last night's run did not finish: <message>." | none |

The since-label is `recap.sinceLabel` ("since yesterday", "since your last visit 3 days ago", or "in the last day" on a first visit). When no line applies the section shows one sentence: "Nothing new since yesterday." (`data-morning-state="empty"`).

A new role that the inbox already owns still counts as a new role; the jump goes to `fresh` only when at least one new role is owned by fresh, else to `ready`.

Not in v1: stage changes made by the agent, and discovery-run history read straight from the `DiscoveryRuns` tab. W1's `lastRun` is the one run summary this page shows.

### 3.6 The dossier opens in place

Chosen form: **in-page takeover with exact return**. The dossier keeps its full-width region (`[data-region="role"]`) and its layout contract. What changes is that it stops being a destination in the navigation and becomes a state of the page you were on.

Why not a side panel: the dossier's layout contract needs full page width and no scrolling ancestor (`tests/e2e-smoke/dossier-layout.spec.mjs`), its content is documents (résumé, letter) that need the width, and on a narrow window a panel is a takeover anyway. A side panel would mean a second, narrow dossier layout and a rewrite of the sticky docket.

Rules (all in `flowing-chrome.js`; `role.js` is not edited):

- **State.** `body[data-jb-view="role"]` keeps its meaning, so every region-visibility rule and test that says "the role region is visible, the others are hidden" still holds. New attribute `body[data-jb-view-origin="today | pipeline | leads"]` is set while a dossier is open and removed on close. The origin's tab keeps `aria-current="page"`.
- **Open.** On `jb:role:opened`, before switching: record the opener (existing `captureOpener`, extended to recognise `[data-morning-action][data-morning-item]`, `[data-lead-action][data-key]` for any lead action, and let-go buttons), the section it sat in, and `window.scrollY`. Then show the role view (scrolls to top, as now). `role.js` moves focus to the dossier heading as now (`role.js:624`).
- **Close**, by any of: the dossier's own "Close this role" button, the origin tab, Escape, browser Back, or the role being cleared in code. On `jb:role:closed`: show the origin view with `scroll: false`, restore `scrollY` after the origin's renderers have painted (two animation frames; the existing `setTimeout(0)` at `flowing-chrome.js:580` becomes this), then focus with `preventScroll: true`, first match of: the opener by its selector (re-resolved by job ref when one was captured, as now); the h2 of the section the opener was in (the card may be gone because it was acted on); the view's heading.
- **Tabs while a dossier is open.** Clicking the origin tab closes the dossier and returns in place. Clicking another tab closes the dossier and shows that view at its top. Either way the role is closed in the store, so the hash never says a role is open while another view is showing. `wrapOpenRole` stays for the hashchange edge it also covers.
- **Escape** closes the dossier only when all hold: the view is `role`; the event is not `defaultPrevented`; the target is not an input, textarea, select or contenteditable; no element matching `[role="dialog"]:not([hidden])`, `dialog[open]` or `.page-top.is-menu-open` is present. It calls `openRole.clear()`.
- **Deep link.** `#role=<key>` (plus `opportunity=`) is unchanged. A page loaded on a role link has origin `today`, no opener and `scrollY` 0, so closing lands on the top of the home page with focus on the h1. (Today it lands on Pipeline.)
- **History.** Unchanged: one pushed entry per open, replaced when switching roles, popped on close (`flowing-store.js:145-184`).
- **Open on a tab of the dossier.** A new action on the existing `jb:role:action` seam: `{ action: "show-tab", tab: "posting" | "fit" | "drafts" | "application" | "notes", jobKey }`. `role-case.js` selects that tab when the workflow dossier is mounted for that key, and ignores it otherwise. The inbox's Edit uses `drafts`; an approved application's Open uses `application`. The caller sets the role, then dispatches the action on the next tick, the way "Draft cover letter" already does (`dawn.js:799`).
- **Materials dock** already steps aside on `jb:role:opened` (`materials-queue.js:287-292`); unchanged.
- **Cmd/Ctrl+K** unchanged: shows Pipeline and focuses search. From an open dossier it first closes the role by the "another tab" rule.

### 3.7 Navigation

- Tabs: `Today` (primary), `Pipeline`, `Leads` (secondary). The `role` entry leaves `PILLS` and stays in `VIEW_REGIONS`.
- Markup: each tab keeps `button.page-nav__pill[data-region-target][aria-controls]`. Added: `data-nav-rank="primary | secondary"` and class `page-nav__pill--secondary` on the two secondary tabs. The number spans (`.page-nav__pill-num`) are removed; they numbered four equal parts that no longer exist.
- The nav stays `nav[aria-label="Views"]` with plain buttons and `aria-current`.
- Skip link: text "Skip to content", `href="#region-morning"`. It focuses the current view's heading and does not change view.
- `viewFocusTarget("today")` returns `.morning-head__title`, falling back to `.today-head__title`.
- `initialView()` returns `today` in fixture mode too, so the preview and W4 open on the same page the owner does.
- At 600px and below nothing new moves into the More menu: three short tabs fit where four did.

### 3.8 Inbox cards: what each button does

All inbox behaviour goes through the provider (section 6.1). W2 performs no write for an inbox item itself.

| Item state | Card shows | Buttons |
|---|---|---|
| `ready` | summary, detail, effect sentence | the verbs the item lists, in the order approve, edit, skip |
| `working` | "Still drafting. This card updates when it is ready." `aria-busy="true"` | Open |
| `failed` | "The draft did not finish: <reason>." | Try again (verb `retry`), Open |
| `approved` | "Approved. Open application prep to submit it yourself." | Open (tab `application`) |

Flow for Approve, Skip and Try again:

1. Click. The card goes to local state `saving`: `aria-busy="true"`, buttons disabled, status line "Saving…". A second click does nothing.
2. `await JobBoredInbox.act(id, verb)`.
3. `{ ok: true }`: status line shows the provider's `message`, or "Approved. Nothing was sent." / "Skipped." The card stays until the provider's next state no longer lists it. If the result carries `undo`, an Undo button (`data-morning-action="undo"`) is shown for that card until then. Announced once through `JobBoredA11y` live (not also by a live region on the card).
4. `{ ok: false, reason }` or a thrown error: local state `failed-action`, status line shows the reason or "That did not save. Nothing changed.", and the original buttons return. Nothing is removed optimistically.

Edit and Open: `openRole.set(jobKey)` then the `show-tab` action. Disabled, with the line "This role is not in your Pipeline right now.", when the item matches no loaded row.

Refusals built into the renderer:

- An item whose `sends` is anything other than `false` gets no Approve button, only Open, and the line "Open it to review. This page never sends anything."
- An item with no `approveEffect` text gets no Approve button.
- An item that matches a row listed twice in the Sheet (same identity, the existing let-go rule at `dawn-data.js:707-709`) gets no one-tap buttons, with "This role is listed twice in your Sheet. Open it from Pipeline."

### 3.9 States

Page state (`data-morning-page-state` on the morning region), decided in `morning-data.js` from the `jb:data:*` state and the pipeline size:

| State | When | Page shows |
|---|---|---|
| `loading` | a load is in flight and no rows are held | h1 date; summary "Loading your pipeline…"; `changed` hidden; `needs`, `fresh`, `week` show their existing loading lines |
| `failed` | the load failed and no rows are held | h1; summary "Your pipeline didn't load."; `changed` hidden; existing failed lines in each section ("Nothing here is a sign that nothing is waiting…"). No counts anywhere |
| `first-run` | loaded, zero rows | h1; summary "Your pipeline is empty."; the existing three-ways-in card in the needs section; `changed`, `fresh`, `letgo` hidden; `week` hidden |
| `ready` | rows are held (even if a later refresh fails; the sync banner reports that) | all sections by their own state |

Section states:

| Section | `empty` | `loading` | `failed` | `unavailable` |
|---|---|---|---|---|
| changed | "Nothing new since <label>." | hidden | hidden | n/a |
| ready | "Nothing is waiting for your approval." plus the last-run line when known | "Checking what's ready…" | "Couldn't load what's ready. <reason>" with a Retry button (`data-morning-action="inbox-retry"`) | no provider registered: section has the `hidden` attribute. Provider registered and reports unavailable: one line with its `reason` (for example "Drafting runs in the JobBored app on this Mac.") |
| needs | "Nothing is waiting on you today." (existing) | "Loading your pipeline…" (existing) | "Your pipeline didn't load." (existing) | n/a |
| fresh | "No untouched roles waiting. Everything new has been triaged." (existing) | existing | existing | n/a |
| week | existing zero-state message | existing | existing | n/a |
| letgo | existing "nothing is cold" line | hidden | hidden | n/a |

The three pinned strings stay exactly: "No untouched roles waiting.", "Loading your pipeline", "didn't load".

### 3.10 Honesty rules

1. A read that is pending or failed is never described as empty, in any section.
2. Every number in the head and in "What changed" equals `data-morning-count` of the section it jumps to, and every one of those cards is reachable by "Show more" or "See all in Leads".
3. The approval section never claims an action happened before the provider says so, never removes a card on click, and always prints what Approve does next to the button.
4. Nothing on this page submits an application or sends a message. The renderer refuses to draw Approve for an item that is not marked `sends: false`.
5. A failed overnight run is shown as a line in "What changed", not hidden.
6. When the provider's `updatedAt` is more than 24 hours old the ready section adds "Last checked <when>."
7. A row with a write in flight is `aria-busy` and cannot be acted on twice (existing Today rule, extended to inbox cards).
8. A one-tap write added by this workstream (the fresh card's Pass) targets the job reference captured when the card was drawn, not an index read at click time.
9. A first visit says "in the last day" and claims no replies (existing `buildRecap` behaviour, kept).

### 3.11 Narrow screens

- Order never changes: DOM order is reading order at every width.
- Above 1100px: morning and needs sections are one column at the existing content width (`--jb-flow-content-width`); the Brief region keeps its two columns (fresh on the left, week and let-go on the right).
- 1100px and below: the Brief's two columns collapse to one (existing rule, `dawn.css:635`).
- 600px and below: Today rows stack (existing, `today.css:316`); inbox cards stack the same way, actions wrap under the text; every button is at least 44px tall; the head summary wraps to separate lines.
- Minimum supported width 360px. No horizontal page scroll at 360 or 375.
- The dossier takeover is identical at every width.

### 3.12 Accessibility

- One h1; sections are `section` elements labelled by their h2, so they are region landmarks with real names.
- Focus: view change lands on the h1; a jump lands on the target h2; opening a role lands on the dossier heading; closing returns to the opener or the nearest surviving heading. Focus is never left on `body`.
- A re-render keeps focus on the same control by its data attributes.
- One announcement per result, through `JobBoredA11y` live, per the double-announce rule in `JB-A11Y.md`. Inline status lines carry no live role.
- All controls are real buttons with text. State is never colour alone: `aria-busy`, `aria-expanded` on "Show more", `aria-current` on tabs, text for tone.
- Reduced motion: jumps and scroll restoration are instant.
- Tab order is DOM order. No roving focus, no new shortcuts apart from Escape in the dossier.

### 3.13 CSS ownership

W2 adds one file, `morning.css`, scoped under `body.jb-v2 [data-region="morning"]`, tokens only (`npm run lint:tokens`), containing layout and state rules only: stack, gaps, the `[hidden]` guards, the 600px stack. It adds the new host to the two visibility lists (`flowing-chrome.css:634-649`, `jb-v2-legacy-hide.css:67-86`). Colour, type and decoration of the new classes belong to the repaint session. Classes it should stop investing in, because their markup is removed: `.page-nav__pill-num`, the `role` tab, `.brief-masthead*`, `.brief-title`, `.brief-deck`, `.brief-edition`, `.brief-read-time`, `.brief-recap*`, `.today-head__eyebrow`, the `fit` Today band.

---

## 4. Slices

Each slice is one commit, leaves `npm test`, `npm run lint:repo` and `npm run typecheck:repo` green, and is shippable alone. Run the two Playwright suites named in a slice when it touches a renderer or the chrome:

```
npx playwright test --config tests/e2e-journey/playwright.config.mjs shell-today
npx playwright test --config tests/e2e-smoke/playwright.config.mjs dossier-layout
```

Send Playwright and full `npm test` runs to the M1 Pro (`~/.agents/m1run`) per the fleet rules.

### S1. One ownership function (data only, no visible change)

Files: `today-data.js`; new `tests/morning-ownership.test.mjs`.

Work: add `NEEDS_BANDS`, `OWNERS`, `getOwnership`, and the `bands` / `excludeKeys` options on `getTodayQueue`. Default behaviour of `getTodayQueue` is byte-for-byte unchanged.

Acceptance:

- `npm test -- tests/morning-ownership.test.mjs` passes and covers: one owner per row; a New row with a logged reply is `needs`, not `fresh`; a cold application is `letgo`; `readyKeys` wins over all three; 12 quiet applications yield 12 `needs` items (no cap); archived and dismissed rows have no owner; `totals` equal the list lengths.
- `npm test -- tests/today-queue.test.mjs tests/today-queue-ranking.test.mjs tests/today-next-step-engine.test.mjs tests/dawn-brief-moves.test.mjs` pass with no edits.

Depends on: nothing.

### S2. Both renderers read ownership

Files: `today.js`, `dawn-data.js`, `dawn.js`, `today-data.js` (comment on `VISIBLE_ITEMS`), `today.css` and `dawn.css` (layout of the two new buttons only); tests below.

Work:

- `today.js` draws `getOwnership().needs.items`: no `fit` band, first 7, then `data-morning-more="needs"`. `findItem` searches the full list. Adds `data-morning-card`, `data-morning-owner="needs"`, `data-morning-role` to each row and `data-morning-section="needs"`, state and count to the region.
- `dawn-data.js` uses `byKey` for leads and let-go; deletes the `visible` set from `todayQueueFor` and the `notOnToday` filter; `buildLeads` receives only fresh-owned rows. Adds `vm.owned`.
- `dawn.js` adds the section and card attributes to fresh, week, let-go; adds `data-lead-action="pass"` on the lead card, which captures a job ref at render and dispatches the same `jb:role:writeback { field: "passed", value: true }` intent Today's Pass used, with a per-lead pending state; adds "See all N in Leads".
- The empty line in the needs section stays "Nothing is waiting on you today."

Tests rewritten in this slice:

- `tests/dawn-brief-moves.test.mjs`: "leads do not repeat Today" (`:128-139`) now expects the high-fit New role in `leads` and the replied role in `today`; "one owner per role" (`:367-390`) asserts against `getOwnership` instead of the 7-item slice and adds the 8th-item case.
- `tests/today-queue.test.mjs`, `tests/today-queue-ranking.test.mjs`: renderer cases expect no `fit` rows in the region and a Show-more button past 7. Data cases are untouched.
- `tests/holes-board-dawn-today.test.mjs`: add Pass (one write, by ref, row leaves after `jb:write:succeeded`); focus kept on Show more.
- `tests/e2e-journey/shell-today.spec.mjs:224`: the "Worth a look" heading assertion moves to the Brief's carousel.

Acceptance: the suites above pass; in the hermetic app, with 9 quiet applications seeded, all 9 are reachable from the home page; no role key appears in both regions (assert in the journey spec by collecting `[data-morning-role]`).

Depends on: S1.

### S3. Home, secondary views, dossier in place

Files: `flowing-chrome.js`, `flowing-chrome.css` (structure rules for the secondary class only), `role-case.js` (`show-tab` listener), `workflow-ui.css` (drop the two preview rules that hide the role tab and the numbers, `:869-870`); new `tests/flowing-chrome-inplace.test.mjs`; `tests/e2e-journey/shell-today.spec.mjs`; `tests/flowing-chrome-brand.test.mjs` if it pins tab markup.

Work: section 3.6 and 3.7 in full, except the opener selectors for inbox cards, which S5 adds.

Tests rewritten in this slice (`shell-today.spec.mjs`):

- "Skip to Pipeline" becomes "Skip to content" and asserts the view did not change.
- "open the dossier as a view…" additionally asserts `data-jb-view-origin="pipeline"` and that the Pipeline tab stays current.
- "show the dossier again when the role already open is opened from another view" becomes: leaving by a tab closes the role (hash has no `role=`); opening it again shows the dossier; the origin tab is current. The Dossier tab assertion (`:317`) is deleted.
- New: open from a Today row scrolled 600px down, close, expect `scrollY` within 2px and focus on the same button. New: Escape closes from the heading and does not close from a focused text field. New: browser Back closes and restores the same way. New: deep link `#role=2`, close, expect Today at top.
- Cmd/Ctrl+K "from the Dossier view" reaches the dossier by opening a card instead of the removed tab.

Acceptance: the two Playwright suites pass; `tests/flowing-store.test.mjs` and `tests/role-*.test.mjs` pass unedited; `dossier-layout` passes unedited (the dossier's ancestry did not change).

Depends on: nothing. Can be built in parallel with S1 and S2.

### S4. The morning region: head and "What changed"

Files: `index.html` (new host before `region:today`, two script tags after `today.js`, one stylesheet link before `jb-v2-legacy-hide.css`), new `morning-data.js`, `morning.js`, `morning.css`, `flowing-chrome.js` (`VIEW_REGIONS`, focus target), `flowing-chrome.css` and `jb-v2-legacy-hide.css` (visibility lists), `dawn.js` (remove masthead and recap markup, add `getLastViewModel` and `jb:brief:rendered`), `dawn-data.js` (delete `buildDeck`, `buildEdition`, `buildReadTime`, and the `deckCopy`, `edition`, `readTime`, `title` fields; recap keeps counts, drops `top` and `replies` and the `hideKeys` argument), `today.js` (head text), `package.json` (`typecheck:repo` gains `node --check morning.js && node --check morning-data.js`), `DAWN.md` (a two-line banner at the top: stale, see this spec); new `tests/morning-region.test.mjs`; edits to the tests below.

Work: sections 3.3 (head, changed), 3.4, 3.5; `JobBoredMorning` API and `jb:morning:rendered` (section 5); the ready section's host is rendered with `hidden` and `data-morning-state="unavailable"`.

Tests rewritten in this slice:

- `tests/dawn-brief-moves.test.mjs` "renderer" block (`:391-405`): `recapHtml(vm.recap)` assertion is replaced by "dawn.js no longer draws a masthead or recap and publishes its view-model"; the two baseline regex pins stay.
- `tests/holes-board-dawn-today.test.mjs`: recap chip focus cases are deleted; sign-out still clears the baseline.
- `tests/holes-board-auth-class.test.mjs`: the morning host is in the hidden-by-default and revealed-on-auth lists.
- `tests/ux01-f-load-states.test.mjs`, `tests/today-dawn-kit-buttons.test.mjs`: adjust only if they read the removed head text.
- `tests/e2e-journey/shell-today.spec.mjs`: "opens on Today" also expects `[data-region="morning"]` visible and focus target h1; AX-23 landmark-name check still passes.

Acceptance: `npm test -- tests/morning-region.test.mjs` covers page states, the four change lines, count equality with section counts, jump focus, focus kept across re-render, nothing rendered when `jb-v2` is off, no body-subtree observer in `morning.js`, `morning.css` scoped and token-only; `npm run lint:tokens` passes; in the hermetic app the six section roots exist in DOM order with the ready one hidden.

Depends on: S2. Independent of S3.

### S5. "Ready for your approval"

Files: `morning-data.js`, `morning.js`, `morning.css`, `today.js` and `dawn.js` (pass `JobBoredMorning.readyKeys()` into ownership; re-render on `jb:inbox:changed`), `flowing-chrome.js` (opener selectors for inbox buttons), new `morning-inbox-fixture.js` (registered after `role-workflow-fixture.js` in `index.html`; active only when `COMMAND_CENTER_CONFIG.roleWorkflowFixture === true` and no provider is registered), `package.json` (`node --check morning-inbox-fixture.js`); new `tests/morning-inbox.test.mjs`, `tests/fixtures/inbox-provider.mjs`.

Work: sections 3.8, 3.9 (ready column), 6.1. The fixture provider serves three items over the existing preview Sheet rows (`role-workflow-fixture.js:31-36`): one `application` in state `ready` on "Growth Analyst", one `application` in state `working` on "Revenue Operations Lead", one `follow-up` in state `ready` on "Customer Analytics Lead"; its `act` resolves after a tick and updates its own state; its `lastRun` is a fixed "found 4, researched 2, drafted 1".

Acceptance (`tests/morning-inbox.test.mjs`):

- no provider: section hidden, head summary has no ready count, page otherwise identical to S4;
- provider with items: cards in kind order application, follow-up, let-go; those roles are absent from needs, fresh and let-go; the duplicate invariant holds;
- Approve: disabled while saving; success line and Undo when offered; failure restores the buttons and removes nothing; one live announcement;
- `sends: true` or missing `approveEffect`: no Approve button;
- unmatched item: Edit disabled with the explanation; a role listed twice: no one-tap buttons;
- provider `failed`: Retry calls `refresh()`; never the empty line;
- Edit opens the role and dispatches `show-tab` with `drafts`; closing returns focus to that Edit button, or to the section h2 when the card is gone.

Depends on: S1, S4. Uses S3 for the return behaviour (if S3 has not landed, Edit still opens the role; the return assertions are skipped with a named reason).
Not blocked by W1: everything is tested against the fixture provider.

### S6. Page states, narrow layout, a11y pass, journey spec

Files: `morning-data.js`, `morning.js`, `dawn.js`, `today.js`, `morning.css`; new `tests/e2e-journey/morning-page.spec.mjs`; `tests/e2e-journey/shell-today.spec.mjs` (the Brief loading/failed case, `:320-336`, moves to the new spec and asserts page states); `tests/e2e-journey/critical-journey.spec.mjs` only if its opening assertion needs the new host.

Work: the `first-run` and `failed` page states of 3.9 (the Brief stops drawing its own add-a-job buttons on an empty pipeline; the needs section's three-ways-in card is the single first-run call to action); narrow rules of 3.11; heading-level fix for the lead headline; the accessibility checks of 3.12.

Acceptance (`morning-page.spec.mjs`, hermetic):

- seeded pipeline: page state `ready`; six sections in order; duplicate invariant; every head count equals its section's `data-morning-count`;
- empty pipeline: page state `first-run`; exactly three add-a-role buttons on the page;
- `jb:data:loading` then `jb:data:load-failed` with no rows: page state follows; "No untouched roles waiting." and "Nothing is waiting on you today." are absent; no digits in the head summary;
- at 375 by 812 and 360 by 740: `document.documentElement.scrollWidth <= window.innerWidth`; every button in the three regions is at least 44px tall;
- keyboard only: Tab from the skip link reaches the first card action; opening and closing a role returns focus;
- one h1 on the page; no heading level is skipped.

Depends on: S3, S4, S5.

### Deleted by the end of the workstream

The `role` tab and tab numbers; "Skip to Pipeline"; Today's `fit` band and "TODAY" eyebrow; the Brief masthead, deck, edition, read time; the recap strip and its role chips; `todayQueueFor`'s visible-set and `notOnToday`; `buildDeck`, `buildEdition`, `buildReadTime`. `DAWN.md` is kept with a stale banner.

---

## 5. Contracts this workstream exposes

### 5.1 To W4 (release check) and to any test

Selectors:

- `body[data-jb-view="today"]` is the home page. `body[data-jb-view="role"][data-jb-view-origin]` is a dossier opened in place.
- `[data-region="morning"][data-morning-page-state="ready"]` means the home page has rendered with data.
- `[data-morning-section="changed|ready|needs|fresh|week|letgo"]`, each with `data-morning-state` and (for ready, needs, fresh, letgo) `data-morning-count`.
- `[data-morning-card][data-morning-owner][data-morning-role]` for every role card. Invariant: no repeated non-empty `data-morning-role`.
- Inbox: `[data-morning-item]`, `[data-morning-item-state]`, `[data-morning-action="approve|edit|skip|retry|undo|open|inbox-retry"]`.
- Dossier: `[data-region="role"]` visible; `.case__title-h` focused; `.case--workflow` present when the tabbed dossier is on, with `[data-case-tab]` buttons; "Close this role" button.

Script API:

```
window.JobBoredMorning = {
  version: 1,
  pageState(): "loading" | "ready" | "first-run" | "failed",
  getModel(): { pageState, summary, changed, ready, totals },   // what morning.js last drew
  readyKeys(): { [jobKey]: true },
  scheduleRender(): void
}
document event "jb:morning:rendered"  detail { pageState, totals: { ready, needs, fresh, letgo } }
document event "jb:brief:rendered"    (no detail)
window.JobBoredDawn.getLastViewModel()
window.JobBoredToday.data.getOwnership(opts), NEEDS_BANDS, OWNERS
```

Fixture: with `COMMAND_CENTER_CONFIG.roleWorkflowFixture === true` the app opens on the home page, over the preview Sheet, with three inbox items from `morning-inbox-fixture.js`. That is the data W4 drives.

What W4 should check in the packaged app, in order, with a screenshot after each: the window opens on the home page in page state `ready`; the six sections are present and the ready section is visible with at least one card; the duplicate invariant; Approve on the fixture application shows the success line; Edit opens the dossier with `.case--workflow` and the "Résumé & letter" tab selected; Close returns to the home page with the same card focused.

### 5.2 To W1 (agent inbox)

- The provider interface in 6.1 and the event name `jb:inbox:changed`.
- The `show-tab` role action (3.6).
- Ownership: any item W1 lists removes that role from the other sections. W1 does not need to know about sections.
- The write pattern to copy for one-tap approvals that touch the Sheet: capture `sheetsWrite.jobRefAt(index)` when the item is produced, read the live row before writing (`dawn.js:457` `checkSheetRow`), write through `applyCells(..., { jobRef })` or `JobBoredPipelineTransitionAdapter.move`, return an `undo`.

### 5.3 To W3 (Mac app)

- The home page is `body[data-jb-view="today"]`, reached with no hash. A role deep link is `#role=<key>`.
- `.page-top` is the only sticky bar; the dossier measures its height at render and on resize (`role.js:279`). If the window uses a hidden or inset title bar, W3 adds the drag region and any top inset to `.page-top` through a body class it owns; it does not wrap the page in a scrolling container.
- The page supports widths from 360px up.

### 5.4 To the repaint session

The class and attribute lists in 3.3 and 3.13: what is new, what is kept, what is removed.

---

## 6. Contracts this workstream needs

### 6.1 From W1: the inbox provider

W1 registers one object. W2 reads it lazily at render, so script order does not matter.

```
window.JobBoredInbox = {
  version: 1,
  getState(): {
    status: "unavailable" | "loading" | "ready" | "failed",
    reason?: string,            // plain words; shown as written for unavailable and failed
    updatedAt?: string,         // ISO
    lastRun?: {
      status: "ok" | "partial" | "failed" | "running",
      startedAt?: string, finishedAt?: string,
      found: number, researched: number, drafted: number,
      message?: string          // plain words; shown when status is failed or partial
    },
    items: InboxItem[]
  },
  refresh(): Promise<void>,
  act(itemId: string, verb: "approve" | "skip" | "retry", payload?: object):
    Promise<{ ok: boolean, reason?: string, message?: string, undo?: () => Promise<{ ok: boolean, reason?: string }> }>
}

InboxItem = {
  id: string,                   // stable across refreshes
  kind: "application" | "follow-up" | "let-go",
  state: "ready" | "working" | "failed" | "approved",
  sheetId: string,
  roleId: string,               // the workflow role id
  jobRef?: object,              // sheetsWrite.jobRefAt(index) captured by W1, when it has one
  title: string, company: string,
  summary: string,              // one line: what was prepared
  detail?: string,
  failure?: string,             // why, when state is failed
  createdAt: string,
  verbs: Array<"approve" | "edit" | "skip" | "retry">,
  approveLabel?: string,        // default "Approve"
  approveEffect: string,        // required: one sentence saying exactly what Approve does
  sends: false                  // must be the literal false
}

document event "jb:inbox:changed"   // fired whenever getState() would return something different
```

Rules W2 relies on: `getState()` is synchronous and cheap; `act` never contacts an employer; an approved application stays listed in state `approved` until the Sheet shows it as applied; item order within a kind is W1's ranking.

Stub so W2 is not blocked: no provider means the section is hidden and the page is the Sheet-only page. Tests and the preview use `morning-inbox-fixture.js` / `tests/fixtures/inbox-provider.mjs`, which implement this interface exactly.

### 6.2 From W3

- A stable page origin across launches and updates (same scheme, host and port, same session storage partition). The "since you last looked" baseline and the weekly goals live in `localStorage` (`jb-brief-seen`, `jb-brief-goals`); a changed origin silently resets both.
- `roleWorkflowEnabled` set for real in the packaged config, so Edit lands on the tabbed dossier. Without it the in-place open still works and `show-tab` is ignored.

Stub: none needed; the page runs in the current dev server origin.

### 6.3 From the program (owner not assigned in the brief)

Compare-and-set in `sheets-writeback.js`. Today's Done / Snooze / Mark answered resolve their row by index at write time (`flowing-writes.js:429-459`) and inherit the known check-then-write window. W2 does not widen it: the only write it adds (Pass on a fresh card) carries a job ref. W2 does not fix it either. When the fix lands, Today's intents should start carrying `jobRef` (the `item.action.detail.jobRef` field already exists for two actions, `today-data.js:629-633`).

### 6.4 From W4

Nothing. W4 consumes 5.1.

---

## 7. Test plan

Unit (node, `npm test -- <file>`):

- `tests/morning-ownership.test.mjs` (S1): the ownership table, row by row; no cap; `readyKeys` precedence; equality of `totals` and lists.
- `tests/dawn-brief-moves.test.mjs` (S2, S4): fresh and let-go read ownership; recap is counts only; baseline rules unchanged.
- `tests/today-queue*.test.mjs`, `tests/today-next-step-engine.test.mjs`: data cases unchanged; renderer cases updated in S2.
- `morning-data.js` pure cases inside `tests/morning-region.test.mjs`: page state from data state and size; change lines; summary counts.

DOM (node with the repo's fake DOM, `tests/fixtures/jb-dom.mjs` / `tests/holes-board-dom.mjs`):

- `tests/morning-region.test.mjs` (S4), `tests/morning-inbox.test.mjs` (S5), `tests/flowing-chrome-inplace.test.mjs` (S3), `tests/holes-board-dawn-today.test.mjs`, `tests/holes-board-auth-class.test.mjs`, `tests/ux01-f-load-states.test.mjs`.
- Static pins kept: no body-subtree observer; CSS scoped under the region root; token-only CSS.

End to end (Playwright, hermetic):

- `tests/e2e-journey/shell-today.spec.mjs` (S2, S3, S4 edits), new `tests/e2e-journey/morning-page.spec.mjs` (S6), `tests/e2e-journey/critical-journey.spec.mjs` (opening assertion).
- `tests/e2e-smoke/dossier-layout.spec.mjs` must pass unedited after every slice; it is the guard that the takeover did not change the dossier's ancestry.
- `tests/e2e-visual`: no Today or Brief snapshot was found in `shell-structure.spec.mjs` or `s0-structure.spec.mjs`. Other specs were not opened; run the suite once after S4 and S6 and review any diff rather than re-baselining blind.

Floor commands for the PR, with output recorded in the task evidence: `npm test`, `npm run lint:repo`, `npm run typecheck:repo`, `npm run test:contract:all`, the two journey/smoke Playwright configs.

Packaged app (W4 runs it; W2 supplies the hooks): the six steps listed in 5.1. Two things only a packaged run can show and that W2 asks W4 to include: the three new files (`morning.js`, `morning-data.js`, `morning.css`, plus the fixture) are in the bundle (staging copies from `git ls-files`, `desktop/scripts/stage.mjs`, so an untracked file is silently missing); and the baseline survives an app restart (launch twice; the second launch says "since earlier today", not "in the last day").

---

## 8. Risks and how the design reduces them

| Risk | Reduction |
|---|---|
| A role shows twice or nowhere when sections are reordered or capped | Ownership is one pure function keyed by kind; caps are display only; the invariant is an attribute-level assertion in unit, journey and packaged tests |
| "Dossier in place" breaks the most pinned behaviour in the app | Takeover keeps the role region, its ancestry, the hash and history contract, heading focus and the Close button. The change is confined to `flowing-chrome.js`: origin, scroll restore, tab-close, Escape. `dossier-layout` must pass unedited |
| Scroll restoration fights renderers that repaint on close | Restore after two animation frames, then focus with `preventScroll`; fall back from opener to section heading to view heading |
| Escape closes the dossier while the owner is typing | Guarded by target type, open dialogs, the menu, and `defaultPrevented`; covered by a journey case |
| One-tap approvals inherit the row race | W2 performs no inbox write; the provider contract tells W1 the ref-and-read-first pattern; W2's one new write carries a job ref; the remaining window is named in 6.3 |
| Test churn across seven files | Slices are ordered so data lands before markup; region ids, `data-today-*`, `data-lead-*`, `data-leads-*`, `data-goal-id`, `data-letgo-id` and the three pinned strings are kept; each slice lists the exact cases it rewrites |
| Conflict with the repaint session | New markup uses `morning-*`; nothing is renamed; removed classes are listed for them; `morning.css` is layout only |
| W1 slips | The section is hidden with no provider; the fixture provider exercises every state; W4 can assert the section in preview mode |
| Long first screen on a phone | Empty sections collapse to one line or hide; "What changed" is at most four lines; caps of 5 and 7 with Show more |
| Two renderers coupled through `jb:brief:rendered` | One direction only (Brief publishes, morning reads); `readyKeys()` is a getter, not event-fed state |
| Hidden legacy DOM still feeds unused Brief fields | Not touched here; listed as out of scope so nobody deletes the legacy markup as a side effect |

Unverified, stated plainly:

- No test was run for this document. "Passes unedited" claims are predictions from reading the tests.
- `flowing-writes.js` and `sheets-writeback.js` were read only at the entry points cited. How `guard: true` verifies a row was not traced.
- Where the setup banner (`[data-region="whats-next"]`) paints relative to the new host was not checked in a browser. It follows the Brief in DOM order and is unchanged by this design.
- `tests/flowing-chrome-brand.test.mjs`, `tests/ux01-f-load-states.test.mjs`, `tests/today-dawn-kit-buttons.test.mjs` and `tests/holes-board-auth-class.test.mjs` were not read end to end; they may pin tab markup, head text or the region lists and need small edits in S3 or S4.
- Whether `history.back()` and `pushState` behave the same inside the W3 window as in Chrome was not tested; it is standard Chromium behaviour, and W4's close step would catch a difference.
- The narrow layout was derived from CSS breakpoints, not from a browser at 360px.
- Whether W1 will serve the inbox from the workflow API or the Sheet is not known; the provider interface is neutral to that.

---

## 9. Open decisions for the owner

**D1. How the dossier opens in place.**
Options: (a) takeover with exact return (this spec); (b) a side panel next to the list.
Recommendation: (a). The dossier is full-width documents and its layout contract forbids a scrolling panel; (b) means building and testing a second dossier layout. Revisit a split view only for very wide windows, later.

**D2. What the home tab is called.**
Options: (a) "Today"; (b) "Morning".
Recommendation: (a). It reads correctly at 4 pm and keeps existing tests and habits. "Morning page" stays the internal name.

**D3. One-tap actions on a fresh role.**
Today's "Worth a look" rows offered Start researching and Pass; the carousel offers Open dossier, Draft cover letter, Mark expired. They merge into one card.
Options: (a) Open dossier, Draft cover letter, Pass, Mark expired; (b) the same plus Start researching.
Recommendation: (a). Start researching stays available in the dossier and on the board, and W1 researches good roles overnight anyway. This removes one existing one-tap action from the home page.

**D4. A role that has both a ready draft and something urgent (they replied).**
Options: (a) one card in Ready, carrying the urgent line; (b) one card in Needs you, with the draft hidden until the reply is handled.
Recommendation: (a). The draft is most likely the answer, and the urgent line keeps the reason visible.

**D5. "What changed" shows counts that jump, not role chips.**
Today the recap lists up to six roles as chips that open the dossier. Under one-owner-per-role those would all be duplicates of cards below.
Options: (a) counts that jump to the owning section (this spec); (b) keep chips as the one allowed repeat.
Recommendation: (a).

**D6. "Since you last looked" is per device.**
The baseline and weekly goals are stored in the browser profile. The Mac app window and a browser tab on the same Sheet each keep their own.
Options: (a) accept it for now and require W3 to keep a stable origin; (b) move both into `~/.jobbored` behind the local API.
Recommendation: (a). The app becomes the one place the owner looks; (b) is a follow-up if he keeps using both.

---

## 10. Out of scope

- The inbox's data, endpoints, overnight scheduling and any Sheet write an approval makes (W1).
- The Mac window, Dock icon, doorway removal, attach rules and config switches (W3).
- The packaged-app harness and release workflow (W4).
- Colours, type, decoration and themes of any class, old or new (repaint session).
- Compare-and-set in `sheets-writeback.js` (named in 6.3).
- Removing the legacy DOM scrape from `dawn-data.js` (`hero`, `funnel`, `activity`, `noticings`, `headline`) and rewriting `DAWN.md`.
- Next / Previous stepping between ready items from inside the dossier. Approve and Skip happen on the card; add stepping only if use shows Edit is the common path.
- Deep links or history entries for Pipeline and Leads.
- Reading `DiscoveryRuns` into "What changed".
- Any change to Pipeline or Leads beyond their tab's rank, and any change to the dossier's content or layout.
- The empty-dossier shelf copy in `role.js:75` ("PART 03 · WAITING"), now reachable only from a dead deep link.
