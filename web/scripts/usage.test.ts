// Unit tests for the usage-logging extractors: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTag, extractOptions, idsFromRoute, userAgentFamily } from "../src/lib/usage/extract.ts";

test("records field names and op names, never content", () => {
  const url = new URL("https://x/api/stories/1/edit?dry_run=1");
  const opts = extractOptions(url, {
    ops: [
      { op: "add_text", text: "secret lyric line here", style: "highlight" },
      { op: "set_transition", item_id: "a", transition_in: { type: "zoom" } },
      { op: "set_crop", crop: { x: 0.1 } },
    ],
    base_revision: 3,
    lyrics: "never store these words",
  });
  assert.deepEqual(opts.ops, ["add_text", "set_transition", "set_crop"]);
  assert.deepEqual(opts.body_keys, ["ops", "base_revision", "lyrics"]);
  assert.deepEqual(opts.query_keys, ["dry_run"]);
  assert.equal(opts.values?.["ops.style"], "highlight");
  const dump = JSON.stringify(opts);
  assert.ok(!dump.includes("secret lyric"));
  assert.ok(!dump.includes("never store"));
});

test("search text is not kept, only that q was used", () => {
  const opts = extractOptions(new URL("https://x/api/search?q=my+private+thing&limit=5"), undefined);
  assert.deepEqual(opts.query_keys, ["q", "limit"]);
  assert.equal(opts.values, undefined);
  assert.ok(!JSON.stringify(opts).includes("private"));
});

test("allow-listed labels keep their value, prose does not", () => {
  const opts = extractOptions(new URL("https://x/api/clips/1/analyze"), {
    variant: "editorial",
    style: "this is a long sentence pretending to be a style value",
  });
  assert.deepEqual(opts.values, { variant: "editorial" });
});

test("ids are named after their path segment", () => {
  assert.deepEqual(idsFromRoute("/api/stories/[id]/edit", { id: "s1" }), { story: "s1" });
  assert.deepEqual(idsFromRoute("/api/clips/[id]", { id: "c1" }), { clip: "c1" });
  assert.deepEqual(idsFromRoute("/api/catalog/songs/[id]/angles", { id: "k1" }), { catalog_song: "k1" });
  assert.deepEqual(idsFromRoute("/api/librarian/runs/[id]/review", { id: "r1" }), { librarian_run: "r1" });
  assert.equal(idsFromRoute("/api/search", {}), undefined);
});

test("user agent family and tag cleaning", () => {
  assert.equal(userAgentFamily("curl/8.5.0"), "curl");
  assert.equal(userAgentFamily("python-httpx/0.27"), "python-httpx");
  assert.equal(userAgentFamily("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)"), "browser-mobile");
  assert.equal(userAgentFamily(null), null);
  assert.equal(cleanTag("claude-code <script>", 60), "claude-codescript");
  assert.equal(cleanTag("", 60), null);
});
