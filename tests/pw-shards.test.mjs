import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_REPO_ROOT,
  discoverSpecs,
  parseShardSpec,
  planShards,
  readSuiteWeights,
} from "../scripts/pw-shards.mjs";

describe("pw-shards duration-balanced Playwright planner", () => {
  for (const suiteDir of ["tests/e2e-journey", "tests/e2e-visual"]) {
    it(`partitions every ${suiteDir} spec into 3 disjoint balanced shards`, () => {
      const specs = discoverSpecs(DEFAULT_REPO_ROOT, suiteDir);
      assert.ok(specs.length >= 6, `expected specs in ${suiteDir}`);
      const weights = readSuiteWeights(suiteDir);
      const shards = planShards(specs, 3, weights);
      assert.equal(shards.length, 3);
      const flat = shards.flat();
      assert.equal(new Set(flat).size, specs.length);
      assert.deepEqual([...flat].sort(), [...specs].sort());
      for (const s of shards) {
        assert.ok(s.length > 0, `non-empty shard in ${suiteDir}`);
      }
    });
  }

  it("isolates a dominant spec onto its own shard and balances the rest", () => {
    const specs = ["heavy.spec.mjs", "med-a.spec.mjs", "med-b.spec.mjs", "light.spec.mjs"];
    const weights = { "heavy.spec.mjs": 300, "med-a.spec.mjs": 100, "med-b.spec.mjs": 90, "light.spec.mjs": 20 };
    const shards = planShards(specs, 3, weights);
    assert.deepEqual(shards[0], ["heavy.spec.mjs"]);
    assert.deepEqual(shards.flat().sort(), [...specs].sort());
  });

  it("validates shard bounds strictly", () => {
    assert.deepEqual(parseShardSpec("2/3"), { index: 2, count: 3 });
    assert.throws(() => parseShardSpec("0/3"));
    assert.throws(() => parseShardSpec("4/3"));
    assert.throws(() => parseShardSpec("abc"));
  });
});
