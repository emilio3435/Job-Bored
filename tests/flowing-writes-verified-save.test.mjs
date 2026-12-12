/**
 * W1-S0 · Today's bus writes use the verified save.
 *
 * flowing-writes.js turns `jb:role:writeback` intents into Sheet writes.
 * With the app's writer loaded it now goes through sheetsWrite.commitRow:
 * the role is found again by identity, the write is proven by the row it
 * landed on, a captured `detail.jobRef` wins over the numeric index (which
 * can name a replacement role after a reload, F2), and `detail.fields`
 * saves Done's two cells as one verified save.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COL,
  HEADERS,
  createFakeSheets,
  loadWriteback,
  pipelineRow,
  rowByLink,
} from "./holes-sheets-fake.mjs";

const A = "https://boards.greenhouse.io/acme/jobs/101";
const B = "https://jobs.lever.co/globex/b-202";
const C = "https://jobs.ashbyhq.com/initech/c-303";

function setup() {
  const fake = createFakeSheets({
    Pipeline: [
      HEADERS.slice(),
      pipelineRow({ title: "Alpha Engineer", company: "Acme", link: A, status: "Applied", followUpDate: "2026-12-01" }),
      pipelineRow({ title: "Beta Engineer", company: "Globex", link: B, status: "Applied", followUpDate: "2026-12-03" }),
      pipelineRow({ title: "Gamma Engineer", company: "Initech", link: C, status: "Phone Screen", responseFlag: "Yes" }),
    ],
  });
  const env = loadWriteback(fake, { files: ["flowing-writes.js"] });
  env.load();
  env.window.JobBored = {
    getPipelineJobs: () => env.state.data,
    getAccessToken: () => "test-token",
    getSheetId: () => "sheet-123",
  };
  env.window.showToast = () => {};
  const results = () => env.events
    .filter((e) => e.type === "jb:write:succeeded" || e.type === "jb:write:failed")
    .map((e) => ({ type: e.type, kind: e.detail.kind, jobKey: e.detail.jobKey }));
  /** Dispatch an intent on window, as Today does, and wait for its writes. */
  async function intent(detail) {
    const before = env.events.length;
    env.window.dispatchEvent({ type: "jb:role:writeback", detail });
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setImmediate(r));
      if (env.events.slice(before).some((e) => /^jb:write:(succeeded|failed)$/.test(e.type))) break;
    }
  }
  return { fake, env, results, intent };
}

