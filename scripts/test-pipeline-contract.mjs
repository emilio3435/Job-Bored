#!/usr/bin/env node
/**
 * Ensures schemas/pipeline-row.v1.json matches README Sheet Structure,
 * app.js status/priority/response enums, and header row order.
 */
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(root, "..");

const PIPELINE_SCHEMA = "schemas/pipeline-row.v1.json";
const README = "README.md";
const SETUP = "SETUP.md";
const APP_CONFIG_CORE = "app-config-core.js";
const SETUP_DOCTOR = "setup-doctor.js";

function loadJson(rel) {
  return JSON.parse(readFileSync(join(repoRoot, rel), "utf8"));
}

/**
 * The drawer's status dropdown no longer inlines its own copy of the stage
 * list: pipeline-render.js resolves STAGE_ORDER from window.JobBoredStages
 * (stage-registry.js) and keeps one pinned STAGE_FALLBACK mirror for the case
 * where that script is absent. Both halves are still gated here — the mirror
 * must equal the schema enum, AND the dropdown must be sourced from it —
 * because a mirror that nothing reads would pass this check while the dropdown
 * quietly offered something else.
 */
function extractStatusesFromPipelineRender(pipelineRenderJs) {
  const fn = pipelineRenderJs.indexOf("function renderCardActions(");
  if (fn === -1) throw new Error("renderCardActions not found");
  if (!pipelineRenderJs.slice(fn).includes("const statuses = STAGE_ORDER;")) {
    throw new Error(
      "renderCardActions must build its dropdown from STAGE_ORDER (the canonical stage registry)",
    );
  }

  const m = /const STAGE_FALLBACK = \[([\s\S]*?)\n\s*\];/.exec(pipelineRenderJs);
  if (!m) throw new Error("const STAGE_FALLBACK = [ not found in pipeline-render.js");
  const out = [];
  const pairRe = /\["[a-z-]+",\s*("[^"]+")\]/g;
  let pair;
  while ((pair = pairRe.exec(m[1]))) out.push(JSON.parse(pair[1]));
  if (out.length === 0) throw new Error("no status strings parsed from pipeline-render.js");
  return out;
}

function extractPriorityKeysFromAppJs(appJs) {
  const m = /const priorityOrder = \{([^}]+)\}/.exec(appJs);
  if (!m) throw new Error("const priorityOrder = { ... } not found in app.js");
  const inner = m[1];
  const keys = [];
  const keyRe = /"([^"]+)":\s*\d+/g;
  let k;
  while ((k = keyRe.exec(inner))) {
    keys.push(JSON.parse(`"${k[1]}"`));
  }
  if (keys.length === 0) throw new Error("no priority keys parsed");
  const m2 = /const order = \{([^}]+)\}/.exec(appJs);
  if (m2) {
    const keys2 = [];
    const keyRe2 = /"([^"]+)":\s*\d+/g;
    let k2;
    while ((k2 = keyRe2.exec(m2[1]))) {
      keys2.push(JSON.parse(`"${k2[1]}"`));
    }
    if (keys2.join("\0") !== keys.join("\0")) {
      throw new Error("priorityRank order object keys differ from priorityOrder");
    }
  }
  return keys;
}

function parseReadmePipelineHeaders(readme, expectedCount) {
  const start = readme.indexOf("### Pipeline (main tracker)");
  if (start === -1) throw new Error("### Pipeline (main tracker) not found in README");
  const after = readme.slice(start);
  const end = after.indexOf("\n## ");
  const section = end === -1 ? after : after.slice(0, end);
  const byLetter = {};
  // Match all pipeline column letters: base A-T plus extension columns
  // U:Search Match, V:Favorite, W:Dismissed At, X:Approval Status, Y:Edit Lock,
  // Z:Work Mode, AA:Scorer, AB:Last Seen and AC:Possible Duplicate.
  const lineRe = /^\| ([A-Z]{1,2}):\s*([^|]+?)\s*\|/gm;
  let m;
  while ((m = lineRe.exec(section))) {
    const letter = m[1];
    const label = m[2].trim();
    if (byLetter[letter]) {
      throw new Error(`README: duplicate row for column ${letter}`);
    }
    byLetter[letter] = label;
  }
  const letters = Object.keys(byLetter).sort();
  // A-T base columns plus the U-AC extensions: one row per schema column.
  if (letters.length !== expectedCount) {
    throw new Error(
      `README Pipeline table: expected ${expectedCount} rows (one per schema column), got ${letters.length}`,
    );
  }
  return byLetter;
}

