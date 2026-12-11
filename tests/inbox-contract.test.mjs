/**
 * The inbox contract validator (tests/fixtures/inbox-contract.mjs) accepts
 * exactly the PLAN.md 4.1 shape and rejects each way a provider could drift
 * from it. If the validator went permissive, W1's and W2's contract tests
 * would pass on anything; these cases fail first.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  APPROVE_LABELS,
  INBOX_CHANGED_EVENT,
  ITEM_KINDS,
  ITEM_STATES,
  ITEM_VERBS,
  assertInboxItem,
  assertInboxProvider,
  assertInboxState,
  validateInboxItem,
  validateInboxProvider,
  validateInboxState,
} from "./fixtures/inbox-contract.mjs";

function item(over = {}) {
  return {
    id: "app-14",
    kind: "application",
    state: "ready",
    sheetId: "sheet-1",
    roleId: "role-14",
    title: "Growth Analyst",
    company: "Northwind Studio",
    summary: "Résumé and cover letter tailored to the posting.",
    createdAt: "2026-12-11T08:00:00.000Z",
    verbs: ["approve", "edit", "skip"],
    approveEffect: "Approve marks this draft approved. Nothing is sent.",
    sends: false,
    ...over,
  };
}

function state(over = {}) {
  return { status: "ready", applications: "ok", items: [item()], ...over };
}

function provider(getState = () => state()) {
  return { version: 1, getState, refresh: async () => {}, act: async () => ({ ok: true }) };
}

function without(obj, key) {
  const copy = { ...obj };
  delete copy[key];
  return copy;
}

/** One error, and it names the field. */
function rejects(errors, field) {
  assert.ok(errors.length > 0, `expected an error about ${field}`);
  assert.ok(errors.some((e) => e.includes(field)), `an error names ${field}: ${errors.join(" | ")}`);
}

describe("inbox contract · the PLAN 4.1 vocabulary", () => {
  it("should pin the event name, kinds, states, verbs and approve labels", () => {
    assert.equal(INBOX_CHANGED_EVENT, "jb:inbox:changed");
    assert.deepEqual([...ITEM_KINDS], ["application", "follow-up", "let-go"]);
    assert.deepEqual([...ITEM_STATES], ["ready", "working", "failed", "approved", "skipped"]);
    assert.deepEqual([...ITEM_VERBS], ["approve", "edit", "skip", "retry", "restore"]);
    assert.deepEqual([...APPROVE_LABELS], ["Approve", "Done", "Let it go", "Use these documents", "Review"]);
  });
});

describe("inbox contract · valid shapes pass", () => {
  it("should accept a minimal ready state with one item", () => {
    assert.deepEqual(validateInboxState(state()), []);
    assert.doesNotThrow(() => assertInboxState(state()));
  });

  it("should accept every optional field filled in", () => {
    const full = state({
      reason: "All good",
      updatedAt: "2026-12-11T08:05:00.000Z",
      lastRun: {
        status: "partial",
        startedAt: "2026-12-11T02:00:00.000Z",
        finishedAt: "2026-12-11T02:14:00.000Z",
        found: 6, researched: 3, drafted: 2,
        message: "One role could not be researched.",
      },
      items: [
        item({
          jobRef: { link: "https://x.test/14", row: 15 },
          detail: "Fit 9/10",
          approveLabel: "Use these documents",
          editTab: "drafts",
        }),
        item({ id: "fu-3", kind: "follow-up", state: "failed", failure: "The Sheet save did not land.", verbs: ["retry", "edit"], approveLabel: "Done", editTab: "application" }),
        item({ id: "lg-2", kind: "let-go", state: "skipped", verbs: ["restore"], approveLabel: "Let it go" }),
        item({ id: "app-9", state: "approved", verbs: [] }),
        item({ id: "app-10", state: "working", verbs: ["edit"], approveLabel: "Review" }),
      ],
    });
    assert.deepEqual(validateInboxState(full), []);
  });

  it("should accept an empty, loading and unavailable inbox", () => {
    assert.deepEqual(validateInboxState(state({ items: [] })), []);
    assert.deepEqual(validateInboxState(state({ status: "loading", items: [] })), []);
    assert.deepEqual(validateInboxState(state({ status: "unavailable", applications: "unavailable", reason: "The local helper is not running.", items: [] })), []);
    assert.deepEqual(validateInboxState(state({ status: "failed", applications: "failed", items: [] })), []);
  });

  it("should accept a provider whose getState is valid", () => {
    assert.deepEqual(validateInboxProvider(provider()), []);
    assert.doesNotThrow(() => assertInboxProvider(provider()));
  });
});

