# JB-UI.md — JobBored v2 component reference (Forge / Phase 2)

**Owner:** Forge (components agent)
**Status:** Phase 2 shipped. Dawn / Lattice / Scribe / Welcome may consume these primitives in Phase 3.
**Scope:** The custom elements registered by `jb-ui.js` (`<jb-fit-ring>`, `<jb-stage-dot>`, `<jb-ai-chip>`), the CSS-only `.jb-sticker`, the C3 component kit, and the PAINT additions: `<jb-bean>` (`jb-bean.js`), `<jb-theme-switch>` and `window.JobBoredTheme` (`jb-theme.js`), `.jb-card`, `.jb-press`, `.jb-empty` and the `data-jb-host` hosts. The three `jb-ui.js` elements and `.jb-sticker` are scoped under `body.jb-v2`; `<jb-bean>`, `<jb-theme-switch>` and the kit classes are not.

**Look:** Fresh ink (PAINT, `docs/programs/paint-20261211/SPEC-PAINT-20261211.md` §2). Every part is drawn with the same pen as the bean: an ink edge (`--jb-edge-w` solid `--jb-edge`), a solid shadow to sit on, a thin gloss along the top. Two themes, Paper and Night shift; everything on tokens follows the theme. Demo: `jb-ui.demo.html` (switch the theme at the top).

## Loading

```html
<link rel="stylesheet" href="tokens-v2.css">
<link rel="stylesheet" href="jb-v2.css">
<link rel="stylesheet" href="jb-ui.css">
<script src="jb-ui.js" defer></script>
<script src="jb-theme.js" defer></script>
<script src="jb-bean.js" defer></script>
```

All three are classic scripts (no `import`/`export`) that self-register their custom elements via `customElements.define`. No bundler required. All components use light DOM (no shadow root) so the `body.jb-v2` cascade reaches contents and Phase 3 agents can style without piercing.

## Components at a glance

| Element / class | Owner | Renders | A11y role |
|---|---|---|---|
| `<jb-fit-ring>` | Forge-2a | Conic-gradient ring with center number | `meter` |
| `<jb-stage-dot>` | Forge-2b | 8px circle + halo, optional label | `status` if labeled, else `img` |
| `<jb-ai-chip>` | Forge-2b | Pill chip with leading glyph + slotted text | `note` |
| `.jb-sticker` | Forge-2c | Paper card primitive (CSS class only) | none (semantic via host) |
| `.jb-btn` · `.jb-chip` · `.jb-field` · `.jb-banner` · `.jb-toast` | UX01 C3 | The component kit (CSS classes only) | native (`button`, `label`, `role="alert"`/`"status"`) |
| `.jb-card` · `.jb-press` · `.jb-empty` | PAINT F0 | Edged card, press behaviour, empty/waiting state | none (semantic via host) |
| `<jb-bean>` | PAINT F0 | The mascot, four moods | `img` with a per-mood label, or hidden when decorative |
| `<jb-theme-switch>` | PAINT F0 | Paper / Night shift / Match system | real `button`s with `aria-pressed` |

---

## `<jb-fit-ring>`

Conic-gradient role-fit ring. Crisper than SVG arcs at small sizes.

### Attributes

| Attr | Type | Default | Notes |
|---|---|---|---|
| `percent` | `0..100` | required | Out-of-range values clamp. Reactive. |
| `size` | `sm \| md \| lg` | `md` | sm=24px, md=36px, lg=56px. |
| `label` | string | derived | Overrides center text. Default text = `{percent}%`. Updates `aria-label` on the host. |

Tier color (the conic ring stroke):
- `≥ 75` → `var(--jb-fit-high)`
- `≥ 50` → `var(--jb-fit-mid)`
- `< 50` → `var(--jb-fit-low)`

### Slots / events

None. No events.

### A11y

`role="meter"`, `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow="{percent}"`, `aria-label="Fit {percent}%"` (or attr `label`).

### Example

```html
<jb-fit-ring percent="78" size="md"></jb-fit-ring>
<jb-fit-ring percent="92" size="lg" label="A+"></jb-fit-ring>
```

---

## `<jb-stage-dot>`

8px stage indicator with a soft 18% alpha halo (per stage color) and an optional label.

### Attributes

| Attr | Type | Default | Notes |
|---|---|---|---|
| `stage` | enum | required | One of `new \| researching \| applied \| phone \| interviewing \| offer \| rejected \| passed`. Unknown → `var(--jb-ink-3)` fallback. |
| `label` | string | (none) | Renders next to the dot in body font weight 500. |

