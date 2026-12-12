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

/* ------------------------------------------------------------------ */
/* A silent refresh before Google named the account. The refreshed token
   may be another account's (the owner switched Google accounts in the
   browser). Before the fix the session kept its tag across the refresh,
   so the earlier token's move was posted in the refreshed token's window
   and adopted by whichever account Google named for it. */

const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

/** Google's silent refresh answers with `token`. */
async function silentRefresh(h, token) {
  const refreshed = h.auth.refreshAccessTokenSilently();
  h.gis.config.callback({ access_token: token, expires_in: 3600, scope: SCOPES });
  await h.settle();
  assert.equal(await refreshed, true, "the refresh took the token");
  assert.equal(h.auth.getAccessToken(), token);
}

/** The helper is up and every refresh path runs: what the page posts now. */
async function pollEverything(h) {
  h.net.helper = "up";
  await h.tickPoll();
  await h.fire("jb:workflow:changed");
  await h.fireWindow("online");
  await h.tickPoll();
  return transitions(h).map((p) => p.role.title);
}

describe("address-only owner tag: a silent refresh while the first token's hash is pending", () => {
  for (const first of ["the refreshed token's hash", "the first token's hash"]) {
    it(`the refresh brings B's token; ${first} lands first: A's move is never posted, drawn or adopted for B, and is deleted`, async () => {
      const { h, digest: hashA } = addressOnlyPage();
      await h.signIn("tok-a");
      await queueMove(h);
      const hashB = heldDigest(h);
      await silentRefresh(h, "tok-b");
      assert.deepEqual(await pollEverything(h), [], "not posted in B's token window");
      assert.equal(h.workflow().statusFor(h.jobs()[indexOf(h, GROWTH)]).queued, false, "not drawn as queued");
      if (first === "the refreshed token's hash") {
        hashB.open();
        await h.settle();
        assert.equal(owner(h).current(), B_TAG);
        assert.equal(outboxOwners(h).length, 1, "kept, unread, while A's own answer is on its way");
        assert.match(outboxOwners(h)[0], /^s:/);
        assert.deepEqual(await pollEverything(h), [], "B is named: still not posted");
        hashA.open();
        await h.settle();
      } else {
        hashA.open();
        await h.settle();
        assert.deepEqual(outboxOwners(h), [A_TAG], "named A's by its own token's answer, unread");
        assert.equal(owner(h).known(), false);
        assert.deepEqual(await pollEverything(h), []);
        hashB.open();
        await h.settle();
        assert.equal(owner(h).current(), B_TAG);
      }
      assert.deepEqual(await pollEverything(h), [], "A's move is never posted in B's session");
      assert.deepEqual(outboxOwners(h), [], "and deleted once both answers are in");
    });

    it(`the refresh brings A's token again; ${first} lands first: A's move is kept and posted exactly once`, async () => {
      const { h, digest: hashA } = addressOnlyPage();
      await h.signIn("tok-a");
      await queueMove(h);
      const hashA2 = heldDigest(h);
      await silentRefresh(h, "tok-a2");
      assert.deepEqual(await pollEverything(h), [], "unread until the refreshed token is named");
      const order = first === "the refreshed token's hash" ? [hashA2, hashA] : [hashA, hashA2];
      for (const hash of order) {
        hash.open();
        await h.settle();
      }
      assert.equal(owner(h).current(), A_TAG);
      assert.deepEqual(await pollEverything(h), ["Growth Analyst"], "posted once");
      assert.deepEqual(await pollEverything(h), ["Growth Analyst"], "and only once");
      assert.deepEqual(outboxOwners(h), []);
    });
  }

  it("the first token's hash rejects after the refresh: its move is deleted, not adopted by the refreshed token's account", async () => {
    const h = signOutWall();
    h.net.userinfo = "no-sub";
    const held = gate();
    h.ctx.crypto.subtle = { digest: async () => { await held.promise; throw new Error("OperationError"); } };
    await h.signIn("tok-a");
    await queueMove(h);
    answeringDigest(h);
    await silentRefresh(h, "tok-a2");
    assert.equal(owner(h).current(), A_TAG, "the refreshed token is named");
    assert.equal(outboxOwners(h).length, 1, "the first token's move waits for its own answer");
    held.open();
    await h.settle();
    assert.deepEqual(outboxOwners(h), [], "Google's answer could not name the first token: not provably A's");
    assert.deepEqual(await pollEverything(h), []);
  });

  it("a reload after the first token was named but before the refreshed one: A's move stays hidden through a failed userinfo, and posts once when A is named", async () => {
    const { h, digest: hashA } = addressOnlyPage();
    await h.signIn("tok-a");
    await queueMove(h);
    heldDigest(h); // the refreshed token's hash never lands on this page
    await silentRefresh(h, "tok-a2");
    hashA.open();
    await h.settle();
    assert.deepEqual(outboxOwners(h), [A_TAG], "named A's by its own token's answer");
    h.net.userinfo = "down"; // the same Google for the reloaded page: its userinfo fails
    const reloaded = signOutWall({ from: h, reload: true });
    answeringDigest(reloaded);
    await reloaded.settle();
    assert.equal(reloaded.auth.getAccessToken(), "tok-a2");
    assert.deepEqual(await pollEverything(reloaded), [], "unread: the reloaded token is not named yet");
    assert.deepEqual(outboxOwners(reloaded), [A_TAG], "and NOT deleted by a network blip");
    reloaded.net.userinfo = "no-sub";
    await silentRefresh(reloaded, "tok-a2");
    await reloaded.settle();
    assert.equal(owner(reloaded).current(), A_TAG);
    assert.deepEqual(await pollEverything(reloaded), ["Growth Analyst"], "posted once when Google names A");
  });

  it("a reload after the refresh, the first token's hash still pending: the first token's move is not adopted on the new page", async () => {
    const { h } = addressOnlyPage();
    await h.signIn("tok-a");
    await queueMove(h);
    heldDigest(h);
    await silentRefresh(h, "tok-b");
    const reloaded = await nextPage(h, "tok-b", { reload: true });
    assert.equal(reloaded.auth.getAccessToken(), "tok-b");
    assert.equal(owner(reloaded).current(), B_TAG);
    assert.deepEqual(transitions(reloaded), [], "never posted for B");
    assert.deepEqual(outboxOwners(reloaded), [], "deleted at B's naming");
  });
});

