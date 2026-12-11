import test from "node:test";
import assert from "node:assert/strict";

test("human verification pauses same-site monitors, notifies user, skips batch siblings, and resumes cleanly", async () => {
  const values = new Map();
  let handler;
  let notificationClicked;
  const notifications = [];
  const clearedNotifications = [];
  const openedTabs = [];
  let tabId = 0;
  const tabUrls = new Map();
  let badge = { text: "", color: "" };
  let challengeHosts = new Set();
  let transientChallengeRemaining = 0;
  const emptyEvent = () => ({ addListener() {}, removeListener() {} });

  globalThis.chrome = {
    runtime: { onInstalled: emptyEvent(), onStartup: emptyEvent(), getURL(path) { return "chrome-extension://test/" + path; }, onMessage: { addListener(fn) { handler = fn; } } },
    alarms: { onAlarm: emptyEvent(), async get() { return {}; } },
    notifications: {
      onClicked: { addListener(fn) { notificationClicked = fn; } },
      async create(id, options) { notifications.push({ id, ...options }); },
      async clear(id) { clearedNotifications.push(id); }
    },
    action: {
      async setBadgeText({ text }) { badge.text = text; },
      async setBadgeBackgroundColor({ color }) { badge.color = color; }
    },
    tabs: {
      onUpdated: emptyEvent(),
      onRemoved: emptyEvent(),
      async create(options) {
        const id = ++tabId;
        tabUrls.set(id, options.url);
        openedTabs.push(options);
        return { id };
      },
      async get(id) { return { id, status: "complete" }; },
      async remove() {}
    },
    scripting: {
      async executeScript(injection) {
        if (injection.files) return [];
        const url = tabUrls.get(injection.target.tabId);
        const host = new URL(url).hostname;
        if (transientChallengeRemaining > 0) {
          transientChallengeRemaining--;
          return [{
            result: {
              ok: true,
              page: { text: "Just a moment...", title: "Just a moment..." },
              challenge: {
                url,
                title: "Just a moment...",
                bodyText: "Checking if the site connection is secure",
                bodyTextLength: 41,
                strongMarkers: ["Cloudflare"],
                hasVisibleCaptchaWidget: true,
                hasPasswordInput: false
              }
            }
          }];
        }
        if (challengeHosts.has(host)) {
          return [{
            result: {
              ok: true,
              page: { text: "人間であることを確認しています", title: "セキュリティ確認" },
              challenge: {
                url,
                title: "セキュリティ確認",
                bodyText: "人間であることを確認しています",
                bodyTextLength: 16,
                strongMarkers: ["Cloudflare"],
                hasVisibleCaptchaWidget: true,
                hasPasswordInput: false
              }
            }
          }];
        }
        return [{
          result: {
            ok: true,
            page: { text: "normal content for " + url, title: "Normal Page" },
            challenge: {
              url,
              title: "Normal Page",
              bodyText: "normal content for " + url,
              bodyTextLength: 30,
              strongMarkers: [],
              hasVisibleCaptchaWidget: false,
              hasPasswordInput: false
            }
          }
        }];
      }
    },
    storage: {
      local: {
        async get(key) { return key === null ? Object.fromEntries(values) : { [key]: values.get(key) }; },
        async set(entries) { for (const [key, value] of Object.entries(entries)) values.set(key, value); },
        async remove(key) { values.delete(key); }
      }
    }
  };

  await import("./background.js");
  const request = (type, payload = {}) => new Promise(resolve => handler({ type, ...payload }, {}, resolve));

  const siteA1 = (await request("create", { monitor: { url: "https://shop.example/item/1", title: "Item 1", notificationsEnabled: false } })).value;
  const siteA2 = (await request("create", { monitor: { url: "https://shop.example/item/2", title: "Item 2" } })).value;
  const siteAManual = (await request("create", { monitor: { url: "https://shop.example/item/3", title: "Item 3", enabled: false } })).value;
  const siteB = (await request("create", { monitor: { url: "https://other.example/news", title: "News" } })).value;

  // Baseline check succeeds on all active monitors.
  await request("check", { id: siteA1.id });
  await request("check", { id: siteA2.id });
  assert.equal((await request("list")).value.find(item => item.id === siteA1.id).text, "normal content for https://shop.example/item/1");

  // Brief automatic JS challenge that clears on retry should succeed without pausing.
  transientChallengeRemaining = 1;
  const settled = await request("check", { id: siteA1.id });
  assert.equal(settled.value.status, "ok");
  assert.equal(settled.value.enabled, true);
  assert.equal(notifications.length, 0);

  // Persistent human verification pauses all active monitors on shop.example and notifies even if change notifications are off.
  challengeHosts.add("shop.example");
  const paused = await request("check", { id: siteA1.id });
  assert.equal(paused.value.enabled, false);
  assert.equal(paused.value.pausedReason, "verification");
  assert.equal(paused.value.status, "verification");
  assert.equal(paused.value.text, "normal content for https://shop.example/item/1");
  assert.equal(paused.value.history.length, 0);

  const listAfterPause = (await request("list")).value;
  const sibling = listAfterPause.find(item => item.id === siteA2.id);
  const manual = listAfterPause.find(item => item.id === siteAManual.id);
  const other = listAfterPause.find(item => item.id === siteB.id);
  assert.equal(sibling.enabled, false);
  assert.equal(sibling.pausedReason, "verification");
  assert.equal(sibling.status, "verification");
  assert.equal(manual.enabled, false);
  assert.equal(manual.pausedReason, null);
  assert.equal(other.enabled, true);
  assert.equal(other.pausedReason, null);

  assert.equal(notifications.length, 1);
  assert.ok(notifications[0].id.startsWith("verify:" + siteA1.id + ":"));
  assert.match(notifications[0].title, /shop\.example/);
  assert.match(notifications[0].message, /2 件/);
  assert.equal(notifications[0].requireInteraction, true);
  assert.equal(badge.text, "!");
  assert.equal(badge.color, "#d97706");

  // Clicking the verification notification opens the verification page in an active tab.
  const tabsBeforeClick = openedTabs.length;
  notificationClicked(notifications[0].id);
  for (let i = 0; i < 20; i++) {
    if (openedTabs.length > tabsBeforeClick) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(openedTabs.at(-1), { url: "https://shop.example/item/1", active: true });
  assert.deepEqual(clearedNotifications, [notifications[0].id]);

  // Resume only verification-paused monitors for shop.example, leaving manually paused ones paused.
  const resumed = await request("resumeVerification", { host: "shop.example" });
  assert.deepEqual(resumed.value, { resumed: 2 });
  const listAfterResume = (await request("list")).value;
  assert.equal(listAfterResume.find(item => item.id === siteA1.id).enabled, true);
  assert.equal(listAfterResume.find(item => item.id === siteA1.id).pausedReason, null);
  assert.equal(listAfterResume.find(item => item.id === siteA2.id).enabled, true);
  assert.equal(listAfterResume.find(item => item.id === siteA2.id).pausedReason, null);
  assert.equal(listAfterResume.find(item => item.id === siteAManual.id).enabled, false);
  assert.equal(badge.text, "");

  // During a batch check with concurrency 1, hitting verification on the first shop.example monitor skips the sibling without opening another tab for shop.example.
  await request("setScanConcurrency", { count: 1 });
  const notificationsBeforeBatch = notifications.length;
  const openedUrlsBeforeBatch = openedTabs.length;
  await request("startBatch", { scope: "all" });
  let job;
  for (let i = 0; i < 60; i++) {
    job = (await request("getBatchJob")).value;
    if (job.status === "done") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(job.status, "done");
  assert.equal(job.done, 3);
  assert.equal(notifications.length - notificationsBeforeBatch, 1);
  const batchOpenedUrls = openedTabs.slice(openedUrlsBeforeBatch).map(tab => tab.url);
  assert.equal(batchOpenedUrls.filter(url => url.startsWith("https://shop.example/")).length, 1);
  assert.equal(batchOpenedUrls.filter(url => url.startsWith("https://other.example/")).length, 1);

  // Concurrent checks hitting verification on the same host only emit one notification.
  await request("resumeVerification", { host: "shop.example" });
  await request("setScanConcurrency", { count: 2 });
  const notificationsBeforeConcurrent = notifications.length;
  await Promise.all([request("check", { id: siteA1.id }), request("check", { id: siteA2.id })]);
  assert.equal(notifications.length - notificationsBeforeConcurrent, 1);
  const afterConcurrent = (await request("list")).value;
  assert.equal(afterConcurrent.find(item => item.id === siteA1.id).pausedReason, "verification");
  assert.equal(afterConcurrent.find(item => item.id === siteA2.id).pausedReason, "verification");
});
