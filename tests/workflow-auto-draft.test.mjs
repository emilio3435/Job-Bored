/* A move to Researching or Applying asks for the role's documents: they start once the posting is read, in the
   owner's saved template, and stop being wanted when the role moves on. */
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { workflowError } from "../server/workflow-store.mjs";
import { nextStep } from "../server/autopilot-plan.mjs";
import { GROWTH, SHEET, fakeOperations, never, setupRun, waitFor } from "./autopilot-fixtures.mjs";

const snapshot = { title: "Growth Analyst", company: "Northwind Studio", url: GROWTH.slice(8), stage: "New" };
/** @param {string} actionId @param {string} type @param {Record<string, unknown>} [extra] */
const act = (actionId, type, extra = {}) => ({ sheetId: SHEET, roleId: GROWTH, actionId, type, role: snapshot, ...extra });
const toResearching = (id = "owner-move-in") => act(id, "transition", { from: "New", to: "Researching" });
const away = (id, to) => act(id, "transition", { from: "Researching", to });

/** Operations that also record each draft's input. */
function recording() {
  const operations = fakeOperations();
  const draft = operations.draft;
  const inputs = [];
  operations.draft = async (args) => { inputs.push(args.input); return draft(args); };
  return Object.assign(operations, { inputs });
}
const read = (fixture) => fixture.service.get(SHEET, GROWTH);
const packetOf = (fixture) => waitFor(() => read(fixture)?.packet && read(fixture));

test("moving a Discovered role to Researching reads the posting, then drafts in the saved template", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  assert.deepEqual(fixture.service.setTemplate("folio"), { template: "folio" });
  const { role } = await fixture.service.act(toResearching());
  assert.equal(role.jobs.draft, null, "nothing is drafted before the posting is read");
  assert.equal(role.autoDraft.actionId, "owner-move-in");
  const drafted = await packetOf(fixture);
  assert.equal(drafted.stage, "Researching");
  assert.equal(drafted.packet.dossierVersion, drafted.dossier.version);
  assert.equal(drafted.autoDraft, null);
  assert.equal(drafted.applying, null, "no application is prepared");
  assert.equal(operations.inputs[0].template, "folio");
  await sleep(60);
  assert.equal(operations.draftCount(GROWTH), 1);
  assert.equal((await fixture.service.act(toResearching())).duplicate, true);
  assert.equal(operations.draftCount(GROWTH), 1, "a replayed move drafts nothing more");
});

test("the saved template survives a restart, a named template wins, and a bad one is refused", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  fixture.service.setTemplate("folio");
  assert.throws(() => fixture.service.setTemplate("../folio"), { code: "workflow_bad_template" });
  assert.throws(() => fixture.service.setTemplate(undefined), { code: "workflow_bad_template" });
  fixture.reopen();
  await fixture.service.act(toResearching());
  const role = await packetOf(fixture);
  await fixture.service.act(act("owner-redraft", "draft", { input: { audience: "job", template: "editorial", dossierVersion: role.dossier.version } }));
  await waitFor(() => operations.inputs.length === 2);
  assert.deepEqual(operations.inputs.map((input) => input.template), ["folio", "editorial"]);
});

test("a replayed draft is the same action after the template changes", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const role = await packetOf(fixture);
  const draft = act("board-card-draft", "draft", { input: { audience: "job", dossierVersion: role.dossier.version } });
  await fixture.service.act(draft);
  fixture.service.setTemplate("folio");
  assert.equal((await fixture.service.act(draft)).duplicate, true);
});

test("leaving Researching while the posting is read cancels the documents", async (t) => {
  for (const to of ["New", "Passed"]) {
    const operations = recording();
    let release = () => {};
    const gate = new Promise((resolve) => { release = () => resolve(undefined); });
    const research = operations.research;
    operations.research = async (args) => { await gate; return research({ ...args, signal: undefined }); };
    const fixture = await setupRun(t, { operations });
    await fixture.service.act(toResearching());
    await waitFor(() => read(fixture).jobs.research.status === "running");
    const { role } = await fixture.service.act(away("owner-move-out", to));
    assert.equal(role.autoDraft, null);
    release();
    await sleep(60);
    assert.equal(operations.draftCount(GROWTH), 0);
    assert.equal(read(fixture).packet, null);
  }
});

