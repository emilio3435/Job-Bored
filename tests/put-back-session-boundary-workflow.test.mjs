/**
 * The session boundary on the workflow page (second pass of the Put back
 * session-boundary fix; the first pass is put-back-session-boundary.test.mjs).
 *
 * A stage move, a dismissal or an inbox Done started under one Google session
 * is answered after a sign-out and a new sign-in. Nothing more may be sent
 * for it, and the next session must see nothing of it: no toast, no event,
 * no change to its copy of the roles.
 *
 *   item 3  the workflow batch path in sheets-writeback.js
 *           (applyWorkflowTransition, persistWorkflowDismiss,
 *           landedRowAfterBatch, settleWrongRowBatch)
 *   item 4  pipeline-transition-adapter.js and inbox-data.js (Done, let-go),
 *           which pass the writer's answer on
 *
 * Every page module is real (tests/signout-wall-harness.mjs); only Google,
 * the local helper and the clock are fakes. The fake Sheet and accounts are
 * the harness's fictional ones.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { signOutWall } from "./signout-wall-harness.mjs";

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const COLD = "https://example.invalid/jobs/preview-cold-application";
const DAY = 86400000;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const indexOf = (h, link) => String(h.jobs().findIndex((job) => job.link === link));
const isRowBatch = (url, opts) => opts.method === "POST" && /:batchUpdate$/.test(url);
const isValuesBatch = (url, opts) => opts.method === "POST" && /values:batchUpdate$/.test(url);

/** Hold the next Sheets request `match` accepts; .release(answer?) answers it (Google's own answer by default). */
function holdSheets(h, match) {
  const real = h.ctx.fetch;
  const hold = {};
  h.ctx.fetch = (url, opts = {}) => {
    if (!hold.sent && String(url).startsWith("https://sheets.googleapis.com") && match(String(url), opts)) {
      hold.sent = { url: String(url), opts };
      return new Promise((resolve) => { hold.release = (answer) => resolve(answer ? answer() : real(url, opts)); });
    }
    return real(url, opts);
  };
  return hold;
}

/** Within a bounded time, or "timeout" (a refresh nobody answers never settles). */
function within(promise, ms = 1500) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve("timeout"), ms))]);
}

/**
 * Signed in as A; `start` runs with the Sheets request `match` held; A signs
 * out and signs in again (`token`); the held request is released with `answer`.
 */
async function acrossSignOut({ match, start, answer, token = "tok-a", before }) {
  const h = signOutWall();
  if (before) await before(h);
  await h.signIn("tok-a");
  const held = holdSheets(h, match);
  const pending = Promise.resolve().then(() => start(h)).catch((err) => ({ thrown: err }));
  await h.settle();
  assert.ok(held.sent, "the held request went out under A");
  h.signOut();
  await h.settle();
  await h.signIn(token);
  const marks = {
    writes: h.net.sheetWrites.length, reads: h.net.sheetReads, shown: h.shown.length, gis: h.gis.requests.length,
    events: h.events.length, jobs: JSON.stringify(h.jobs()),
  };
  /* Google's own answer runs the held request through the fake now: it counts once, as sent before sign-out. */
  if (!answer) {
    if (held.sent.opts.method && held.sent.opts.method !== "GET") marks.writes += 1;
    else marks.reads += 1;
  }
  held.release(answer);
  const result = await within(pending);
  await h.settle();
  return { h, result, marks };
}

function assertNothing(h, marks, what) {
  assert.equal(h.net.sheetWrites.length, marks.writes, `${what}: no Sheets write after the release`);
  assert.equal(h.net.sheetReads, marks.reads, `${what}: no Sheets read after the release`);
  assert.equal(h.gis.requests.length, marks.gis, `${what}: no token refresh asked of Google`);
  assert.deepEqual(h.shown.slice(marks.shown), [], `${what}: nothing shown or announced`);
  assert.deepEqual(h.events.slice(marks.events).filter((e) => /^jb:write:/.test(e.type)).map((e) => e.type), [], `${what}: no write event`);
  assert.equal(JSON.stringify(h.jobs()), marks.jobs, `${what}: the next session's copy of the roles is unchanged`);
  assert.ok(h.auth.getAccessToken(), `${what}: the next session is still signed in`);
}

const move = (h) => h.adapter().move({ jobKey: indexOf(h, GROWTH), fromStage: "New", toStage: "Researching", source: "test" });

