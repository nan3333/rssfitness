import test from "node:test";
import assert from "node:assert/strict";
import { needsPrivacy } from "../packages/reader-core/privacy.js";
import { exportable, normalizeLibrary } from "../src/reader-model.js";
import { layoutPayload, move, ordered } from "../src/sidebar.js";

test("subscriber links do not enter public exports", () => {
  for (const link of [
    "www.patreon.com/rss/creator?auth=example",
    "https://example.org/feed?access_token=a",
    "https://feeds.example.org/test?token=a",
    "https://patreon.com/rss/show",
  ])
    assert.equal(needsPrivacy(link), true);
  assert.equal(needsPrivacy("https://example.org/feed?format=rss"), false);
  const regular = { url: "https://example.org/feed" };
  assert.deepEqual(
    exportable([
      regular,
      { url: "https://example.org/p", privateFeed: true },
      {
        url: "pro:public:one",
        pro: { kind: "public" },
        sourceUrl: "https://www.patreon.com/rss/p?auth=example",
      },
    ]),
    [regular],
  );
});

test("folder order, moves and synced positions survive a library round trip", () => {
  const lib = {
    folders: [{ id: 1, name: "Music" }],
    feeds: ["a", "b", "c"].map((id, i) => ({
      feed_id: id,
      kind: i === 1 ? "private" : "public",
      folder_id: i < 2 ? 1 : null,
      display_title: id,
      items: [],
    })),
  };
  const before = ordered(normalizeLibrary(lib, "account"));
  const [c, a, b] = before;
  assert.deepEqual(
    move(before, "g:Music", c.url, "before").map((f) => f.title),
    ["a", "b", "c"],
  );
  let moved = move(before, c.url, "g:Music", "inside");
  moved = move(moved, c.url, a.url, "before");
  moved = move(moved, b.url, "root", "after");
  const local = {
    url: "https://host.test/rss?auth=secret",
    folder: "",
    title: "local",
  };
  const layout = layoutPayload([...before, local], [local, ...moved]);
  assert.deepEqual(layout, [
    { id: "c", kind: "public", previous: "", folder: "Music" },
    { id: "a", kind: "public" },
    { id: "b", kind: "private", previous: "Music", folder: "" },
  ]);
  lib.sidebarOrder = layout.map((o) => o.id);
  lib.feeds[2].folder_id = 1;
  lib.feeds[1].folder_id = null;
  assert.deepEqual(
    ordered(normalizeLibrary(lib, "account")).map((f) => f.title),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    ordered([
      ...normalizeLibrary(lib, "account"),
      { ...local, sidebarIndex: 2 },
    ]).map((f) => f.title),
    ["c", "a", "local", "b"],
  );
});