test("leaving Researching, dismissing or passing stops a draft in progress", async (t) => {
  const exits = [away("owner-move-out", "New"), act("owner-dismiss", "dismiss"), act("owner-pass", "decision", { input: { decision: "pass" } })];
  for (const exit of exits) {
    const operations = recording();
    operations.draft = () => never();
    const fixture = await setupRun(t, { operations });
    await fixture.service.act(toResearching());
    await waitFor(() => read(fixture)?.jobs.draft?.status === "running");
    const { role } = await fixture.service.act(exit);
    assert.equal(role.jobs.draft.status, "superseded", exit.actionId);
    assert.equal(role.autoDraft, null);
  }
});

test("undoing a move back into Researching asks for nothing", async (t) => {
  const fixture = await setupRun(t);
  const { role } = await fixture.service.act({ ...toResearching(), input: { undo: true } });
  assert.equal(role.autoDraft, null);
  assert.equal(role.jobs.research, null);
});

test("Applying without documents reads the posting, drafts, and then finishes both checks", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const { role } = await fixture.service.act(act("owner-applying", "applying"));
  assert.equal(role.jobs.audit.error, "Waiting for draft");
  const ready = await waitFor(() => read(fixture)?.applying?.status === "ready-for-review" && read(fixture));
  assert.equal(ready.packet.files.length, 6);
  assert.equal(ready.applying.approval, null, "the owner still approves");
  assert.equal(operations.draftCount(GROWTH), 1, "the two moves ask for one set of documents");
});

test("Applying on a Researching row nothing has read yet starts with its posting", async (t) => {
  const fixture = await setupRun(t);
  const { role } = await fixture.service.act({ ...act("owner-applying", "applying"), role: { ...snapshot, stage: "Researching" } });
  assert.equal(role.jobs.research.status, "queued");
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
});

test("Applying while the first draft is being written waits for it", async (t) => {
  const operations = recording();
  const draft = operations.draft;
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  operations.draft = async (args) => { await gate; return draft(args); };
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.draft?.status === "running");
  await fixture.service.act(act("owner-applying", "applying"));
  release();
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  assert.equal(operations.draftCount(GROWTH), 1);
});

test("a posting that could not be read keeps the request until it is", async (t) => {
  const operations = recording();
  operations.researchFor.set(GROWTH, async () => { throw new Error("socket hang up"); });
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.research?.status === "failed");
  assert.ok(read(fixture).autoDraft);
  operations.researchFor.delete(GROWTH);
  fixture.reopen();
  await fixture.service.act({ ...act("owner-retry", "retry", { input: { job: "research" } }) });
  await packetOf(fixture);
  assert.equal(operations.draftCount(GROWTH), 1);
});

test("missing résumé evidence fails the draft once, with the reason, and can be retried", async (t) => {
  const operations = recording();
  let pins = 0;
  operations.pinDraft = async () => {
    pins += 1;
    if (pins === 1) throw workflowError("approved_evidence_missing", "Check the approved résumé.", 422);
    return null;
  };
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const failed = await waitFor(() => read(fixture)?.jobs.draft?.status === "failed" && read(fixture));
  assert.equal(failed.jobs.draft.error, "Check the approved résumé.");
  assert.equal(failed.autoDraft, null);
  await sleep(60);
  assert.equal(pins, 1, "a refused start is not repeated");
  await fixture.service.act(act("owner-retry", "retry", { input: { job: "draft" } }));
  await packetOf(fixture);
});