function extractStarterHeadersFromAppJs(appJs) {
  const m = /const STARTER_PIPELINE_HEADERS = \[([\s\S]*?)\n\s*\];/.exec(appJs);
  if (!m) throw new Error("STARTER_PIPELINE_HEADERS array not found in app-config-core.js");
  // Strip single-line comments before extracting strings, so inline comments
  // containing words like "Approved" do not get mistakenly parsed as header values.
  const cleanContent = m[1].replace(/\/\/.*$/gm, "");
  const out = [];
  const stringRe = /"([^"]+)"/g;
  let s;
  while ((s = stringRe.exec(cleanContent))) {
    out.push(JSON.parse(`"${s[1]}"`));
  }
  if (out.length === 0) {
    throw new Error("no starter pipeline headers parsed from app-config-core.js");
  }
  return out;
}

function extractSetupDoctorFallbackArray(setupDoctor, propertyName) {
  const marker = `"${propertyName}": [`;
  const start = setupDoctor.indexOf(marker);
  if (start === -1) {
    throw new Error(`FALLBACK_PIPELINE_CONTRACT.${propertyName} not found in setup-doctor.js`);
  }
  const rest = setupDoctor.slice(start + marker.length);
  const end = rest.indexOf("]");
  if (end === -1) {
    throw new Error(`FALLBACK_PIPELINE_CONTRACT.${propertyName} array is not closed`);
  }
  const out = [];
  const stringRe = /"([^"]+)"/g;
  let s;
  while ((s = stringRe.exec(rest.slice(0, end)))) {
    out.push(JSON.parse(`"${s[1]}"`));
  }
  if (out.length === 0) {
    throw new Error(`no strings parsed from setup-doctor ${propertyName}`);
  }
  return out;
}