If `label` is omitted but the element has slotted text content, the slotted text is used as the label.

### A11y

- Without label → `role="img"` + `aria-label="Stage: {stage}"`.
- With label → `role="status"` + `aria-label="Stage: {stage}"`.

### Example

```html
<jb-stage-dot stage="applied" label="Applied"></jb-stage-dot>
<jb-stage-dot stage="interviewing"></jb-stage-dot>
```

---

## `<jb-ai-chip>`

Pill chip used to surface AI-generated content. Violet by default; warn variant uses amber.

### Attributes

| Attr | Type | Default | Notes |
|---|---|---|---|
| `variant` | `default \| summary \| tip \| warn` | `default` | Modulates background tint and leading glyph. |
| `icon` | string | (per variant) | Override the leading glyph. |

Default glyphs: `default → ✦`, `summary → ❝`, `tip → ☼`, `warn → ⚠`.

### Slots

The chip's children become the body text. Children are wrapped once (on connect) into `.jb-ai-chip__text` and an icon span is prepended. Re-rendering does not blow away children.

### A11y

`role="note"`, `aria-label="AI: {textContent}"` (set on connect and on attribute change).

### Example

```html
<jb-ai-chip variant="default">Strong fit on backend systems</jb-ai-chip>
<jb-ai-chip variant="warn">Posting older than 30 days</jb-ai-chip>
<jb-ai-chip variant="tip" icon="★">Tailor your resume to ICs</jb-ai-chip>
```

---

## `.jb-sticker` (CSS-only primitive)

Signature paper-sticker card. The visual anchor of the v2 design language. Pure CSS — no JS.

### Markup

```html
<article class="jb-sticker" data-tape>
  <header class="jb-sticker__head">…</header>
  <div class="jb-sticker__body">…</div>
  <footer class="jb-sticker__foot">…</footer>
</article>
```

### Variants and modifiers

| Hook | Effect |
|---|---|
| `data-tape` | Renders a 56×14 yellow washi-tape strip at top-left, rotated -3deg. |
| `data-tape="long"` | Widens the strip to 88×14. |
| `.jb-sticker--selected` | 2px navy outline, 4px outline-offset, pop shadow. |
| `.jb-sticker--muted` | Opacity 0.7, no shadow, no hover lift. For archived / passed rows. |
| `aria-busy="true"` | Shimmer skeleton placeholder; respects `prefers-reduced-motion`. |
| `--sticker-padding` (custom prop) | Override default `18px 20px`. |

### Behavior

- Ink edge, 12px radius, `var(--jb-shadow-rest)`.
- Hover / `:focus-within` promotes to `var(--jb-shadow-pop)`; a sticker is not pressable by default (add `.jb-press` when the whole card is a control).
- Footer separated by `1px dashed var(--jb-line)`.

### Composition

Stickers compose freely with the custom elements:

```html
<article class="jb-sticker" data-tape>
  <header class="jb-sticker__head">
    <h3>Senior Backend Engineer</h3>
    <jb-fit-ring percent="78" size="md" style="margin-left:auto;"></jb-fit-ring>
  </header>
  <div class="jb-sticker__body">
    <jb-ai-chip variant="default">Strong fit on async systems</jb-ai-chip>
    <jb-stage-dot stage="applied" label="Applied"></jb-stage-dot>
  </div>
</article>
```

### Gotchas

- Tape sits at `top: -7px` and overhangs the host. A parent with `overflow: hidden` will clip it.
- `:focus-within` triggers the pop shadow — intentional for keyboard nav. For single-selection groups, prefer the explicit `.jb-sticker--selected` class.
- Skeleton state hides children via `visibility: hidden`; nested interactives are visually inert but still focusable. Pair with `inert` if needed.

---

## Component kit (UX01 C3)

One button, one chip, one field, one banner and one toast replace the 72 button styles, 28 pill families and 11 input looks the design-system audit counted (DS-05, DS-18, DS-19). Every class is a single class (specificity 0,1,0) and is not scoped under `body.jb-v2`, so the kit works in both views and a surface can adjust it with a rule scoped under its own root (`.pipe-tool .jb-btn`, 0,2,0). Values come from `tokens-v2.css` only.

Migrating a surface: add the kit class next to the old one, delete the old class's colour, border, radius and type declarations, and keep every `data-action`, `data-stable-key` and `id` exactly as it was. Each lane migrates the surfaces it owns.

