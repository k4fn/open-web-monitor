import test from "node:test";
import assert from "node:assert/strict";
import { visibleMonitorsForView, openMonitorLinks, selectableMonitorIds, monitorHosts, planBookmarks, pickBookmarkFolder } from "./watchlist.js";

test("visible links follow the current screen and search", () => {
  const items = [
    { id: "a", title: "Alpha", url: "https://a.example/", status: "ok", history: [{ read: false }], tagIds: ["t"], createdAt: 1 },
    { id: "b", title: "Beta", url: "https://b.example/", status: "error", history: [], tagIds: ["t"], createdAt: 2 },
    { id: "c", title: "Gamma", url: "https://c.example/", status: "error", history: [], tagIds: [], trashedAt: 3, createdAt: 3 },
    { id: "d", title: "Delta", url: "https://d.example/", status: "ok", history: [{ read: true }], tagIds: [], createdAt: 4 }
  ];
  const ids = (view, extra = {}) => visibleMonitorsForView(items, { view, ...extra }).map(item => item.id);
  assert.deepEqual(ids("all"), ["d", "b", "a"]);
  assert.deepEqual(ids("unread"), ["a"]);
  assert.deepEqual(ids("unread", { recentlyRead: new Set(["d"]) }), ["d", "a"]);
  assert.deepEqual(ids("error"), ["b"]);
  assert.deepEqual(ids("trash"), ["c"]);
  assert.deepEqual(ids("tag", { selectedTag: "t" }), ["b", "a"]);
  assert.deepEqual(ids("all", { query: "Beta" }), ["b"]);
  assert.deepEqual(selectableMonitorIds(visibleMonitorsForView(items, { view: "all", query: "Beta" })), ["b"]);
  assert.deepEqual(selectableMonitorIds(visibleMonitorsForView(items, { view: "trash" })), ["c"]);
});

test("open all continues after a failed tab and only marks opened unread links", async () => {
  const items = [
    { id: "a", url: "https://a.example/", history: [{ read: false }] },
    { id: "b", url: "https://b.example/", history: [{ read: false }] },
    { id: "c", url: "https://c.example/", history: [{ read: true }] }
  ];
  const opened = [], read = [], faded = [];
  const result = await openMonitorLinks(items, {
    async createTab(url) {
      if (url.includes("b.example")) throw new Error("blocked");
      opened.push(url);
    },
    async markRead(id) { read.push(id); },
    onOpened(item) { faded.push(item.id); }
  });
  assert.deepEqual(opened, ["https://a.example/", "https://c.example/"]);
  assert.deepEqual(read, ["a"]);
  assert.deepEqual(faded, ["a", "c"]);
  assert.deepEqual(result, { opened: 2, failed: 1, readFailed: 0 });
});

test("host and status filters, verification view, and new sort modes work as expected", () => {
  const items = [
    { id: "1", title: "Zeta", url: "https://shop.example/1", enabled: true, status: "ok", history: [{ read: false, at: 10 }, { read: false, at: 5 }], createdAt: 1 },
    { id: "2", title: "Alpha", url: "https://shop.example/2", enabled: false, pausedReason: "verification", status: "verification", history: [], createdAt: 2 },
    { id: "3", title: "Beta", url: "https://blog.example/1", enabled: false, status: "ok", history: [{ read: false, at: 20 }], createdAt: 3 },
    { id: "4", title: "Trashed", url: "https://blog.example/2", enabled: true, status: "ok", history: [], trashedAt: 99, createdAt: 4 }
  ];
  assert.deepEqual(monitorHosts(items), [
    { host: "shop.example", count: 2 },
    { host: "blog.example", count: 1 }
  ]);
  const ids = (opts) => visibleMonitorsForView(items, opts).map(item => item.id);
  assert.deepEqual(ids({ view: "verification" }), ["2"]);
  assert.deepEqual(ids({ view: "all", hostFilter: "shop.example" }), ["1", "2"]);
  assert.deepEqual(ids({ view: "all", statusFilter: "active" }), ["1"]);
  assert.deepEqual(ids({ view: "all", statusFilter: "paused" }), ["3"]);
  assert.deepEqual(ids({ view: "all", statusFilter: "verification" }), ["2"]);
  assert.deepEqual(ids({ view: "all", sort: "host" }), ["3", "2", "1"]);
  assert.deepEqual(ids({ view: "all", sort: "unread" }), ["1", "3", "2"]);
});

test("bookmarking skips URLs that exist in any folder or twice in the selection", () => {
  const tree = [{ id: "0", title: "", children: [
    { id: "1", parentId: "0", title: "バー", children: [
      { id: "5", parentId: "1", title: "仕事", children: [{ id: "6", parentId: "5", title: "A", url: "https://EXAMPLE.com" }] },
      { id: "7", parentId: "1", title: "節", url: "https://example.com/b#part" }
    ] },
    { id: "9", parentId: "0", title: "管理", unmodifiable: "managed", children: [{ id: "10", parentId: "9", title: "C", url: "https://example.com/c" }] }
  ] }];
  const plan = planBookmarks(["https://example.com/", "https://example.com/b", "https://example.com/b", "https://example.com/c"].map(url => ({ title: "T", url })), tree);
  assert.deepEqual(plan.add, [{ title: "T", url: "https://example.com/b" }]);
  assert.equal(plan.skipped, 3);
  assert.deepEqual(plan.folders.map(folder => folder.path), ["バー", "バー / 仕事"]);
});

test("the bookmark folder falls back when the remembered one is gone", () => {
  const folders = [{ id: "1" }, { id: "2", type: "other" }, { id: "3" }];
  assert.equal(pickBookmarkFolder(folders, "3").id, "3");
  assert.equal(pickBookmarkFolder(folders, "deleted").id, "2");
  assert.equal(pickBookmarkFolder([{ id: "1" }]).id, "1");
  assert.throws(() => pickBookmarkFolder([]));
});
