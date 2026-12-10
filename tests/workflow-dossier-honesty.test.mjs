/* ============================================================
   workflow-dossier-honesty.test.mjs
   ------------------------------------------------------------
   The workflow dossier says only what its data establishes:
   unassessed requirements are not gaps, a failed recheck shows
   its own date, internal ids never become labels, document cards
   read their target from the packet's dossier, a restarted
   preparation hides the cancelled attempt, and a partial
   permission keeps the user on the decision.
   ============================================================ */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const STAGES = ["new", "researching", "applied", "rejected", "passed", "expired"];
const stages = {
  pairs: () => STAGES.map((k) => ({ key: k, label: k })),
  toKey: (v) => STAGES.includes(v) ? v : "",
  toLabel: (v) => String(v),
  isClosed: (v) => ["rejected", "passed", "expired"].includes(v),
};
const NOW = Date.parse("2026-12-10T12:00:00Z");

function load() {
  const sandbox = { window: { JobBoredStages: stages } };
  for (const file of ["jb-text.js", "dossier-field-provenance.js", "recruiter-strip.js", "materials-score.js", "role-applying.js", "role-case-model.js", "role-case.js"]) {
    vm.runInNewContext(readFileSync(join(repoRoot, file), "utf8"), sandbox, { filename: file });
  }
  assert.equal(typeof sandbox.window.JBRoleApplying.render, "function");
  return sandbox.window.JobBoredCase;
}
const Case = load();

function model(workflow, health = { state: "open", label: "Posting open", detail: "", checkedAt: "" }) {
  const deps = {
    vm: { job: {
      jobKey: "job-1", role: "Growth Analyst", company: "Northwind", location: "Remote", employment: "", salary: "", source: "", stage: "researching",
      daysInStage: 1, appliedAt: "", fitScore: null, tags: [], links: [{ label: "Posting", href: "https://example.invalid/jobs/1" }], foundAt: "2026-12-01",
      talkingPoints: [], notes: { body: "", editedAt: "" }, priority: "", favorite: false, logoUrl: "", matchScore: null, requirements: [], skills: [],
    } },
    keywords: null, scorecard: null, manifest: { documents: [] }, materialsError: "", health,
    workflow, stages, providerLabel: "", nowMs: NOW, parseDate: (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : null; },
  };
  return Case.model.buildCaseModel("job-1", deps);
}
function render(m) {
  const page = { dataset: { casePhase: "posting" }, querySelectorAll: () => [], addEventListener() {} };
  const mount = { innerHTML: "", closest: () => null, matches: () => false, querySelector: (sel) => /applying/.test(sel) ? null : page };
  Case.render(mount, m);
  return mount.innerHTML;
}
const text = "About the role\n\nYou will analyse growth funnels for the product team.\n\n- SQL reporting for growth funnels";
const req = (n, kind = "must-have") => ({ id: "req-" + n, text: "Requirement number " + n + " for growth", kind });
function ready(extra = {}) {
  return {
    version: "dossier-1", status: "ready", role: { title: "Growth Analyst", company: "Northwind" },
    source: { url: "https://example.invalid/jobs/1", kind: "employer", status: "verified", checkedAt: "2026-12-10T10:00:00Z", verifiedAt: "2026-12-10T10:00:00Z", text },
    facts: { remote: "Remote in the US" }, evidence: { revision: "rev-abcdef1234567" },
    requirements: [req(1), req(2), req(3), req(4), req(5, "preferred")],
    matches: [1, 2, 3].map((n) => ({ requirementId: "req-" + n, requirementText: "Requirement number " + n, evidenceText: "Built growth reporting " + n, sharedTerms: ["growth"], scope: "", sourceRefs: ["master-resume"] })),
    gaps: [], ...extra,
  };
}

