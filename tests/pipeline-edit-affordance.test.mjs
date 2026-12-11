import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pipelineJs = readFileSync(join(repoRoot, "pipeline.js"), "utf8");
const pipelineCss = readFileSync(join(repoRoot, "pipeline.css"), "utf8");
const caseCss = readFileSync(join(repoRoot, "role-case.css"), "utf8");
const caseJs = readFileSync(join(repoRoot, "role-case.js"), "utf8");

describe("kanban card edit affordance (pencil -> dossier)", () => {
  it("renders a pencil button on each sticker card that carries the card key", () => {
    // WHY: without a visible affordance on the board, users have no way to
    // discover that cards are editable — the whole point of this feature.
    assert.match(
      pipelineJs,
      /class="pipe-sticker__edit"\s+data-card-action="edit-open"/,
      "each card must render an edit (pencil) button with data-card-action=edit-open",
    );
    assert.match(
      pipelineJs,
      /data-card-action="edit-open"[\s\S]{0,120}data-key="' \+ escapeHtml\(cardKey\)/,
      "the pencil must carry the card's stable key so the handler knows which role to open",
    );
    // HOLES B11: the label names the role ("Edit role details: <role> at <co>").
    assert.match(
      pipelineJs,
      /data-card-action="edit-open"[\s\S]{0,200}aria-label="' \+ escapeHtml\(editLabel\)/,
      "the pencil needs an accessible label",
    );
    assert.match(pipelineJs, /var editLabel = "Edit role details: " \+ who;/);
  });

  it("is a real <button> so the drag/click guard treats it as interactive", () => {
    // WHY: isInteractiveTarget matches button/a/input/select/textarea/[data-card-action];
    // a <button data-card-action> guarantees pointerdown-drag and card-open both skip it.
    assert.match(
      pipelineJs,
      /button, a, input, select, textarea, \[data-card-action\]/,
      "isInteractiveTarget must still include [data-card-action] (and buttons)",
    );
  });

  it("opens the dossier AND drops the cursor into the title on click", () => {
    // WHY: opening alone isn't enough — the user clicked 'edit', so the title
    // must be focused and selected, ready to rename without a second click.
    assert.match(
      pipelineJs,
      /closest\('\[data-card-action="edit-open"\]'\)/,
      "the delegated click handler must route the edit-open button",
    );
    assert.match(
      pipelineJs,
      /var editKey = liveKeyForCard\(editBtn\.getAttribute\("data-key"\), [^;]+\);[\s\S]{0,80}openRoleAndScroll\(String\(editKey\), editStage\);\s*\n\s*focusDossierField\("title"\);/,
      "the handler must open the role then focus the title field",
    );
  });

  it("focusDossierField targets the exact masthead selector and selects the text", () => {
    assert.match(
      pipelineJs,
      /\[data-action="edit-field"\]\[data-field="' \+ field \+ '"\]/,
      "focusDossierField must query the masthead edit-field by data-field",
    );
    assert.match(
      pipelineJs,
      /input\.focus\(\);[\s\S]{0,80}input\.select\(\)/,
      "the focused field should also select its text for instant overwrite",
    );
  });

  it("the selector pipeline.js queries matches the attributes role-case.js emits (cross-module contract)", () => {
    // WHY: the focus handoff silently breaks if the two modules disagree on the
    // attribute names. Lock both ends together.
    assert.match(
      caseJs,
      /data-action="edit-field"/,
      "the Case's rail inputs must use data-action=edit-field",
    );
    /* The title is a wrapping <textarea> since the redesign (SPEC §5.2), so a
       57-character posting title is readable in full. The pencil handoff is
       unaffected: it queries by data-field and calls focus() + select(), which
       a textarea supports exactly as an input does. */
    assert.match(
      caseJs,
      /editText\("title"/,
      "the Case must emit a data-field=title edit surface for the pencil to focus",
    );
  });

  it("the pencil is hidden at rest and revealed on hover/focus", () => {
    // WHY: a clean card at rest, discoverable on reach — not permanent clutter.
    assert.match(pipelineCss, /\.pipe-sticker__edit\s*\{[^}]*opacity:\s*0/);
    assert.match(
      pipelineCss,
      /\.pipe-sticker:hover\s+\.pipe-sticker__edit[\s\S]{0,160}opacity:\s*1/,
      "hovering the card must reveal the pencil",
    );
    assert.match(
      pipelineCss,
      /\.pipe-sticker:focus-within\s+\.pipe-sticker__edit/,
      "keyboard focus on the card must also reveal the pencil (a11y)",
    );
  });

  it("the header grid reserves a track for the new pencil column", () => {
    assert.match(
      pipelineCss,
      /\.pipe-sticker__head\s*\{[^}]*grid-template-columns:\s*1fr auto auto auto/,
      "the head grid must widen to id | pencil | favorite | fit",
    );
  });

  it("dossier identity fields read as editable (dashed underline, focus accent)", () => {
    // WHY: once in the dossier, the fields must look editable — matching the
    // existing notes-textarea idiom — not like inert text or raw input boxes.
    // Retargeted at the cutover: the editable surfaces are The Case's rail
    // inputs (on navy) and the People row's inline fields (on parchment).
    assert.match(
      caseCss,
      /\.case__title,\s*\n[^\n]*\.case__company \{[^}]*border-bottom: 1px dashed transparent/,
      "the rail inputs need the dashed-underline editable idiom",
    );
    assert.match(
      caseCss,
      /\.case__rail \[data-action="edit-field"\]:hover \{ border-bottom-color:/,
      "hover must hint editability with the dashed underline",
    );
    assert.match(
      caseCss,
      /\.case__rail \[data-action="edit-field"\]:focus \{ border-bottom-color: var\(--amber\)/,
      "focus must show an accent underline on the navy rail",
    );
    assert.match(
      caseCss,
      /\.case__v--edit:focus \{ border-bottom-color: var\(--crimson\)/,
      "the People row's inline fields keep the crimson focus of the notes idiom",
    );
  });
});

describe("v2 board must not self-trigger a render loop (pencil-flicker root cause)", () => {
  const dawnJs = readFileSync(join(repoRoot, "dawn.js"), "utf8");

  it("observeLegacy repaints off jb:pipeline:rendered and never watches the body subtree", () => {
    // WHY: renderCards rewrites the region's innerHTML on every render. A
    // document.body-subtree MutationObserver would see those very writes and
    // reschedule forever — rebuilding every card each idle frame, which
    // restarts the pencil's opacity fade and makes it flicker/uncatchable.
    // DS-08: the legacy #jobCards board is not built under body.jb-v2, so the
    // board repaints off the render event (app.js) instead of observing it.
    const appJs = readFileSync(join(repoRoot, "app.js"), "utf8");
    assert.doesNotMatch(pipelineJs, /getElementById\("jobCards"\)/, "pipeline.js must not observe #jobCards");
    assert.match(
      appJs,
      /addEventListener\("jb:pipeline:rendered"[\s\S]{0,200}scheduleRender\(\)/,
      "app.js must repaint the v2 board off jb:pipeline:rendered",
    );
    assert.match(
      pipelineJs,
      /bodyMo\.observe\(document\.body, \{ attributes: true, attributeFilter: \["class"\] \}\)/,
      "pipeline.js may watch only the body's class attribute",
    );
    assert.doesNotMatch(
      pipelineJs,
      /observe\(document\.body, \{[^}]*subtree: true/,
      "pipeline.js must not observe the document.body subtree (self-retriggering render loop)",
    );
    assert.doesNotMatch(
      dawnJs,
      /var pipelineRoot = document\.getElementById\("kanbanPipeline"\) \|\| document\.body/,
      "dawn.js must not observe document.body either (same latent loop)",
    );
  });
});
