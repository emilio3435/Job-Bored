import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "cheerio";
import { evidenceText, isCleanEditorialText } from "./workflow-office-evidence.mjs";
import { workflowSha256 } from "./workflow-office-style.mjs";

/** @typedef {import("./workflow-office-editorial.mjs").EditorialSpan} EditorialSpan */
/** @typedef {{id: string, name: string, format: "html" | "pdf" | "docx", kind: "resume" | "coverLetter", sha256?: string}} PacketFile */
/** @typedef {{status: "verified" | "needs-evidence" | "conflicts-with-source", code: string, message: string, fileId?: string, fieldId?: string, claimId?: string}} Issue */
/** @typedef {{fieldId: string, version: string, value: unknown, evidenceRefs?: string[]}} WorkflowAnswer */

const MAX_FILE_BYTES = 12_000_000;
const MAX_TEXT_BYTES = 2_000_000;
const DOCX_CHECKER = fileURLToPath(new URL("./workflow-office-docx.py", import.meta.url));
const STRUCTURE = ["Summary", "Skills", "Education", "Languages", "Professional Experience", "Earlier Experience", "Experience", "Work History", "Selected Projects", "Projects", "Recognition & Results", "Recognition and Results", "To", "Re", "Date", "Résumé", "Resume", "Cover Letter", "Continued", "Contact"];

/** @param {string} text */
export function textTokens(text) {
  return text.normalize("NFKC")
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—−]/g, "-")
    .replace(/\u00AD/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "")
    .toLowerCase().match(/[\p{L}\p{N}]+|[$%+#@./&'-]/gu) || [];
}

/** @param {string} text */
function tokenString(text) { return textTokens(text).join(" "); }

/* pdftotext's plain output joins a word broken across lines at a hyphen
   ("emerging-" + "search" becomes "emergingsearch"), so it can't tell a
   wrapped "10-12" from a printed "1012". Its word-box output keeps every
   word as printed, the line-end hyphen included, in the same reading
   order, so the PDF is read line by line from there. The documents set no
   automatic hyphenation, so every printed hyphen is part of the text. */
/* A page number reads as that page's own number ("1" on page 1, "1/2",
   "Page 1 of 2"), sits in the page's top or bottom margin, and is the
   outermost such line there. At most one line per page edge is dropped;
   any other number, wherever it sits, is part of the document. */
const FOLIO_MARGIN = 0.08;

/** @param {string} text @param {number} number */
function readsAsPage(text, number) {
  const match = /^\s*(?:Page\s+)?(\d+)(?:\s*(?:of|\/)\s*\d+)?\s*$/i.exec(text);
  return match !== null && Number(match[1]) === number;
}

/** @param {string} xml pdftotext -bbox-layout output @returns {string[]} */
export function pdfBoxLines(xml) {
  const $ = load(String(xml), { xml: true });
  /** @type {string[]} */
  const lines = [];
  $("page").each((pageIndex, page) => {
    const height = Number($(page).attr("height")) || 0;
    const rows = $(page).find("line").map((_at, line) => ({
      text: $(line).find("word").map((_w, word) => $(word).text()).get().join(" "),
      top: Number($(line).attr("yMin")),
      bottom: Number($(line).attr("yMax")),
    })).get();
    const candidates = rows.filter((row) => height > 0 && readsAsPage(row.text, pageIndex + 1));
    const footer = candidates.filter((row) => row.top >= height * (1 - FOLIO_MARGIN)).sort((a, b) => b.top - a.top)[0];
    const header = candidates.filter((row) => row.bottom <= height * FOLIO_MARGIN).sort((a, b) => a.top - b.top)[0];
    for (const row of rows) if (row !== footer && row !== header) lines.push(row.text);
  });
  return lines;
}

/** @param {string} name */
function plainFileName(name) { return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name) && !name.includes(".."); }

/** @param {string} directory @param {string} name */
export async function readWorkflowFile(directory, name) {
  if (!plainFileName(name)) throw new Error("Unsupported packet file name.");
  const path = join(directory, name);
  const info = await lstat(path);
  if (!info.isFile() || info.size <= 0 || info.size > MAX_FILE_BYTES) throw new Error("Packet file is empty or unreadable.");
  const body = await readFile(path);
  if (!body.length || body.length > MAX_FILE_BYTES) throw new Error("Packet file is empty or unreadable.");
  return body;
}

/** @param {string} command @param {string[]} args @param {Buffer} bytes @param {AbortSignal} [signal] */
function extractWith(command, args, bytes, signal) {
  return new Promise((resolve, reject) => {
    const extractionDeadline = AbortSignal.timeout(15_000);
    const proc = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], signal: signal ? AbortSignal.any([signal, extractionDeadline]) : extractionDeadline });
    /** @type {Buffer[]} */
    const chunks = [];
    let length = 0;
    proc.stdout.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_TEXT_BYTES) proc.kill();
      else chunks.push(chunk);
    });
    proc.on("error", reject);
    proc.stdin.on("error", () => {});
    proc.on("close", (exit) => exit === 0 && length <= MAX_TEXT_BYTES ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error("The selected export could not be read.")));
    proc.stdin.end(bytes);
  });
}