### `.jb-btn`

| class | use |
|---|---|
| `.jb-btn.jb-btn--primary` | The one main action on a view or dialog. `--jb-action` fill (navy in Paper, mint in Night), `--jb-on-action` text. |
| `.jb-btn.jb-btn--accent` | A positive side action such as "Run search". Mint fill, dark text (`--jb-on-accent`, 7.5:1, both themes). |
| `.jb-btn.jb-btn--secondary` | Cancel, Back, Retry. Paper fill, `--jb-navy` text. |
| `.jb-btn.jb-btn--ghost` | Low-weight actions such as Snooze. No edge, no shadow. |
| `.jb-btn.jb-btn--icon` | Square icon button; always give it an `aria-label`. |
| `.jb-btn.jb-btn--danger` | Destructive actions. Red text, never a red fill. |
| `.jb-btn--sm` | 32 px tall instead of 36 px. |

```html
<button class="jb-btn jb-btn--primary" type="button" data-action="save-job">Save to Pipeline</button>
<button class="jb-btn jb-btn--secondary jb-btn--sm" type="button">Cancel</button>
<button class="jb-btn jb-btn--icon" type="button" aria-label="Settings"><svg aria-hidden="true">…</svg></button>
```

Every button but ghost wears the ink edge and `--jb-shadow-pop`, lifts on hover (`--jb-shadow-lift`, `translate(-2px,-2px)`) and pushes into its shadow on press (`--jb-shadow-pressed`, `translate(2px,2px)`), 120 ms; reduced motion keeps the shadow change and drops the movement. `:disabled` and `aria-disabled="true"` fade to 50% and rest flat. Focus is the shared ring (`--jb-shadow-focus`). A dialog's confirm button is always `--primary`, never a pale mint (TA-20).

### `.jb-chip[data-tone]`

Status is carried by `data-tone`, not by a colour class: `ok`, `warn`, `err`, `info`, `miss` (outlined, for "missing"). A stage chip takes `data-stage="researching|applied|phone|interviewing|offer|rejected|passed|expired"` and draws the stage dot from the stage tokens.

```html
<span class="jb-chip" data-tone="ok">Ready</span>
<span class="jb-chip" data-tone="warn">Review · 1 flag</span>
<span class="jb-chip" data-stage="researching">Researching</span>
```

Chips are labels: 11 px mono caps is allowed here because a chip is never a sentence. Every chip is inked (edge, no shadow); a chip that is a `button` or link also gets the pop shadow and the press, and `aria-pressed="true"` fills it with `--jb-action`. Tones use the opaque `--jb-*-tint` fills, so text passes 4.5:1 in both themes.

### `.jb-field`, `.jb-input`, `.jb-select`

```html
<label class="jb-field">
  <span>Company <small>optional</small></span>
  <input class="jb-input" type="text" name="company" />
</label>
<p class="jb-field__hint">Shown on the card.</p>
<p class="jb-field__error" id="company-error">Add a company name.</p>
```

An inked well: ink edge, `--jb-paper-2` fill, `--jb-shadow-inset`, 8 px radius, and the focus ring on `:focus-visible`. Set `aria-invalid="true"` (plus `aria-describedby` to the error) to turn the border red.

### `.jb-banner[data-tone]`

An inline state that stays on the page until it is resolved, with its own actions.

```html
<div class="jb-banner" data-tone="err" role="alert">
  <svg aria-hidden="true">…</svg>
  <p>Couldn't refresh from your Sheet. Showing what we had at 9:41.</p>
  <div class="jb-banner__acts"><button class="jb-btn jb-btn--secondary jb-btn--sm" type="button">Retry</button></div>
</div>
```

### `.jb-toast`

A slip in the action colour (navy in Paper, mint in Night) floating above the page: ink edge plus `--jb-shadow-float`, no hard offset. **Every error toast carries an action** (Sign in, Retry, Open Settings → tab), and toast copy never points at "the console", "this build" or "modules" (SS-23). `data-tone="err"` or `"warn"` adds a coloured edge.

```html
<div class="jb-toast" role="status">
  <span class="jb-toast__message">Moved Canopy to Applied</span>
  <button type="button">Undo</button>
</div>
```

`showToast()` in `auth-session.js` still renders the legacy `.toast` markup; moving it onto `.jb-toast` and making `action` required for `type: "error"` is lane F's handoff.

