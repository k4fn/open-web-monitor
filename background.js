import { cleanUrl, siteHost, stepUrlNumber, readableUrl, detectHumanVerification, cleanInterval, cleanConcurrency, cleanSiteDelaySeconds, runWithConcurrency, cleanIgnoreSelectors, normalizeText, differenceWithContext, monitorKey, isMonitorKey, MAX_HISTORY } from "./lib.js";
import { diffBlocks, cleanBlocks, changeSummary, MAX_CHANGES } from "./diff.js";

const ALARM = "scan-due-monitors";
const CHECK_MODE_KEY = "checkMode";
const SCAN_CONCURRENCY_KEY = "scanConcurrency";
const VERIFICATION_PAUSE_KEY = "verificationPauseEnabled";
const SAME_SITE_DELAY_KEY = "sameSiteDelaySeconds";
const CHECK_MODES = new Set(["pinned-tab", "window"]);
const running = new Map();
const TAGS_KEY = "tags";
const BATCH_KEY = "batchCheckJob";
const TEMPLATES_KEY = "templates";
// Settings owned by the template while a monitor is linked to it.
const TEMPLATE_FIELDS = ["selector", "ignoreSelectors", "intervalMinutes", "tagIds", "notificationsEnabled"];
const PROTOCOL_VERSION = 7;
let scanInProgress = false;
let batchInProgress = false;
let activeChecks = 0;
const checkWaiters = [];
let batchProgressWrite = Promise.resolve();
let verificationPauseQueue = Promise.resolve();
const siteChains = new Map();
const siteLastFinishedAt = new Map();

class VerificationRequiredError extends Error {
  constructor(verification) {
    super(verification?.reason || "人間確認ページを検出しました");
    this.name = "VerificationRequiredError";
    this.verification = verification;
  }
}

function clearVerificationPause(monitor) {
  monitor.pausedReason = null;
  monitor.verificationUrl = null;
  monitor.verificationDetectedAt = null;
  if (monitor.status === "verification") {
    monitor.status = monitor.text === null ? "new" : "ok";
    monitor.error = null;
  }
}

async function withCheckSlot(task) {
  const limit = await getScanConcurrency();
  if (activeChecks >= limit) await new Promise(resolve => checkWaiters.push(resolve));
  else activeChecks++;
  try { return await task(); }
  finally {
    const next = checkWaiters.shift();
    if (next) next();
    else activeChecks--;
  }
}


