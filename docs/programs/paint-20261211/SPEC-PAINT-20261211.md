# PAINT — JobBored repaint ("Same bean, fresh ink")

Program folder: `docs/programs/paint-20261211/`. Integration branch: `feat/paint-integration`.
Orchestrator: Fable 5.2 (plans, design direction, integration). Builders: Opus 5.5 at medium. Review and verification: Sol review.

Goal: give every live JobBored screen a new coat of paint that keeps the product's character (warm paper, navy pen, mint bean, handwritten headlines), adds a night theme, redraws the logo as one vector, and ships a small set of delight features.
Success means: every lane in §4 is merged into `feat/paint-integration`; the integration floor (§7) is green against the recorded baseline; the capture set shows every surface in Paper and Night shift at 1440 and 390; Sol review has passed the integrated branch; one Draft PR is open.
Stop when: the Draft PR is open with before/after captures, or a blocker needs Emilio.

This is a productive program. Out of scope for every lane: keyboard shortcuts, edge-case bugs, timing or race fixes, refactors that do not change what a person sees, data and contract changes (Sheet columns, webhook, schemas), the discovery worker, the server, generated résumé/letter templates under `templates/materials/**`, and `visual-themes.js`. A lane that notices such an issue lists it in report §5 and moves on.

## §0 Locked decisions (override everything below and every kickoff)

