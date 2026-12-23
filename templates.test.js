import test from "node:test";
import assert from "node:assert/strict";
import { makeExportData } from "./lib.js";

test("templates stay linked to monitors", async () => {
  const values = new Map();
  let handler, page, config, notification;
  const injected = [];
  const event = () => ({ addListener() {}, removeListener() {} });
  globalThis.__openWebMonitorTimings = { tabSettleMs: 0 };
  globalThis.chrome = {
    runtime: { onInstalled: event(), onStartup: event(), onMessage: { addListener(fn) { handler = fn; } } },
    alarms: { onAlarm: event(), async get() { return {}; } },
    notifications: { onClicked: event(), async create(_id, options) { notification = options; } },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    tabs: { onUpdated: event(), onRemoved: event(), async create() { return { id: 1 }; }, async get() { return { id: 1, status: "complete" }; }, async remove() {} },
    scripting: { async executeScript(options) {
      if (options.files) { injected.push(...options.files); return []; }
      if (options.args.length === 1) { config = options.args[0]; return []; }
      return [{ result: { ok: true, page } }];
    } },
    storage: { local: {
      async get(key) { return structuredClone(key === null ? Object.fromEntries(values) : { [key]: values.get(key) }); },
      async set(entries) { for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value)); },
      async remove(key) { values.delete(key); }
    } }
  };
  await import("./background.js?templates");
  const raw = (type, payload = {}) => new Promise(resolve => handler({ type, ...payload }, {}, resolve));
  const request = async (type, payload) => { const result = await raw(type, payload); assert.equal(result.ok, true, result.error); return result.value; };
  const find = async id => (await request("list")).find(item => item.id === id);
  const pageOf = (...texts) => ({ text: texts.join(" "), title: "T", blocks: texts.map(t => ({ t, h: "見出し", k: "text" })) });

  const tag = await request("createTag", { name: "漫画" });
  const template = await request("createTemplate", { template: { name: "記事", host: "https://Example.com/x", selector: ".post", intervalMinutes: 60, tagIds: [tag.id] } });
  assert.equal(template.host, "example.com");
  assert.equal((await raw("createTemplate", { template: { name: "記事" } })).ok, false);

  // The template wins over anything sent alongside it.
  const linked = await request("create", { monitor: { url: "https://example.com/page-100", autoTitle: true, templateId: template.id, selector: ".other" } });
  assert.deepEqual([linked.selector, linked.intervalMinutes, linked.tagIds, linked.title], [".post", 60, [tag.id], "https://example.com/page-100"]);
  const free = await request("create", { monitor: { url: "https://example.com/free", selector: ".mine" } });

  page = pageOf("価格 100", "説明", "在庫 5");
  await request("check", { id: linked.id });
  page = pageOf("価格 120", "説明", "在庫 3");
  const changed = await request("check", { id: linked.id });
  assert.equal(changed.history[0].changeCount, 2);
  assert.match(notification.title, /2 か所の変更/);
  assert.equal((await find(linked.id)).blocks, undefined);
  assert.equal(await request("showChanges", { id: linked.id, entryId: changed.history[0].id }), true);
  assert.equal(config.changes.length, 2);
  assert.ok(injected.includes("highlight.js"));

  // Schedule-only edits keep the baseline; selector edits reset it without losing history.
  assert.equal((await request("updateTemplate", { id: template.id, patch: { intervalMinutes: 30 } })).affected, 1);
  assert.deepEqual([(await find(linked.id)).intervalMinutes, (await find(linked.id)).text], [30, page.text]);
  await request("updateTemplate", { id: template.id, patch: { selector: ".article" } });
  let current = await find(linked.id);
  assert.deepEqual([current.selector, current.text, current.status, current.history.length], [".article", null, "new", 1]);
  assert.equal((await find(free.id)).selector, ".mine");
  page = pageOf("まったく別の内容");
  assert.equal((await request("check", { id: linked.id })).history.length, 1);

  // A verification pause survives a template edit so the site can still be resumed.
  values.set(`monitor:${linked.id}`, { ...values.get(`monitor:${linked.id}`), enabled: false, pausedReason: "verification", status: "verification", error: "x" });
  await request("updateTemplate", { id: template.id, patch: { selector: ".article2" } });
  assert.equal((await find(linked.id)).pausedReason, "verification");
  assert.equal((await request("resumeVerification", { host: "example.com" })).resumed, 1);

  // Locked fields are refused one by one and skipped in bulk; on/off stays individual.
  assert.equal((await raw("update", { id: linked.id, patch: { intervalMinutes: 5 } })).ok, false);
  await request("update", { id: linked.id, patch: { title: "名前", enabled: false } });
  assert.deepEqual(await request("bulkUpdate", { ids: [linked.id, free.id], intervalMinutes: 5 }), { updated: 1, skipped: 1 });
  assert.deepEqual(await request("bulkUpdate", { ids: [linked.id, free.id], enabled: true }), { updated: 2, skipped: 0 });
  assert.equal((await find(linked.id)).intervalMinutes, 30);
  assert.equal((await request("duplicate", { id: linked.id })).templateId, template.id);

  // Export and import restore the link, reuse identical templates and never overwrite different ones.
  const exported = makeExportData(await request("list"), await request("listTags"), await request("listTemplates"));
  await request("import", { items: exported });
  assert.equal((await request("listTemplates")).length, 1);
  assert.equal((await request("list")).filter(item => item.templateId === template.id).length, 4);
  exported.templates[0].selector = ".different";
  await request("import", { items: exported });
  assert.deepEqual((await request("listTemplates")).map(item => item.name), ["記事", "記事 (2)"]);

  await request("deleteTag", { id: tag.id });
  assert.deepEqual((await request("listTemplates"))[0].tagIds, []);

  const fromMonitor = await request("createTemplate", { template: { name: "個別", selector: ".mine", intervalMinutes: 5 }, linkId: free.id });
  assert.equal((await find(free.id)).templateId, fromMonitor.id);
  await request("update", { id: free.id, patch: { templateId: null, selector: ".again" } });
  assert.equal((await find(free.id)).selector, ".again");

  // Bulk apply works across sites, keeps on/off and history, and leaves monitors already using it alone.
  const other = await request("create", { monitor: { url: "https://other.example/a", selector: ".old", enabled: false } });
  const already = await request("create", { monitor: { url: "https://third.example/a", templateId: fromMonitor.id } });
  values.get(`monitor:${already.id}`).text = "baseline";
  values.get(`monitor:${other.id}`).text = "old baseline";
  assert.deepEqual(await request("bulkApplyTemplate", { ids: [free.id, other.id, already.id], templateId: fromMonitor.id }), { updated: 2, unchanged: 1 });
  current = await find(other.id);
  assert.deepEqual([current.templateId, current.selector, current.intervalMinutes, current.enabled, current.text], [fromMonitor.id, ".mine", 5, false, null]);
  assert.equal((await find(already.id)).text, "baseline");
  assert.equal((await raw("bulkApplyTemplate", { ids: [other.id], templateId: "missing" })).ok, false);
  assert.equal((await raw("bulkApplyTemplate", { ids: [], templateId: fromMonitor.id })).ok, false);

  assert.equal((await request("deleteTemplate", { id: template.id })).unlinked, 4);
  current = await find(linked.id);
  assert.deepEqual([current.templateId, current.selector], [null, ".article2"]);
});