async function ensureAlarm() {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

async function allMonitors() {
  const data = await chrome.storage.local.get(null);
  return Object.entries(data).filter(([key]) => isMonitorKey(key)).map(([, value]) => value);
}

async function getMonitor(id) {
  return (await chrome.storage.local.get(monitorKey(id)))[monitorKey(id)];
}

async function saveMonitor(monitor) {
  await chrome.storage.local.set({ [monitorKey(monitor.id)]: monitor });
  return monitor;
}

async function getCheckMode() {
  const value = (await chrome.storage.local.get(CHECK_MODE_KEY))[CHECK_MODE_KEY];
  return CHECK_MODES.has(value) ? value : "pinned-tab";
}

async function getScanConcurrency() {
  const value = (await chrome.storage.local.get(SCAN_CONCURRENCY_KEY))[SCAN_CONCURRENCY_KEY];
  if (value === undefined) return 4;
  try { return cleanConcurrency(value); } catch { return 4; }
}

async function getVerificationPauseEnabled() {
  const value = (await chrome.storage.local.get(VERIFICATION_PAUSE_KEY))[VERIFICATION_PAUSE_KEY];
  return value !== false;
}

async function getSameSiteDelaySeconds() {
  const value = (await chrome.storage.local.get(SAME_SITE_DELAY_KEY))[SAME_SITE_DELAY_KEY];
  if (value === undefined) return 0;
  try { return cleanSiteDelaySeconds(value); } catch { return 0; }
}

function getTimings() {
  const overrides = globalThis.__openWebMonitorTimings || {};
  return {
    tabSettleMs: overrides.tabSettleMs ?? 1200,
    selectorWaitMs: overrides.selectorWaitMs ?? 3000,
    challengeWaitMs: overrides.challengeWaitMs ?? 15000,
    challengePollMs: overrides.challengePollMs ?? 1000,
    siteDelayUnitMs: overrides.siteDelayUnitMs ?? 1000
  };
}

async function withSiteCooldown(id, task) {
  const initial = await getMonitor(id);
  if (!initial || !initial.enabled || initial.trashedAt) return initial;
  const delaySeconds = await getSameSiteDelaySeconds();
  const host = siteHost(initial.url);
  if (!host || delaySeconds <= 0) return await task();

  const previous = siteChains.get(host) || Promise.resolve();
  const run = previous.catch(() => {}).then(async () => {
    const beforeWait = await getMonitor(id);
    if (!beforeWait || !beforeWait.enabled || beforeWait.trashedAt) return beforeWait;
    const latestDelayMs = (await getSameSiteDelaySeconds()) * getTimings().siteDelayUnitMs;
    const lastFinished = siteLastFinishedAt.get(host) || 0;
    const remaining = lastFinished + latestDelayMs - Date.now();
    if (remaining > 0) {
      await new Promise(resolve => setTimeout(resolve, remaining));
    }
    const afterWait = await getMonitor(id);
    if (!afterWait || !afterWait.enabled || afterWait.trashedAt) return afterWait;
    try {
      return await task();
    } finally {
      siteLastFinishedAt.set(host, Date.now());
    }
  });
  const tail = run.catch(() => {});
  siteChains.set(host, tail);
  tail.finally(() => {
    if (siteChains.get(host) === tail) siteChains.delete(host);
  });
  return await run;
}

function cleanTagIds(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("タグの形式が無効です");
  return [...new Set(value.map(String))];
}

async function getTags() {
  const value = (await chrome.storage.local.get(TAGS_KEY))[TAGS_KEY];
  return Array.isArray(value) ? value : [];
}

async function validTagIds(ids) {
  const clean = cleanTagIds(ids);
  const known = new Set((await getTags()).map(tag => tag.id));
  if (clean.some(id => !known.has(id))) throw new Error("存在しないタグがあります");
  return clean;
}

function cleanSelector(value) {
  const selector = String(value || "").trim();
  if (selector.length > 500) throw new Error("CSS セレクターが長すぎます");
  return selector;
}

async function getTemplates() {
  const value = (await chrome.storage.local.get(TEMPLATES_KEY))[TEMPLATES_KEY];
  return Array.isArray(value) ? value : [];
}

async function getTemplate(id) {
  const template = (await getTemplates()).find(item => item.id === id);
  if (!template) throw new Error("テンプレートが見つかりません");
  return template;
}

function cleanTemplateHost(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const host = siteHost(/^https?:\/\//i.test(text) ? text : "https://" + text);
  if (!host) throw new Error("対象サイトの形式が無効です");
  return host;
}

async function cleanTemplate(input, templates, id = null) {
  const name = String(input.name || "").trim().slice(0, 80);
  if (!name) throw new Error("テンプレート名を入力してください");
  if (templates.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) throw new Error("同じ名前のテンプレートがあります");
  return {
    name, host: cleanTemplateHost(input.host), selector: cleanSelector(input.selector),
    ignoreSelectors: cleanIgnoreSelectors(input.ignoreSelectors), intervalMinutes: cleanInterval(input.intervalMinutes ?? 15),
    tagIds: await validTagIds(input.tagIds), notificationsEnabled: input.notificationsEnabled !== false
  };
}

function templateFields(template) {
  return Object.fromEntries(TEMPLATE_FIELDS.map(key => [key, structuredClone(template[key])]));
}

// After a settings change: a different target needs a new baseline, a different interval a new schedule.
function settleSettings(monitor, before) {
  const selectionChanged = !sameSelection(monitor, before);
  if (selectionChanged) {
    monitor.text = null; monitor.blocks = null;
    // A site-wide verification pause outlives a selector change; only a new URL escapes it.
    if (monitor.pausedReason !== "verification" || monitor.url !== before.url) {
      monitor.status = "new"; monitor.error = null;
      clearVerificationPause(monitor);
    }
  }
  if (!before.enabled && monitor.enabled) clearVerificationPause(monitor);
  if (selectionChanged || monitor.intervalMinutes !== before.intervalMinutes || (!before.enabled && monitor.enabled)) monitor.nextCheckAt = Date.now();
}

function linkToTemplate(monitor, template) {
  const before = { ...monitor };
  Object.assign(monitor, templateFields(template), { templateId: template.id });
  settleSettings(monitor, before);
  return monitor;
}

async function createMonitor(input) {
  const templateId = input.templateId || null;
  if (templateId) input = { ...input, ...templateFields(await getTemplate(templateId)) };
  const tagIds = await validTagIds(input.tagIds);
  const url = cleanUrl(input.url);
  const selector = cleanSelector(input.selector);
  const ignoreSelectors = cleanIgnoreSelectors(input.ignoreSelectors);
  const monitor = {
    id: crypto.randomUUID(), url, title: (String(input.title || "").trim() || (input.autoTitle ? readableUrl(url) : new URL(url).hostname)).slice(0, 120), autoTitle: Boolean(input.autoTitle),
    selector, ignoreSelectors, intervalMinutes: cleanInterval(input.intervalMinutes ?? 15), enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    createdAt: Date.now(), nextCheckAt: Date.now(), lastCheckAt: null,
    status: "new", error: null, pausedReason: null, text: null, history: [], tagIds, trashedAt: null,
    notificationsEnabled: input.notificationsEnabled !== false, templateId
  };
  await saveMonitor(monitor);
  await ensureAlarm();
  return monitor;
}

async function waitForTab(tabId) {
  await new Promise((resolve, reject) => {
      let done = false;
      const finish = (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(updated);
        chrome.tabs.onRemoved.removeListener(removed);
        error ? reject(error) : resolve();
      };
      const updated = (id, info) => { if (id === tabId && info.status === "complete") finish(); };
      const removed = (id) => { if (id === tabId) finish(new Error("タブが閉じられました")); };
      const timer = setTimeout(() => finish(new Error("ページの読み込みがタイムアウトしました")), 30000);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
      chrome.tabs.get(tabId).then(current => { if (current.status === "complete") finish(); }).catch(finish);
    });
  await new Promise(resolve => setTimeout(resolve, getTimings().tabSettleMs));
}

async function loadInTab(url, selector, ignoreSelectors) {
  const [mode, verificationPauseEnabled] = await Promise.all([getCheckMode(), getVerificationPauseEnabled()]);
  const timings = getTimings();
  let tabId;
  let windowId;
  try {
    if (mode === "window") {
      const checkWindow = await chrome.windows.create({ url, focused: false, type: "normal" });
      if (checkWindow?.id === undefined) throw new Error("監視用ウィンドウを開けませんでした");
      windowId = checkWindow.id;
      tabId = checkWindow.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId }))[0]?.id;
    } else {
      tabId = (await chrome.tabs.create({ url, active: false, pinned: true })).id;
    }
    if (tabId === undefined) throw new Error("監視用タブを開けませんでした");
    await waitForTab(tabId);
    const extractOnce = async (waitForSelectorMs = timings.selectorWaitMs) => {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["extract.js"] });
      const result = await chrome.scripting.executeScript({
        target: { tabId },
        func: async (include, ignore, waitMs = 3000) => {
          const inspect = () => typeof globalThis.__openWebMonitorInspectChallenge === "function"
            ? globalThis.__openWebMonitorInspectChallenge()
            : null;
          const deadline = Date.now() + waitMs;
          while (true) {
            try {
              const page = globalThis.__openWebMonitorExtract(include, ignore);
              const challenge = inspect();
              return challenge ? { ok: true, page, challenge } : { ok: true, page };
            } catch (error) {
              const message = error?.message || String(error);
              if (!message.startsWith("監視対象が見つかりません:") || Date.now() >= deadline) {
                const challenge = inspect();
                return challenge ? { ok: false, message, challenge } : { ok: false, message };
              }
              await new Promise(resolve => setTimeout(resolve, 250));
            }
          }
        },
        args: [selector, ignoreSelectors || [], waitForSelectorMs]
      });
      if (result[0]?.error) throw new Error(result[0].error.message);
      const extraction = result[0]?.result;
      if (!extraction) throw new Error("ページの内容を取得できませんでした");
      return extraction;
    };
    const extractWithRetry = async (waitForSelectorMs = timings.selectorWaitMs) => {
      try {
        return await extractOnce(waitForSelectorMs);
      } catch (error) {
        if (error?.message === "タブが閉じられました") throw error;
        await waitForTab(tabId);
        return await extractOnce(waitForSelectorMs);
      }
    };
    let extraction = await extractWithRetry(timings.selectorWaitMs);
    if (verificationPauseEnabled) {
      let verification = detectHumanVerification(extraction.challenge);
      if (verification?.autoSettle) {
        // Wait for loading/JS challenges (e.g. "Checking now...", "Just a moment...") to redirect to the real page.
        const settleDeadline = Date.now() + timings.challengeWaitMs;
        while (Date.now() < settleDeadline) {
          await new Promise(resolve => setTimeout(resolve, timings.challengePollMs));
          const tab = await chrome.tabs.get(tabId);
          if (tab?.status !== "complete") await waitForTab(tabId);
          extraction = await extractWithRetry(0);
          verification = detectHumanVerification(extraction.challenge);
          if (!verification) {
            if (!extraction.ok) {
              extraction = await extractWithRetry(timings.selectorWaitMs);
              verification = detectHumanVerification(extraction.challenge);
            }
            if (!verification) break;
          }
          if (verification && !verification.autoSettle) break;
        }
      }
      if (verification) throw new VerificationRequiredError(verification);
    }
    if (!extraction.ok) throw new Error(extraction.message || "ページの内容を取得できませんでした");
    return extraction.page;
  } finally {
    if (windowId !== undefined) {
      try { await chrome.windows.remove(windowId); } catch { /* already closed */ }
    } else if (tabId !== undefined) {
      try { await chrome.tabs.remove(tabId); } catch { /* already closed */ }
    }
  }
}

