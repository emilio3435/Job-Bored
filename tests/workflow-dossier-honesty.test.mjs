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

const WIN = { JobBoredStages: stages };
function load() {
  const sandbox = { window: WIN };
  for (const file of ["jb-text.js", "dossier-field-provenance.js", "recruiter-strip.js", "materials-score.js", "role-applying.js", "role-case-model.js", "role-case.js"]) {
    vm.runInNewContext(readFileSync(join(repoRoot, file), "utf8"), sandbox, { filename: file });
  }
  assert.equal(typeof sandbox.window.JBRoleApplying.render, "function");
  return sandbox.window.JobBoredCase;
}
const Case = load();

function model(workflow, health = { state: "open", label: "Posting open", detail: "", checkedAt: "" }, job = {}) {
  const deps = {
    vm: { job: {
      jobKey: "job-1", role: "Growth Analyst", company: "Northwind", location: "Remote", employment: "", salary: "", source: "", stage: "researching",
      daysInStage: 1, appliedAt: "", fitScore: null, tags: [], links: [{ label: "Posting", href: "https://example.invalid/jobs/1" }], foundAt: "2026-12-01",
      talkingPoints: [], notes: { body: "", editedAt: "" }, priority: "", favorite: false, logoUrl: "", matchScore: null, requirements: [], skills: [], ...job,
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
    assert.match(html, /<strong>3 requirements share<\/strong> wording with your approved evidence; 2 aren’t listed\./);
    assert.doesNotMatch(html, /class="case__gaps"/, "no explicit gap means no gaps panel");
    assert.match(html, /class="case__unassessed"[\s\S]*?Requirement number 4[\s\S]*?Requirement number 5[\s\S]*?preferred/);
    assert.match(html, /aria-label="3 matched, 0 without a match, 2 not listed"/);
  });

  it("B1: explicit gaps stay in the gaps panel", () => {
    const dossier = ready({ gaps: [{ requirementId: "req-4", text: "Unconfirmed in approved evidence: Requirement number 4 for growth" }] });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.match(html, /class="case__gaps"[\s\S]*?Requirement number 4 for growth/);
    assert.match(html, /1 has no match; 1 isn’t listed/);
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
    assert.match(html, /standard wording, no voice guide/);
    assert.doesNotMatch(html, /Avoids phrases your voice rules out/, "no voice guide means no plain-language claim");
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

  it("B2: a same-day verification and failed check show their times", () => {
    const dossier = ready({ status: "blocked", reason: "Recheck failed.",
      source: { url: "https://example.invalid/jobs/1", kind: "employer", status: "unavailable", verifiedAt: "2026-12-10T08:00:00Z", checkedAt: "2026-12-10T10:30:00Z", text } });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }, { state: "unavailable", label: "", detail: "", checkedAt: "2026-12-10" }));
    assert.match(html, /10:30 AM UTC[\s\S]*?8:00 AM UTC/);
  });

  it("B3: alphabetic slugs never become labels", () => {
    const dossier = ready({ matches: [{ requirementId: "req-1", requirementText: "Requirement number 1", evidenceText: "Built growth reporting", sharedTerms: ["growth"], scope: "business-ledger", sourceRefs: ["juniper-labs#role"] }] });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.match(html, /<footer>From Approved evidence<\/footer>/);
    assert.doesNotMatch(html, /business-ledger|juniper-labs|Business ledger|Juniper labs/i);
  });

  it("B7: a stale transport flag doesn't claim a check is running once the jobs finished", () => {
    const applying = { status: "ready", handoff, approval: { version: "h-1", grants: ["profile"], approvedAt: "2026-12-10T11:00:00Z" } };
    const html = render(model({ role: { dossier: ready(), applying, jobs: { form: { status: "complete" }, audit: { status: "complete" } } }, transport: { preparing: true } }));
    assert.match(html, /Give permission for the required steps/);
    assert.doesNotMatch(html, /Checking the application form/);
  });

  it("B9: applied and closed roles point to notes, not to an unavailable posting", () => {
    for (const stage of ["applied", "passed"]) {
      const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }, { state: "unavailable", label: "", detail: "", checkedAt: "" }, { stage }));
      const next = html.match(/class="case__next"[\s\S]*?<\/header>/)[0];
      assert.match(next, stage === "applied" ? /data-case-notes data-case-note-field="followupAt">Set follow-up/ : /data-case-notes>Open notes/, stage);
      assert.doesNotMatch(next, /Open posting/, stage);
    }
  });

  it("document review shows the text, editors and one-action revisions", () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "Built <reports>.", sections: [{ label: "Experience", entries: [{ organization: "Sample Studio", title: "Analyst", dates: "2022–2025", lines: [{ text: "Ran weekly reporting." }] }] }] },
      letter: { salutation: "Hi team,", paragraphs: [{ text: "Opening.", owner: false }, { text: "My own words.", owner: true }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [{ organization: "Sample Studio", title: "Analyst", claims: [{ id: "c-1", text: "Ran weekly reporting.", included: true }, { id: "c-2", text: "Built a forecast.", included: false }] }],
    };
    const packet = { version: "packet-1", dossierVersion: "dossier-1", audience: "job", files, preview, edits: { resumeSelection: 0, letterParagraphs: 1 }, reviewContract: 2 };
    const html = render(model({ role: { dossier: ready(), packet, jobs: {} }, transport: {} }));
    assert.match(html, /data-doc-tab="resume" aria-pressed="true"/);
    assert.match(html, /class="case__paper-name">Casey Morgan/);
    assert.match(html, /Built &lt;reports&gt;\./, "document text is escaped");
    assert.match(html, /data-revise-claim data-saved="true" value="c-1" checked/);
    assert.match(html, /data-revise-claim data-saved="false" value="c-2">/);
    assert.match(html, /<textarea[^>]*data-revise-paragraph[^>]*>My own words\.<\/textarea>/);
    assert.match(html, /data-owner="true">My own words\./);
    assert.match(html, /Includes your wording/);
    assert.match(html, /data-action="workflow-revise"[^>]*data-doc="coverLetter"/);
    assert.match(html, /data-action="workflow-revise-reset"[^>]*data-doc="coverLetter"/);
    assert.doesNotMatch(html, /data-action="workflow-revise-reset"[^>]*data-doc="resume"/, "an unedited résumé has nothing to reset");
    assert.doesNotMatch(html, /data-workflow-input="audience"|data-workflow-input="style"/, "no audience or voice dropdowns");
    assert.doesNotMatch(html, /Regenerate documents/, "a current packet changes through the editors");
  });

  it("B1/B3 (r3): accessible names match the visible copy, and inherited keys never become labels", () => {
    const dossier = ready({ matches: [{ requirementId: "req-1", requirementText: "Requirement number 1", evidenceText: "Built growth reporting", sharedTerms: ["growth"], scope: "", sourceRefs: ["constructor#page", "toString"] }] });
    const html = render(model({ role: { dossier, jobs: {} }, transport: {} }));
    assert.match(html, /aria-label="Requirements not listed by the comparison"/);
    assert.doesNotMatch(html, /not compared/i);
    assert.match(html, /<footer>From Approved evidence<\/footer>/);
    assert.doesNotMatch(html, /native code|function Object/);
  });

  it("B14/B17 (r3): an older packet gets a way forward, revisions name their packet, and prep waits for a draft", () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const legacy = render(model({ role: { dossier: ready(), packet: { version: "packet-old", dossierVersion: "dossier-1", audience: "job", files }, jobs: {} }, transport: {} }));
    assert.match(legacy, /data-action="workflow-draft"[^>]*>Create updated documents/);
    assert.match(legacy, /made before the current review checks/);
    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "", sections: [] },
      letter: { salutation: "Hi,", paragraphs: [{ text: "Opening.", owner: false }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [],
    };
    const packet = { version: "packet-2", dossierVersion: "dossier-1", audience: "job", files, preview, edits: {}, reviewContract: 2 };
    const current = render(model({ role: { dossier: ready(), packet, jobs: {} }, transport: {} }));
    assert.match(current, /data-action="workflow-revise"[^>]*data-packet-version="packet-2"/);
    assert.match(current, /data-revise-paragraph data-saved="Opening\." maxlength="1500"/);
    assert.match(current, /data-action="workflow-move-applying"/);
    const drafting = render(model({ role: { dossier: ready(), packet, jobs: { draft: { status: "running" } } }, transport: {} }));
    assert.doesNotMatch(drafting, /data-action="workflow-move-applying"/, "no preparation while new documents are being made");
  });

  it("B22/B17 (r1): a failed revision keeps its inputs, and a reset is bound to its packet", async () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "", sections: [] },
      letter: { salutation: "Hi,", paragraphs: [{ text: "Saved opening.", owner: false }, { text: "Saved close?", owner: false }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [],
    };
    const packet = { version: "packet-7", dossierVersion: "dossier-1", audience: "job", files, preview, edits: {}, reviewContract: 2 };
    const sent = [];
    WIN.JobBoredApp = { core: { getJobByStableKey: () => ({ id: "job-1" }) } };
    WIN.JBRoleWorkflow = { getRole: () => ({ packet }), request: (job, type, input) => { sent.push({ type, input }); return Promise.resolve({ ok: true }); } };
    const areas = [{ value: "My attempted revision." }, { value: "Saved close?" }];
    const review = { querySelectorAll: (sel) => /paragraph/.test(sel) ? areas : [] };
    const attrs = { "data-doc": "coverLetter", "data-dossier-version": "dossier-1", "data-packet-version": "packet-7" };
    const button = { getAttribute: (name) => attrs[name] ?? null, closest: (sel) => /doc-review/.test(sel) ? review : null, disabled: false };
    const region = { querySelector: () => null };
    Case.handleWorkflowClick(region, button, "revise", "job-1");
    await Promise.resolve();
    assert.equal(sent[0].input.basePacketVersion, "packet-7");
    assert.equal(JSON.stringify(sent[0].input.revision.letter.paragraphs), JSON.stringify(["My attempted revision.", "Saved close?"]));
    const failed = render(model({ role: { dossier: ready(), packet, jobs: { draft: { status: "failed", error: "Refused." } } }, transport: {} }));
    assert.match(failed, /Your last change didn’t go through/);
    assert.match(failed, /data-doc-editor>/, "the editor stays open after a failure");
    assert.match(failed, /data-saved="Saved opening\." maxlength="1500"[^>]*>My attempted revision\.<\/textarea>/);
    Case.handleWorkflowClick(region, button, "revise-reset", "job-1");
    await Promise.resolve();
    assert.equal(sent[1].input.basePacketVersion, "packet-7", "a reset is bound to its packet too");
    assert.equal(sent[1].input.revision, undefined);
  });

  it("B25/B32 (r2): updating an older packet keeps saved edits and names it; cancelling one editor keeps the other's failed attempt", async () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const legacy = { version: "packet-old", dossierVersion: "dossier-1", audience: "job", files, revision: { resume: { claimIds: ["c-1"] }, letter: { paragraphs: ["My saved words."] } } };
    const html = render(model({ role: { dossier: ready(), packet: legacy, jobs: {} }, transport: {} }));
    assert.match(html, /data-action="workflow-draft"[^>]*data-packet-version="packet-old"[^>]*>Create updated documents/);
    assert.match(html, /Your saved edits are kept\./);
    const sent = [];
    WIN.JobBoredApp = { core: { getJobByStableKey: () => ({ id: "job-1" }) } };
    WIN.JBRoleWorkflow = { getRole: () => ({ packet: legacy }), request: (job, type, input) => { sent.push({ type, input }); return Promise.resolve({ ok: true }); } };
    const attrs = { "data-dossier-version": "dossier-1", "data-packet-version": "packet-old" };
    const region = { querySelector: () => null };
    assert.match(html, /data-packet-version="packet-old" data-carry-edits/);
    Case.handleWorkflowClick(region, { getAttribute: (name) => attrs[name] ?? null, hasAttribute: (name) => name === "data-carry-edits", closest: () => null, disabled: false }, "draft", "job-1");
    await Promise.resolve();
    assert.equal(sent[0].input.basePacketVersion, "packet-old");
    assert.equal(JSON.stringify(sent[0].input.revision), JSON.stringify(legacy.revision));

    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "", sections: [] },
      letter: { salutation: "Hi,", paragraphs: [{ text: "Saved opening.", owner: false }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [{ organization: "Sample Studio", title: "Analyst", claims: [{ id: "c-1", text: "Ran weekly reporting.", included: true }] }],
    };
    const packet = { version: "packet-9", dossierVersion: "dossier-1", audience: "job", files, preview, edits: {}, reviewContract: 2 };
    WIN.JBRoleWorkflow = { getRole: () => ({ packet }), request: (job, type, input) => { sent.push({ type, input }); return Promise.resolve({ ok: true }); } };
    const areas = [{ value: "Failed letter attempt." }];
    const review = { querySelectorAll: (sel) => /paragraph/.test(sel) ? areas : [] };
    const letterAttrs = { "data-doc": "coverLetter", "data-dossier-version": "dossier-1", "data-packet-version": "packet-9" };
    Case.handleWorkflowClick(region, { getAttribute: (name) => letterAttrs[name] ?? null, closest: (sel) => /doc-review/.test(sel) ? review : null, disabled: false }, "revise", "job-1");
    await Promise.resolve();
    let click = null;
    const page = { dataset: { casePhase: "posting" }, querySelectorAll: () => [], addEventListener(type, fn) { if (type === "click") click = fn; } };
    const mount = { innerHTML: "", closest: () => null, matches: () => false, querySelector: (sel) => /applying/.test(sel) ? null : page };
    const failed = model({ role: { dossier: ready(), packet, jobs: { draft: { status: "failed", error: "Refused." } } }, transport: {} });
    Case.render(mount, failed);
    assert.match(mount.innerHTML, />Failed letter attempt\.<\/textarea>/);
    const cancelIn = (doc) => {
      const panel = { getAttribute: (name) => ({ "data-packet-version": "packet-9", "data-doc-review": doc })[name] ?? null };
      const toggle = { hidden: true, setAttribute() {}, focus() {} };
      const editor = { hidden: false, querySelectorAll: () => [], querySelector: (sel) => /notice/.test(sel) ? null : null };
      const box = { querySelector: (sel) => /editor/.test(sel) ? editor : /doc-edit/.test(sel) ? toggle : null };
      const cancel = { hasAttribute: () => false, closest: (sel) => /review-edit/.test(sel) ? box : /doc-review/.test(sel) ? panel : null };
      click({ target: { closest: (sel) => /doc-tab/.test(sel) ? null : /doc-edit|doc-cancel/.test(sel) ? cancel : null } });
    };
    cancelIn("resume");
    Case.render(mount, failed);
    assert.match(mount.innerHTML, />Failed letter attempt\.<\/textarea>/, "cancelling the résumé editor keeps the letter's failed attempt");
    cancelIn("coverLetter");
    Case.render(mount, failed);
    assert.doesNotMatch(mount.innerHTML, /Failed letter attempt/, "cancelling the letter editor discards it");
  });

  it("B11 (r3): a stale handoff offers no approval, prompt copy or files", () => {
    const stale = { status: "stale-audit", version: "h-1", prompt: "Fill the form.", detail: "Recheck the current packet.", allowedGrants: ["profile"], requiredGrants: ["profile"], files: [{ fieldId: "resume", id: "resume-pdf", sha256: "a".repeat(64), filename: "Resume.pdf", url: "/f/Resume.pdf", required: true }], ownerDecisions: [] };
    const html = render(model({ role: { dossier: ready(), applying: { status: "stale-audit", handoff: stale, approval: null, audit: { status: "needs-evidence", files: [{ id: "resume-pdf" }] } }, jobs: {} }, transport: {} }));
    assert.doesNotMatch(html, /Approve preparation|data-applying-action="approve"/);
    assert.doesNotMatch(html, /data-applying-prompt|Copy handoff/);
    assert.doesNotMatch(html, /Resume\.pdf/);
    assert.doesNotMatch(html, /exact export checked/);
  });

  it("B38 (r4): a résumé edit that lands keeps the letter's failed attempt on screen until it lands or is cancelled", async () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "", sections: [] },
      letter: { salutation: "Hi,", paragraphs: [{ text: "Saved opening.", owner: false }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [{ organization: "Sample Studio", title: "Analyst", claims: [{ id: "c-1", text: "Ran weekly reporting.", included: true }] }],
    };
    const first = { version: "packet-21", dossierVersion: "dossier-1", audience: "job", files, preview, edits: {}, reviewContract: 2 };
    WIN.JobBoredApp = { core: { getJobByStableKey: () => ({ id: "job-1" }) } };
    WIN.JBRoleWorkflow = { getRole: () => ({ packet: first }), request: () => Promise.resolve({ ok: true }) };
    const areas = [{ value: "Letter attempt that failed." }];
    const review = { querySelectorAll: (sel) => /paragraph/.test(sel) ? areas : [] };
    const attrs = { "data-doc": "coverLetter", "data-dossier-version": "dossier-1", "data-packet-version": "packet-21" };
    Case.handleWorkflowClick({ querySelector: () => null }, { getAttribute: (name) => attrs[name] ?? null, closest: (sel) => /doc-review/.test(sel) ? review : null, disabled: false }, "revise", "job-1");
    await Promise.resolve();
    const second = { ...first, version: "packet-22", revision: { resume: { claimIds: ["c-1"] } }, edits: { resumeSelection: 1 } };
    const after = render(model({ role: { dossier: ready(), packet: second, jobs: { draft: { status: "complete" } } }, transport: {} }));
    assert.match(after, />Letter attempt that failed\.<\/textarea>/, "the failed letter attempt survives the résumé's new packet");
    const landed = { ...second, version: "packet-23", revision: { resume: { claimIds: ["c-1"] }, letter: { paragraphs: ["Letter attempt that failed."] } } };
    render(model({ role: { dossier: ready(), packet: landed, jobs: { draft: { status: "complete" } } }, transport: {} }));
    const later = render(model({ role: { dossier: ready(), packet: { ...landed, version: "packet-24" }, jobs: {} }, transport: {} }));
    assert.doesNotMatch(later, /Your last change didn’t go through/, "once the letter edit lands its attempt is dropped");
  });

  it("B40 (r5): choosing the suggested letter discards a failed letter attempt", async () => {
    const files = ["html", "pdf", "docx"].flatMap((format) => ["resume", "coverLetter"].map((kind) => ({ kind, format, url: "/api/f/" + kind + "." + format, name: kind + "." + format })));
    const preview = {
      resume: { name: "Casey Morgan", headline: "Analyst", summary: "", sections: [] },
      letter: { salutation: "Hi,", paragraphs: [{ text: "Saved opening.", owner: true }], signoff: "Thanks,", signature: "Casey Morgan" },
      evidence: [],
    };
    const packet = { version: "packet-31", dossierVersion: "dossier-1", audience: "job", files, preview, edits: { letterParagraphs: 1 }, reviewContract: 2, revision: { letter: { paragraphs: ["Saved opening."] } } };
    WIN.JobBoredApp = { core: { getJobByStableKey: () => ({ id: "job-1" }) } };
    WIN.JBRoleWorkflow = { getRole: () => ({ packet }), request: () => Promise.resolve({ ok: true }) };
    const areas = [{ value: "Discarded attempt." }];
    const review = { querySelectorAll: (sel) => /paragraph/.test(sel) ? areas : [] };
    const attrs = { "data-doc": "coverLetter", "data-dossier-version": "dossier-1", "data-packet-version": "packet-31" };
    const button = { getAttribute: (name) => attrs[name] ?? null, closest: (sel) => /doc-review/.test(sel) ? review : null, disabled: false };
    Case.handleWorkflowClick({ querySelector: () => null }, button, "revise", "job-1");
    await Promise.resolve();
    Case.handleWorkflowClick({ querySelector: () => null }, button, "revise-reset", "job-1");
    await Promise.resolve();
    // B42 (s3): the server refused the reset, so packet-31 stays and so does the attempt.
    const refused = render(model({ role: { dossier: ready(), packet, jobs: { draft: { status: "complete" } } }, transport: {} }));
    assert.match(refused, />Discarded attempt\.<\/textarea>/, "a refused reset keeps the attempt in the editor");
    const reset = { ...packet, version: "packet-32", revision: undefined, edits: {} };
    const html = render(model({ role: { dossier: ready(), packet: reset, jobs: { draft: { status: "complete" } } }, transport: {} }));
    assert.doesNotMatch(html, /Discarded attempt|Your last change didn’t go through/);
  });

  it("B37 (s3 r2): an outbox error offers Dismiss, which clears only that failure", () => {
    const html = render(model({ role: { dossier: ready(), packet: {}, jobs: {} }, transport: { error: "Old edit refused.", errorId: "a-1" } }));
    assert.match(html, /Old edit refused\. <button[^>]*data-action="workflow-clear-failed"[^>]*data-action-id="a-1"[^>]*>Dismiss<\/button>/);
    const edit = render(model({ role: { dossier: ready(), packet: {}, jobs: {} }, transport: { error: "Letter edit refused.", errorId: "a-2", errorHasEdit: true } }));
    assert.match(edit, />Discard this edit<\/button>/, "B45: a failure holding an edit says dismissing discards it");
    let cleared = null;
    WIN.JBRoleWorkflow = { clearFailures: (key, id) => { cleared = [key, id]; return { ok: true, cleared: 1 }; } };
    Case.handleWorkflowClick({ querySelector: () => null }, { getAttribute: (name) => name === "data-action-id" ? "a-1" : null, closest: () => null, disabled: false }, "clear-failed", "job-1");
    assert.deepEqual(cleared, ["job-1", "a-1"], "B45: only the shown failure is dismissed");
  });
});