test("documents already current, or edited by the owner, are left alone", async (t) => {
  const operations = recording();
  const draft = operations.draft;
  operations.draft = async (args) => ({ ...await draft(args), ...(args.input.revision ? { revision: args.input.revision } : {}) });
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const role = await packetOf(fixture);
  await fixture.service.act(act("owner-applying", "applying"));
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  assert.equal(operations.draftCount(GROWTH), 1, "current documents are not written again");
  assert.equal(read(fixture).autoDraft, null);
  await fixture.service.act(act("owner-cancel", "cancelApplying"));
  await fixture.service.act(act("owner-edit", "draft", { input: { dossierVersion: role.dossier.version, basePacketVersion: role.packet.version, revision: { letter: { paragraphs: ["My own words."] } } } }));
  const edited = await waitFor(() => read(fixture)?.packet?.revision && read(fixture));
  await fixture.service.act(away("owner-move-out", "New"));
  operations.research = ((research) => async (args) => ({ ...await research(args), version: "dossier-newer" }))(operations.research);
  await fixture.service.act(toResearching("owner-move-again"));
  await waitFor(() => read(fixture)?.dossier?.version === "dossier-newer" && read(fixture).autoDraft === null);
  await sleep(60);
  assert.equal(read(fixture).packet.version, edited.packet.version);
  assert.equal(operations.draftCount(GROWTH), 2);
});

test("a request saved before a restart still starts the documents", async (t) => {
  const operations = recording();
  operations.researchFor.set(GROWTH, () => never());
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.research?.status === "running");
  operations.researchFor.delete(GROWTH);
  fixture.reopen();
  await packetOf(fixture);
  assert.equal(operations.draftCount(GROWTH), 1);
});

/** Holds the first call open until release() is called. */
function gate(work) {
  let release = () => {};
  const open = new Promise((resolve) => { release = () => resolve(undefined); });
  let entered = 0;
  return { release, entered: () => entered, run: async (args) => { entered += 1; if (entered === 1) await open; return work(args); } };
}
const editLetter = (role, id = "owner-edit") => act(id, "draft", { input: {
  dossierVersion: role.dossier.version, basePacketVersion: role.packet.version, revision: { letter: { paragraphs: ["My own words."] } },
} });
/** Real drafts keep the owner's revision on the packet. */
function keepRevisions(operations) {
  const draft = operations.draft;
  operations.draft = async (args) => ({ ...await draft(args), ...(args.input.revision ? { revision: args.input.revision } : {}) });
}
/** Each reading finds a changed posting. */
function changingPosting(operations) {
  const research = operations.research;
  let reading = 0;
  operations.research = async (args) => ({ ...await research(args), version: `dossier-reading-${++reading}` });
}

test("B1: a Pass while the sources are being pinned starts no draft", async (t) => {
  const operations = recording();
  const pin = gate(async () => null);
  operations.pinDraft = pin.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => pin.entered() === 1);
  await fixture.service.act(act("owner-pass", "decision", { input: { decision: "pass" } }));
  pin.release();
  await sleep(60);
  assert.equal(operations.draftCount(GROWTH), 0);
  assert.equal(read(fixture).jobs.draft, null, "nothing is shown as failed either");
});

test("B1: an owner edit saved while the sources are being pinned is not replaced", async (t) => {
  const operations = recording();
  keepRevisions(operations);
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const first = await packetOf(fixture);
  await fixture.service.act(away("owner-move-out", "New"));
  const pin = gate(async () => null);
  operations.pinDraft = pin.run;
  /* The saved packet came from an older dossier, so the second move asks again. */
  changingPosting(operations);
  await fixture.service.act(toResearching("owner-move-again"));
  await waitFor(() => pin.entered() === 1);
  await fixture.service.act(act("owner-redraft", "draft", { input: { dossierVersion: read(fixture).dossier.version } }));
  const redrafted = await waitFor(() => read(fixture).packet.version !== first.packet.version && read(fixture));
  await fixture.service.act(editLetter(redrafted));
  const edited = await waitFor(() => read(fixture).packet.revision && read(fixture));
  pin.release();
  await sleep(60);
  assert.equal(read(fixture).packet.version, edited.packet.version);
});

test("B2: a newer reading during the draft starts the documents again from it", async (t) => {
  const operations = recording();
  changingPosting(operations);
  const draft = gate(operations.draft);
  operations.draft = draft.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => draft.entered() === 1);
  await fixture.service.act(act("owner-reread", "research"));
  await waitFor(() => read(fixture).dossier.version === "dossier-reading-2");
  draft.release();
  const role = await packetOf(fixture);
  assert.equal(role.packet.dossierVersion, "dossier-reading-2");
  assert.equal(role.autoDraft, null);
});

