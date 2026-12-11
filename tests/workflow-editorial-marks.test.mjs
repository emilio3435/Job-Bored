import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyWorkflowEditorialMarks } from "../server/workflow-editorial-marks.mjs";
import { monogramLogo } from "../server/materials-monogram.mjs";

test("Editorial uses the matching uploaded mark and preserves packet-specific artwork", async (t) => {
  const templateRoot = await mkdtemp(join(tmpdir(), "jobbored-editorial-marks-"));
  t.after(() => rm(templateRoot, { recursive: true, force: true }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="4"/></svg>';
  const logos = [
    { slug: "northwind", label: "Northwind Studio", shape: "mark" },
    { slug: "cedar", label: "Cedar Relay", shape: "wordmark" },
  ];
  await mkdir(join(templateRoot, "assets"));
  await mkdir(join(templateRoot, "uploads"));
  await writeFile(join(templateRoot, "logos.json"), JSON.stringify({ logos }));
  for (const { slug } of logos) await writeFile(join(templateRoot, "assets", `logo-${slug}.png`), svg);
  await writeFile(join(templateRoot, "uploads", "logo-northwind.png"), svg);
  const custom = { ...monogramLogo("Custom"), source: "upload" };
  const entries = [
    { org: "Northwind Studio", logo: monogramLogo("Northwind Studio") },
    { org: "Cedar Relay", logo: monogramLogo("Cedar Relay") },
    { org: "Northwind Studio", logo: custom },
  ];
  const model = { documents: { resume: { sections: [{ kind: "projects", entries }] } } };
  await applyWorkflowEditorialMarks(model, { templateRoot });
  assert.equal(entries[0].logo.source, "upload");
  assert.equal(entries[0].logo.alt, "Northwind Studio logo");
  assert.equal(entries[1].logo.source, "monogram");
  assert.equal(entries[2].logo, custom);
});

test("B29 (r3): same-name employers get no upload, and a name with a website uses only an upload saved for it", async (t) => {
  const templateRoot = await mkdtemp(join(tmpdir(), "jobbored-editorial-marks-"));
  t.after(() => rm(templateRoot, { recursive: true, force: true }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="4"/></svg>';
  await mkdir(join(templateRoot, "assets"));
  await mkdir(join(templateRoot, "uploads"));
  await writeFile(join(templateRoot, "logos.json"), JSON.stringify({ logos: [{ slug: "acme", label: "Acme", domain: "acme.example.org" }] }));
  await writeFile(join(templateRoot, "assets", "logo-acme.png"), svg);
  await writeFile(join(templateRoot, "uploads", "logo-acme.png"), svg);
  const run = async (orgs) => {
    const entries = orgs.map((org) => ({ org }));
    await applyWorkflowEditorialMarks({ documents: { resume: { sections: [{ kind: "experience", entries }] } } }, { templateRoot });
    return entries.map((entry) => entry.logo?.source || "");
  };
  assert.deepEqual(await run(["Acme (acme.example.org)", "Acme (other-acme.example.org)"]), ["", ""]);
  assert.deepEqual(await run(["Acme (other-acme.example.org)"]), [""]);
  assert.deepEqual(await run(["Acme (acme.example.org)"]), ["upload"]);
});