describe("dossier work area", () => {
  it("keeps notes and history available only in their own tab", () => {
    const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }, undefined, {
      stage: "applied", appliedAt: "2026-12-08", notes: { body: "Ask about the analytics team.", editedAt: "" },
    }));
    assert.match(html, /data-stage="applied">Applied<\/span>/);
    assert.match(html, /Watch for a reply\. Set a follow-up date/);
    assert.match(html, /data-case-notes data-case-note-field="followupAt">Set follow-up/);
    assert.doesNotMatch(html, /case__dossier-rail|data-case-page="application"/);
    assert.match(html, /data-case-tab="notes"[^>]*><span class="case__tab-label">Notes &amp; history/);
    assert.match(html, /data-case-page="notes" hidden>[\s\S]*?Ask about the analytics team\./);
    assert.equal((html.match(/data-action="notes"/g) || []).length, 1);
  });

  it("keeps application prep for a role in progress and keeps receipt details after submission", () => {
    const active = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }));
    assert.match(active, /data-case-tab="application"[^>]*><span class="case__tab-label">Application prep</);
    const applied = render(model({ role: { dossier: ready(), receipt: { id: "saved", confirmedAt: "2026-12-08", status: "recorded", files: [] }, jobs: {} }, transport: {} }, undefined, { stage: "applied" }));
    assert.match(applied, /data-case-tab="application"[^>]*><span class="case__tab-label">Submission details</);
    assert.doesNotMatch(applied, /class="case__tab-label">Application prep/);
  });
});

describe("follow-up date stays safe (PR172-B1)", () => {
  it("should send Open notes to the notes field, not the date, when a follow-up exists", () => {
    const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }, undefined, {
      stage: "applied", appliedAt: "2026-12-08", followUpDate: "2026-12-18",
    }));
    const next = html.match(/class="case__next"[\s\S]*?<\/header>/)[0];
    assert.match(next, /data-case-notes>Open notes/);
    assert.doesNotMatch(next, /data-case-note-field/);
  });

  it("should show a Sheet date like 12/18/2026 in the date input as 2026-12-18", () => {
    const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }, undefined, {
      stage: "applied", followUpDate: "12/18/2026",
    }));
    assert.match(html, /data-field="followupAt" type="date" data-original="2026-12-18" value="2026-12-18"/);
  });

  it("should keep a date the input can't show out of the input and mark it unparsed", () => {
    const html = render(model({ role: { dossier: ready(), jobs: {} }, transport: {} }, undefined, {
      stage: "applied", followUpDate: "next Tuesday-ish",
    }));
    assert.match(html, /data-field="followupAt" type="date" data-original="" value="" data-unparsed="next Tuesday-ish"/);
  });
});