test("B2: a reading that fails never drafts from the older dossier", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  operations.draft = () => never();
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.draft?.status === "running");
  await fixture.service.act(away("owner-move-out", "New"));
  let drafts = 0;
  operations.draft = async () => { drafts += 1; return never(); };
  operations.researchFor.set(GROWTH, async () => { throw new Error("socket hang up"); });
  await fixture.service.act(toResearching("owner-move-again"));
  await waitFor(() => read(fixture).jobs.research.status === "failed");
  await sleep(60);
  assert.equal(drafts, 0);
  assert.equal(read(fixture).autoDraft.actionId, "owner-move-again", "the request waits for a reading that works");
});

test("B3: the form check waits for the posting and gets the finished dossier", async (t) => {
  const operations = recording();
  const research = gate(operations.research);
  operations.research = research.run;
  const seen = [];
  const form = operations.form;
  operations.form = (args) => { seen.push(args.dossier?.status ?? null); return form(args); };
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await fixture.service.act(act("owner-applying", "applying"));
  await waitFor(() => research.entered() === 1);
  await sleep(40);
  assert.deepEqual(seen, []);
  assert.equal(read(fixture).applying.status, "preparing");
  research.release();
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  assert.deepEqual(seen, ["ready"]);
});

test("B4/B5: the newest template choice wins, and the saved family is one that prints", async (t) => {
  const fixture = await setupRun(t);
  const { service } = fixture;
  assert.deepEqual(service.setTemplate("editorial"), { template: "editorial" }, "a choice from before times were kept");
  assert.deepEqual(service.setTemplate("folio", "2026-12-10T10:00:00.000Z"), { template: "folio" });
  assert.deepEqual(service.setTemplate("editorial", "2026-12-09T10:00:00.000Z"), { template: "folio" });
  assert.deepEqual(service.setTemplate("editorial"), { template: "folio" });
  assert.deepEqual(service.setTemplate("signal", "2026-12-11T10:00:00.000Z"), { template: "editorial" });
});

test("B7: Pass stops an unattended draft, and the run leaves passed and edited roles alone", async (t) => {
  const operations = recording();
  keepRevisions(operations);
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const role = await packetOf(fixture);
  const context = { runId: "run-1", key: "key-1", sent: true, drafting: { allowed: true, left: 5, reason: "" } };
  await fixture.service.act(editLetter(role));
  const edited = await waitFor(() => read(fixture).packet.revision && read(fixture));
  const stale = { ...edited, dossier: { ...edited.dossier, version: "dossier-newer" } };
  assert.equal(nextStep(stale, context).outcome, "needs_you");
  assert.equal(nextStep({ ...stale, decision: "pass" }, context).outcome, "left_alone");
  await assert.rejects(fixture.service.act(act("ap.run-1.key-1.draft", "draft", { input: { dossierVersion: role.dossier.version } })), { code: "workflow_draft_not_wanted" });

  const other = recording();
  const second = await setupRun(t, { operations: other });
  await second.service.act(act("ap.run-1.key-1.prepare", "prepare", { input: { runId: "run-1" } }));
  await waitFor(() => read(second)?.dossier?.status === "ready");
  other.draft = () => never();
  await second.service.act(act("ap.run-1.key-1.draft", "draft"));
  await waitFor(() => read(second).jobs.draft.status === "running");
  const { role: passed } = await second.service.act(act("owner-pass", "decision", { input: { decision: "pass" } }));
  assert.equal(passed.jobs.draft.status, "superseded");
});

test("B8: retrying a refused start pins the sources and keeps the saved template", async (t) => {
  const operations = recording();
  let pins = 0;
  operations.pinDraft = async () => {
    pins += 1;
    if (pins === 1) throw workflowError("approved_evidence_missing", "Check the approved résumé.", 422);
    return { contentPath: "pinned" };
  };
  let pinned = null;
  const draft = operations.draft;
  operations.draft = async (args) => { pinned = args.pinned; return draft(args); };
  const fixture = await setupRun(t, { operations });
  fixture.service.setTemplate("folio");
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.draft?.status === "failed");
  await fixture.service.act(act("owner-retry", "retry", { input: { job: "draft" } }));
  await packetOf(fixture);
  assert.equal(pins, 2);
  assert.deepEqual(pinned, { contentPath: "pinned" });
  assert.equal(operations.inputs[0].template, "folio");
});