describe("the same refresh order with an account id (userinfo itself on its way)", () => {
  it("A's userinfo is held, a move waits, the refresh brings B's token: A's move is not posted or adopted for B; A's late answer deletes it", async () => {
    const h = signOutWall();
    const answerA = gate();
    h.net.holdUserinfo = answerA.promise;
    await h.signIn("tok-a");
    await queueMove(h);
    h.net.holdUserinfo = null;
    await silentRefresh(h, "tok-b");
    await h.settle();
    assert.equal(owner(h).current(), "a:104200000000000000002", "B is named");
    assert.deepEqual(await pollEverything(h), [], "A's move is not posted in B's session");
    assert.equal(outboxOwners(h).length, 1, "kept, unread, while A's answer is on its way");
    answerA.open();
    await h.settle();
    assert.deepEqual(await pollEverything(h), []);
    assert.deepEqual(outboxOwners(h), [], "named A's, and B is signed in: deleted");
  });

  it("userinfo answers 401 for the first token and the refresh brings B's: the 401 names nobody, so B adopts nothing", async () => {
    const h = signOutWall();
    const realFetch = h.ctx.fetch;
    const expired = gate();
    let first = true;
    h.ctx.fetch = async (url, options) => {
      if (first && /userinfo/.test(String(url))) {
        first = false;
        await expired.promise;
        return { ok: false, status: 401, json: async () => ({}) };
      }
      return realFetch(url, options);
    };
    await h.signIn("tok-a");
    await queueMove(h);
    // Google answers the first token's userinfo with 401; auth-session refreshes and asks again.
    expired.open();
    await h.settle();
    h.gis.config.callback({ access_token: "tok-b", expires_in: 3600, scope: SCOPES });
    await h.settle();
    await h.settle();
    assert.equal(h.auth.getAccessToken(), "tok-b");
    assert.equal(owner(h).current(), "a:104200000000000000002");
    assert.deepEqual(await pollEverything(h), [], "the first token's move is never posted in B's session");
    assert.deepEqual(outboxOwners(h), [], "nor kept for B");
  });

  it("a session never named (userinfo down) is refreshed to B: its move is not posted or adopted for B", async () => {
    const h = signOutWall();
    h.net.userinfo = "down";
    await h.signIn("tok-a");
    await queueMove(h);
    h.net.userinfo = "up";
    await silentRefresh(h, "tok-b");
    await h.settle();
    assert.equal(owner(h).current(), "a:104200000000000000002");
    assert.deepEqual(await pollEverything(h), [], "not posted for B");
    assert.deepEqual(outboxOwners(h), [], "deleted");
  });
});

/* ------------------------------------------------------------------ */
/* A token Google cannot name (userinfo down or 401, the address hash
   rejected) after it had named the account in this sign-in. The records
   that token's window wrote wait, unread, for the account named before
   it: theirs again when Google names the same account for a later token,
   deleted when it names another. Before this, the next refresh's naming
   deleted them even for the same account (a network blip on an hourly
   refresh lost the hour's queued moves). */

