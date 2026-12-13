import test from "node:test";
import assert from "node:assert/strict";

test("human verification supports toggle setting, auto-settle loading redirects, same-site pause, and clean resume", async () => {
  globalThis.__openWebMonitorTimings = {
    tabSettleMs: 10,
    selectorWaitMs: 40,
    challengeWaitMs: 300,
    challengePollMs: 30
  };
  const values = new Map();
  let handler;
  let notificationClicked;
  const notifications = [];
  const clearedNotifications = [];
  const openedTabs = [];
  let tabId = 0;
  const tabUrls = new Map();
  const tabUpdatedListeners = new Set();
  let badge = { text: "", color: "" };
  let challengeHosts = new Set();
  let scriptSequence = [];
  let simulateRedirectOnNextGet = false;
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
      onUpdated: {
        addListener(fn) { tabUpdatedListeners.add(fn); },
        removeListener(fn) { tabUpdatedListeners.delete(fn); }
      },
      onRemoved: emptyEvent(),
      async create(options) {
        const id = ++tabId;
        tabUrls.set(id, options.url);
        openedTabs.push(options);
        return { id };
      },
      async get(id) {
        if (simulateRedirectOnNextGet) {
          simulateRedirectOnNextGet = false;
          setTimeout(() => {
            for (const fn of tabUpdatedListeners) fn(id, { status: "complete" });
          }, 15);
          return { id, status: "loading" };
        }
        return { id, status: "complete" };
      },
      async remove() {}
    },
    scripting: {
      async executeScript(injection) {
        if (injection.files) return [];
        const url = tabUrls.get(injection.target.tabId);
        const host = new URL(url).hostname;
        if (scriptSequence.length) {
          const step = scriptSequence.shift();
          if (step.redirectNext) simulateRedirectOnNextGet = true;
          if (step.throwError) throw new Error(step.throwError);
          return [{ result: step.result }];
        }
        if (challengeHosts.has(host)) {
          return [{
            result: {
              ok: true,
              page: { text: "Verify you are human", title: "Just a moment..." },
              challenge: {
                url,
                title: "Just a moment...",
                bodyText: "Verify you are human by completing the action below.",
                bodyTextLength: 52,
                strongMarkers: ["ボット確認"],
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

  assert.deepEqual((await request("getCapabilities")).value, { protocol: 5 });
  assert.equal((await request("getVerificationPauseEnabled")).value, true);

  const siteA1 = (await request("create", { monitor: { url: "https://shop.example/item/1", title: "Item 1", selector: ".price", notificationsEnabled: false } })).value;
  const siteA2 = (await request("create", { monitor: { url: "https://shop.example/item/2", title: "Item 2" } })).value;
  const siteAManual = (await request("create", { monitor: { url: "https://shop.example/item/3", title: "Item 3", enabled: false } })).value;
  const siteB = (await request("create", { monitor: { url: "https://other.example/news", title: "News" } })).value;

  // Baseline check succeeds on active monitors.
  await request("check", { id: siteA1.id });
  await request("check", { id: siteA2.id });
  assert.equal((await request("list")).value.find(item => item.id === siteA1.id).text, "normal content for https://shop.example/item/1");

  // Multi-step loading ("Checking now..." -> "Verification successful / Waiting..." -> redirect -> real site)
  // completes without pausing or notifying, even when a selector is missing on the loading page.
  scriptSequence = [
    {
      result: {
        ok: false,
        message: "監視対象が見つかりません: .price",
        challenge: {
          url: "https://shop.example/item/1",
          title: "Checking now...",
          bodyText: "Checking now... Please wait.",
          bodyTextLength: 28,
          strongMarkers: [],
          hasVisibleCaptchaWidget: false,
          hasPasswordInput: false
        }
      }
    },
    {
      redirectNext: true,
      result: {
        ok: false,
        message: "監視対象が見つかりません: .price",
        challenge: {
          url: "https://shop.example/item/1",
          title: "Just a moment...",
          bodyText: "Verification successful. Waiting for shop.example to respond...",
          bodyTextLength: 63,
          strongMarkers: ["ボット確認"],
          hasVisibleCaptchaWidget: false,
          hasPasswordInput: false
        }
      }
    },
    {
      result: {
        ok: true,
        page: { text: "updated price 1200 yen", title: "Item 1" },
        challenge: {
          url: "https://shop.example/item/1",
          title: "Item 1",
          bodyText: "updated price 1200 yen",
          bodyTextLength: 22,
          strongMarkers: [],
          hasVisibleCaptchaWidget: false,
          hasPasswordInput: false
        }
      }
    }
  ];
  const autoPassed = await request("check", { id: siteA1.id });
  assert.equal(autoPassed.value.status, "ok");
  assert.equal(autoPassed.value.enabled, true);
  assert.equal(autoPassed.value.text, "updated price 1200 yen");
  assert.equal(notifications.length, 0);

  // Turning the setting OFF disables verification detection, pausing, and notifications.
  assert.equal((await request("setVerificationPauseEnabled", { enabled: false })).value, false);
  assert.equal((await request("getVerificationPauseEnabled")).value, false);
  challengeHosts.add("shop.example");
  const uncheckedWhenOff = await request("check", { id: siteA2.id });
  assert.equal(uncheckedWhenOff.value.status, "ok");
  assert.equal(uncheckedWhenOff.value.enabled, true);
  assert.equal(uncheckedWhenOff.value.pausedReason, null);
  assert.equal(notifications.filter(item => item.id.startsWith("verify:")).length, 0);

  // Re-enabling the setting restores pausing & notification when verification persists past settle window.
  assert.equal((await request("setVerificationPauseEnabled", { enabled: true })).value, true);
  const paused = await request("check", { id: siteA1.id });
  assert.equal(paused.value.enabled, false);
  assert.equal(paused.value.pausedReason, "verification");
  assert.equal(paused.value.status, "verification");
  assert.equal(paused.value.text, "updated price 1200 yen");

  const listAfterPause = (await request("list")).value;
  const sibling = listAfterPause.find(item => item.id === siteA2.id);
  const manual = listAfterPause.find(item => item.id === siteAManual.id);
  const other = listAfterPause.find(item => item.id === siteB.id);
  assert.equal(sibling.enabled, false);
  assert.equal(sibling.pausedReason, "verification");
  assert.equal(manual.enabled, false);
  assert.equal(manual.pausedReason, null);
  assert.equal(other.enabled, true);
  assert.equal(other.pausedReason, null);

  const verifyNotifications = notifications.filter(item => item.id.startsWith("verify:"));
  assert.equal(verifyNotifications.length, 1);
  assert.ok(verifyNotifications[0].id.startsWith("verify:" + siteA1.id + ":"));
  assert.match(verifyNotifications[0].title, /shop\.example/);
  assert.match(verifyNotifications[0].message, /2 件/);
  assert.equal(verifyNotifications[0].requireInteraction, true);

  // Clicking the verification notification opens the verification page in an active tab.
  const tabsBeforeClick = openedTabs.length;
  notificationClicked(verifyNotifications[0].id);
  for (let i = 0; i < 20; i++) {
    if (openedTabs.length > tabsBeforeClick) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(openedTabs.at(-1), { url: "https://shop.example/item/1", active: true });
  assert.deepEqual(clearedNotifications, [verifyNotifications[0].id]);

  // Mark unread change history read so we can verify the badge shows "!" for verification pause and clears on resume.
  await request("markRead", { id: siteA1.id });
  await request("markRead", { id: siteA2.id });
  assert.equal(badge.text, "!");
  assert.equal(badge.color, "#d97706");

  // Resume only verification-paused monitors for shop.example, leaving manually paused ones paused.
  const resumed = await request("resumeVerification", { host: "shop.example" });
  assert.deepEqual(resumed.value, { resumed: 2 });
  const listAfterResume = (await request("list")).value;
  assert.equal(listAfterResume.find(item => item.id === siteA1.id).enabled, true);
  assert.equal(listAfterResume.find(item => item.id === siteA1.id).pausedReason, null);
  assert.equal(listAfterResume.find(item => item.id === siteA2.id).enabled, true);
  assert.equal(listAfterResume.find(item => item.id === siteAManual.id).enabled, false);
  assert.equal(badge.text, "");

  // Batch check skips same-site sibling after verification pause without opening another tab for shop.example.
  await request("setScanConcurrency", { count: 1 });
  const verifyCountBeforeBatch = notifications.filter(item => item.id.startsWith("verify:")).length;
  const openedUrlsBeforeBatch = openedTabs.length;
  await request("startBatch", { scope: "all" });
  let job;
  for (let i = 0; i < 60; i++) {
    job = (await request("getBatchJob")).value;
    if (job.status === "done") break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(job.status, "done");
  assert.equal(job.done, 3);
  assert.equal(notifications.filter(item => item.id.startsWith("verify:")).length - verifyCountBeforeBatch, 1);
  const batchOpenedUrls = openedTabs.slice(openedUrlsBeforeBatch).map(tab => tab.url);
  assert.equal(batchOpenedUrls.filter(url => url.startsWith("https://shop.example/")).length, 1);
  assert.equal(batchOpenedUrls.filter(url => url.startsWith("https://other.example/")).length, 1);

  // Concurrent checks hitting verification on the same host only emit one notification.
  await request("resumeVerification", { host: "shop.example" });
  await request("setScanConcurrency", { count: 2 });
  const verifyCountBeforeConcurrent = notifications.filter(item => item.id.startsWith("verify:")).length;
  await Promise.all([request("check", { id: siteA1.id }), request("check", { id: siteA2.id })]);
  assert.equal(notifications.filter(item => item.id.startsWith("verify:")).length - verifyCountBeforeConcurrent, 1);
});