/** A prepared Discovered role whose posting has been read. */
async function prepared(fixture) {
  await fixture.service.act(act("ap.run-1.key-1.prepare", "prepare", { input: { runId: "run-1" } }));
  return waitFor(() => read(fixture)?.dossier?.status === "ready" && read(fixture));
}
const unattended = (id = "draft") => act(`ap.run-1.key-1.${id}`, "draft");

test("moved and overnight drafts print in Folio until the owner picks another template", async (t) => {
  for (const [family, chosenAt, expected] of [["", "", "folio"], ["editorial", "", "folio"], ["editorial", "2026-12-10T10:00:00.000Z", "editorial"], ["folio", "", "folio"]]) {
    for (const overnight of [false, true]) {
      const operations = recording();
      const fixture = await setupRun(t, { operations });
      if (family) fixture.service.setTemplate(family, chosenAt);
      if (overnight) {
        await prepared(fixture);
        await fixture.service.act(unattended());
      } else {
        await fixture.service.act(toResearching());
      }
      await packetOf(fixture);
      assert.equal(operations.inputs[0].template, expected, `${family || "nothing"} saved, ${overnight ? "overnight" : "moved"}`);
    }
  }
});

test("Discovered to Applying in one action reads, drafts and checks; a replay adds nothing", async (t) => {
  const operations = recording();
  const fixture = await setupRun(t, { operations });
  const move = { ...toResearching(), input: { applying: true } };
  const { role } = await fixture.service.act(move);
  assert.equal(role.stage, "Researching");
  assert.equal(role.applying.status, "preparing");
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  assert.equal((await fixture.service.act(move)).duplicate, true);
  assert.equal(operations.draftCount(GROWTH), 1);
  assert.equal(operations.count(GROWTH), 1);
});

test("B2: a posting read again stops the running draft, and a failed reading publishes nothing", async (t) => {
  const operations = recording();
  const draft = gate(operations.draft);
  operations.draft = draft.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => draft.entered() === 1);
  operations.researchFor.set(GROWTH, async () => { throw new Error("socket hang up"); });
  await fixture.service.act(act("owner-reread", "research"));
  await waitFor(() => read(fixture).jobs.research.status === "failed");
  draft.release();
  await sleep(60);
  assert.equal(read(fixture).packet, null);
  assert.equal(read(fixture).jobs.draft.status, "superseded");
  operations.researchFor.delete(GROWTH);
  await fixture.service.act(act("owner-retry", "retry", { input: { job: "research" } }));
  assert.equal((await packetOf(fixture)).autoDraft, null);
});

test("B3: a newer reading checks the form again", async (t) => {
  const operations = recording();
  changingPosting(operations);
  const seen = [];
  const form = operations.form;
  operations.form = (args) => { seen.push(args.dossier?.version ?? null); return form(args); };
  const draft = gate(operations.draft);
  operations.draft = draft.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act({ ...toResearching(), input: { applying: true } });
  await waitFor(() => draft.entered() === 1 && read(fixture).jobs.form.status === "complete");
  await fixture.service.act(act("owner-reread", "research"));
  draft.release();
  const ready = await waitFor(() => read(fixture)?.applying?.status === "ready-for-review" && read(fixture));
  assert.deepEqual(seen, ["dossier-reading-1", "dossier-reading-2"]);
  assert.equal(ready.packet.dossierVersion, "dossier-reading-2");
});

test("B3: Applying after a reading that may work on another try reads the posting again", async (t) => {
  const operations = recording();
  const research = operations.research;
  let reads = 0;
  operations.research = async (args) => {
    reads += 1;
    const dossier = await research(args);
    return reads === 1 ? { ...dossier, status: "blocked", version: "dossier-blocked", reason: "The site was busy.", retryable: true } : dossier;
  };
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => read(fixture)?.jobs.research?.status === "blocked");
  await fixture.service.act(act("owner-applying", "applying"));
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  assert.equal(reads, 2);
  assert.equal(operations.draftCount(GROWTH), 1);
});