function sameOrdered(a, b) {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function col(schema, id) {
  return schema.columns.find((c) => c.id === id);
}

const schema = loadJson(PIPELINE_SCHEMA);
const configCoreJs = readFileSync(join(repoRoot, APP_CONFIG_CORE), "utf8");
const pipelineRenderJs = readFileSync(
  join(repoRoot, "pipeline-render.js"),
  "utf8",
);
const readme = readFileSync(join(repoRoot, README), "utf8");
const setup = readFileSync(join(repoRoot, SETUP), "utf8");
const setupDoctor = readFileSync(join(repoRoot, SETUP_DOCTOR), "utf8");

if (schema.schemaVersion !== 1) {
  console.error("Expected pipeline-row schemaVersion 1");
  process.exit(1);
}
if (schema.tabName !== "Pipeline") {
  console.error('Expected tabName "Pipeline"');
  process.exit(1);
}

// Worker-managed columns after the schema columns (AD Summary): documented in
// the README table, never in headerRow or the starter header.
const workerAppendColumns = Array.isArray(schema.workerAppendColumns) ? schema.workerAppendColumns : [];
const readmeByLetter = parseReadmePipelineHeaders(
  readme,
  schema.columns.length + workerAppendColumns.length,
);

for (const c of [...schema.columns, ...workerAppendColumns]) {
  const fromReadme = readmeByLetter[c.letter];
  if (fromReadme !== c.headerLabel) {
    console.error(
      `README vs schema header mismatch for ${c.letter}: README "${fromReadme}" schema "${c.headerLabel}"`,
    );
    process.exit(1);
  }
}

if (!sameOrdered(schema.headerRow, schema.columns.map((c) => c.headerLabel))) {
  console.error("headerRow array must match columns[].headerLabel in order");
  process.exit(1);
}

const starterHeaders = extractStarterHeadersFromAppJs(configCoreJs);
if (!sameOrdered(starterHeaders, schema.headerRow)) {
  console.error("STARTER_PIPELINE_HEADERS in app-config-core.js must match pipeline-row headerRow.");
  console.error("  app-config-core.js:", starterHeaders.join(", "));
  console.error("  schema:", schema.headerRow.join(", "));
  process.exit(1);
}

const setupDoctorHeaders = extractSetupDoctorFallbackArray(setupDoctor, "headerRow");
if (!sameOrdered(setupDoctorHeaders, schema.headerRow)) {
  console.error("SetupDoctor fallback headers must match pipeline-row headerRow.");
  console.error("  setup-doctor.js:", setupDoctorHeaders.join(", "));
  console.error("  schema:", schema.headerRow.join(", "));
  process.exit(1);
}

for (let i = 0; i < schema.columns.length; i++) {
  const c = schema.columns[i];
  if (c.sheetIndex !== i) {
    console.error(`columns[${i}] sheetIndex must be ${i}`);
    process.exit(1);
  }
}

const appStatuses = extractStatusesFromPipelineRender(pipelineRenderJs);
const schemaStatusEnum = col(schema, "status").enum;
if (!sameOrdered(appStatuses, schemaStatusEnum)) {
  console.error("pipeline-render.js statuses array must match pipeline-row status enum (same order).");
  console.error("  pipeline-render.js:", appStatuses.join(", "));
  console.error("  schema:", schemaStatusEnum.join(", "));
  process.exit(1);
}

const setupDoctorStatuses = extractSetupDoctorFallbackArray(setupDoctor, "statuses");
if (!sameOrdered(setupDoctorStatuses, schemaStatusEnum)) {
  console.error("SetupDoctor fallback statuses must match pipeline-row status enum.");
  console.error("  setup-doctor.js:", setupDoctorStatuses.join(", "));
  console.error("  schema:", schemaStatusEnum.join(", "));
  process.exit(1);
}
for (const status of schemaStatusEnum) {
  if (!setup.includes(`| ${status}`)) {
    console.error(`SETUP.md Status Values table is missing ${status}`);
    process.exit(1);
  }
}

const appPriorityKeys = extractPriorityKeysFromAppJs(pipelineRenderJs);
const schemaPriEnum = col(schema, "priority").enum;
if (
  !sameOrdered(
    [...appPriorityKeys].sort(),
    [...schemaPriEnum].sort(),
  )
) {
  console.error("priority keys in pipeline-render.js must match pipeline-row priority enum.");
  console.error("  pipeline-render.js:", appPriorityKeys.join(", "));
  console.error("  schema:", schemaPriEnum.join(", "));
  process.exit(1);
}
if (!sameOrdered(appPriorityKeys, schemaPriEnum)) {
  console.error(
    "priority order in pipeline-render.js objects must match pipeline-row enum order (🔥 ⚡ — ↓).",
  );
  console.error("  app.js:", appPriorityKeys.join(", "));
  console.error("  schema:", schemaPriEnum.join(", "));
  process.exit(1);
}

// BEAUDIT D18/D19: the worker column map is generated from this schema.
const WORKER_COLUMNS = "integrations/browser-use-discovery/src/sheets/pipeline-columns.generated.ts";
const MERGE_RULES = new Set(["overwrite", "lockable", "fillIfEmpty", "preserve"]);
{
  const generated = readFileSync(join(repoRoot, WORKER_COLUMNS), "utf8");
  const rowRe =
    /\{ id: "([^"]+)", letter: "([^"]+)", headerLabel: "([^"]+)", sheetIndex: (\d+), discoveryMerge: "([^"]+)" \}/g;
  const rows = [];
  let m;
  while ((m = rowRe.exec(generated))) {
    rows.push({ id: m[1], letter: m[2], headerLabel: m[3], sheetIndex: Number(m[4]), discoveryMerge: m[5] });
  }
  const expected = schema.columns.map((c) => ({
    id: c.id,
    letter: c.letter,
    headerLabel: c.headerLabel,
    sheetIndex: c.sheetIndex,
    discoveryMerge: c.discoveryMerge,
  }));
  if (JSON.stringify(rows) !== JSON.stringify(expected)) {
    console.error(`${WORKER_COLUMNS} is out of date with ${PIPELINE_SCHEMA}; regenerate it.`);
    process.exit(1);
  }
  workerAppendColumns.forEach((c, i) => {
    const expectedIndex = schema.columns.length + i;
    if (c.sheetIndex !== expectedIndex || c.appendOnly !== true || c.discoveryMerge !== "preserve") {
      console.error(
        `workerAppendColumns[${i}] must have sheetIndex ${expectedIndex}, appendOnly true and discoveryMerge "preserve".`,
      );
      process.exit(1);
    }
    if (schema.headerRow.includes(c.headerLabel) || starterHeaders.includes(c.headerLabel)) {
      console.error(`${c.letter} ${c.headerLabel} is worker-managed; keep it out of headerRow and the starter header.`);
      process.exit(1);
    }
    const constantRe = new RegExp(
      `\\{ id: "${c.id}", letter: "${c.letter}", headerLabel: "${c.headerLabel}", sheetIndex: ${c.sheetIndex} \\}`,
    );
    if (!constantRe.test(generated)) {
      console.error(`${WORKER_COLUMNS} must declare ${c.letter} ${c.headerLabel} to match ${PIPELINE_SCHEMA} workerAppendColumns.`);
      process.exit(1);
    }
  });
  for (const c of schema.columns) {
    if (!MERGE_RULES.has(c.discoveryMerge)) {
      console.error(`column ${c.letter} needs discoveryMerge in ${[...MERGE_RULES].join(", ")}`);
      process.exit(1);
    }
  }
}

const schemaReplyEnum = col(schema, "responseFlag").enum;
const expectedReply = ["Yes", "No", "Unknown"];
if (!sameOrdered(schemaReplyEnum, expectedReply)) {
  console.error("responseFlag enum must be Yes, No, Unknown");
  process.exit(1);
}

console.log(
  `OK ${PIPELINE_SCHEMA} ↔ ${README} ↔ ${APP_CONFIG_CORE} ↔ pipeline-render.js`,
);