/** @param {Buffer} bytes @param {PacketFile["format"]} format @param {AbortSignal} [signal] @returns {Promise<{lines: string[], links: string[], issues: string[], folios?: string}>} */
export async function extractWorkflowArtifact(bytes, format, signal) {
  signal?.throwIfAborted();
  if (format === "docx") {
    return JSON.parse(String(await extractWith("python3", [DOCX_CHECKER], bytes, signal)));
  }
  if (format === "pdf") {
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Invalid PDF.");
    const [boxes, linkTable] = await Promise.all([
      extractWith("pdftotext", ["-bbox-layout", "-enc", "UTF-8", "-", "-"], bytes, signal),
      extractWith("pdfinfo", ["-url", "-"], bytes, signal),
    ]);
    const lines = pdfBoxLines(String(boxes));
    if (!lines.some((line) => evidenceText(line))) throw new Error("Missing PDF text layer.");
    const links = String(linkTable).split(/\r?\n/u).map((line) => /^\s*\d+\s+\S+\s+(.+?)\s*$/.exec(line)?.[1] || "").filter(Boolean);
    return { lines, links, issues: [], folios: "removed" };
  }
  const $ = load(bytes.toString("utf8"));
  $("script, style, link, template, noscript, svg, [hidden]").remove();
  const main = $("body");
  const issues = main.find("iframe, object, embed, form").length ? ["The HTML export contains an unexpected embedded control."] : [];
  const links = main.find("a[href]").map((_idx, element) => $(element).attr("href") || "").get();
  main.find("p,li,h1,h2,h3,h4,h5,dd,dt,address,section,div,article,br").each((_idx, element) => { $(element).before("\n"); $(element).after("\n"); });
  const lines = main.text().split(/\r?\n/u);
  if (!lines.some((line) => evidenceText(line))) throw new Error("Missing HTML body.");
  return { lines, links, issues };
}