async function prepareBulkDuplicate(id, urls) {
  const source = await getMonitor(id);
  if (!source) throw new Error("複製元の監視が見つかりません");
  if (!Array.isArray(urls)) throw new Error("URL を1行に1件入力してください");
  const existing = new Set((await allMonitors()).map(item => item.url));
  const seen = new Set();
  const accepted = [];
  let skipped = 0;
  for (const [index, raw] of urls.entries()) {
    if (!String(raw).trim()) continue;
    let url;
    try { url = cleanUrl(String(raw).trim()); }
    catch { throw new Error(`${index + 1} 行目の URL が無効です`); }
    if (existing.has(url) || seen.has(url)) skipped++;
    else { seen.add(url); accepted.push(url); }
  }
  return { source, accepted, skipped };
}

async function openPickerAt(url, config) {
  const targetUrl = cleanUrl(url);
  const tab = await chrome.tabs.create({ url: targetUrl, active: true });
  await waitForTab(tab.id);
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["extract.js"] });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: options => { globalThis.__openWebMonitorPickerConfig = options; },
    args: [config]
  });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["picker.js"] });
  return true;
}

// Opens the page and outlines each changed place of one history entry.
async function showChanges(monitor, entryId) {
  const entry = (monitor.history || []).find(item => !entryId || item.id === entryId);
  const tab = await chrome.tabs.create({ url: monitor.url, active: true });
  if (!entry?.changes?.length) return false;
  await waitForTab(tab.id);
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["extract.js"] });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: options => { globalThis.__openWebMonitorChanges = options; },
    args: [{
      selector: monitor.selector, ignoreSelectors: monitor.ignoreSelectors || [],
      changes: entry.changes, changeCount: entry.changeCount || entry.changes.length, at: entry.at
    }]
  });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["highlight.js"] });
  return true;
}

async function markHistoryRead(monitor) {
  monitor.history = (monitor.history || []).map(entry => ({ ...entry, read: true }));
  await saveMonitor(monitor);
  await updateBadge();
}

async function openPickerForTemplate(id, url) {
  const template = await getTemplate(id);
  const linked = (await allMonitors()).filter(item => item.templateId === id && !item.trashedAt);
  const target = url || linked[0]?.url || (template.host && `https://${template.host}/`);
  if (!target) throw new Error("プレビューに使う URL を入力してください");
  return await openPickerAt(target, {
    templateId: id, templateName: template.name, linkedCount: linked.length,
    selector: template.selector, ignoreSelectors: template.ignoreSelectors
  });
}

async function openPickerForMonitor(id) {
  const monitor = await getMonitor(id);
  if (!monitor) throw new Error("監視が見つかりません");
  if (monitor.templateId) throw new Error("テンプレートに連動中です。テンプレートを編集するか、連動を解除してください");
  return await openPickerAt(monitor.url, { id, selector: monitor.selector, ignoreSelectors: monitor.ignoreSelectors || [] });
}

function sameSelection(a, b) {
  return a.url === b.url && a.selector === b.selector && JSON.stringify(a.ignoreSelectors || []) === JSON.stringify(b.ignoreSelectors || []);
}

async function updateBadge() {
  const active = (await allMonitors()).filter(item => !item.trashedAt);
  const count = active.reduce((sum, item) => sum + (item.history || []).filter(entry => !entry.read).length, 0);
  const verificationCount = active.filter(item => item.pausedReason === "verification").length;
  if (count > 0) {
    await chrome.action.setBadgeText({ text: count > 99 ? "99+" : String(count) });
    await chrome.action.setBadgeBackgroundColor({ color: "#dc554c" });
  } else if (verificationCount > 0) {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setBadgeBackgroundColor({ color: "#dc554c" });
  }
}