describe("2nd pass · item 3: a stage move's row batch answered after the session ended", () => {
  it("lands as planned: the adapter draws nothing and the next session's copy is unchanged", async () => {
    const { h, result, marks } = await acrossSignOut({ match: isRowBatch, start: move });
    assertNothing(h, marks, "move");
    assert.equal(result.ended, true);
  });

  it("…after another account signed in", async () => {
    const { h, result, marks } = await acrossSignOut({ match: isRowBatch, start: move, token: "tok-b" });
    assertNothing(h, marks, "move, account B");
    assert.equal(result.ended, true);
  });

  it("lands on another row: no marker cleanup request, no row named", async () => {
    const { h, marks } = await acrossSignOut({
      match: isRowBatch,
      start: async (page) => {
        const moving = move(page);
        await page.settle();
        await page.google.edit((rows) => { [rows[1], rows[2]] = [rows[2], rows[1]]; });
        return moving;
      },
    });
    assertNothing(h, marks, "wrong row");
  });

  it("a reply without the row: no read-back", async () => {
    const { h, marks } = await acrossSignOut({ match: isRowBatch, start: move, answer: () => json(200, { replies: [] }) });
    assertNothing(h, marks, "read-back");
  });

  it("a lost reply (503): no 'checking' notice", async () => {
    const { h, marks } = await acrossSignOut({ match: isRowBatch, start: move, answer: () => json(503, { error: { message: "Backend Error" } }) });
    assertNothing(h, marks, "503");
  });

  it("a 401: no refresh asked of Google, no retry", async () => {
    const { h, marks } = await acrossSignOut({ match: isRowBatch, start: move, answer: () => json(401, { error: { message: "Request had invalid authentication credentials." } }) });
    assertNothing(h, marks, "401");
  });

  it("control: the same move while signed in lands and says so", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const mark = h.shown.length;
    const result = await move(h);
    await h.settle();
    assert.equal(result.ok, true);
    assert.match(h.shown.slice(mark).join("\n"), /Moved .* to Researching/);
  });
});

describe("2nd pass · item 3: persistWorkflowDismiss answered after the session ended", () => {
  const dismiss = (h) => h.writer().dismissJob(Number(indexOf(h, GROWTH)));

  it("lands: the next session's copy is not marked dismissed", async () => {
    const { h, marks } = await acrossSignOut({ match: isRowBatch, start: dismiss });
    assertNothing(h, marks, "dismiss");
  });

  it("a lost reply (503): no 'Checking whether your Sheet saved the dismissal.'", async () => {
    const { h, marks } = await acrossSignOut({ match: isRowBatch, start: dismiss, answer: () => json(503, { error: { message: "Backend Error" } }) });
    assertNothing(h, marks, "dismiss 503");
  });

  it("control: a live lost reply still says the dismissal is being checked", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = holdSheets(h, isRowBatch);
    const pending = dismiss(h);
    await h.settle();
    held.release(() => json(503, { error: { message: "Backend Error" } }));
    await pending;
    await h.settle();
    assert.ok(h.shown.includes("Checking whether your Sheet saved the dismissal."));
  });
});

describe("2nd pass · item 4: inbox-data.js passes nothing of an ended session on (file unchanged)", () => {
  it("Done (commitRow) answered after the next sign-in: no write event, nothing shown, no request", async () => {
    let item = null;
    const { h, result, marks } = await acrossSignOut({
      match: isValuesBatch,
      start: (page) => {
        item = page.inbox().getState().items.find((it) => it.id.startsWith("follow-up:"));
        assert.ok(item, "A has a follow-up to mark Done");
        return page.inbox().act(item.id, "approve");
      },
    });
    assertNothing(h, marks, "Done");
    assert.equal(result.ok, false);
  });

  it("let-go (checkRow) answered after the next sign-in: no move is sent, nothing shown", async () => {
    const { h, result, marks } = await acrossSignOut({
      before: (page) => page.google.edit((rows) => {
        const row = Array(26).fill("");
        Object.assign(row, { 0: localDay(Date.now() - 50 * DAY), 1: "Data Lead", 2: "Quiet Harbor", 4: COLD,
          5: "Preview board", 7: "7.5", 12: "Applied", 13: localDay(Date.now() - 40 * DAY) });
        rows.push(row);
      }),
      match: () => true,
      start: (page) => {
        const item = page.inbox().getState().items.find((it) => it.id.startsWith("let-go:"));
        assert.ok(item, "A has a role to let go");
        return page.inbox().act(item.id, "approve");
      },
    });
    assertNothing(h, marks, "let-go");
    assert.equal(result.ok, false);
  });

  it("control: Done while signed in saves and answers", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const item = h.inbox().getState().items.find((it) => it.id.startsWith("follow-up:"));
    const result = await h.inbox().act(item.id, "approve");
    assert.equal(result.ok, true, result.reason);
  });
});