/** @param {string} value */
function canonicalLink(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:", "tel:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

/** @param {string[]} lines @param {EditorialSpan[]} expected @param {string[]} presentation @param {string} fileId @param {boolean} [folios] whether page-number lines may still be in `lines` */
function matchSpans(lines, expected, presentation, fileId, folios = true) {
  const tokenString = (/** @type {string} */ text) => textTokens(text).join(" ");
  /** @type {Issue[]} */
  const issues = [];
  /** @type {Map<string, {phrase: string, count: number}>} */
  const matching = new Map();
  const folio = (/** @type {string} */ line) => /^\s*(?:Page\s+\d+(?:\s+of\s+\d+)?|\d+\s*\/\s*\d+|[12])\s*$/i.test(line);
  // PDF page numbers are removed by position when the PDF is read.
  const tokens = textTokens((folios ? lines.filter((line) => !folio(line)) : lines).join(" "));
  for (const phrase of [...expected.map(({ text }) => text), ...STRUCTURE, ...presentation]) {
    const key = tokenString(phrase);
    if (key) matching.set(key, { phrase: key, count: 0 });
  }
  /** @type {Map<string, Array<{key: string, tokens: string[]}>>} */
  const starting = new Map();
  for (const key of matching.keys()) {
    const phrase = key.split(" ");
    const options = starting.get(phrase[0]) || [];
    options.push({ key, tokens: phrase });
    starting.set(phrase[0], options);
  }
  for (const options of starting.values()) options.sort((a, b) => b.tokens.length - a.tokens.length);
  let uncovered = 0;
  for (let index = 0; index < tokens.length;) {
    const pick = (starting.get(tokens[index]) || []).find((option) => option.tokens.every((token, offset) => token === tokens[index + offset]));
    if (pick) {
      const state = matching.get(pick.key);
      if (state) state.count++;
      index += pick.tokens.length;
    } else {
      if (tokens[index] !== "&" && tokens[index] !== "-" && tokens[index] !== ".") uncovered++;
      index++;
    }
  }
  const counts = new Map([...matching].map(([key, value]) => [key, value.count]));
  const claims = expected.filter((claim) => claim.text).map((claim) => {
    const key = tokenString(claim.text);
    const count = counts.get(key) || 0;
    counts.set(key, Math.max(0, count - 1));
    const present = count > 0;
    /* Present owner wording is reported as the owner's, never as verified. */
    const status = !present ? /** @type {const} */ ("conflicts-with-source") : claim.kind === "owner" ? /** @type {const} */ ("owner-wording") : /** @type {const} */ ("verified");
    if (!present) issues.push({ status: "conflicts-with-source", code: "missing_claim_span", message: "Restore the approved wording for this claim or export the reviewed version again.", fileId, claimId: claim.claimId });
    return { id: claim.claimId, text: claim.text, kind: claim.kind, evidenceRefs: claim.sourceRefs, status };
  });
  for (const text of presentation) {
    const key = tokenString(text);
    counts.set(key, Math.max(0, (counts.get(key) || 0) - 1));
  }
  const structural = new Set(STRUCTURE.map(tokenString));
  const hasUnmappedRepeat = [...counts].some(([key, count]) => count > 0 && !structural.has(key));
  if (uncovered || hasUnmappedRepeat) issues.push({ status: "conflicts-with-source", code: "unmapped_rendered_text", message: "The export contains text outside the approved claim map. Remove it or verify it against the source.", fileId });
  if (lines.some((line) => evidenceText(line) && !isCleanEditorialText(line))) issues.push({ status: "conflicts-with-source", code: "placeholder_or_instruction", message: "Remove the placeholder or embedded instruction and export again.", fileId });
  return { claims, issues };
}

/** @param {WorkflowAnswer} entry */
export function workflowAnswerHash(entry) { return workflowSha256(JSON.stringify([entry.fieldId, entry.version, entry.value])); }

/** @param {WorkflowAnswer[]} answers @param {Map<string, {text: string, refs: string[]}>} approved */
export function auditWorkflowAnswers(answers, approved) {
  /** @type {Issue[]} */
  const issues = [];
  const seen = new Set();
  const audited = answers.map((entry) => {
    const fieldId = evidenceText(entry.fieldId);
    const version = evidenceText(entry.version);
    const refs = Array.isArray(entry.evidenceRefs) ? entry.evidenceRefs.filter((value) => typeof value === "string") : [];
    const sources = refs.map((ref) => approved.get(ref));
    const answerText = typeof entry.value === "string" ? evidenceText(entry.value) : "";
    const normalized = tokenString(answerText);
    const verified = Boolean(fieldId && version && refs.length && !seen.has(fieldId) && sources.every(Boolean) && isCleanEditorialText(answerText) && normalized && normalized.split(" ").length > 1 && sources.some((source) => source && tokenString(source.text) === normalized));
    seen.add(fieldId);
    const status = verified ? /** @type {const} */ ("verified") : /** @type {const} */ ("needs-evidence");
    if (!verified) issues.push({ status, code: "answer_evidence_required", message: "Confirm the exact answer against an approved profile entry or supply evidence for it.", fieldId });
    return { fieldId, version, sha256: workflowAnswerHash(entry), evidenceRefs: [...new Set(sources.filter((source) => Boolean(source)).flatMap((source) => source?.refs || []))], status };
  });
  return { answers: audited, issues };
}

/** @param {PacketFile} file @param {string} workDir @param {EditorialSpan[]} expected @param {string[]} approvedLinks @param {string[]} presentation @param {AbortSignal} [signal] */
export async function auditWorkflowFile(file, workDir, expected, approvedLinks, presentation, signal) {
  /** @type {Issue[]} */
  const issues = [];
  let sha256 = "";
  try {
    const bytes = await readWorkflowFile(workDir, file.name);
    sha256 = workflowSha256(bytes);
    if (sha256 !== file.sha256) issues.push({ status: "conflicts-with-source", code: "file_changed", message: "This copy changed after rendering. Restore it or create a new version and review it again.", fileId: file.id });
    const extracted = await extractWorkflowArtifact(bytes, file.format, signal);
    const checked = matchSpans(extracted.lines, expected, presentation, file.id, extracted.folios !== "removed");
    issues.push(...checked.issues);
    for (const issue of extracted.issues) issues.push({ status: "conflicts-with-source", code: "unsafe_document_structure", message: issue, fileId: file.id });
    const approved = new Set(approvedLinks.map(canonicalLink).filter(Boolean));
    const included = new Set(extracted.links.map(canonicalLink));
    if ([...included].some((url) => !url || !approved.has(url))) issues.push({ status: "conflicts-with-source", code: "unapproved_hyperlink", message: "The export contains a hyperlink outside the approved contact and proof sources.", fileId: file.id });
    if ([...approved].some((url) => !included.has(url))) issues.push({ status: "needs-evidence", code: "missing_approved_hyperlink", message: "An expected contact link did not survive export. Rebuild the reviewed copy.", fileId: file.id });
    return { file: { id: file.id, sha256, claims: checked.claims }, issues };
  } catch {
    signal?.throwIfAborted();
    issues.push({ status: "needs-evidence", code: "unreadable_export", message: "The selected file could not be read independently. Rebuild it and verify the local Word/PDF readers.", fileId: file.id });
    return { file: { id: file.id, sha256, claims: [] }, issues };
  }
}