test("B7: Applying that arrives after Pass drafts nothing until the owner chooses Apply", async (t) => {
  const operations = recording();
  const pin = gate(async () => null);
  operations.pinDraft = pin.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => pin.entered() === 1);
  await fixture.service.act(act("owner-pass", "decision", { input: { decision: "pass" } }));
  const { role } = await fixture.service.act(act("owner-applying", "applying"));
  assert.equal(role.autoDraft, null);
  pin.release();
  await sleep(60);
  assert.equal(operations.draftCount(GROWTH), 0);
  await fixture.service.act(act("owner-apply", "decision", { input: { decision: "apply" } }));
  await packetOf(fixture);
  assert.equal(operations.draftCount(GROWTH), 1);
});

test("B9: an unattended draft neither takes over a move's request nor replaces its documents", async (t) => {
  const operations = recording();
  const draft = gate(operations.draft);
  operations.draft = draft.run;
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  await waitFor(() => draft.entered() === 1);
  await assert.rejects(fixture.service.act(unattended()), { code: "workflow_draft_not_wanted" });
  assert.equal(read(fixture).autoDraft.actionId, "owner-move-in");
  draft.release();
  const { packet } = await packetOf(fixture);
  await assert.rejects(fixture.service.act(unattended("draft2")), { code: "workflow_draft_not_wanted" });
  await sleep(40);
  assert.equal(read(fixture).packet.version, packet.version);
  assert.equal(operations.inputs.length, 1);
});

test("B9: a move's request outlives an unattended draft that fails", async (t) => {
  const operations = recording();
  const draft = operations.draft;
  let fail = () => {};
  operations.draft = () => new Promise((_, reject) => { fail = () => reject(new Error("render failed")); });
  const fixture = await setupRun(t, { operations });
  await prepared(fixture);
  await fixture.service.act(unattended());
  await waitFor(() => read(fixture).jobs.draft?.status === "running");
  await fixture.service.act(toResearching());
  operations.draft = draft;
  fail();
  const role = await packetOf(fixture);
  assert.equal(role.autoDraft, null);
});

test("B3: a form check cut short twice never leaves the earlier form up for review", async (t) => {
  const operations = recording();
  changingPosting(operations);
  const fixture = await setupRun(t, { operations });
  await fixture.service.act({ ...toResearching(), input: { applying: true } });
  await waitFor(() => read(fixture)?.applying?.status === "ready-for-review");
  operations.formFor.set(GROWTH, () => never());
  await fixture.service.act(act("owner-reread", "research"));
  await waitFor(() => read(fixture).jobs.form.status === "running");
  assert.equal(read(fixture).applying.form, null);
  fixture.reopen();
  await waitFor(() => read(fixture).jobs.form.status === "running" && read(fixture).jobs.form.runs === 2);
  fixture.reopen();
  await waitFor(() => read(fixture).jobs.form.status === "failed");
  assert.equal(read(fixture).applying.form.status, "blocked");
  assert.notEqual(read(fixture).applying.status, "ready-for-review");
});

test("Applying while a move's draft replaces older documents waits for the new ones", async (t) => {
  const operations = recording();
  changingPosting(operations);
  const fixture = await setupRun(t, { operations });
  await fixture.service.act(toResearching());
  const first = await packetOf(fixture);
  await fixture.service.act(away("owner-move-out", "New"));
  const draft = gate(operations.draft);
  operations.draft = draft.run;
  await fixture.service.act(toResearching("owner-move-again"));
  await waitFor(() => draft.entered() === 1);
  const { role } = await fixture.service.act(act("owner-applying", "applying"));
  assert.equal(role.applying.status, "preparing");
  draft.release();
  const ready = await waitFor(() => read(fixture)?.applying?.status === "ready-for-review" && read(fixture));
  assert.notEqual(ready.packet.version, first.packet.version);
  assert.equal(ready.applying.audit.packetVersion, ready.packet.version);
});