describe("workflow dossier says only what its data establishes", () => {
  it("B1: requirements the comparison skipped are 'not compared', not gaps", () => {
    const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }));
    assert.match(html, /<strong>3 of 5<\/strong> requirements share wording/);
    assert.match(html, /2 weren’t compared/);
    assert.doesNotMatch(html, /class="case__gaps"/, "no explicit gap means no gaps panel");
    assert.match(html, /class="case__unassessed"[\s\S]*?Requirement number 4[\s\S]*?Requirement number 5[\s\S]*?preferred/);
    assert.match(html, /aria-label="3 matched, 0 without a match, 2 not compared"/);
  });

  it("B1: explicit gaps stay in the gaps panel", () => {
    const dossier = ready({ gaps: [{ requirementId: "req-4", text: "Unconfirmed in approved evidence: Requirement number 4 for growth" }] });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.match(html, /class="case__gaps"[\s\S]*?Requirement number 4 for growth/);
    assert.match(html, /1 has no match; 1 wasn’t compared/);
  });

  it("B2: a failed recheck shows its own date and the last successful verification apart", () => {
    const dossier = ready({ status: "blocked", reason: "The source describes a different role.",
      source: { url: "https://example.invalid/jobs/1", kind: "employer", status: "unavailable", verifiedAt: "2026-12-09T10:00:00Z", checkedAt: "2026-12-10T10:00:00Z", text } });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }, { state: "unavailable", label: "", detail: "", checkedAt: "2026-12-10" }));
    assert.match(html, /The last check \(Dec 10[^)]*\) couldn’t confirm this posting\. Last verified Dec 9/);
  });

  it("B2: no posting text means no claim about what the posting omits", () => {
    const dossier = ready({ status: "blocked", reason: "Paste the description.", facts: {}, source: { url: "https://example.invalid/jobs/1", kind: "none", status: "unavailable", checkedAt: "2026-12-10T10:00:00Z", text: "" } });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.doesNotMatch(html, /doesn’t state/);
  });

  it("B3: id-like evidence refs and scopes never print", () => {
    const dossier = ready({ matches: [{ requirementId: "req-1", requirementText: "Requirement number 1", evidenceText: "Built growth reporting", sharedTerms: ["growth"], scope: "emp-4f2a91", sourceRefs: ["source-8237cf#project"] }] });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.match(html, /<footer>From Approved evidence<\/footer>/);
    assert.doesNotMatch(html, /8237cf|4f2a91/i);
  });

  it("B4: a blocked recheck keeps the decision controls, and Hold outranks a ready packet", () => {
    const blocked = render(model({ role: { dossier: ready({ status: "blocked", reason: "Recheck failed." }), jobs: {} }, transport: {} }));
    assert.match(blocked, /data-action="workflow-decision" data-value="apply"/);
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const held = render(model({ role: { dossier: ready(), decision: "hold", packet: { version: "packet-1", dossierVersion: "dossier-1", audience: "job", files }, jobs: {} }, transport: {} }));
    assert.match(held, /class="case__next-copy">On hold\. Your documents are saved/);
  });

  it("B5: document cards read their target from the packet's dossier and label checks honestly", () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const packet = { version: "packet-1", dossierVersion: "dossier-1", audience: "job", files, style: { id: "legacy", revision: "local-composition-v1" },
      review: { checks: { nameSwap: true, plainLanguage: true, oneAsk: true, ownership: true } } };
    const m = model({ role: { dossier: ready(), packet, jobs: {} }, transport: {} });
    m.identity.title = "Renamed In Tracker";
    const html = render(m);
    assert.match(html, /For Growth Analyst at Northwind/);
    assert.doesNotMatch(html, /For Renamed In Tracker/);
    assert.doesNotMatch(html, /Office V3 local-composition|Claims you own|Right company and role/);
    assert.match(html, /legacy voice/);
    assert.match(html, /Uses a detail from this posting/);
    const stale = render(model({ role: { dossier: ready(), packet: { ...packet, dossierVersion: "dossier-0" }, jobs: {} }, transport: {} }));
    assert.doesNotMatch(stale, /class="case__doc-for"/, "an export from an earlier dossier claims no target");
  });

  const handoff = { version: "h-1", status: "ready-for-review", prompt: "Prior attempt prompt", destination: "https://example.invalid/apply",
    allowedGrants: ["profile", "answers", "attachments"], requiredGrants: ["profile", "attachments"], files: [] };

  it("B6: a restarted preparation hides the cancelled attempt's handoff and approval", () => {
    const applying = { status: "superseded", active: false, handoff, approval: null, form: { checkedAt: "2026-12-10T09:00:00Z", status: "verified" } };
    const html = render(model({ role: { dossier: ready(), applying, jobs: { form: { status: "succeeded" } } }, transport: { preparing: true } }));
    assert.doesNotMatch(html, /Prior attempt prompt|data-applying-grant|data-applying-action="approve"/);
    assert.match(html, /Checking the application form and documents/);
  });

  it("B7: a partial permission keeps the user on Needs your decision", () => {
    const applying = { status: "ready", handoff, approval: { version: "h-1", grants: ["profile"], approvedAt: "2026-12-10T11:00:00Z" } };
    const html = render(model({ role: { dossier: ready(), applying, jobs: {} }, transport: {} }));
    assert.match(html, /Give permission for the required steps/);
    assert.doesNotMatch(html, /class="case__next"[\s\S]*?data-open-handoff[\s\S]*?<\/header>/, "the header does not jump past the permission to the handoff");
    assert.match(html, /data-group="decide"[^>]*>[\s\S]*?data-complete="false"[\s\S]*?data-group="checked"/);
    assert.doesNotMatch(html, /Nothing is waiting on you/);
    assert.doesNotMatch(html, /data-applying-confirmed/, "the receipt form stays hidden");
    const full = render(model({ role: { dossier: ready(), applying: { ...applying, approval: { ...applying.approval, grants: ["profile", "attachments"] } }, jobs: {} }, transport: {} }));
    assert.match(full, /Permission recorded\. Review the handoff/);
    assert.match(full, /data-group="ready"[\s\S]*?data-complete="true"/);
  });
});