function pauseSiteForVerification(triggerMonitor, verification, checkedAt) {
  const run = async () => {
    const latest = await getMonitor(triggerMonitor.id);
    if (!latest || latest.trashedAt || !sameSelection(triggerMonitor, latest)) return latest;
    if (!latest.enabled && latest.pausedReason === "verification") return latest;
    const host = siteHost(latest.url);
    const all = await allMonitors();
    const targets = all.filter(item => !item.trashedAt && (item.id === latest.id || (host && siteHost(item.url) === host && item.enabled)));
    const reason = verification?.reason || "人間確認ページを検出しました";
    const errorMessage = `${reason}。サイトを開いて認証を完了したあと、監視を再開してください。`;
    const entries = {};
    for (const item of targets) {
      item.enabled = false;
      item.pausedReason = "verification";
      item.status = "verification";
      item.error = errorMessage;
      item.verificationUrl = latest.url;
      item.verificationDetectedAt = checkedAt;
      if (item.id === latest.id) item.lastCheckAt = checkedAt;
      entries[monitorKey(item.id)] = item;
    }
    await chrome.storage.local.set(entries);
    await updateBadge();
    const pausedCount = targets.length;
    const title = host ? `人間確認が必要です（${host}）` : `${latest.title} で人間確認が必要です`;
    const message = pausedCount > 1
      ? `${reason}。${host} の監視 ${pausedCount} 件を一時停止しました。クリックして認証ページを開いてください。`
      : `${reason}。「${latest.title}」を一時停止しました。クリックして認証ページを開いてください。`;
    try {
      await chrome.notifications.create(`verify:${latest.id}:${Date.now()}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title,
        message,
        requireInteraction: true
      });
    } catch { /* status remains visible in dashboard and popup */ }
    return await getMonitor(latest.id);
  };
  const next = verificationPauseQueue.catch(() => {}).then(run);
  verificationPauseQueue = next.catch(() => {});
  return next;
}

async function checkMonitor(id) {
  if (running.has(id)) return running.get(id);
  const promise = withSiteCooldown(id, () => withCheckSlot(async () => {
    const monitor = await getMonitor(id);
    if (!monitor || !monitor.enabled || monitor.trashedAt) return monitor;
    const checkedAt = Date.now();
    try {
      const page = await loadInTab(monitor.url, monitor.selector, monitor.ignoreSelectors);
      const text = normalizeText(page.text);
      const latest = await getMonitor(id);
      if (!latest || latest.trashedAt || !sameSelection(monitor, latest)) return latest;
      if (!latest.enabled && latest.pausedReason === "verification") return latest;
      let notificationMessage = null;
      let changeCount = 0;
      const blocks = cleanBlocks(page.blocks);
      if (latest.text !== null && latest.text !== text && blocks && latest.blocks) {
        const changes = diffBlocks(latest.blocks, blocks);
        changeCount = changes.length;
        if (changeCount) {
          latest.history.unshift({
            id: crypto.randomUUID(), at: Date.now(), changes: changes.slice(0, MAX_CHANGES), changeCount, read: false
          });
          latest.history = latest.history.slice(0, MAX_HISTORY);
          notificationMessage = changes.slice(0, 3).map(change => changeSummary(change).slice(0, 80)).join("\n");
        }
      } else if (latest.text !== null && latest.text !== text) {
        // The previous snapshot predates block data, so only one overall range can be shown.
        const delta = differenceWithContext(latest.text, text);
        latest.history.unshift({
          id: crypto.randomUUID(),
          at: Date.now(),
          before: delta.before,
          after: delta.after,
          prefix: delta.prefix,
          suffix: delta.suffix,
          read: false
        });
        latest.history = latest.history.slice(0, MAX_HISTORY);
        notificationMessage = (delta.after || "内容が削除されました").slice(0, 180);
      }
      latest.text = text;
      latest.blocks = blocks;
      if (latest.autoTitle && String(page.title || "").trim()) {
        latest.title = String(page.title).trim().slice(0, 120);
        latest.autoTitle = false;
      }
      latest.status = "ok";
      latest.error = null;
      latest.pausedReason = null;
      latest.verificationUrl = null;
      latest.verificationDetectedAt = null;
      latest.lastCheckAt = checkedAt;
      latest.nextCheckAt = Date.now() + latest.intervalMinutes * 60000;
      await saveMonitor(latest);
      if (notificationMessage && latest.notificationsEnabled !== false) {
        try {
          await chrome.notifications.create(`change:${id}:${Date.now()}`, {
            type: "basic", iconUrl: "icons/icon128.png", title: changeCount ? `${latest.title}: ${changeCount} か所の変更` : `${latest.title} に変更があります`,
            message: notificationMessage
          });
        } catch { /* history remains available */ }
      }
    } catch (error) {
      if (error instanceof VerificationRequiredError) {
        return await pauseSiteForVerification(monitor, error.verification, checkedAt);
      }
      const latest = await getMonitor(id);
      if (!latest || latest.trashedAt || !sameSelection(monitor, latest)) return latest;
      if (!latest.enabled && latest.pausedReason === "verification") return latest;
      latest.status = "error";
      latest.error = error?.message || String(error);
      latest.lastCheckAt = checkedAt;
      latest.nextCheckAt = Date.now() + Math.max(latest.intervalMinutes, 5) * 60000;
      await saveMonitor(latest);
    }
    await updateBadge();
    return await getMonitor(id);
  }));
  running.set(id, promise);
  try { return await promise; } finally { running.delete(id); }
}

async function scanDue() {
  if (scanInProgress) return;
  scanInProgress = true;
  try {
    const due = (await allMonitors()).filter(m => m.enabled && !m.trashedAt && m.nextCheckAt <= Date.now()).sort((a, b) => a.nextCheckAt - b.nextCheckAt);
    const errors = await runWithConcurrency(due, await getScanConcurrency(), monitor => checkMonitor(monitor.id));
    for (const error of errors) console.error("監視の確認に失敗しました", error);
  } finally { scanInProgress = false; }
}

async function getBatchJob() {
  return (await chrome.storage.local.get(BATCH_KEY))[BATCH_KEY] || null;
}

async function resumeBatch() {
  if (batchInProgress) return;
  batchInProgress = true;
  try {
    let job = await getBatchJob();
    if (!job || job.status !== "running") return;
    const pending = job.ids.filter(id => !job.completed[id]);
    await runWithConcurrency(pending, await getScanConcurrency(), async id => {
      const currentJob = await getBatchJob();
      if (!currentJob || currentJob.id !== job.id || currentJob.status !== "running") return;
      const item = await getMonitor(id);
      let failed = false;
      if (item?.enabled && !item.trashedAt) {
        try {
          const checked = await checkMonitor(id);
          failed = checked?.status === "error" || checked?.status === "verification";
        }
        catch { failed = true; }
      }
      batchProgressWrite = batchProgressWrite.catch(() => {}).then(async () => {
        const latest = await getBatchJob();
        if (!latest || latest.id !== job.id || latest.completed[id]) return;
        latest.completed[id] = { failed, at: Date.now() };
        latest.done = Object.keys(latest.completed).length;
        latest.failed = Object.values(latest.completed).filter(value => value.failed).length;
        if (latest.status === "running" && latest.done >= latest.ids.length) latest.status = "done";
        await chrome.storage.local.set({ [BATCH_KEY]: latest });
      });
      await batchProgressWrite;
    });
  } finally { batchInProgress = false; }
}

async function startBatch(scope, requestedIds) {
  if (!["all", "error", "selected"].includes(scope)) throw new Error("一括確認の対象が無効です");
  const current = await getBatchJob();
  if (current?.status === "running") return current;
  let selected = null;
  if (scope === "selected") {
    if (!Array.isArray(requestedIds) || !requestedIds.length || requestedIds.some(id => typeof id !== "string") || new Set(requestedIds).size !== requestedIds.length) throw new Error("確認対象を選択してください");
    selected = new Set(requestedIds);
  }
  const items = (await allMonitors()).filter(item => item.enabled && !item.trashedAt && (scope === "all" || scope === "error" && item.status === "error" || scope === "selected" && selected.has(item.id)));
  const job = { id: crypto.randomUUID(), scope, ids: items.map(item => item.id), completed: {}, done: 0, failed: 0, status: items.length ? "running" : "done", startedAt: Date.now() };
  await chrome.storage.local.set({ [BATCH_KEY]: job });
  if (items.length) resumeBatch().catch(error => console.error("一括確認に失敗しました", error));
  return job;
}

async function saveTags(tags) {
  await chrome.storage.local.set({ [TAGS_KEY]: tags });
  return tags;
}

async function importData(payload) {
  const legacy = Array.isArray(payload);
  const items = legacy ? payload : payload?.monitors;
  const incomingTags = legacy ? [] : payload?.tags;
  const incomingTemplates = legacy ? [] : payload?.templates ?? [];
  if (!Array.isArray(items) || !Array.isArray(incomingTags) || !Array.isArray(incomingTemplates)) throw new Error("インポート形式が無効です");
  for (const item of items) {
    cleanUrl(item.url); cleanInterval(item.intervalMinutes ?? 15);
    if (String(item.selector || "").length > 500) throw new Error("CSS セレクターが長すぎます");
    cleanIgnoreSelectors(item.ignoreSelectors);
    cleanTagIds(item.tagIds);
  }
  for (const template of incomingTemplates) {
    if (!String(template?.name || "").trim()) throw new Error("テンプレート名が無効です");
    cleanTemplateHost(template.host); cleanSelector(template.selector); cleanIgnoreSelectors(template.ignoreSelectors);
    cleanInterval(template.intervalMinutes ?? 15); cleanTagIds(template.tagIds);
  }
  const names = new Set();
  for (const tag of incomingTags) {
    const name = String(tag.name || "").trim();
    if (!name || names.has(name.toLowerCase())) throw new Error("タグ名が無効か重複しています");
    names.add(name.toLowerCase());
  }
  const tags = await getTags();
  const tagMap = new Map();
  for (const tag of incomingTags) {
    let existing = tags.find(item => item.name.toLowerCase() === String(tag.name).trim().toLowerCase());
    if (!existing) { existing = { id: crypto.randomUUID(), name: String(tag.name).trim() }; tags.push(existing); }
    tagMap.set(String(tag.id), existing.id);
  }
  for (const item of [...items, ...incomingTemplates]) {
    if ((item.tagIds || []).some(id => !tagMap.has(String(id)))) throw new Error("監視に存在しないタグが含まれています");
  }
  const templates = await getTemplates();
  const templateMap = new Map();
  const contentOf = item => JSON.stringify([item.host, item.selector, item.ignoreSelectors, item.intervalMinutes, [...item.tagIds].sort(), item.notificationsEnabled]);
  for (const item of incomingTemplates) {
    const baseName = String(item.name).trim().slice(0, 80);
    const template = {
      id: crypto.randomUUID(), name: baseName, host: cleanTemplateHost(item.host), selector: cleanSelector(item.selector),
      ignoreSelectors: cleanIgnoreSelectors(item.ignoreSelectors), intervalMinutes: cleanInterval(item.intervalMinutes ?? 15),
      tagIds: [...new Set((item.tagIds || []).map(id => tagMap.get(String(id))))], notificationsEnabled: item.notificationsEnabled !== false,
      createdAt: Date.now(), updatedAt: Date.now()
    };
    const byName = name => templates.find(other => other.name.toLowerCase() === name.toLowerCase());
    let target = byName(baseName);
    if (!target || contentOf(target) !== contentOf(template)) {
      for (let number = 2; byName(template.name); number++) template.name = `${baseName.slice(0, 72)} (${number})`;
      templates.push(template);
      target = template;
    }
    templateMap.set(String(item.id), target);
  }
  const entries = { [TAGS_KEY]: tags, [TEMPLATES_KEY]: templates };
  for (const item of items) {
    const url = cleanUrl(item.url);
    const monitor = {
      id: crypto.randomUUID(), url, title: String(item.title || new URL(url).hostname).trim().slice(0, 120),
      autoTitle: Boolean(item.autoTitle), selector: String(item.selector || "").trim(),
      ignoreSelectors: cleanIgnoreSelectors(item.ignoreSelectors), intervalMinutes: cleanInterval(item.intervalMinutes ?? 15),
      enabled: item.enabled === undefined ? true : Boolean(item.enabled), createdAt: Date.now(), nextCheckAt: Date.now(),
      lastCheckAt: null, status: "new", error: null, pausedReason: null, text: null, history: [],
      tagIds: (item.tagIds || []).map(id => tagMap.get(String(id))), trashedAt: item.trashedAt ? Date.now() : null,
      notificationsEnabled: item.notificationsEnabled !== false, templateId: null
    };
    const template = item.templateId && templateMap.get(String(item.templateId));
    if (template) Object.assign(monitor, templateFields(template), { templateId: template.id });
    entries[monitorKey(monitor.id)] = monitor;
  }
  await chrome.storage.local.set(entries);
  await ensureAlarm();
  await updateBadge();
  return items.length;
}

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(); updateBadge(); resumeBatch(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); updateBadge(); resumeBatch(); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) { scanDue(); resumeBatch(); } });
chrome.notifications.onClicked.addListener(notificationId => {
  if (notificationId.startsWith("verify:")) {
    const monitorId = notificationId.split(":")[1];
    (async () => {
      const monitor = await getMonitor(monitorId);
      if (!monitor) return;
      await chrome.tabs.create({ url: monitor.verificationUrl || monitor.url, active: true });
      if (typeof chrome.notifications.clear === "function") {
        try { await chrome.notifications.clear(notificationId); } catch { /* ignore */ }
      }
    })().catch(error => console.error("通知から認証ページを開けませんでした", error));
    return;
  }
  if (!notificationId.startsWith("change:")) return;
  const monitorId = notificationId.split(":")[1];
  (async () => {
    const monitor = await getMonitor(monitorId);
    if (!monitor) return;
    const latest = monitor.history?.[0]?.id;
    await markHistoryRead(monitor);
    await showChanges(monitor, latest);
  })().catch(error => console.error("通知から監視先を開けませんでした", error));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "list": return (await allMonitors()).map(({ blocks, ...monitor }) => monitor);
      case "stepUrl": return stepUrlNumber(message.url, message.delta);
      case "listTemplates": return await getTemplates();
      case "createTemplate": {
        const templates = await getTemplates();
        const template = { id: crypto.randomUUID(), ...await cleanTemplate(message.template || {}, templates), createdAt: Date.now(), updatedAt: Date.now() };
        const entries = { [TEMPLATES_KEY]: [...templates, template] };
        if (message.linkId) {
          const monitor = await getMonitor(message.linkId);
          if (!monitor) throw new Error("監視が見つかりません");
          entries[monitorKey(monitor.id)] = linkToTemplate(monitor, template);
        }
        await chrome.storage.local.set(entries);
        return template;
      }
      case "updateTemplate": {
        const templates = await getTemplates();
        const template = templates.find(item => item.id === message.id);
        if (!template) throw new Error("テンプレートが見つかりません");
        Object.assign(template, await cleanTemplate({ ...template, ...message.patch }, templates, template.id), { updatedAt: Date.now() });
        const entries = { [TEMPLATES_KEY]: templates };
        let affected = 0;
        for (const monitor of await allMonitors()) {
          if (monitor.templateId !== template.id) continue;
          entries[monitorKey(monitor.id)] = linkToTemplate(monitor, template);
          if (!monitor.trashedAt) affected++;
        }
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { template, affected };
      }
      case "deleteTemplate": {
        const template = await getTemplate(message.id);
        const entries = { [TEMPLATES_KEY]: (await getTemplates()).filter(item => item.id !== template.id) };
        let unlinked = 0;
        for (const monitor of await allMonitors()) {
          if (monitor.templateId !== template.id) continue;
          monitor.templateId = null;
          entries[monitorKey(monitor.id)] = monitor;
          unlinked++;
        }
        await chrome.storage.local.set(entries);
        return { unlinked };
      }
      case "openTemplatePicker": return await openPickerForTemplate(message.id, message.url);
      case "showChanges": {
        const monitor = await getMonitor(message.id);
        if (!monitor) throw new Error("監視が見つかりません");
        return await showChanges(monitor, message.entryId);
      }
      case "getCapabilities": return { protocol: PROTOCOL_VERSION };
      case "listTags": return await getTags();
      case "getBatchJob": return await getBatchJob();
      case "bulkUpdate": {
        const ids = message.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) {
          throw new Error("編集対象を選択してください");
        }
        const hasInterval = message.intervalMinutes !== undefined;
        const intervalMinutes = hasInterval ? cleanInterval(message.intervalMinutes) : null;
        const tagMode = message.tagMode || "none";
        if (!["none", "add", "remove"].includes(tagMode)) throw new Error("タグ操作が無効です");
        const tagIds = tagMode === "none" ? [] : await validTagIds(message.tagIds);
        if (tagMode !== "none" && !tagIds.length) throw new Error("変更するタグを選択してください");
        const hasNotifications = message.notificationsEnabled !== undefined;
        const hasEnabled = message.enabled !== undefined;
        if (!hasInterval && tagMode === "none" && !hasNotifications && !hasEnabled) throw new Error("変更内容を指定してください");
        const monitors = await Promise.all(ids.map(getMonitor));
        if (monitors.some(item => !item || item.trashedAt)) throw new Error("編集できない監視が含まれています。一覧を更新してください");
        const now = Date.now();
        const entries = {};
        let skipped = 0;
        for (const monitor of monitors) {
          if (monitor.templateId && (hasInterval || tagMode !== "none" || hasNotifications)) { skipped++; continue; }
          if (hasInterval && monitor.intervalMinutes !== intervalMinutes) {
            monitor.intervalMinutes = intervalMinutes;
            monitor.nextCheckAt = now;
          }
          if (tagMode === "add") monitor.tagIds = [...new Set([...(monitor.tagIds || []), ...tagIds])];
          if (tagMode === "remove") monitor.tagIds = (monitor.tagIds || []).filter(id => !tagIds.includes(id));
          if (hasNotifications) monitor.notificationsEnabled = Boolean(message.notificationsEnabled);
          if (hasEnabled && monitor.enabled !== Boolean(message.enabled)) {
            monitor.enabled = Boolean(message.enabled);
            if (monitor.enabled) {
              clearVerificationPause(monitor);
              monitor.nextCheckAt = now;
            }
          }
          entries[monitorKey(monitor.id)] = monitor;
        }
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { updated: monitors.length - skipped, skipped };
      }
      case "bulkApplyTemplate": {
        const ids = message.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) throw new Error("適用対象を選択してください");
        const template = await getTemplate(message.templateId);
        const monitors = await Promise.all(ids.map(getMonitor));
        if (monitors.some(item => !item || item.trashedAt)) throw new Error("適用できない監視が含まれています。一覧を更新してください");
        const targets = monitors.filter(monitor => monitor.templateId !== template.id);
        await chrome.storage.local.set(Object.fromEntries(targets.map(monitor => [monitorKey(monitor.id), linkToTemplate(monitor, template)])));
        await updateBadge();
        return { updated: targets.length, unchanged: monitors.length - targets.length };
      }
      case "resumeVerification": {
        const host = String(message.host || "").trim().toLowerCase();
        if (!host) throw new Error("再開するサイトを指定してください");
        const targets = (await allMonitors()).filter(item => !item.trashedAt && item.pausedReason === "verification" && (siteHost(item.url) || item.url) === host);
        if (!targets.length) return { resumed: 0 };
        const now = Date.now();
        const entries = {};
        for (const monitor of targets) {
          monitor.enabled = true;
          clearVerificationPause(monitor);
          monitor.nextCheckAt = now;
          entries[monitorKey(monitor.id)] = monitor;
        }
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { resumed: targets.length };
      }
      case "bulkTrash": {
        const ids = message.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) throw new Error("削除対象を選択してください");
        const monitors = await Promise.all(ids.map(getMonitor));
        if (monitors.some(item => !item || item.trashedAt)) throw new Error("削除できない監視が含まれています。一覧を更新してください");
        const trashedAt = Date.now();
        const entries = Object.fromEntries(monitors.map(monitor => [monitorKey(monitor.id), { ...monitor, trashedAt }]));
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { updated: monitors.length };
      }
      case "bulkRestore": {
        const ids = message.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) throw new Error("復元対象を選択してください");
        const monitors = await Promise.all(ids.map(getMonitor));
        if (monitors.some(item => !item || !item.trashedAt)) throw new Error("復元できない監視が含まれています。一覧を更新してください");
        const now = Date.now();
        const entries = Object.fromEntries(monitors.map(monitor => {
          monitor.trashedAt = null;
          if (monitor.enabled) monitor.nextCheckAt = now;
          return [monitorKey(monitor.id), monitor];
        }));
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { updated: monitors.length };
      }
      case "bulkDeletePermanently": {
        const ids = message.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) throw new Error("削除対象を選択してください");
        const monitors = await Promise.all(ids.map(getMonitor));
        if (monitors.some(item => !item || !item.trashedAt)) throw new Error("完全削除できない監視が含まれています。一覧を更新してください");
        for (const id of ids) await chrome.storage.local.remove(monitorKey(id));
        await updateBadge();
        return { deleted: ids.length };
      }
      case "startBatch": return await startBatch(message.scope, message.ids);
      case "cancelBatch": {
        const current = await getBatchJob();
        if (!current || current.status !== "running") return current;
        current.status = "cancelled";
        await chrome.storage.local.set({ [BATCH_KEY]: current });
        return current;
      }
      case "createTag": {
        const name = String(message.name || "").trim().slice(0, 80);
        if (!name) throw new Error("タグ名を入力してください");
        const tags = await getTags();
        if (tags.some(tag => tag.name.toLowerCase() === name.toLowerCase())) throw new Error("同じ名前のタグがあります");
        const tag = { id: crypto.randomUUID(), name };
        await saveTags([...tags, tag]);
        return tag;
      }
      case "renameTag": {
        const name = String(message.name || "").trim().slice(0, 80);
        if (!name) throw new Error("タグ名を入力してください");
        const tags = await getTags();
        const tag = tags.find(item => item.id === message.id);
        if (!tag) throw new Error("タグが見つかりません");
        if (tags.some(item => item.id !== tag.id && item.name.toLowerCase() === name.toLowerCase())) throw new Error("同じ名前のタグがあります");
        tag.name = name; await saveTags(tags); return tag;
      }
      case "deleteTag": {
        const tags = await getTags();
        if (!tags.some(item => item.id === message.id)) throw new Error("タグが見つかりません");
        const templates = await getTemplates();
        for (const template of templates) template.tagIds = template.tagIds.filter(id => id !== message.id);
        const entries = { [TAGS_KEY]: tags.filter(item => item.id !== message.id), [TEMPLATES_KEY]: templates };
        for (const monitor of await allMonitors()) {
          if (monitor.tagIds?.includes(message.id)) {
            monitor.tagIds = monitor.tagIds.filter(id => id !== message.id);
            entries[monitorKey(monitor.id)] = monitor;
          }
        }
        await chrome.storage.local.set(entries); return true;
      }
      case "getCheckMode": return await getCheckMode();
      case "getScanConcurrency": return await getScanConcurrency();
      case "getVerificationPauseEnabled": return await getVerificationPauseEnabled();
      case "setVerificationPauseEnabled": {
        const enabled = Boolean(message.enabled);
        await chrome.storage.local.set({ [VERIFICATION_PAUSE_KEY]: enabled });
        return enabled;
      }
      case "getSameSiteDelaySeconds": return await getSameSiteDelaySeconds();
      case "setSameSiteDelaySeconds": {
        const seconds = cleanSiteDelaySeconds(message.seconds);
        await chrome.storage.local.set({ [SAME_SITE_DELAY_KEY]: seconds });
        return seconds;
      }
      case "setScanConcurrency": {
        const count = cleanConcurrency(message.count);
        await chrome.storage.local.set({ [SCAN_CONCURRENCY_KEY]: count });
        return count;
      }
      case "setCheckMode": {
        if (!CHECK_MODES.has(message.mode)) throw new Error("監視時の開き方が無効です");
        await chrome.storage.local.set({ [CHECK_MODE_KEY]: message.mode });
        return message.mode;
      }
      case "create": return await createMonitor(message.monitor);
      case "duplicate": {
        const original = await getMonitor(message.id);
        if (!original) throw new Error("複製元の監視が見つかりません");
        const copy = await createMonitor({
          url: original.url,
          title: `${original.title.slice(0, 110)} (コピー)`,
          selector: original.selector,
          ignoreSelectors: original.ignoreSelectors || [],
          intervalMinutes: original.intervalMinutes,
          enabled: original.enabled,
          tagIds: original.tagIds || [],
          notificationsEnabled: original.notificationsEnabled !== false,
          templateId: original.templateId || null
        });
        return copy;
      }
      case "previewBulkDuplicate": {
        const { accepted, skipped } = await prepareBulkDuplicate(message.id, message.urls);
        return { count: accepted.length, skipped };
      }
      case "bulkDuplicate": {
        const { source, accepted, skipped } = await prepareBulkDuplicate(message.id, message.urls);
        if (!accepted.length) return { created: 0, skipped };
        const entries = {};
        for (const url of accepted) {
          const monitor = {
            id: crypto.randomUUID(), url, title: readableUrl(url).slice(0, 120), autoTitle: true,
            selector: source.selector, ignoreSelectors: [...(source.ignoreSelectors || [])],
            intervalMinutes: source.intervalMinutes, enabled: source.enabled,
            createdAt: Date.now(), nextCheckAt: Date.now(), lastCheckAt: null,
            status: "new", error: null, pausedReason: null, text: null, history: [], tagIds: [...(source.tagIds || [])], trashedAt: null,
            notificationsEnabled: source.notificationsEnabled !== false, templateId: source.templateId || null
          };
          entries[monitorKey(monitor.id)] = monitor;
        }
        await chrome.storage.local.set(entries);
        await ensureAlarm();
        return { created: accepted.length, skipped };
      }
      case "openPicker": return await openPickerForMonitor(message.id);
      case "openEditor": {
        if (!await getMonitor(message.id)) throw new Error("監視が見つかりません");
        await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html#" + encodeURIComponent(message.id)), active: true });
        return true;
      }
      case "pickerNavigate": {
        const draft = message.draft || {};
        if (draft.id && !await getMonitor(draft.id)) throw new Error("監視が見つかりません");
        return await openPickerAt(message.url, {
          ...Object.fromEntries(["templateId", "templateName", "linkedCount", "details"].filter(key => draft[key] != null).map(key => [key, draft[key]])),
          id: draft.id || null,
          selector: String(draft.selector || "").slice(0, 500),
          ignoreSelectors: cleanIgnoreSelectors(draft.ignoreSelectors)
        });
      }
      case "check": return await checkMonitor(message.id);
      case "update": {
        const monitor = await getMonitor(message.id);
        if (!monitor) throw new Error("監視が見つかりません");
        const patch = message.patch || {};
        const before = { ...monitor };
        if (patch.templateId !== undefined) {
          monitor.templateId = patch.templateId || null;
          if (monitor.templateId) Object.assign(monitor, templateFields(await getTemplate(monitor.templateId)));
        }
        if (monitor.templateId && TEMPLATE_FIELDS.some(key => patch[key] !== undefined)) {
          throw new Error("テンプレートに連動中の項目は変更できません。テンプレートを編集するか、連動を解除してください");
        }
        if (patch.url !== undefined) monitor.url = cleanUrl(patch.url);
        if (patch.title !== undefined) {
          const title = String(patch.title).trim().slice(0, 120) || new URL(monitor.url).hostname;
          if (title !== monitor.title) monitor.autoTitle = false;
          monitor.title = title;
        }
        if (patch.selector !== undefined) monitor.selector = cleanSelector(patch.selector);
        if (patch.ignoreSelectors !== undefined) monitor.ignoreSelectors = cleanIgnoreSelectors(patch.ignoreSelectors);
        if (patch.intervalMinutes !== undefined) monitor.intervalMinutes = cleanInterval(patch.intervalMinutes);
        if (patch.enabled !== undefined) monitor.enabled = Boolean(patch.enabled);
        if (patch.notificationsEnabled !== undefined) monitor.notificationsEnabled = Boolean(patch.notificationsEnabled);
        if (patch.tagIds !== undefined) monitor.tagIds = await validTagIds(patch.tagIds);
        settleSettings(monitor, before);
        const saved = await saveMonitor(monitor);
        await updateBadge();
        return saved;
      }
      case "delete": {
        const monitor = await getMonitor(message.id);
        if (!monitor) return false;
        monitor.trashedAt = Date.now(); await saveMonitor(monitor); await updateBadge(); return true;
      }
      case "restore": {
        const monitor = await getMonitor(message.id);
        if (!monitor) return false;
        monitor.trashedAt = null;
        if (monitor.enabled) monitor.nextCheckAt = Date.now();
        await saveMonitor(monitor); await updateBadge(); return true;
      }
      case "deletePermanently": {
        await chrome.storage.local.remove(monitorKey(message.id)); await updateBadge(); return true;
      }
      case "markRead": {
        const monitor = await getMonitor(message.id);
        if (!monitor) return false;
        await markHistoryRead(monitor); return true;
      }
      case "markAllRead": {
        const idSet = Array.isArray(message.ids) ? new Set(message.ids.map(String)) : null;
        const targets = (await allMonitors()).filter(item =>
          !item.trashedAt &&
          (!idSet || idSet.has(item.id)) &&
          (item.history || []).some(entry => !entry.read)
        );
        if (!targets.length) return { updated: 0 };
        const entries = {};
        for (const monitor of targets) {
          monitor.history = (monitor.history || []).map(entry => ({ ...entry, read: true }));
          entries[monitorKey(monitor.id)] = monitor;
        }
        await chrome.storage.local.set(entries);
        await updateBadge();
        return { updated: targets.length };
      }
      case "import": return await importData(message.items);
      default: throw new Error("不明な操作です");
    }
  })().then(value => sendResponse({ ok: true, value })).catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
  return true;
});