describe("inbox contract · drift is rejected", () => {
  it("should reject a sending item, and a missing sends", () => {
    rejects(validateInboxItem(item({ sends: true })), "sends");
    const noSends = without(item(), "sends");
    rejects(validateInboxItem(noSends), "sends");
    assert.throws(() => assertInboxItem(item({ sends: true })), /sends must be the literal false/);
  });

  it("should reject a missing or blank approveEffect", () => {
    const none = without(item(), "approveEffect");
    rejects(validateInboxItem(none), "approveEffect");
    rejects(validateInboxItem(item({ approveEffect: "  " })), "approveEffect");
  });

  it("should reject each missing required field", () => {
    for (const field of ["id", "kind", "state", "sheetId", "roleId", "title", "company", "summary", "createdAt", "verbs"]) {
      const bad = item();
      delete bad[field];
      rejects(validateInboxItem(bad), field);
    }
  });

  it("should reject values outside the enums", () => {
    rejects(validateInboxItem(item({ kind: "reply" })), "kind");
    rejects(validateInboxItem(item({ state: "sent" })), "state");
    rejects(validateInboxItem(item({ verbs: ["approve", "send"] })), "verbs[1]");
    rejects(validateInboxItem(item({ verbs: ["edit", "edit"] })), "verbs");
    rejects(validateInboxItem(item({ approveLabel: "Submit" })), "approveLabel");
    rejects(validateInboxItem(item({ editTab: "overview" })), "editTab");
    rejects(validateInboxState(state({ status: "done" })), "status");
    rejects(validateInboxState(state({ applications: "down" })), "applications");
  });

  it("should reject W1's dropped names and other unknown fields", () => {
    rejects(validateInboxItem(item({ claim: "inbox" })), "claim");
    rejects(validateInboxState({ ...state(), view: "JBInbox" }), "view");
    rejects(validateInboxState(state({ lastRun: { status: "ok", found: 1, researched: 1, drafted: 1, extra: 1 } })), "extra");
  });

  it("should reject bad dates and a non-object jobRef", () => {
    rejects(validateInboxItem(item({ createdAt: "yesterday" })), "createdAt");
    rejects(validateInboxState(state({ updatedAt: "2026-12-11" })), "updatedAt");
    rejects(validateInboxItem(item({ jobRef: 14 })), "jobRef");
  });

  it("should reject a malformed lastRun", () => {
    rejects(validateInboxState(state({ lastRun: { status: "ok", found: 1, researched: 1 } })), "drafted");
    rejects(validateInboxState(state({ lastRun: { status: "ok", found: -1, researched: 0, drafted: 0 } })), "found");
    rejects(validateInboxState(state({ lastRun: { status: "finished", found: 0, researched: 0, drafted: 0 } })), "lastRun.status");
  });

  it("should reject missing applications and non-array items", () => {
    const noApps = without(state(), "applications");
    rejects(validateInboxState(noApps), "applications");
    rejects(validateInboxState(state({ items: null })), "items");
  });

  it("should reject an item id listed twice", () => {
    rejects(validateInboxState(state({ items: [item(), item()] })), "listed twice");
  });

  it("should name the item's position in state errors", () => {
    rejects(validateInboxState(state({ items: [item(), item({ id: "b", sends: true })] })), "state.items[1].sends");
  });
});

describe("inbox contract · the provider object", () => {
  it("should reject a wrong version and missing functions", () => {
    rejects(validateInboxProvider({ ...provider(), version: 2 }), "version");
    const noAct = without(provider(), "act");
    rejects(validateInboxProvider(noAct), "act");
    rejects(validateInboxProvider(null), "JobBoredInbox");
  });

  it("should reject an asynchronous getState", () => {
    rejects(validateInboxProvider(provider(() => Promise.resolve(state()))), "synchronously");
  });

  it("should report a getState that throws", () => {
    rejects(validateInboxProvider(provider(() => { throw new Error("boom"); })), "threw: boom");
  });

  it("should validate the state getState returns", () => {
    rejects(validateInboxProvider(provider(() => state({ items: [item({ sends: true })] }))), "sends");
  });
});