### Type rules no longer trap classes (DS-10)

`jb-type.css` and the heading rules in `jb-v2.css` are scoped with `:where(body.jb-v2) h3` (specificity 0,0,1), so any class rule, such as `.settings-setup-block__title`, now sets its own size and weight. Surface CSS no longer needs an extra ancestor just to out-rank the type ramp.

---

## Fresh ink (PAINT F0)

### The recipe

| Object | Edge | Shadow |
|---|---|---|
| On the page: card, button, chip, input, sticker, tile | `var(--jb-edge-w) solid var(--jb-edge)`, radius from the scale (8 · 12 · 18) | `--jb-shadow-rest` for cards, `--jb-shadow-pop` for buttons and the main action |
| Pressable | same | hover `--jb-shadow-lift` + `translate(-2px,-2px)`; active `--jb-shadow-pressed` + `translate(2px,2px)`; 120 ms |
| Floating: menu, popover, drawer, modal, toast | ink edge | `--jb-shadow-float` (no hard offset) |
| Input | ink edge, `--jb-paper-2` fill | `--jb-shadow-inset` |

**Edge budget:** one edged level deep. An edged card does not hold another edged card with a shadow; nested groups use a `--jb-line` hairline and a `--jb-paper-2` fill (`.jb-card__group`), and rows in lists and tables use hairlines.