const ID_A = "a:104200000000000000001";
const ID_B = "a:104200000000000000002";

/** Google answers the next userinfo question with 401 once `answer.open()` is called. */
function expireNextUserinfo(h) {
  const realFetch = h.ctx.fetch;
  const answer = gate();
  let armed = true;
  h.ctx.fetch = async (url, options) => {
    if (armed && /userinfo/.test(String(url))) {
      armed = false;
      await answer.promise;
      return { ok: false, status: 401, json: async () => ({}) };
    }
    return realFetch(url, options);
  };
  return answer;
}

/** A signed in, Google named A by account id; then an hourly refresh whose userinfo fails, and a move in that hour. */
async function namedThenBlip(token = "tok-a") {
  const h = signOutWall();
  await h.signIn("tok-a");
  await h.settle();
  assert.equal(owner(h).current(), ID_A, "A is named");
  h.net.userinfo = "down";
  await silentRefresh(h, token);
  await h.settle();
  assert.equal(owner(h).remembered(), ID_A, "the refreshed token is unconfirmed");
  await queueMove(h);
  assert.match(outboxOwners(h)[0], /^s:/, "the hour's move is kept under the window's own tag");
  h.net.userinfo = "up";
  return h;
}

describe("a token Google cannot name after it had named the account in this sign-in", () => {
  it("userinfo down on an hourly refresh, a move queued, the next refresh is named A: the move is kept and posted exactly once", async () => {
    const h = await namedThenBlip();
    await silentRefresh(h, "tok-a2");
    await h.settle();
    assert.equal(owner(h).current(), ID_A);
    assert.deepEqual(outboxOwners(h), [ID_A], "kept as A's");
    assert.deepEqual(await pollEverything(h), ["Growth Analyst"], "posted once");
    assert.deepEqual(await pollEverything(h), ["Growth Analyst"], "and only once");
    assert.deepEqual(outboxOwners(h), []);
  });

  it("the same hour, the next refresh is named B: the move is never posted, drawn or adopted for B, and is deleted", async () => {
    const h = await namedThenBlip();
    await silentRefresh(h, "tok-b");
    await h.settle();
    assert.equal(owner(h).current(), ID_B);
    assert.deepEqual(await pollEverything(h), [], "not posted for B");
    assert.equal(h.workflow().statusFor(h.jobs()[indexOf(h, GROWTH)]).queued, false, "not drawn as queued");
    assert.deepEqual(outboxOwners(h), [], "deleted");
  });

  it("two blips in a row: the move waits through the second failed naming, and is posted once when A is named", async () => {
    const h = await namedThenBlip();
    h.net.userinfo = "down";
    await silentRefresh(h, "tok-a2");
    await h.settle();
    assert.deepEqual(await pollEverything(h), [], "unread while nothing is named");
    assert.equal(outboxOwners(h).length, 1, "and kept");
    h.net.userinfo = "up";
    await silentRefresh(h, "tok-a");
    await h.settle();
    assert.equal(owner(h).current(), ID_A);
    assert.deepEqual(await pollEverything(h), ["Growth Analyst"]);
    assert.deepEqual(outboxOwners(h), []);
  });

  for (const [who, token, tag] of [["A", "tok-a2", ID_A], ["B", "tok-b", ID_B]]) {
    it(`a reload while the next refresh's answer is on its way, the reload named ${who}: the move is ${who === "A" ? "posted once" : "deleted, never posted"}`, async () => {
      const h = await namedThenBlip();
      const answer = gate();
      h.net.holdUserinfo = answer.promise;
      await silentRefresh(h, token);
      h.net.holdUserinfo = null;
      const reloaded = await nextPage(h, token, { reload: true });
      assert.equal(reloaded.auth.getAccessToken(), token);
      assert.equal(owner(reloaded).current(), tag);
      if (who === "A") {
        assert.equal(transitions(reloaded).length, 1, "posted once for A after the reload");
      } else {
        assert.equal(transitions(reloaded).length, 0, "never posted for B");
      }
      assert.deepEqual(outboxOwners(reloaded), []);
    });
  }

  for (const [who, token, tag] of [["A", "tok-a2", ID_A], ["B", "tok-b", ID_B]]) {
    it(`userinfo answers 401 for an hourly refresh's token, the refresh after it brings ${who}: the move is ${who === "A" ? "posted once" : "never posted, and deleted"}`, async () => {
      const h = signOutWall();
      await h.signIn("tok-a");
      await h.settle();
      assert.equal(owner(h).current(), ID_A);
      const expired = expireNextUserinfo(h);
      await silentRefresh(h, "tok-a");
      await queueMove(h);
      expired.open(); // auth-session refreshes on the 401 and asks again
      await h.settle();
      h.gis.config.callback({ access_token: token, expires_in: 3600, scope: SCOPES });
      await h.settle();
      await h.settle();
      assert.equal(owner(h).current(), tag);
      assert.deepEqual(await pollEverything(h), who === "A" ? ["Growth Analyst"] : []);
      assert.deepEqual(outboxOwners(h), []);
    });
  }

  for (const late of ["fails", "names A"]) {
    it(`the hourly refresh's own answer is late and ${late} after the next refresh was named A: the move is posted once`, async () => {
      const h = signOutWall();
      await h.signIn("tok-a");
      await h.settle();
      const first = gate();
      h.net.holdUserinfo = first.promise;
      await silentRefresh(h, "tok-a");
      await queueMove(h);
      h.net.holdUserinfo = null;
      await silentRefresh(h, "tok-a2");
      await h.settle();
      assert.equal(owner(h).current(), ID_A);
      assert.deepEqual(await pollEverything(h), [], "unread while its own answer is on its way");
      if (late === "fails") h.net.userinfo = "down";
      first.open();
      await h.settle();
      h.net.userinfo = "up";
      assert.deepEqual(await pollEverything(h), ["Growth Analyst"], "A's, whichever way its answer lands");
      assert.deepEqual(outboxOwners(h), []);
    });
  }

  it("address only: the hourly refresh's hash rejects, a move waits, the next refresh's hash names A: posted once", async () => {
    const h = signOutWall();
    h.net.userinfo = "no-sub";
    answeringDigest(h);
    await h.signIn("tok-a");
    await h.settle();
    assert.equal(owner(h).current(), A_TAG);
    h.ctx.crypto.subtle = { digest: async () => { throw new Error("OperationError"); } };
    await silentRefresh(h, "tok-a");
    await h.settle();
    await queueMove(h);
    answeringDigest(h);
    await silentRefresh(h, "tok-a2");
    await h.settle();
    assert.equal(owner(h).current(), A_TAG);
    assert.deepEqual(await pollEverything(h), ["Growth Analyst"]);
    assert.deepEqual(outboxOwners(h), []);
  });

  it("no account named yet in this sign-in: a 401 for the first token, then A's own refreshed token: the move is deleted (as for B: nothing tells them apart)", async () => {
    const h = signOutWall();
    const expired = expireNextUserinfo(h);
    await h.signIn("tok-a");
    await queueMove(h);
    expired.open();
    await h.settle();
    h.gis.config.callback({ access_token: "tok-a2", expires_in: 3600, scope: SCOPES });
    await h.settle();
    await h.settle();
    assert.equal(owner(h).current(), ID_A);
    assert.deepEqual(await pollEverything(h), [], "not provably A's: the first token was never named and no account came before it");
    assert.deepEqual(outboxOwners(h), []);
  });
});

