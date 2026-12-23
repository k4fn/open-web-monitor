import test from "node:test";
import assert from "node:assert/strict";
import { cleanUrl, siteHost, detectHumanVerification, verificationGroups, cleanInterval, cleanConcurrency, cleanSiteDelaySeconds, runWithConcurrency, intervalParts, intervalFromParts, intervalLabel, cleanIgnoreSelectors, normalizeText, difference, differenceWithContext, makeExportData, stepUrlNumber } from "./lib.js";

test("web URL only, without fragment", () => {
  assert.equal(cleanUrl("https://example.com/page#part"), "https://example.com/page");
  assert.throws(() => cleanUrl("file:///secret"));
  assert.throws(() => cleanUrl("javascript:alert(1)"));
});

test("interval is an integer from 1 minute to one week", () => {
  assert.equal(cleanInterval("15"), 15);
  assert.throws(() => cleanInterval(0));
  assert.throws(() => cleanInterval(1.5));
  assert.throws(() => cleanInterval(10081));
});

test("interval editor round trips minutes, hours and days", () => {
  for (const minutes of [1, 15, 60, 90, 1440, 2880, 10080]) {
    const parts = intervalParts(minutes);
    assert.equal(intervalFromParts(parts.value, parts.unit), minutes);
  }
  assert.equal(intervalLabel(1440), "1 日");
  assert.throws(() => intervalFromParts(8, "day"));
  assert.throws(() => intervalFromParts(1.5, "hour"));
});

test("normalization ignores whitespace-only changes", () => {
  assert.equal(normalizeText("  A\n\t B  "), "A B");
});

test("ignored selectors accept multiple lines and reject oversized rules", () => {
  assert.deepEqual(cleanIgnoreSelectors("article header\n.ad\n"), ["article header", ".ad"]);
  assert.deepEqual(cleanIgnoreSelectors([".ad", "  #footer  "]), [".ad", "#footer"]);
  assert.throws(() => cleanIgnoreSelectors(["a".repeat(501)]));
});

test("difference isolates changed middle content", () => {
  assert.deepEqual(difference("Price 100 yen", "Price 120 yen"), { before: "0", after: "2" });
  assert.deepEqual(difference("abc", "abc"), { before: "", after: "" });
  assert.deepEqual(differenceWithContext("Price 100 yen", "Price 120 yen", 10), {
    before: "0",
    after: "2",
    prefix: "Price 1",
    suffix: "0 yen"
  });
  const longCtx = differenceWithContext("A".repeat(60) + "OLD" + "B".repeat(60), "A".repeat(60) + "NEW" + "B".repeat(60), 10);
  assert.equal(longCtx.before, "OLD");
  assert.equal(longCtx.after, "NEW");
  assert.ok(longCtx.prefix.startsWith("…"));
  assert.ok(longCtx.suffix.endsWith("…"));
});

test("all due monitors run within the selected concurrency, including beyond 24", async () => {
  const items = Array.from({ length: 31 }, (_, index) => index);
  const processed = [];
  let active = 0;
  let peak = 0;
  const errors = await runWithConcurrency(items, 3, async item => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    processed.push(item);
    active--;
    if (item === 10) throw new Error("one check failed");
  });
  assert.equal(processed.length, 31);
  assert.equal(peak, 3);
  assert.equal(errors.length, 1);
  assert.equal(cleanConcurrency("4"), 4);
  assert.throws(() => cleanConcurrency(0));
  assert.throws(() => cleanConcurrency(1.5));
  assert.equal(cleanSiteDelaySeconds(0), 0);
  assert.equal(cleanSiteDelaySeconds("10"), 10);
  assert.equal(cleanSiteDelaySeconds(300), 300);
  assert.throws(() => cleanSiteDelaySeconds(-1));
  assert.throws(() => cleanSiteDelaySeconds(1.5));
  assert.throws(() => cleanSiteDelaySeconds(301));
});

test("export keeps notification preferences and defaults older records to on", () => {
  const data = makeExportData([
    { url: "https://a.example/", title: "A", intervalMinutes: 15, enabled: true, notificationsEnabled: false },
    { url: "https://b.example/", title: "B", intervalMinutes: 60, enabled: false }
  ], [{ id: "tag-1", name: "Group" }]);
  assert.equal(data.version, 3);
  assert.equal(data.monitors[0].notificationsEnabled, false);
  assert.equal(data.monitors[1].notificationsEnabled, true);
  assert.deepEqual(data.tags, [{ id: "tag-1", name: "Group" }]);
});