**Navy has two jobs.** `--jb-navy` is the foreground (headlines, text, icons) and flips to cream in Night. Fills use `--jb-action` with `--jb-on-action` (`--jb-navy-fill` is the legacy alias). Text on mint is always `--jb-on-accent` (#06283A), never white.

### `.jb-card`

An object on the page: paper, ink edge, 12 px radius, `--jb-shadow-rest`, 20 px padding. `.jb-card--pop` uses the pop shadow for the one card that is the main action. Put nested groups in `.jb-card__group`.

```html
<article class="jb-card">
  <h3>Northwind Analytics</h3>
  <div class="jb-card__group">Nested detail on a hairline.</div>
</article>
```

### `.jb-press`

Opt-in press behaviour for any edged object whose whole surface is a control (a card that opens a role, a tile). It lifts on hover and pushes into its shadow on press; reduced motion keeps the shadow change only. Buttons and pressable chips already have it.

### `.jb-empty`

Empty, waiting or error state: a bean slot, a title, one body line, one action. It carries no edge (it sits inside a region or card).

```html
<div class="jb-empty">
  <jb-bean class="jb-empty__bean" mood="sleepy" size="lg" decorative></jb-bean>
  <h3 class="jb-empty__title">Nothing due today</h3>
  <p class="jb-empty__body">New replies and follow-ups show up here.</p>
  <button class="jb-btn jb-btn--secondary jb-empty__action" type="button">Open the pipeline</button>
</div>
```

Mood: curious for setup and guidance, stoked for a reply or interview, proud for an offer or a finished week, sleepy for nothing due and quiet waiting. An error state uses curious, and its body names the fix (`docs/COPY.md`).

## `<jb-bean>`

The one bean, drawn as inline SVG from the canonical shapes on the direction board. Fills come from tokens (`--jb-mint`, `--jb-bean-line`, `--jb-bean-eye`, `--jb-green-ink`, `--jb-amber`) with Paper fallbacks, so it follows Night shift and still draws on a page without the kit. No `body.jb-v2` kill-switch: the login gate and the legal pages use it.

| Attr | Values | Default |
|---|---|---|
| `mood` | `curious \| stoked \| proud \| sleepy` | `curious` |
| `size` | `sm` 24 · `md` 48 · `lg` 72 · `xl` 120, or a number of px | `md` |
| `decorative` (or `aria-hidden="true"`) | flag | off |
| `label` | string | per mood, e.g. "JobBored bean, curious" |

`role="img"` with the mood's `aria-label`; decorative beans are hidden from assistive tech. `window.JobBoredBean.markup(mood)` returns the SVG string. Places that need an image URL (the setup wizards) use `assets/brand/bean-<mood>.svg`: the same shapes in fixed Paper colours (`tests/paint-F0.test.mjs` keeps them in step).

## Themes: `window.JobBoredTheme` and `<jb-theme-switch>`

| Call | Does |
|---|---|
| `JobBoredTheme.get()` | The stored choice: `"paper"` (default), `"night"` or `"system"`. |
| `JobBoredTheme.set(choice)` | Stores `localStorage["jb-theme"]`, sets or removes `<html data-theme="night">`, cross-fades colours for 200 ms (not under reduced motion) and dispatches `jb:themechange` on `document` with `detail { theme, resolved }`. |
| `JobBoredTheme.resolved()` | What is on screen: `"paper"` or `"night"`. `"system"` follows `prefers-color-scheme` live. |

`<jb-theme-switch>` renders three labelled buttons (Paper, Night shift, Match system) with `aria-pressed` on the choice; it is the Settings control. `<jb-theme-switch compact>` is one toggle button (Night shift on or off) for the top bar. Both re-sync on `jb:themechange`.

Every page that loads tokens applies the stored theme **before first paint** with the inline snippet at the top of `<head>` in `index.html`, `privacy.html` and `terms.html`; it uses the same rule as `resolved()`.

## Hosts (`data-jb-host`)

Named, empty elements that later features mount into. Each is placed by the script that builds the markup around it, so it survives that region's re-render. Empty hosts take no space.

| Host | Where | Filled by |
|---|---|---|
| `[data-jb-host="theme"]` | top bar, right cluster (`flowing-chrome.js` `buildPaintHosts`) | `<jb-theme-switch compact>` |
| `[data-jb-host="momentum"]` | top bar, right cluster | `jb-momentum.js` |
| `[data-jb-host="milestone"]` | fixed layer at `--jb-z-toast` (`index.html`) | `jb-milestones.js` |
| `[data-jb-host="recap"]` | sibling right after the Dawn region (`index.html`) | `jb-recap.js` |
| `[data-jb-host="density"]` | pipeline toolbar (`pipeline.js` `buildToolbar`) | `jb-density.js` |

---

## Hard rules (Phase 2 contract)

1. Every `jb-ui.js` custom-element and `.jb-sticker` selector is scoped under `body.jb-v2`. The kit classes (`.jb-btn`, `.jb-chip`, `.jb-field`, `.jb-input`, `.jb-select`, `.jb-banner`, `.jb-toast`, `.jb-card`, `.jb-press`, `.jb-empty`), `<jb-bean>` and `<jb-theme-switch>` are the exceptions: single-class, both views, no kill-switch.
2. No raw colour literals anywhere; values live in `tokens-v2.css`. CI lint (`npm run lint:tokens`, inside `lint:repo`) enforces.
3. Outside the v2 flag, the `jb-ui.js` custom elements collapse to `display: none` (`<jb-bean>` and `<jb-theme-switch>` stay).
4. No external deps, no fetch. `jb-theme.js` is the one part that stores (`localStorage["jb-theme"]`) and the one global pair is `window.JobBoredTheme` / `window.JobBoredBean`.
5. No `Caveat` font on UI chips, buttons, or body. Caveat is reserved for `h1`, `h2`, and `.jb-handwritten`.
6. Bundle budget: `jb-ui.js` ≤ 12000 bytes minified, `jb-ui.css` ≤ 6000 bytes minified. Verified by `tools/check-jb-ui-budget.mjs`. The C3 kit takes `jb-ui.css` to about 12 KB minified (2.7 KB gzipped); the budget in the tool has not been raised yet, and C4 retired `jb-spark` and `jb-kbd` (DS-20), which gave back about 1 KB. They had no caller; the real primitives are the ones listed above.

## Tooling

| Script | Purpose |
|---|---|
| `npm run lint:tokens` | Token linter over every linked sheet against `tools/lint-tokens.baseline.json`; must exit 0. |
| `node tools/check-jb-ui-budget.mjs` | Minified-byte budget check on jb-ui.{js,css}. |
| `node tools/audit-jb-ui-a11y.mjs` | Static a11y attribute checker for jb-ui.demo.html. |

## Manual a11y checklist (per component)

For each component, manually verify in a real browser before signing off a Phase-3 consumer:

- **`<jb-fit-ring>`** — host carries `role="meter"`, `aria-valuenow` updates on attr change, screen reader announces "Fit {n}%". Visible focus ring when reachable via tab from a parent button.
- **`<jb-stage-dot>`** — when label is present, `role="status"` + announce stage.
- **`<jb-ai-chip>`** — `role="note"`, `aria-label` includes "AI:" prefix and slot text.
- **`.jb-sticker`** — focus-within triggers visible elevation; `--selected` outline AA-contrasts against paper. Skeleton shimmer pauses under `prefers-reduced-motion`.