describe("W1-S0 · flowing-writes saves through commitRow", () => {
  it("a follow-up Done (Last contact + Follow-up Date) is one verified save on the role's row", async () => {
    const { fake, env, results, intent } = setup();
    const jobRef = env.sw.jobRefAt(env.indexOf(B));
    await intent({ jobKey: String(env.indexOf(B)), jobRef, fields: { heardBack: "2026-12-11", followupAt: "2026-12-18" } });
    const writes = fake.writes();
    assert.equal(writes.length, 1, "one write request for both cells");
    assert.match(writes[0].url, /\/values:batchUpdate$/);
    assert.equal(writes[0].body.includeValuesInResponse, true);
    assert.deepEqual(writes[0].body.data.map((d) => d.range), ["Pipeline!A3:Z3"]);
    assert.equal(writes[0].body.valueInputOption, "RAW");
    const row = rowByLink(fake, B);
    assert.equal(row[COL.lastHeardFrom], "2026-12-11");
    assert.equal(row[COL.followUpDate], "2026-12-18");
    assert.deepEqual(results().map((r) => [r.type, r.kind]).sort(), [
      ["jb:write:succeeded", "followupAt"],
      ["jb:write:succeeded", "heardBack"],
    ]);
  });

  it("Today's index-only Done (two intents) goes through commitRow: checked, written, read back", async () => {
    const { fake, env, results, intent } = setup();
    const key = String(env.indexOf(A));
    await intent({ jobKey: key, field: "heardBack", value: "2026-12-11" });
    await intent({ jobKey: key, field: "followupAt", value: "2026-12-18" });
    const row = rowByLink(fake, A);
    assert.equal(row[COL.lastHeardFrom], "2026-12-11");
    assert.equal(row[COL.followUpDate], "2026-12-18");
    const writes = fake.writes();
    // One request per cell, each addressed to the cell (Today's journey
    // counts them), each after a check and followed by a read-back.
    assert.deepEqual(writes.map((w) => decodeURIComponent(w.url).match(/Pipeline![A-Z]+\d+/)[0]), ["Pipeline!R2", "Pipeline!P2"]);
    assert.ok(writes.every((w) => /includeValuesInResponse=true/.test(w.url)));
    const reads = fake.requests.filter((r) => r.method === "GET");
    assert.equal(reads.length, 4, "a check before and a read-back after each write");
    assert.ok(results().every((r) => r.type === "jb:write:succeeded"));
    assert.equal(env.state.data[env.indexOf(A)].followUpDate, "2026-12-18", "the page copy follows the Sheet");
  });

  it("a follow-up Done is refused when the row is gone, and nothing is written", async () => {
    const { fake, env, results, intent } = setup();
    const key = String(env.indexOf(B));
    const jobRef = env.sw.jobRefAt(env.indexOf(B));
    fake.deletePipelineRow((row) => row[COL.link] === B);
    const before = fake.rows("Pipeline").map((r) => r.join("|"));
    await intent({ jobKey: key, jobRef, fields: { heardBack: "2026-12-11", followupAt: "2026-12-18" } });
    assert.equal(fake.writes().length, 0);
    assert.deepEqual(fake.rows("Pipeline").map((r) => r.join("|")), before);
    const failed = results().filter((r) => r.type === "jb:write:failed").map((r) => r.kind).sort();
    assert.deepEqual(failed, ["followupAt", "heardBack"]);
    const event = env.events.find((e) => e.type === "jb:write:failed");
    assert.match(event.detail.error, /moved or was removed/);
  });

  it("F2: after a reload puts another role at the same index, a captured jobRef still writes the clicked role", async () => {
    const { fake, env, intent } = setup();
    const index = env.indexOf(A);
    const jobRef = env.sw.jobRefAt(index); // captured when the card was drawn
    // The Sheet is re-sorted and the page reloads: Gamma now sits at Alpha's index.
    fake.sortPipeline((row) => ({ [C]: 0, [A]: 1, [B]: 2 })[row[COL.link]]);
    env.load();
    assert.equal(env.state.data[index].link, C, "the index now names another role");
    await intent({ jobKey: String(index), jobRef, fields: { heardBack: "2026-12-11", followupAt: "2026-12-18" } });
    assert.equal(rowByLink(fake, A)[COL.followUpDate], "2026-12-18", "the clicked role got the save");
    assert.equal(rowByLink(fake, C)[COL.followUpDate], "", "the replacement role is untouched");
  });

  it("a jobRef whose role left the list is refused, never redirected to the index", async () => {
    const { fake, env, results, intent } = setup();
    const index = env.indexOf(A);
    const jobRef = env.sw.jobRefAt(index);
    fake.deletePipelineRow((row) => row[COL.link] === A);
    env.load();
    await intent({ jobKey: String(index), jobRef, field: "followupAt", value: "2026-12-18" });
    assert.equal(fake.writes().length, 0);
    assert.deepEqual(results().map((r) => r.type), ["jb:write:failed"]);
  });

  it("detail.expect refuses the save when the Sheet no longer shows the date the card showed", async () => {
    const { fake, env, results, intent } = setup();
    fake.rows("Pipeline")[2][COL.followUpDate] = "2026-12-24";
    await intent({
      jobKey: String(env.indexOf(B)),
      jobRef: env.sw.jobRefAt(env.indexOf(B)),
      fields: { heardBack: "2026-12-11", followupAt: "2026-12-18" },
      expect: { followupAt: "2026-12-03" },
    });
    assert.equal(fake.writes().length, 0);
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-24");
    assert.ok(results().every((r) => r.type === "jb:write:failed"));
  });

  it("Mark answered (reply flag) lands on the role through commitRow", async () => {
    const { fake, env, intent } = setup();
    await intent({ jobKey: String(env.indexOf(A)), jobRef: env.sw.jobRefAt(env.indexOf(A)), field: "reply", value: "Yes" });
    assert.equal(rowByLink(fake, A)[COL.responseFlag], "Yes");
    assert.ok(fake.writes()[0].url.includes("includeValuesInResponse=true"));
  });

  it("Pass forwards the captured jobRef to the stage adapter", async () => {
    const { env } = setup();
    const moves = [];
    env.window.JobBoredPipelineTransitionAdapter = {
      move: async (payload) => { moves.push(payload); return { ok: true }; },
    };
    const jobRef = env.sw.jobRefAt(env.indexOf(B));
    env.window.dispatchEvent({ type: "jb:role:writeback", detail: { jobKey: "1", jobRef, field: "stage", value: "passed" } });
    await new Promise((r) => setImmediate(r));
    assert.equal(moves.length, 1);
    assert.equal(moves[0].jobRef, jobRef);
  });
});
