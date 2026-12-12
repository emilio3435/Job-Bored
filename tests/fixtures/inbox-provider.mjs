/**
 * A test double of window.JobBoredInbox (PLAN.md 4.1) that a test steers:
 * every act() waits until the test answers it, so a test can look at the
 * card while the provider is still saving, then answer with success, a
 * refusal, an Undo or a throw.
 *
 *   const inbox = createInboxProvider({ items: [inboxItem()] });
 *   window.JobBoredInbox = inbox.provider;
 *   ...click...
 *   inbox.acts[0]            // { itemId, verb, payload }
 *   inbox.answer(0, { ok: true, message: "Approved. Nothing was sent." });
 *
 * State changes (setItems, setStatus) do what a real provider does: a new
 * getState() answer and one jb:inbox:changed on the given document.
 * The default item passes tests/fixtures/inbox-contract.mjs.
 */

export function inboxItem(over = {}) {
  return {
    id: "item-1",
    kind: "application",
    state: "ready",
    sheetId: "sheet-1",
    roleId: "posting:https://x.test/growth",
    title: "Growth Analyst",
    company: "Northwind",
    summary: "Résumé and cover letter tailored to the posting.",
    createdAt: "2026-12-11T07:00:00.000Z",
    verbs: ["approve", "edit", "skip"],
    approveEffect: "Moves this role to Researching in your Sheet. Nothing is sent.",
    editTab: "drafts",
    sends: false,
    ...over,
  };
}

export function createInboxProvider({ status = "ready", items = [], lastRun, reason, updatedAt, document = null } = {}) {
  let current = { status, items, lastRun, reason, updatedAt };
  const acts = [];
  const answers = [];
  const calls = { refresh: 0, getState: 0 };

  function state() {
    const out = { status: current.status, applications: "ok", items: current.items.map((i) => ({ ...i })) };
    if (current.reason) out.reason = current.reason;
    if (current.updatedAt) out.updatedAt = current.updatedAt;
    if (current.lastRun) out.lastRun = current.lastRun;
    return out;
  }

  /* Answer identity changes only when the state does, as a memoising page expects. */
  let snapshot = state();

  function changed(doc) {
    snapshot = state();
    const target = doc || document;
    if (target && target.defaultView && target.defaultView.CustomEvent) {
      target.dispatchEvent(new target.defaultView.CustomEvent("jb:inbox:changed", { detail: {} }));
    }
  }

  const provider = {
    version: 1,
    getState() {
      calls.getState += 1;
      return snapshot;
    },
    refresh() {
      calls.refresh += 1;
      return Promise.resolve();
    },
    act(itemId, verb, payload) {
      acts.push({ itemId, verb, payload });
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    },
  };

  return {
    provider,
    acts,
    calls,
    /** Settle the n-th act() with `result`, or reject it when `throws`. */
    answer(n, result, { throws = false } = {}) {
      const a = answers[n];
      if (!a) throw new Error(`no act() number ${n}`);
      if (throws) a.reject(result instanceof Error ? result : new Error(String(result)));
      else a.resolve(result);
    },
    setItems(next, doc) {
      current = { ...current, items: next };
      changed(doc);
    },
    setStatus(next, extra = {}, doc) {
      current = { ...current, status: next, ...extra };
      changed(doc);
    },
  };
}
