/**
 * Wave 9 C2: CI's release check left the sample role "needs you" because its
 * runners have no Poppler, so the fact check read nothing and said it "found
 * wording it could not back up". A missing reader is named as one, and the
 * file is still never verified. This file changes PATH, so it runs alone in
 * its own process (node --test runs each file separately).
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditWorkflowFile } from "../server/workflow-office-audit.mjs";
import { workflowSha256 } from "../server/workflow-office-style.mjs";

test("with no pdftotext on PATH the PDF is not verified, and the issue says which reader is missing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jb-audit-reader-"));
  const emptyBin = join(dir, "bin");
  const savedPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = savedPath;
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = Buffer.from("%PDF-1.4\n% a reader would be needed to see any text here\n%%EOF\n");
  await writeFile(join(dir, "Resume.pdf"), bytes);
  process.env.PATH = emptyBin;
  const file = /** @type {const} */ ({ id: "resume-pdf", name: "Resume.pdf", format: "pdf", kind: "resume", sha256: workflowSha256(bytes) });
  const result = await auditWorkflowFile(file, dir, [{ claimId: "c1", text: "Casey Morgan", kind: "fact", sourceRefs: ["r1"] }], [], []);
  assert.deepEqual(result.issues.map((issue) => [issue.code, issue.status, issue.fileId]), [["reader_missing", "needs-evidence", "resume-pdf"]]);
  assert.match(result.issues[0].message, /pdftotext, from Poppler/);
  assert.match(result.issues[0].message, /were not checked/);
  assert.deepEqual(result.file.claims, [], "nothing read, nothing claimed as verified");
});

test("a reader that runs but cannot read the file is still reported as an unreadable export", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jb-audit-reader-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("not a pdf");
  await writeFile(join(dir, "Resume.pdf"), bytes);
  const file = /** @type {const} */ ({ id: "resume-pdf", name: "Resume.pdf", format: "pdf", kind: "resume", sha256: workflowSha256(bytes) });
  const result = await auditWorkflowFile(file, dir, [], [], []);
  assert.deepEqual(result.issues.map((issue) => issue.code), ["unreadable_export"]);
});
