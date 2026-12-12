# Design system — Command Center (JobBored)

## Product intent

Command Center is a **single-page lens on a Google Sheet**, not a second database. The UI should feel like **clarity over completeness**: reduce noise, **progressively reveal** detail, and let **AI compress** the job into what matters for a decision.

**Principles**

1. **Scan first** — In the collapsed card, the user should see: role, company, **pipeline stage**, location/comp/time, a **short AI summary** (at a glance), **fit vs role**, and **next actions** (view role, resume tools, expand). Nothing else competes at the same visual weight.
2. **Progressive disclosure** — Long scraped text, keyword lists, structured must-haves/nice-to-haves, raw requirements, and fetch metadata belong **behind** `<details>` or the expanded band, not in the default scan path.
3. **AI as compression** — The product assumes enrichment: **one-line role hook**, **truncated summary** with optional “full summary,” and **fit** in plain language. The Sheet may hold more; the card shows less until the user asks.
4. **Metrics elsewhere** — Aggregates (Daily Brief, KPI strip) stay **above** the list. Per-card UI does not add a fourth “dashboard column” or duplicate board-level metrics.

**Visual tokens — Fresh ink (PAINT, 2026-12-11)**

One idea: **the logo and the interface are drawn with the same pen.** The bean has a navy outline, a mint fill and a small highlight; every object in the UI gets the same treatment — an ink outline, a solid shadow to sit on, a thin highlight along the top. Objects respond like stickers: hover lifts, press pushes into the shadow. Full spec: `docs/programs/paint-20261211/SPEC-PAINT-20261211.md` §2; kit reference: [JB-UI.md](JB-UI.md).

- **`tokens-v2.css` is the only place values live** — colour, type, space, radius, shadow, z-index and motion. Primitives hold raw values (`--jb-navy`, `--jb-mint`); semantic names alias them (`--jb-action`, `--jb-on-accent`, `--jb-err`). Reach for the semantic name.
- **Two themes.** **Paper** (default, `:root`): warm paper `#FFFDF6` on a `#F8F3E6` desk, ink `#10242E`, navy `#003851`, mint `#59CB89`. **Night shift** (`:root[data-theme="night"]`): paper and navy swap — cards `#0E2A38` on a `#0A212D` desk, cream ink `#F6F1E2` — and mint does the primary buttons. "Match system" follows `prefers-color-scheme`. Night works by **flipping primitives**, so anything on tokens follows; a colour literal is the only thing that breaks it. `color-scheme` is set per theme. The choice lives in `localStorage["jb-theme"]` (`jb-theme.js`), applied before first paint.
- **Roles.** Paper `--jb-paper` / `-2` (desk) / `-3`; ink `--jb-ink`, `--jb-ink-2`, `--jb-ink-3` — the floor for any text, `#546C7C` in Paper (4.5:1 even on `--jb-paper-3`; darkened from `#587080`, which measured 4.25:1 there). **Navy has two jobs:** `--jb-navy` is the foreground (text, headlines, icons) and flips to cream in Night; fills use `--jb-action` (navy in Paper, mint in Night) with `--jb-on-action` (`--jb-navy-fill` is the legacy alias). **Text on mint is `--jb-on-accent` (`#06283A`) in both themes, never white.** Amber is for "due", violet only for AI. Status text (`--jb-ok|warn|err|info`) passes 4.5:1 on its `-tint` in both themes; stage colours stay on dots and thin rails, never whole-card tints.
- **Edges.** `--jb-edge` (`#003851` Paper, `#5A7F93` Night — lighter than the card so the outline still reads, 3.5:1) at `--jb-edge-w` 1.5px. Shadows: `--jb-shadow-rest` (cards), `--jb-shadow-pop` (buttons, the main action), `--jb-shadow-lift` (hover), `--jb-shadow-pressed` (active), `--jb-shadow-float` (menus, drawers, modals, toasts — no hard offset), `--jb-shadow-inset` (inputs). The legacy shadow names point at rest or float. Press shift is `--jb-press-shift` (2px), 120ms; reduced motion keeps the shadow change only.
- **Shadow hierarchy.** The solid pop shadow is for the one main action in a group. Secondary buttons rest on the light shadow. Chips, tags, toggles, tabs, segmented controls, icon buttons and count badges get the ink edge only (`--jb-shadow-none`, a transparent shadow that still composes with `--jb-shadow-focus`). Cards rest light. Wherever a rule clears or sets a control's shadow, restate `--jb-shadow-focus` for its `:focus-visible` state at the same or higher specificity, or the ring disappears. A screen where every control has a dark solid shadow reads as noise.
- **Edge budget.** One edged level deep. An edged card does not contain another edged card with a shadow; nested groups use a `--jb-line` hairline and a `--jb-paper-2` fill; rows in lists and tables use hairlines. A screen where everything has an outline and a shadow reads as noise.
- **Scales:** type roles `--jb-type-display|title|heading|body|small|label|data|read` (nothing below 13px is a sentence; `label` is 11px mono caps only); space `--jb-space-N` = N×4px; radii `--jb-radius-xs|sm|md|lg|pill` (4/8/12/18/pill); z-index `--jb-z-sticky|drawer|modal|toast|wizard`; motion `--jb-duration-fast|base|slow` (120/200/320ms). Caveat for view headlines and handwritten notes, Geist for UI, JetBrains Mono for 11px caps labels and data, Lora for long reading.
- **Lines and documents.** `--jb-line-soft` < `--jb-line` < `--jb-line-strong` (`#BFB398` Paper, `#3E6A7E` Night), all hairlines. `--jb-info-bg` is the faint navy/cream wash behind an info note. `--jb-doc-sheet` (`#FFFFFF` in both themes) is the page behind generated résumé and cover-letter previews: they are printed documents, so they never follow the theme or the system `Canvas` colour.
- **Focus:** `--jb-shadow-focus` is a 2px ring on a 2px paper gap; the ring is `--jb-navy`, so it flips with the theme. Outlines use `var(--jb-focus-color)`.
- **`style.css :root` holds aliases only.** Legacy names (`--text`, `--accent`, `--space-4`, `--navy` …) resolve to `--jb-*` tokens by role. Never add a value there.
- **Scope component CSS under its region root.** `body.jb-v2 h3/p` carry specificity (0,1,1); type rules use `:where(body.jb-v2)` so a single class wins.
- **`npm run lint:tokens` must pass** (part of `lint:repo`). It fails on a new colour literal (hex, rgb, hsl) in any stylesheet `index.html` links, a `var()` of an undefined token with no fallback, or an unbalanced brace. Existing debt is frozen per file in `tools/lint-tokens.baseline.json`; counts may only go down.

**Pipeline cards**

- Collapsed layout follows a **two-level grid**: outer `body | rail`; inner optional `posting | fit` only inside `body`. See [PIPELINE-CARDS-HANDOFF.md](PIPELINE-CARDS-HANDOFF.md) for DOM, breakpoints, and behavior contracts (`data-action`, `data-stable-key`, write-back selectors).

**When changing cards**

- Prefer **moving content** into disclosures or expanded sections over **shrinking type** to fit more on screen.
- Preserve **Sheet write-back** contracts and expand persistence (`expandedJobKeys`) when restructuring markup.
