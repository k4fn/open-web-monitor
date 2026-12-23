import { verificationGroups } from "./lib.js";

const current = document.querySelector("#current");
const message = document.querySelector("#message");
const verificationAlert = document.querySelector("#verification-alert");
const unreadShortcut = document.querySelector("#unread-shortcut");
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const valid = tab?.url && /^https?:\/\//.test(tab.url);
current.textContent = valid ? (tab.title || tab.url) : "このページは監視できません";
document.querySelector("#whole").disabled = !valid;
document.querySelector("#pick").disabled = !valid;

function renderVerificationAlert(monitors) {
  const groups = verificationGroups(monitors);
  verificationAlert.replaceChildren();
  verificationAlert.hidden = !groups.length;
  for (const group of groups) {
    const row = document.createElement("div");
    row.className = "verification-alert-item";
    const title = document.createElement("strong");
    title.textContent = `人間確認待ち: ${group.host} (${group.count}件)`;
    const actions = document.createElement("div");
    actions.className = "verification-alert-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "small-button";
    open.textContent = "認証を開く ↗";
    open.addEventListener("click", () => chrome.tabs.create({ url: group.url, active: true }));
    const resume = document.createElement("button");
    resume.type = "button";
    resume.className = "small-button primary";
    resume.textContent = "再開";
    resume.addEventListener("click", async () => {
      resume.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ type: "resumeVerification", host: group.host });
        if (!res?.ok) throw new Error(res?.error || "再開に失敗しました");
        message.textContent = `${group.host} の監視 ${res.value.resumed} 件を再開しました。`;
        await showExisting();
      } catch (error) { message.textContent = error.message; resume.disabled = false; }
    });
    actions.append(open, resume);
    row.append(title, actions);
    verificationAlert.append(row);
  }
}

function renderUnreadShortcut(monitors) {
  const unreadMonitors = monitors.filter(m => !m.trashedAt && m.history?.some(entry => !entry.read)).length;
  unreadShortcut.hidden = unreadMonitors === 0;
  if (unreadMonitors > 0) {
    unreadShortcut.textContent = `未読の変更を見る（${unreadMonitors} 件） ↗`;
  }
}

function statusTone(monitor) {
  if (monitor.pausedReason === "verification" || monitor.status === "verification") return "verification";
  if (!monitor.enabled) return "paused";
  if (monitor.status === "error") return "error";
  return "ok";
}

async function showExisting() {
  const response = await chrome.runtime.sendMessage({ type: "list" });
  if (!response?.ok) return;
  renderVerificationAlert(response.value);
  renderUnreadShortcut(response.value);
  if (!valid) return;
  const currentUrl = new URL(tab.url); currentUrl.hash = "";
  const matches = response.value.filter(monitor => !monitor.trashedAt && monitor.url === currentUrl.href);
  const section = document.querySelector("#existing");
  section.hidden = !matches.length;
  document.querySelector("#existing-count").textContent = `${matches.length} 件`;
  const items = document.querySelector("#existing-list");
  items.replaceChildren();
  for (const monitor of matches.slice(0, 4)) {
    const row = document.createElement("div");
    row.className = "existing-row";
    const open = document.createElement("button");
    open.type = "button"; open.className = "existing-item";
    const dot = document.createElement("span");
    dot.className = "dot " + statusTone(monitor);
    const label = document.createElement("span");
    label.className = "existing-title";
    label.textContent = monitor.title;
    open.append(dot, label);
    open.title = "監視の詳細を開く";
    open.addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html#${monitor.id}`) }));
    const checkBtn = document.createElement("button");
    checkBtn.type = "button"; checkBtn.className = "existing-check";
    checkBtn.textContent = "↻"; checkBtn.title = "今すぐ確認";
    checkBtn.disabled = !monitor.enabled;
    checkBtn.addEventListener("click", async () => {
      checkBtn.disabled = true;
      message.textContent = "確認しています…";
      try {
        const res = await chrome.runtime.sendMessage({ type: "check", id: monitor.id });
        if (!res?.ok) throw new Error(res?.error || "確認に失敗しました");
        message.textContent = res.value.status === "error" || res.value.status === "verification"
          ? res.value.error
          : "確認が完了しました。";
        await showExisting();
      } catch (error) { message.textContent = error.message; checkBtn.disabled = false; }
    });
    row.append(open, checkBtn);
    items.append(row);
  }
  if (matches.length > 4) {
    const more = document.createElement("p"); more.className = "existing-more";
    more.textContent = `ほか ${matches.length - 4} 件`; items.append(more);
  }
}
showExisting().catch(() => {});

document.querySelector("#whole").addEventListener("click", async () => {
  try {
    const result = await chrome.runtime.sendMessage({ type: "create", monitor: { url: tab.url, title: tab.title } });
    if (!result.ok) throw new Error(result.error);
    message.textContent = "監視に追加しました。最初の確認は約 1 分以内です。";
    await showExisting();
  } catch (error) { message.textContent = error.message; }
});

document.querySelector("#pick").addEventListener("click", async () => {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["extract.js"] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["picker.js"] });
    window.close();
  } catch (error) { message.textContent = error.message; }
});

unreadShortcut.addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html?view=unread") }));
document.querySelector("#dashboard").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") }));
document.querySelector("#open-settings").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("settings.html") }));