| # | Decision | Source |
|---|---|---|
| 0.1 | Edge style is **Fresh ink** (§2.3). Not Sticker sheet, not Soft gloss. | Emilio, 2026-12-11 |
| 0.2 | Build all four toy groups: Momentum strip, Milestone moments, Bean in empty and waiting states, Small extras (weekly recap card, tab badge, board density choice, stage stamp animation). | Emilio, 2026-12-11 |
| 0.3 | Themes **Paper** (default) and **Night shift**, plus "Match system". Redrawn vector bean and wordmark. Included regardless of 0.2. | Emilio, 2026-12-11 |
| 0.4 | PR #181 (`origin/feat/pipeline-card-scan` @ a60b07d6) is merged into the integration branch and ships inside the repaint PR. The board lane takes its two ship-later items. | Emilio, 2026-12-11 |
| 0.5 | Publication: push `feat/paint-integration` and open one **Draft** PR when integrated, verified and reviewed. No merge, no ready-for-review, no deploy. | Emilio, 2026-12-11 |
| 0.6 | The reference for the look is `direction/direction-board.dc.html` in this folder (published: https://claude.ai/artifact/Q9wj2ukjrkmN3UeBmCgvnv), "Fresh ink" in both themes. Reuse it; do not invent another look. | Fable design pass |
| 0.7 | No existing class name, id, `data-*` hook, custom-element name or DOM contract is renamed or removed. Paint through CSS and tokens; add classes when needed. One named exception: the *contents* of the top-bar brand mark (raster `<picture>` and wordmark SVG) are replaced by lane S inside the existing brand container, and S updates `tests/flowing-chrome-brand.test.mjs` to match. | Peer contract (below) and the ~59 unit tests that pin CSS and markup |
| 0.8 | Copy stays as it is. New text appears only in new features (toys, theme switch, empty states) and follows `docs/COPY.md`. | Scope |
| 0.9 | Peer contract with the Daily Brief session (`feat/autopilot-program`): the repaint edits `dawn.css` and `today.css` for look only and does **not** edit `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`. Edits to `flowing-chrome.js` and `index.html` are additive only. New widgets are self-contained files that mount into named hosts (§3.4). | Agreed 2026-12-11 |
| 0.10 | Peer contract with the pipeline session: the repaint does not edit `integrations/browser-use-discovery/**`, `schemas/**`, `scripts/**`, `dev-server.mjs`, `setup-doctor.js`. `discovery-wizard-ui.js` gets one mascot-image swap only (lane O). | Agreed 2026-12-11 |
| 0.11 | Light and dark are both first-class. A surface is not done until it reads correctly in both themes. | 0.3 |

## §1 What ships today (so nobody paints dead screens)

- The live UI is the v2 "flowing page": `body.jb-v2`, regions `today`, `dawn`, `materials-queue`, `whats-next`, `pipeline`, `leads`, `role`, under the sticky top bar `.page-top` built by `flowing-chrome.js`.
- Dead or legacy, **not painted**: `welcome.js`; the legacy kanban (`pipeline-render.js`, legacy-only parts of `css/cards-drawer.css`); the legacy brief (`daily-brief.js`, legacy parts of `css/brief.css`); `JobBored.html`; anything shown only with `?jb-v2=0`. `css/brief.css` is mixed: its settings, scraper-setup and discovery modal rules are live (lane X).
- `index.html` (source of truth, `<!-- @include partials/*.html -->`) must stay under 2000 lines (`tests/index-html-size.test.mjs`), and that test pins the link order of the discovery sheets.
- No build step. About 70 `defer` classic scripts that attach to `window`; no ES `export` in classic scripts. Script and stylesheet order matters.
- There is no dark mode, `data-theme`, or `prefers-color-scheme` anywhere in the app today.
- `npm run lint:tokens` fails on a new colour literal in a linked stylesheet, a `var()` of an undefined token with no fallback, or unbalanced braces. Existing debt: 724 literals in 23 files, frozen in `tools/lint-tokens.baseline.json`.

## §2 Design direction: Fresh ink

One idea: **the logo and the interface are drawn with the same pen.** The bean has a navy outline, a mint fill and a small highlight. Every object in the UI gets the same treatment: an ink outline, a solid shadow to sit on, a thin highlight along the top edge. Objects respond like stickers: hover lifts, press pushes into the shadow.

### 2.1 What stays
Warm paper ground. Navy as the one primary. Mint as the accent. Amber for "due". Violet only for AI. Caveat for view headlines and handwritten notes, Geist for UI, JetBrains Mono for 11px caps labels and data, Lora for long reading. The type scale, the 4px space scale, the breakpoints, the z-index scale, the motion durations. All existing copy.

### 2.2 Palette (exact values; `tokens-v2.css` is the only place they live)

Paper theme (`:root`):

| Token | Value | Was |
|---|---|---|
| `--jb-paper` | `#FFFDF6` | `#FFFEF9` |
| `--jb-paper-2` (the "desk" behind cards) | `#F8F3E6` | `#FBF7EE` |
| `--jb-paper-3` | `#EFE8D6` | `#F3EEE2` |
| `--jb-line` | `#D6CDB8` | `#C9C2B0` |
| `--jb-line-soft` | `#E8E1CF` | `#E5DFCC` |
| `--jb-ink` | `#10242E` | `#1B2B33` |
| `--jb-ink-2` | `#3A5566` | same |
| `--jb-ink-3` | `#546C7C` (F0: darkened from `#587080` by the smallest step that reaches 4.5:1 on `paper-3`) | `#587080` |
| `--jb-navy` | `#003851` | `#0E3A4E` |
| `--jb-mint` | `#59CB89` | `#5FCB8E` |
| `--jb-mint-hover` | `#4CC07E` | `#52C184` |
| `--jb-mint-soft` | `#DDF4E6` | `#DCF1E2` |
| `--jb-green-ink` | `#1B6E48` | `#1F6F4A` |
| `--jb-amber` | `#EF8F26` | same |
| `--jb-amber-soft` | `#FCE7C8` | `#FAE2C2` |
| `--jb-amber-ink` (new) | `#8F4F05` | — |
| `--jb-violet` | `#6D3BE0` | `#7C3AED` |
| `--jb-violet-soft` | `#EAE2FB` | `#E8DEF7` |
| `--jb-edge` (new) | `#003851` | — |
| `--jb-shade` (new, rgb triplet) | `0, 56, 81` | — |
| `--jb-gloss` (new) | `rgba(255,255,255,.9)` | — |

Night shift (`:root[data-theme="night"]`): paper and navy swap, mint does the primary buttons.

| Token | Value |
|---|---|
| `--jb-paper` | `#0E2A38` |
| `--jb-paper-2` (desk, darker than cards) | `#0A212D` |
| `--jb-paper-3` | `#163A4B` |
| `--jb-line` / `--jb-line-soft` | `#2C5568` / `#1F4354` |
| `--jb-ink` / `-2` / `-3` | `#F6F1E2` / `#BCCDD4` / `#93AAB4` |
| `--jb-ink-inverse` | `#06283A` |
| `--jb-navy` | `#F6F1E2` (flips, so tokenised "navy text" stays readable) |
| `--jb-mint` | `#59CB89` |
| `--jb-green-ink` | `#86E3AD` |
| `--jb-mint-soft` | `#14493F` |
| `--jb-amber` / `-soft` / `-ink` | `#F5A545` / `#4A3A1E` / `#F8C98A` |
| `--jb-violet` / `-soft` / `-ink` | `#A98BFF` / `#2C2A5C` / `#C9B8FF` |
| `--jb-action` | `var(--jb-mint)` |
| `--jb-on-action` | `#06283A` |
| `--jb-edge` | `#5A7F93` (F0: `#03131B` measured 1.26:1 on Night paper; the kickoff's 3:1 non-text floor needs a lighter edge, 3.5:1. The solid shadow stays dark via `--jb-shade`.) |
| `--jb-shade` | `2, 12, 18` |
| `--jb-gloss` | `rgba(255,255,255,.12)` |

Rules:
- Night works by **flipping primitives**. Anything on tokens follows automatically; a colour literal is the only thing that breaks it. So each lane's core job is to move its files off literals.
- Status, stage and fit tokens get night values chosen by lane F0 so text on its tint passes 4.5:1 in both themes. Every text pairing keeps the existing floors in `DESIGN.md` (ink-3 is the floor for text; text on mint is dark, never white).
- **`--jb-on-accent` is its own dark primitive, `#06283A`, in both themes.** Today it aliases navy; left as an alias, the Night flip would put cream on mint at 1.8:1.
- **Navy has two jobs and F0 separates them.** `--jb-navy` is the *foreground* role (headlines, text, icons) and flips to cream in Night. Fills use `--jb-action` (navy in Paper, mint in Night) paired with `--jb-on-action`. F0 adds `--jb-navy-fill` as an alias of `--jb-action` for legacy fill uses and audits `style.css`'s legacy aliases (`--navy`, `--accent` …) so each resolves to the right role; where one legacy alias is used both ways (for example `--navy` in `role-case.css`), the owning lane splits the uses.
- `--jb-ink-3` on `--jb-paper-3` measured 4.25:1 in Paper with `#587080`. F0 darkened it to `#546C7C` (4.51:1 on `paper-3`), recorded here and in `DESIGN.md`.
- The dossier's separate palette (`--jb-dossier-*`, `--jb-parchment*`, `--jb-crimson`, `--jb-workshop-*`) becomes aliases of the main palette: one navy, one paper.
- No rainbow. Stage colours stay on stage dots and thin rails; they do not tint whole cards.

### 2.3 Edges (the new coat)

New tokens (lane F0), same names in both themes:

```
--jb-edge-w:        1.5px;
--jb-radius-sm: 8px;  --jb-radius-md: 12px;  --jb-radius-lg: 18px;   (xs stays 4px, pill stays)
--jb-shadow-rest:    3px 3px 0 rgba(var(--jb-shade), .18), inset 0 1px 0 var(--jb-gloss);
--jb-shadow-pop:     3px 3px 0 rgba(var(--jb-shade), .95), inset 0 1px 0 var(--jb-gloss);
--jb-shadow-lift:    5px 5px 0 rgba(var(--jb-shade), .95), inset 0 1px 0 var(--jb-gloss);
--jb-shadow-pressed: 0 0 0 rgba(var(--jb-shade), 0),       inset 0 1px 0 var(--jb-gloss);
--jb-shadow-float:   0 14px 36px rgba(var(--jb-shade), .24);
--jb-press-shift:    2px;
```

The recipe:
- **An object on the page** (card, button, chip, input, sticker, tile): `border: var(--jb-edge-w) solid var(--jb-edge)`, radius from the scale, `box-shadow: var(--jb-shadow-rest)` for cards and `var(--jb-shadow-pop)` for buttons and anything that is the main action.
- **Pressable objects**: hover `transform: translate(-2px,-2px)` with `--jb-shadow-lift`; active `translate(2px,2px)` with `--jb-shadow-pressed`; 120ms `--jb-ease`. Reduced motion: no transform, shadow change only.
- **Something floating above the page** (menu, popover, drawer, modal, toast): ink edge plus `--jb-shadow-float`. No hard offset shadow on floating layers.
- **Edge budget**: one edged level deep. An edged card does not contain another edged card with a shadow; nested groups use a `--jb-line` hairline and a `--jb-paper-2` fill. Rows in lists and tables use hairlines, not edges. This keeps the board and leads readable.
- **Inputs**: ink edge, `--jb-paper-2` fill, inset shadow `inset 2px 2px 0 rgba(var(--jb-shade), .08)`.
- **Focus** stays the existing 2px ring on a 2px gap (`--jb-shadow-focus`); in Night the ring colour flips with `--jb-navy`.
- The legacy shadow tokens (`--jb-shadow-pencil|sticker|card|sm|md`) are re-pointed to `--jb-shadow-rest`; `--jb-shadow-lg|hover|soft|strong|drawer` to `--jb-shadow-float`. Surfaces that already use them inherit the new look.

### 2.4 The bean

One vector drawing, four moods. The canonical source is the `<symbol>` set in `direction/direction-board.dc.html` (`bean`, `f-curious`, `f-stoked`, `f-proud`, `f-sleepy`, `fav`, `fav16`). Mood use: **curious** for setup, guidance and the logo; **stoked** for a reply or interview; **proud** for an offer or a finished week; **sleepy** for nothing due and quiet waiting. Kit rules still hold: one model, no logo variants, the wordmark spells `JobBored` with a clean `d`.

Wordmark: live text, `Job` in Geist 800 (`letter-spacing: -0.03em`, navy) plus `Bored` in Caveat 700 (green-ink on paper, mint on navy).

### 2.5 Motion
Motion answers an action: press, lift, stage stamp, theme change (a 200ms colour cross-fade on `html`, skipped under reduced motion). No new ambient animation. Every new animation is wrapped for `prefers-reduced-motion`.

## §3 Shared substrate (lane F0 lands this alone, before any other lane starts)

### 3.1 Files F0 creates or owns
- `tokens-v2.css` — §2.2 and §2.3 values (including the foreground/fill split and the dark `--jb-on-accent`), the Night block, `color-scheme`, status/stage/fit night values, dossier aliases. **After F0 lands, no lane edits this file.** A lane that needs a new value defines a local custom property under its own region root that aliases semantic tokens, and lists the wish in report §5.
- `style.css` — the legacy aliases in `:root`, base element styles, the legacy toast container. F0 only.
- `jb-ui.css`, `jb-ui.js`, `jb-type.css`, `jb-deco.css`, `jb-a11y.css`, `jb-v2.css` (these six kit files, not every `jb-*` file) — the kit: `.jb-btn` variants, `.jb-chip`, `.jb-field/.jb-input/.jb-select`, `.jb-banner`, `.jb-toast` on the Fresh ink recipe, plus new `.jb-card`, `.jb-press`, and `.jb-empty` (empty/waiting state: bean slot, title, body, one action). `tools/check-jb-ui-budget.mjs` already fails before this program (`css=11369/6000`); it is not in CI and is not a gate here. F0 records the new numbers and does not chase the budget.
- `jb-bean.js` (new) — custom element `<jb-bean mood="curious|stoked|proud|sleepy" size="…">` that renders the canonical inline SVG with `currentColor`-free token fills, `role="img"` and an `aria-label` per mood (or `aria-hidden` when decorative). Works without `body.jb-v2` so the login gate and legal pages can use it.
- `jb-theme.js` (new) — `window.JobBoredTheme` with `get()`, `set('paper'|'night'|'system')`, `resolved()`; stores `localStorage['jb-theme']`; sets `document.documentElement.dataset.theme` to `night` or removes it; follows `prefers-color-scheme` when set to `system`; dispatches `jb:themechange` on `document`. Also defines `<jb-theme-switch>` (a three-way control, real buttons, labelled).
- A pre-paint snippet in `index.html` `<head>` (and in `privacy.html`, `terms.html`) that applies the stored theme before first paint so Night never flashes Paper. F0 checks how the dev server and the Pages build treat inline scripts and CSP and follows the existing inline-script pattern at the `jb-v2-flag` script.
- `index.html` wiring for **every** new file in this program, with stub files committed so later lanes only fill them in: `jb-bean.js`, `jb-theme.js` (F0's own), and stubs that F0 creates and then hands over: `jb-toys.css`, `jb-momentum.js`, `jb-milestones.js`, `jb-recap.js`, `jb-tab-badge.js` (owner T), `jb-density.js` (owner P), `jb-state-bean.js` (owner S). Each stub is a valid no-op.
- Four static mood files, `assets/brand/bean-curious.svg`, `bean-stoked.svg`, `bean-proud.svg`, `bean-sleepy.svg`, exported from the same canonical shapes with fixed Paper colours, for the places that take an image URL (the setup wizards). Lane B owns everything else under `assets/brand/` and does not redraw these four.
- The theme and bean wiring in `privacy.html` and `terms.html` (the pre-paint snippet and the two script tags). Lane B owns the rest of those pages. F0 also adds them to the `node --check` list in `package.json` `typecheck:repo` and confirms the dev server and `scripts/assemble-index.mjs --build-site` serve and hash them.
- The named hosts in §3.4. **F0 places every host**, because the top bar's right cluster, the pipeline toolbar and the Dawn region are each rebuilt by their own script: the top-bar hosts go into the cluster that `flowing-chrome.js` builds (around lines 277–296); the density host goes into the toolbar that `pipeline.js` builds (around lines 1391 and 1730), a one-line additive edit; the recap host is a sibling element placed next to the `dawn` region in `index.html`, outside the element that `dawn.js` replaces on render. No other lane moves or re-creates a host.
- `DESIGN.md` "Visual tokens" section rewritten for Fresh ink, both themes, the edge recipe and the edge budget.
- `tools/paint-capture.mjs` (already built by the orchestrator's helper): F0 makes `--theme night` real.

### 3.2 Choke points and who may touch them
| File | Owner | Others |
|---|---|---|
| `tokens-v2.css`, `style.css`, the six kit files (`jb-ui.css`, `jb-ui.js`, `jb-type.css`, `jb-deco.css`, `jb-a11y.css`, `jb-v2.css`), `jb-bean.js`, `jb-theme.js`, `assets/brand/bean-*.svg` | F0 | read only |
| `index.html` `<head>`, script/link lists, top-level hosts | F0, then the integrator | a lane edits only the region markup its kickoff names |
| `package.json` | F0, then the integrator | no edits |
| `tools/lint-tokens.baseline.json` | integrator (regenerated once after the last merge) | **no lane commits it**; lint passes when counts only go down |
| Playwright screenshot baselines (`*.spec.mjs-snapshots/`) | integrator (one `--update-snapshots=changed` run on the M1 after the last merge) | no lane commits them; lanes run Playwright with `--ignore-snapshots` |
| Existing tests that pin a lane's fenced files | that lane, only for assertions whose pinned value genuinely moved | — |
| `partials/*.html` | the lane named in §4 | — |

### 3.3 How a lane paints (the method, same for every surface lane)
1. Run `node tools/paint-capture.mjs --only <its ids> --out <captures>/before` in Paper, before changing anything.
2. Move every colour literal in its fenced stylesheets to semantic tokens (target: zero literals in its files; a literal that must stay, such as a third-party brand colour, is listed in report §5).
3. Apply the §2.3 recipe: objects get the ink edge and the right shadow, floating layers get float, nested groups go to hairlines, legacy button families in its files (`.btn-modal-*`, `.btn-discovery*`, `.btn-doc-*`, `.btn-materials*`, per-surface buttons) are restyled to look identical to `.jb-btn` by consuming the same tokens. Class names stay (0.7).
4. Replace raster mascot images and bare empty/loading/error text in its fence with `<jb-bean>` and `.jb-empty` (decision 0.2, "Bean in empty and waiting states"). Where a state is rendered by a script outside the fence, do not edit that script: Today and Dawn states are decorated by `jb-state-bean.js` (lane S), which watches those regions and adds a `<jb-bean>` to the existing state elements by their existing classes; the setup wizards take an image URL, so lane O swaps the URL to `assets/brand/bean-<mood>.svg` and leaves the `<img>` contract alone.
5. Capture Paper and Night at 1440 and 390, look at every shot, fix what reads badly, repeat.
6. Polish and copy per `ui-polish.md`.

### 3.4 Named hosts (F0 creates them empty; the owning lane fills them; the Daily Brief session keeps them if it restructures)
| Host | Where | Filled by |
|---|---|---|
| `[data-jb-host="theme"]` | top bar, right cluster (built by `flowing-chrome.js`) | F0 mounts `<jb-theme-switch>` (compact) |
| `[data-jb-host="momentum"]` | top bar, right cluster | lane T |
| `[data-jb-host="milestone"]` | fixed layer, `--jb-z-toast` | lane T |
| `[data-jb-host="recap"]` | sibling placed right after the `dawn` region in `index.html`, outside Dawn's render target | lane T |
| `[data-jb-host="density"]` | pipeline toolbar (built by `pipeline.js`) | lane P |

### 3.5 Toy contracts (read-only data; no edits to `dawn*.js`/`today*.js`)
- **Momentum** (`jb-momentum.js`): records "active days" locally (`localStorage`), counting a day when the person changes something on the board. Signal: the existing `jb:write:succeeded` event (`flowing-writes.js` ~530; `pipeline-transition-adapter.js` ~325 emits `kind: "pipeline:move"` with `toStage`). Shows days in a row and this week as seven dots. A broken streak resets silently.
- **Milestones** (`jb-milestones.js`): the first time any role reaches phone screen, interview, or offer (from `jb:write:succeeded` with `kind: "pipeline:move"` and its `toStage`), show a one-time card with the proud bean and a true sentence built from real counts. Remembered locally; never repeats; announced politely; non-blocking; dismissible.
- **Recap** (`jb-recap.js`): a weekly card from numbers the app already has, with "Save as picture" (SVG to canvas to PNG, no dependency). Real weekly data exists only for **found** and **applied** (`JobBoredApp.brief.getBriefStats()`, rolling week); the card always shows those two. It adds replies or offers only when dated observations support a true weekly figure (for example milestone timestamps the toys recorded themselves, or `JobBoredDawn.data.getDawnViewModel()` given a prior snapshot); otherwise it leaves them out. It never shows an invented or all-time number as a weekly one. If found and applied are unavailable it does not render.
- **Tab badge** (`jb-tab-badge.js`): draws the favicon with a count of dated Today-queue items due today or earlier (`JobBored.getTodayQueue()` → `items[].dueMs`; undated queue entries do not count); restores the plain favicon at zero.
- **Density** (`jb-density.js`, lane P): roomy or compact board, stored locally, applied as `data-density` on the pipeline region.
- **Stage stamp** (lane P): a short stamp animation on a card when its stage changes; reduced motion gets none.
- All toys: off-by-failure (a thrown error must not break the page), no network, no Sheet writes, no new columns.

## §4 Lanes

All lanes: Opus 5.5, medium, one worktree each under `.claude/worktrees/paint-<lane>`, branch `feat/paint-<lane>` from the integration branch **after F0 is merged** (F0 itself branches from the integration branch as it stands at fan-out). Domain shape: `fe · flat · disjoint file fences below · surfaces share only F0's substrate, and verification is the deterministic floor plus one capture set, so a sub-orchestrator would add a layer without removing a dependency`.

| Lane | Mission | Fence (files it may edit) |
|---|---|---|
| **F0** foundation (serial, first) | §3 | §3.1 list |
| **B** brand | Vector brand system and static pages | `assets/brand/**` (new; except F0's four `bean-*.svg`), `jobbored.svg`, favicon/manifest/apple-touch/og files and their `<head>` tags (hands the exact tags to the integrator if F0 did not pre-wire them), `desktop/build/icon.svg` + `icon.icns`, `desktop/tray-icon.mjs` (icon drawing only), `privacy.html`, `terms.html` (markup and brand tags; not F0's theme/bean script lines), `css/legal.css`, README brand images, `assets/jobbored-brand-mascot-kit/README.md` (add the vector rules) |
| **S** shell | Top bar, Today, Daily Brief, queue strip, bean in Today/Dawn states | `flowing-chrome.css`, `flowing-chrome.js` (brand-mark contents only, per 0.7; hosts are F0's), `today.css`, `dawn.css`, `materials-queue.css`, scoped what's-next banner rules in `flowing-chrome.css` (the banner borrows `.btn-modal-secondary` and `.login-gate__text-btn`; S overrides them under the banner root and does not edit `css/overlay.css` or `css/login-gate.css`), `jb-state-bean.js`, `tests/flowing-chrome-brand.test.mjs` |
| **T** toys | §3.5 Momentum, Milestones, Recap, Tab badge | `jb-toys.css`, `jb-momentum.js`, `jb-milestones.js`, `jb-recap.js`, `jb-tab-badge.js` |
| **P** board | Pipeline board and cards on top of #181, its two follow-ups, density, stage stamp | `pipeline.css`, `pipeline.js`, `pipeline-transitions.js`, `pipeline-transition-adapter.js`, `recruiter-strip.css`, `recruiter-strip.js`, `jb-density.js` |
| **L** leads and discovery | Leads, discovery drawer, hunts, runs log | `leads.css`, `leads*.js` (minimal), `css/discovery-drawer.css`, `css/discovery-coachmark.css`, `css/discovery-run-preview.css`, `css/hunts.css`, `hunts-ui.js`, `css/runs-log.css`, `runs-tab.js`, `partials/discovery-drawer.html`, `partials/discovery-runs-modal.html`, `partials/discovery-run-preview.html` |
| **D** dossier | Role dossier, both skins, one palette | `role.css`, `role-case.css`, `workflow-ui.css`, `role.js`, `role-case.js`, `role-workflow.js`, `role-applying.js` (JS minimal), `tests/role-case-a11y.test.mjs` (it pins `clip-path: inset(0 round 14px)`, which moves with the radius scale) |
| **M** materials | Scribe editor, score, insights, portfolio and résumé modals | `scribe-v2.css`, `scribe-v2.js` (minimal), `css/materials.css`, `css/materials-modal.css`, `css/materials-score.css`, `materials-score.js` (minimal), `materials-insights.css`, `partials/profile-materials-modal.html`, `partials/resume-generation-modals.html` |
| **O** onboarding | Login gate, one-flow, setup wizards, fit profile, celebration | `css/login-gate.css`, `css/oneflow.css`, `css/discovery-setup-wizard.css`, `css/onboarding-celebration.css`, `css/profile-identity.css`, `css/profile-voice.css`, `fit-profile.css`, `css/fit-profile-overlay.css`, the login-gate and celebration markup in `index.html`, mascot image-URL swaps in `discovery-wizard-ui.js` and `go-live-wizard-ui.js` (to `assets/brand/bean-<mood>.svg`; the `<img>` is created by `discovery-wizard-shell.js`, which is not edited), `onboarding-celebration.js`, `oneflow-demo-board.js` (look only). O also keeps the fit-profile empty-banner styles in `css/fit-profile-overlay.css` that the discovery drawer reuses |
| **X** settings and modals | Settings, shared modal chassis, small modals, theme row in Settings | `settings-tabs.css`, `css/settings-profile.css`, `css/brief.css` (live modal rules only), `css/overlay.css`, `css/blacklist-manager.css`, live `.detail-*` rules in `css/cards-drawer.css`, `partials/settings-modal.html`, `partials/scraper-setup-modal.html`, `partials/expired-review-modal.html`, `partials/ingest-manual-modal.html`, `partials/linkedin-capture-modal.html`, `settings-tabs.js` / `settings-jb-v2-tab.js` (add the theme row). The Settings setup-row rules that live in `style.css` stay with F0; X overrides them under the settings root if needed |

Dependency edges: every lane consumes F0 (tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, capture `--theme`). T consumes S only loosely (hosts exist from F0). P builds on #181 (already in the integration branch). No other edges.

Each lane adds one test file of its own, `tests/paint-<lane>.test.mjs`, so test files never collide.

## §5 Model mix

| Domain | Family | Locked ID | Effort | Pool used (time) | Why |
|---|---|---|---|---|---|
| Plan, design direction, integration | Fable | `claude-fable-5-2` | high | Claude gmail seat 12% (2026-12-11 14:23 CT) | Emilio's routing: Fable plans and designs |
| All ten build lanes | Opus | `claude-opus-5-5` | medium | Claude elioai seat 4% (same reading) | Emilio's kickoff: "a swarm of Opus 5.5 medium agents"; saved `frontend` assignment agrees |
| Scouting | Sonnet | `claude-sonnet-5-5` | high | Claude gmail seat | fleet default |
| Plan check, integrated diff review, verification | Sol review | `gpt-6.2-sol` | xhigh, Standard | Codex 14% (same reading) | Emilio's standing order |

Vehicle: cmux has no live socket on this machine today, so lanes run as interactive `claude-elioai` sessions in Rex tabs through `rexrun` (session `agents-paint`), which is also what the Visible runs rule asks for. Each launch exports the lane publish guard (`lane_env.py --export`, `ORCHV2_LANE=1`). No virtual Mac is needed: every surface is reachable through the hermetic harness, so captures run in headless Chromium.

## §6 Captures

One collector: `node tools/paint-capture.mjs --out <dir> [--only ids] [--theme night]`, hermetic harness, 1440x900 and 390x844, manifest names the head commit. The "before" set is at `captures/before/`. Each lane writes `captures/<lane>/before|paper|night/` for its own ids. The integrator captures the full set in both themes on the final head; that set goes in the PR.

## §7 Floor

Lane floor (kickoffs name the exact subset): `npm run lint:repo`; `npm run typecheck:repo`; the unit tests that read its files plus its own `tests/paint-<lane>.test.mjs` (`npm test -- <files>`); the full unit suite once before `DONE`, on the M1 (`~/.agents/m1run . HEAD -- 'npm ci && npm test'`, falling back to local if the M1 is busy for 15 minutes); the hermetic Playwright specs for its surface, run with `--ignore-snapshots` (the integrator regenerates screenshot baselines once); its captures; `gitleaks protect --staged --redact`.

Integration floor: all of the above on the integrated head, plus `npm run test:repo`, `test:e2e-smoke`, `test:e2e-journey`, `test:e2e-visual`, `test:e2e-onboarding` on the M1, compared as **failing sets** against the same commands on the integration base. Known reds on main before this program (recorded by the pipeline session, to be confirmed by the baseline run): `tests/e2e-visual/scribe-v2.spec.mjs`; the unit/coverage test "service SSE emits blocked shape…".

## §8 Silent traps
- A colour literal does not fail anything visibly in Paper. It only shows as a wrong patch in Night. Capture Night.
- Heading and paragraph type rules use `:where(body.jb-v2)` on purpose (zero specificity, preserved by `tests/ux01-c3-component-kit.test.mjs`); keep them that way. Many surface sheets are scoped `body.jb-v2 …`, so scope your own rules under your region root to win cleanly.
- Cascade order between sheets is deliberate and several legacy sheets use `!important`. Do not reorder links.
- About 59 unit tests read CSS and markup as text. A pinned value that genuinely moved (a hex, a radius) means updating that test and saying so in the commit body; a pinned class name or selector must not move (0.7).
- `var()` does not work inside `@media`; breakpoints are literal px with the token named in a comment, and `tests/holes-board-breakpoints.test.mjs` enforces the scale.
- `<jb-fit-ring>` and other custom elements have a `body:not(.jb-v2)` kill-switch; `<jb-bean>` must not, because the login gate and legal pages use it.
- The worktree needs its own `npm ci` before tests or captures run.
- Text on mint is dark (`--jb-on-accent`), never white. In Night the primary button is mint, so every "white on action" assumption must go through `--jb-on-action`.

## §9 Plan check

Sol review r1 on sha256 `f08dd75d…939f`: `FIX-THEN-PASS blocking=6 ship-later=2 nit=0` (`review/PLAN-CHECK-r1.md`). All eight findings are folded into this revision: host placement moved to F0; `jb-toys.css`, `jb-density.js`, `jb-state-bean.js` ownership made explicit; mascot instructions reconciled with the peer fences (decorator for Today/Dawn, image-URL swap for the wizards, brand-mark contents exception in 0.7); dark `--jb-on-accent` and the navy foreground/fill split; recap limited to real weekly data; S and D own the tests that pin their markup; the capture helper is committed to the integration base before F0 branches; CSS-owner and guard-note corrections. Per the pass rule this ships without a second plan round.