/** Google answers the next userinfo question as `ident` once `answer.open()` is called. */
function answerNextUserinfoAs(h, ident) {
  const realFetch = h.ctx.fetch;
  const answer = gate();
  let armed = true;
  h.ctx.fetch = async (url, options) => {
    if (armed && /userinfo/.test(String(url))) {
      armed = false;
      await answer.promise;
      return { ok: true, status: 200, json: async () => ident };
    }
    return realFetch(url, options);
  };
  return answer;
}

describe("a reload while an earlier token's own answer is still on its way (C6, ATK1r)", () => {
  it("A named, a refresh whose answer is held and would name B, a move, the next refresh named A, then a reload: the move is not adopted or posted for A", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    await h.settle();
    assert.equal(owner(h).current(), ID_A, "A is named");
    answerNextUserinfoAs(h, { sub: "104200000000000000002", email: "other-b@example.com" });
    await silentRefresh(h, "tok-a");
    await queueMove(h);
    await silentRefresh(h, "tok-a2");
    await h.settle();
    assert.equal(owner(h).current(), ID_A, "the second refresh is named A");
    assert.equal(owner(h).asideTags().length, 0, "a token still waiting for its own answer is not kept for a reload");
    const reloaded = signOutWall({ from: h, reload: true });
    reloaded.net.helper = "up";
    await reloaded.settle();
    await reloaded.tickPoll();
    await reloaded.tickPoll();
    assert.equal(transitions(reloaded).length, 0, "the reload posts nothing of the token Google had not named");
    assert.equal(outboxOwners(reloaded).includes(ID_A), false, "and adopts nothing of it for A");
  });
});
