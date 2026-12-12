/**
 * WAVE8 owner tags when Google gives only an address (no account id).
 *
 * auth-session.js tags the account with a SHA-256 of the address, and the
 * browser computes it asynchronously (crypto.subtle.digest), after
 * Google's userinfo answer. Until it lands the session writes under its own
 * tag ("s:..."). CI run 49019775793 caught a test reading the stored tag
 * before the digest landed. These cases hold the digest at each point and
 * say what the page does with a record written meanwhile.
 *
 * The digest is the page's own crypto.subtle, replaced by one that answers
 * from node's SHA-256 when the test opens it: deterministic, no sleeps.
 * Every other module is real (signout-wall-harness.mjs).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { gate, signOutWall } from "./signout-wall-harness.mjs";

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const OUTBOX = "jobBored:workflowAction:v1:";
const A_TAG = "a:e" + createHash("sha256").update("owner-a@example.com").digest("hex");
const B_TAG = "a:e" + createHash("sha256").update("other-b@example.com").digest("hex");

const indexOf = (h, link) => h.jobs().findIndex((job) => job.link === link);
const outboxOwners = (h) => h.localStorage.entries().filter(([k]) => k.startsWith(OUTBOX)).map(([, v]) => JSON.parse(v).owner);
const transitions = (h) => h.net.posted.filter((p) => p.type === "transition");
const owner = (h) => h.window.JobBoredOwner;
/** The owned records (what the owner tag rule covers), as stored. */
const ownedText = (h) => JSON.stringify(h.stored().filter(([k]) => owner(h).owns(k)));

/**
 * The page's SHA-256, held until open(). The answer is node's own digest of
 * the same bytes, so once opened it lands within a settle().
 */
function heldDigest(h) {
  const held = gate();
  const asked = [];
  h.ctx.crypto.subtle = {
    async digest(algorithm, bytes) {
      assert.equal(algorithm, "SHA-256");
      asked.push(Buffer.from(bytes).toString());
      await held.promise;
      const out = createHash("sha256").update(bytes).digest();
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
    },
  };
  return { open: held.open, asked };
}

/** The page's SHA-256, answering as soon as it is asked (still after a few microtasks, as the browser's does). */
function answeringDigest(h) {
  const digest = heldDigest(h);
  digest.open();
  return digest;
}

/** A page whose Google answers with the address only, its digest held. */
function addressOnlyPage(from) {
  const h = signOutWall(from ? { from } : {});
  h.net.userinfo = "no-sub";
  return { h, digest: heldDigest(h) };
}

/** A move made with the helper down: it waits in the outbox. */
async function queueMove(h) {
  h.net.helper = "down";
  const moved = await h.adapter().move({ jobKey: indexOf(h, GROWTH), fromStage: "New", toStage: "Researching", source: "test" });
  assert.equal(moved.ok, true, "the Sheet took the move");
  await h.settle();
}

/** A new page signed in as `token`, its digest answering at once; the poll runs twice. */
async function nextPage(from, token, { reload = false } = {}) {
  const page = signOutWall({ from, reload });
  answeringDigest(page); // before the reload's own userinfo answer arrives
  page.net.helper = "up";
  if (!reload) await page.signIn(token);
  await page.settle();
  await page.tickPoll();
  await page.tickPoll();
  return page;
}