test("detectHumanVerification catches challenge gates without false positives on normal pages", () => {
  assert.equal(siteHost("https://Shop.Example.COM/items/1"), "shop.example.com");
  assert.equal(siteHost("not-a-url"), "");

  assert.ok(detectHumanVerification({
    url: "https://shop.example.com/item/1",
    title: "Just a moment...",
    bodyText: "Checking if the site connection is secure",
    bodyTextLength: 41,
    strongMarkers: ["Cloudflare"],
    hasVisibleCaptchaWidget: true,
    hasPasswordInput: false
  }));

  assert.ok(detectHumanVerification({
    url: "https://shop.example.com/errors/validateCaptcha",
    title: "Robot Check",
    bodyText: "Enter the characters you see below",
    bodyTextLength: 34,
    strongMarkers: [],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  }));

  assert.ok(detectHumanVerification({
    url: "https://shop.example.com/item/2",
    title: "セキュリティ確認",
    bodyText: "人間であることを確認しています。しばらくお待ちください。",
    bodyTextLength: 28,
    strongMarkers: [],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  }));

  assert.ok(detectHumanVerification({
    url: "https://shop.example.com/item/3",
    title: "Verify",
    bodyText: "Please complete the captcha to continue",
    bodyTextLength: 39,
    strongMarkers: [],
    hasVisibleCaptchaWidget: true,
    hasPasswordInput: false
  }));

  const checkingNow = detectHumanVerification({
    url: "https://shop.example.com/item/4",
    title: "Checking now...",
    bodyText: "Checking now... Please wait while we check your browser.",
    bodyTextLength: 56,
    strongMarkers: [],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  });
  assert.equal(checkingNow?.kind, "checking");
  assert.equal(checkingNow?.autoSettle, true);

  const sentinelWaiting = detectHumanVerification({
    url: "https://shop.example.com/threads/test",
    title: "Just a moment...",
    bodyText: "shop.example.com Verification successful Waiting for shop.example.com to respond...",
    bodyTextLength: 83,
    strongMarkers: ["ボット確認"],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  });
  assert.equal(sentinelWaiting?.autoSettle, true);

  const amazonManual = detectHumanVerification({
    url: "https://shop.example.com/errors/validateCaptcha",
    title: "Robot Check",
    bodyText: "Type the characters you see in this image",
    bodyTextLength: 41,
    strongMarkers: ["Amazon CAPTCHA"],
    hasVisibleCaptchaWidget: true,
    hasPasswordInput: false
  });
  assert.equal(amazonManual?.autoSettle, false);

  // Normal long article mentioning Cloudflare and CAPTCHA should not trigger.
  assert.equal(detectHumanVerification({
    url: "https://blog.example.com/security-post",
    title: "Cloudflare と reCAPTCHA の仕組み",
    bodyText: "人間であることを確認する画面について解説します。".repeat(80),
    bodyTextLength: 3200,
    strongMarkers: [],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  }), null);

  // Normal login page with password field and CAPTCHA widget should not trigger.
  assert.equal(detectHumanVerification({
    url: "https://shop.example.com/login",
    title: "ログイン",
    bodyText: "メールアドレスとパスワードを入力してログインしてください。",
    bodyTextLength: 28,
    strongMarkers: [],
    hasVisibleCaptchaWidget: true,
    hasPasswordInput: true
  }), null);

  // Normal short status page should not trigger.
  assert.equal(detectHumanVerification({
    url: "https://status.example.com/",
    title: "Status",
    bodyText: "All systems operational.",
    bodyTextLength: 24,
    strongMarkers: [],
    hasVisibleCaptchaWidget: false,
    hasPasswordInput: false
  }), null);
});

test("verificationGroups aggregates paused monitors by site host and ignores trashed items", () => {
  const groups = verificationGroups([
    { id: "1", url: "https://a.example/p1", pausedReason: "verification", verificationUrl: "https://a.example/p1", verificationDetectedAt: 100, trashedAt: null },
    { id: "2", url: "https://a.example/p2", pausedReason: "verification", verificationUrl: "https://a.example/p2", verificationDetectedAt: 200, trashedAt: null },
    { id: "3", url: "https://a.example/p3", pausedReason: "verification", verificationDetectedAt: 300, trashedAt: 999 },
    { id: "4", url: "https://b.example/p1", pausedReason: "verification", verificationDetectedAt: 500, trashedAt: null },
    { id: "5", url: "https://c.example/p1", pausedReason: null, trashedAt: null }
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].host, "b.example");
  assert.equal(groups[0].count, 1);
  assert.equal(groups[1].host, "a.example");
  assert.equal(groups[1].count, 2);
  assert.equal(groups[1].url, "https://a.example/p2");
});

test("stepping a URL changes only the last number in the path or query", () => {
  assert.equal(stepUrlNumber("https://example.com/list/page-10", 1), "https://example.com/list/page-11");
  assert.equal(stepUrlNumber("https://example.com/v2/page-9/", 1), "https://example.com/v2/page-10/");
  assert.equal(stepUrlNumber("https://example.com/?id=7&page=09", 1), "https://example.com/?id=7&page=10");
  assert.equal(stepUrlNumber("https://example.com/12/%E3%81%82", -1), "https://example.com/11/%E3%81%82");
  assert.equal(stepUrlNumber("https://example.com/page-3#c99", 1), "https://example.com/page-4#c99");
  assert.equal(stepUrlNumber("https://example.com/page-0", -1), null);
  assert.equal(stepUrlNumber("http://127.0.0.1:8080/about", 1), null);
});
