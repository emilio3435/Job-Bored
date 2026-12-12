/**
 * Wave 9 C2: CI's release check left the sample role "needs you" because the
 * fact check read PDFs with Poppler (pdftotext, pdfinfo), which this Mac has
 * from Homebrew and the CI runners and a fresh Mac do not. JobBored now reads
 * its PDFs itself (server/workflow-office-pdf.mjs), so the check is the same
 * on every machine, and anything that reader cannot read is never verified.
 * This file changes PATH, so it runs alone in its own process (node --test
 * runs each file separately).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { auditWorkflowFile } from "../server/workflow-office-audit.mjs";
import { readPdf } from "../server/workflow-office-pdf.mjs";
import { workflowSha256 } from "../server/workflow-office-style.mjs";

const hex = (/** @type {string} */ text) => [...text].map((char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("");

/**
 * A one-page PDF drawn the way Chromium's Skia writes one: a Type0 font with
 * two-byte codes and a ToUnicode map, flate-compressed content, one glyph per
 * Tj placed with Td.
 * @param {{ lines: Array<[number, number, string]>, links?: string[], annots?: string[], form?: string, invisible?: string, unmapped?: string, trailer?: string }} spec
 */
function chromiumLikePdf({ lines, links = [], annots = [], form, invisible, unmapped = "", trailer = "" }) {
  const glyphs = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ text) =>
    `BT /F1 10 Tf 1 0 0 1 ${x} ${y} Tm ${[...text].map((char) => `<${hex(char)}> Tj 5 0 Td`).join(" ")} ET`;
  const content = [
    ...lines.map(([x, y, text]) => glyphs(x, y, text)),
    invisible ? `3 Tr ${glyphs(72, 300, invisible)} 0 Tr` : "",
    form ? "q /Fm1 Do Q" : "",
  ].join("\n");
  const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
${unmapped ? `${[...new Set(unmapped)].length} beginbfchar ${[...new Set(unmapped)].map((char) => `<${hex(char)}> <${hex(char)}>`).join(" ")} endbfchar` : "1 beginbfrange <0000> <00FF> <0000> endbfrange"}
endcmap CMapName currentdict /CMap defineresource pop end end`;
  /** @type {Array<string | {dict: string, data: Buffer}>} */
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Fm1 8 0 R >> >> /Annots [${[...links.map((_link, index) => `${9 + index} 0 R`), ...annots].join(" ")}] >>`,
    { dict: "/Filter /FlateDecode", data: deflateSync(Buffer.from(content, "latin1")) },
    "<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Sample /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Sample /CIDToGIDMap /Identity /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>",
    { dict: "/Filter /FlateDecode", data: deflateSync(Buffer.from(toUnicode, "latin1")) },
    { dict: "/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >>", data: Buffer.from(form ? glyphs(72, 200, form) : "", "latin1") },
    ...links.map((link) => `<< /Type /Annot /Subtype /Link /Rect [72 650 200 662] /A << /Type /Action /S /URI /URI (${link}) >> >>`),
  ];
  /** @type {Buffer[]} */
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  let length = parts[0].length;
  /** @type {number[]} */
  const offsets = [];
  const push = (/** @type {Buffer} */ chunk) => { parts.push(chunk); length += chunk.length; };
  objects.forEach((object, index) => {
    offsets.push(length);
    if (typeof object === "string") push(Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`, "latin1"));
    else {
      push(Buffer.from(`${index + 1} 0 obj\n<< ${object.dict} /Length ${object.data.length} >>\nstream\n`, "latin1"));
      push(object.data);
      push(Buffer.from("\nendstream\nendobj\n", "latin1"));
    }
  });
  const xref = length;
  push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

const CLAIMS = [
  { claimId: "c1", text: "Casey Morgan", kind: "fact", sourceRefs: ["r1"] },
  { claimId: "c2", text: "Built a weekly campaign attribution report.", kind: "fact", sourceRefs: ["r2"] },
];
const LINES = /** @type {Array<[number, number, string]>} */ ([[72, 700, "Casey Morgan"], [72, 680, "Built a weekly campaign"], [72, 666, "attribution report."]]);

/** @param {import("node:test").TestContext} t @param {Buffer} bytes @param {{ name?: string, format?: "pdf" | "docx", links?: string[], path?: string }} [options] */
async function audit(t, bytes, { name = "Resume.pdf", format = "pdf", links = [], path } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "jb-audit-reader-"));
  const savedPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, name), bytes);
  if (path !== undefined) process.env.PATH = path;
  const file = /** @type {const} */ ({ id: `resume-${format}`, name, format, kind: "resume", sha256: workflowSha256(bytes) });
  const result = await auditWorkflowFile(file, dir, CLAIMS, links, []);
  process.env.PATH = savedPath;
  return result;
}

test("with no Poppler anywhere on PATH, JobBored reads its own PDF and the fact check verifies it", async (t) => {
  const bytes = chromiumLikePdf({ lines: LINES, links: ["mailto:casey@example.invalid"] });
  const result = await audit(t, bytes, { links: ["mailto:casey@example.invalid"], path: join(tmpdir(), "jb-no-readers-here") });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.file.claims.map((claim) => [claim.id, claim.status]), [["c1", "verified"], ["c2", "verified"]]);
});

test("a PDF Chrome wrote reads as printed: every line in paint order and its link", () => {
  // tests/fixtures/workflow-pdf/cover-letter-chrome.pdf is RC-8's sample cover letter as headless Chrome 159
  // printed it. When this was written, pdftotext read the same 202 words from it, in a different order.
  const { lines, links, issues } = readPdf(readFileSync(new URL("./fixtures/workflow-pdf/cover-letter-chrome.pdf", import.meta.url)));
  assert.deepEqual(lines, [
    "Casey Morgan", "Growth Marketing Analyst", "Chicago, IL", "casey@example.invalid", "To Cedar Relay", "Re Revenue Operations Lead",
    "Hi Cedar Relay hiring team,",
    "One detail in the role brief stood out to me. “Strong spreadsheet",
    "skills, including automation of recurring reports.” The team",
    "often knows which manual step costs time once it can see a whole",
    "example together.",
    "At Sample Studio, I built a weekly campaign attribution report for a regional campaign team.",
    "At Lakeside Media Group, I analyzed channel mix across search, social and email for twelve client accounts. At",
    "Fieldnote Cooperative, I coordinated the monthly member newsletter and tracked open and click rates. I’d bring",
    "that practice here and walk the existing process with the people closest to it.",
    "In the role, I’d walk one real example through the existing process and identify the first decision worth",
    "simplifying. A useful first check would be whether the same request can be handled with fewer manual steps.",
    "Would you be open to talking through where you’d want that first pass to start?",
    "Thanks for your time,", "Casey Morgan", "casey@example.invalid", "Growth Marketing Analyst",
  ]);
  assert.deepEqual(links, ["mailto:casey@example.invalid"]);
  assert.deepEqual(issues, []);
});

test("text drawn where a reader might skip it is still read and must be approved", async (t) => {
  const inForm = await audit(t, chromiumLikePdf({ lines: LINES, form: "Led a team of 40" }));
  assert.deepEqual(inForm.issues.map((issue) => issue.code), ["unmapped_rendered_text"], "text inside a form object");
  const hidden = await audit(t, chromiumLikePdf({ lines: LINES, invisible: "Rockstar ninja" }));
  assert.deepEqual(hidden.issues.map((issue) => issue.code), ["unmapped_rendered_text"], "invisible text");
});

test("what the reader cannot read is never verified", async (t) => {
  // A glyph with no text mapping: "Z" is drawn but the font cannot say what it is.
  const unmapped = await audit(t, chromiumLikePdf({ lines: [...LINES, [72, 640, "Z"]], unmapped: "Casey MorganBuilt a weekly campaign attribution report." }));
  assert.deepEqual(unmapped.issues.map((issue) => issue.code), ["unreadable_export"]);
  assert.deepEqual(unmapped.file.claims, []);
  const encrypted = await audit(t, chromiumLikePdf({ lines: LINES, trailer: "/Encrypt << /Filter /Standard >> " }));
  assert.deepEqual(encrypted.issues.map((issue) => issue.code), ["unreadable_export"]);
  const notPdf = await audit(t, Buffer.from("not a pdf"));
  assert.deepEqual(notPdf.issues.map((issue) => issue.code), ["unreadable_export"]);
});

test("a link the owner did not approve, or an annotation that is not a link, is flagged", async (t) => {
  const link = await audit(t, chromiumLikePdf({ lines: LINES, links: ["https://example.invalid/elsewhere"] }));
  assert.deepEqual(link.issues.map((issue) => issue.code), ["unapproved_hyperlink"]);
  const note = await audit(t, chromiumLikePdf({ lines: LINES, annots: ["<< /Type /Annot /Subtype /FreeText /Rect [0 0 10 10] /Contents (hi) >>"] }));
  assert.deepEqual(note.issues.map((issue) => issue.code), ["unsafe_document_structure"]);
});

test("with no Python 3 on PATH a Word file is not verified, and the issue names the missing reader", async (t) => {
  const bytes = Buffer.from("PK\u0003\u0004 a reader would be needed to see any text here");
  const result = await audit(t, bytes, { name: "Resume.docx", format: "docx", path: join(tmpdir(), "jb-no-readers-here") });
  assert.deepEqual(result.issues.map((issue) => [issue.code, issue.status, issue.fileId]), [["reader_missing", "needs-evidence", "resume-docx"]]);
  assert.match(result.issues[0].message, /missing Python 3/);
  assert.deepEqual(result.file.claims, [], "nothing read, nothing claimed as verified");
});