describe("address-only owner tag: a move queued around the asynchronous SHA-256", () => {
  it("queued before Google's userinfo answer: kept under the session's tag, adopted as A's hash when it lands, posted once on A's next page", async () => {
    const { h, digest } = addressOnlyPage();
    const userinfo = gate();
    h.net.holdUserinfo = userinfo.promise;
    await h.signIn("tok-a");
    await queueMove(h);
    assert.deepEqual(outboxOwners(h).map((t) => t.slice(0, 2)), ["s:"], "the session's own tag meanwhile");
    userinfo.open();
    h.net.holdUserinfo = null;
    await h.settle();
    assert.deepEqual(digest.asked, ["owner-a@example.com"], "the address is hashed, lower-cased");
    assert.equal(owner(h).known(), false, "not named before the hash");
    digest.open();
    await h.settle();
    assert.equal(owner(h).current(), A_TAG);
    assert.deepEqual(outboxOwners(h), [A_TAG], "re-tagged as A's");
    assert.doesNotMatch(ownedText(h), /owner-a@example\.com/i, "no owned record holds the address");
    const again = await nextPage(h, "tok-a");
    assert.equal(transitions(again).length, 1, "posted once for A on a new page");
  });

  it("queued after the answer but before the hash: the same session posts it once, and the hash does not post it again", async () => {
    const { h, digest } = addressOnlyPage();
    await h.signIn("tok-a");
    assert.equal(digest.asked.length, 1, "the hash is on its way");
    await queueMove(h);
    assert.match(outboxOwners(h)[0], /^s:/);
    h.net.helper = "up";
    await h.tickPoll();
    assert.equal(transitions(h).length, 1, "the session's own move is posted with its own token");
    digest.open();
    await h.settle();
    await h.tickPoll();
    assert.equal(owner(h).current(), A_TAG);
    assert.equal(transitions(h).length, 1, "and only once");
    assert.deepEqual(outboxOwners(h), []);
  });

  it("queued after the hash: written under A's hash directly", async () => {
    const { h, digest } = addressOnlyPage();
    await h.signIn("tok-a");
    digest.open();
    await h.settle();
    assert.equal(owner(h).known(), true);
    await queueMove(h);
    assert.deepEqual(outboxOwners(h), [A_TAG]);
  });

  it("sign-out while the hash is pending: the move is dropped, the late hash names nobody, and the next sign-in posts nothing", async () => {
    const { h, digest } = addressOnlyPage();
    await h.signIn("tok-a");
    await queueMove(h);
    h.signOut();
    await h.settle();
    assert.deepEqual(outboxOwners(h), [], "Sign out drops every record");
    digest.open();
    await h.settle();
    assert.equal(owner(h).current(), "", "the late hash signs nobody in as owner");
    answeringDigest(h);
    h.net.helper = "up";
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.deepEqual(transitions(h), []);
  });

  for (const [token, tag, who] of [["tok-b", B_TAG, "B"], ["tok-a", A_TAG, "A again"]]) {
    it(`a second sign-in as ${who} while the first hash is pending: the first session's move is deleted, never posted or adopted`, async () => {
      const { h, digest } = addressOnlyPage();
      await h.signIn("tok-a");
      await queueMove(h);
      const second = heldDigest(h);
      h.net.helper = "up";
      await h.signIn(token);
      second.open();
      await h.settle();
      assert.equal(owner(h).current(), tag);
      assert.deepEqual(outboxOwners(h), [], "the first sign-in's session tag is not this sign-in's");
      digest.open();
      await h.settle();
      await h.tickPoll();
      assert.equal(owner(h).current(), tag, "the first sign-in's late hash changes nothing");
      assert.deepEqual(transitions(h), [], "never posted");
    });
  }

  for (const [token, who] of [["tok-b", "B"], ["tok-a", "A"]]) {
    it(`a new tab while the hash is pending, then ${who} signs in: the session-tagged move is unreadable before, deleted at the sign-in, never posted`, async () => {
      const { h } = addressOnlyPage();
      await h.signIn("tok-a");
      await queueMove(h);
      const key = h.localStorage.entries().find(([k]) => k.startsWith(OUTBOX))[0];
      const tab = signOutWall({ from: h });
      answeringDigest(tab);
      tab.net.helper = "up";
      await tab.tickPoll();
      assert.equal(owner(tab).current(), "");
      assert.equal(outboxOwners(tab).length, 1, "kept while nobody is signed in");
      assert.equal(owner(tab).read(key), null, "and unreadable");
      await tab.signIn(token);
      await tab.tickPoll();
      assert.equal(owner(tab).known(), true);
      assert.deepEqual(outboxOwners(tab), [], "an earlier page's session tag never survives a named sign-in");
      assert.deepEqual(transitions(tab), [], "never posted");
    });
  }

  it("a reload while the hash is pending: the tab kept its token with the session tag, the reload's own answer adopts the move and posts it once", async () => {
    const { h } = addressOnlyPage();
    await h.signIn("tok-a");
    await queueMove(h);
    const reloaded = await nextPage(h, "tok-a", { reload: true });
    assert.equal(reloaded.auth.getAccessToken(), "tok-a");
    assert.equal(owner(reloaded).current(), A_TAG);
    assert.equal(transitions(reloaded).length, 1, "posted once");
    assert.deepEqual(outboxOwners(reloaded), []);
  });

  for (const broken of ["rejects", "is missing (an insecure context)"]) {
    it(`the digest ${broken}: the account is unnamed; the session posts its own move, an earlier page's is deleted at sign-in, the address is never stored`, async () => {
      const breakDigest = (page) => {
        if (broken === "rejects") page.ctx.crypto.subtle = { digest: async () => { throw new Error("NotSupportedError"); } };
        else delete page.ctx.crypto.subtle;
      };
      const h = signOutWall();
      h.net.userinfo = "no-sub";
      breakDigest(h);
      await h.signIn("tok-a");
      await queueMove(h);
      assert.equal(owner(h).known(), false);
      assert.match(outboxOwners(h)[0], /^s:/, "kept under the session's own tag");
      assert.doesNotMatch(ownedText(h), /owner-a@example\.com/i, "no owned record holds the address");
      h.net.helper = "up";
      await h.tickPoll();
      assert.equal(transitions(h).length, 1, "posted in its own session, with its own token");
      // Another move waits when the tab closes; the next page cannot name this session's account either.
      h.net.helper = "down";
      const cedar = indexOf(h, "https://example.invalid/jobs/preview-revenue-operations");
      assert.equal((await h.adapter().move({ jobKey: cedar, fromStage: "New", toStage: "Researching", source: "test" })).ok, true);
      await h.settle();
      assert.equal(outboxOwners(h).length, 1);
      const page = signOutWall({ from: h });
      breakDigest(page);
      page.net.helper = "up";
      await page.signIn("tok-a");
      await page.tickPoll();
      assert.deepEqual(outboxOwners(page), [], "a record of a session never named is not this one's");
      assert.equal(transitions(page).length, 1, "and is never posted");
    });
  }
});
