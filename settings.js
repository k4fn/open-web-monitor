import { makeExportData, cleanConcurrency, cleanSiteDelaySeconds } from "./lib.js";

const banner = document.querySelector("#reload-banner");
const status = document.querySelector("#settings-status");
const checkMode = document.querySelector("#check-mode");
const concurrency = document.querySelector("#scan-concurrency");
const sameSiteDelay = document.querySelector("#same-site-delay");
const verificationPause = document.querySelector("#verification-pause");
const dataStats = document.querySelector("#data-stats");
let statusTimer;

function showStatus(text, isError = false) {
  status.textContent = text;
  status.classList.toggle("error", isError);
  clearTimeout(statusTimer);
  if (text && !isError) {
    statusTimer = setTimeout(() => { status.textContent = ""; }, 2600);
  }
}

function stale() {
  banner.hidden = false;
  showStatus("拡張機能を再読み込みしてください。", true);
}

async function send(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...payload });
  if (!result?.ok) {
    if (result?.error === "不明な操作です") stale();
    throw new Error(result?.error === "不明な操作です" ? "拡張機能の再読み込みが必要です" : result?.error || "操作に失敗しました");
  }
  return result.value;
}

async function refreshStats() {
  try {
    const [monitors, tags, templates] = await Promise.all([send("list"), send("listTags"), send("listTemplates")]);
    const active = monitors.filter(m => !m.trashedAt);
    const running = active.filter(m => m.enabled).length;
    const trashed = monitors.length - active.length;
    dataStats.replaceChildren();
    for (const [label, value] of [
      ["監視中", `${running} / ${active.length} 件`],
      ["テンプレート", `${templates.length} 件`],
      ["タグ", `${tags.length} 件`],
      ["ごみ箱", `${trashed} 件`]
    ]) {
      const chip = document.createElement("div");
      chip.className = "data-stat";
      const strong = document.createElement("strong");
      strong.textContent = value;
      const span = document.createElement("span");
      span.textContent = label;
      chip.append(strong, span);
      dataStats.append(chip);
    }
  } catch { /* ignore */ }
}

async function load() {
  try {
    const capabilities = await send("getCapabilities");
    if (capabilities?.protocol !== 7) { stale(); return; }
    checkMode.value = await send("getCheckMode");
    concurrency.value = await send("getScanConcurrency");
    sameSiteDelay.value = await send("getSameSiteDelaySeconds");
    verificationPause.checked = await send("getVerificationPauseEnabled");
    await refreshStats();
  } catch (error) {
    if (!banner.hidden) return;
    showStatus(error.message, true);
  }
}

checkMode.addEventListener("change", async () => {
  try { checkMode.value = await send("setCheckMode", { mode: checkMode.value }); showStatus("保存しました"); }
  catch (error) { showStatus(error.message, true); if (banner.hidden) await load(); }
});
concurrency.addEventListener("change", async () => {
  try {
    const count = cleanConcurrency(concurrency.value);
    concurrency.value = await send("setScanConcurrency", { count });
    showStatus("保存しました");
  } catch (error) { showStatus(error.message, true); if (banner.hidden) await load(); }
});
sameSiteDelay.addEventListener("change", async () => {
  try {
    const seconds = cleanSiteDelaySeconds(sameSiteDelay.value);
    sameSiteDelay.value = await send("setSameSiteDelaySeconds", { seconds });
    showStatus("保存しました");
  } catch (error) { showStatus(error.message, true); if (banner.hidden) await load(); }
});
verificationPause.addEventListener("change", async () => {
  try {
    verificationPause.checked = await send("setVerificationPauseEnabled", { enabled: verificationPause.checked });
    showStatus("保存しました");
  } catch (error) { showStatus(error.message, true); if (banner.hidden) await load(); }
});

document.querySelector("#reload-extension").addEventListener("click", () => chrome.runtime.reload());
document.querySelector("#export").addEventListener("click", async () => {
  try {
    const [monitors, tags, templates] = await Promise.all([send("list"), send("listTags"), send("listTemplates")]);
    const blob = new Blob([JSON.stringify(makeExportData(monitors, tags, templates), null, 2)], { type: "application/json" });
    const anchor = document.createElement("a"); anchor.href = URL.createObjectURL(blob);
    anchor.download = "open-web-monitor-" + new Date().toISOString().slice(0, 10) + ".json";
    anchor.click(); setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  } catch (error) { document.querySelector("#import-status").textContent = error.message; }
});
document.querySelector("#import").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    const count = await send("import", { items: payload });
    document.querySelector("#import-status").textContent = count + " 件を追加しました";
    await refreshStats();
  } catch (error) { document.querySelector("#import-status").textContent = error.message; }
  event.target.value = "";
});

load();
