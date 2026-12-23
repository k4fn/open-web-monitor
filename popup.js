import { verificationGroups, cleanUrl, siteHost, readableUrl } from "./lib.js";
import { planBookmarks, pickBookmarkFolder, BOOKMARK_FOLDER_KEY } from "./watchlist.js";
import { send, el, button, textInput, urlStepper, templateOptions, describeSettings, settingsFields, readSettings } from "./ui.js";

const $ = selector => document.querySelector(selector);
const message = $("#message");
const templateSelect = $("#template");
const titleInput = $("#title");
const pageNote = $("#page-note");
const openPage = path => chrome.tabs.create({ url: chrome.runtime.getURL(path) });

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const pageUrl = tab?.url && /^https?:\/\//.test(tab.url) ? cleanUrl(tab.url) : "";
const urlInput = textInput("url", readableUrl(pageUrl), { type: "url", required: true, spellcheck: false, placeholder: "https://example.com/page" });
$("#url-label").append(urlStepper(urlInput));

let monitors = [], templates = [], tags = [];
let titleTouched = false;
let templateTouched = false;
let noteVersion = 0;
let justRegistered = "";

function showMessage(text, error = false) {
  message.textContent = text;
  message.classList.toggle("error", error);
}

function currentUrl() {
  try { return cleanUrl(urlInput.value.trim()); } catch { return ""; }
}
const currentTemplate = () => templates.find(item => item.id === templateSelect.value);

function renderVerificationAlert() {
  const groups = verificationGroups(monitors);
  const alert = $("#verification-alert");
  alert.replaceChildren();
  alert.hidden = !groups.length;
  for (const group of groups) {
    const row = el("div", "verification-alert-item");
    const open = button("認証を開く");
    open.addEventListener("click", () => chrome.tabs.create({ url: group.url, active: true }));
    const resume = button("再開", null, null, "primary");
    resume.addEventListener("click", async () => {
      resume.disabled = true;
      try {
        const result = await send("resumeVerification", { host: group.host });
        showMessage(`${group.host} の監視 ${result.resumed} 件を再開しました。`);
        await refresh();
      } catch (error) { showMessage(error.message, true); resume.disabled = false; }
    });
    const actions = el("div", "row-actions");
    actions.append(open, resume);
    row.append(el("strong", "", `人間確認待ち: ${group.host}（${group.count} 件）`), actions);
    alert.append(row);
  }
}

function renderUnread() {
  const count = monitors.filter(monitor => !monitor.trashedAt && monitor.history?.some(entry => !entry.read)).length;
  $("#unread-shortcut").hidden = !count;
  $("#unread-shortcut").textContent = `未読の変更を見る（${count} 件）`;
}

function statusTone(monitor) {
  if (monitor.pausedReason === "verification" || monitor.status === "verification") return "verification";
  if (!monitor.enabled) return "paused";
  return monitor.status === "error" ? "error" : "ok";
}

function renderExisting() {
  const url = currentUrl();
  const matches = url ? monitors.filter(monitor => !monitor.trashedAt && monitor.url === url) : [];
  $("#existing").hidden = !matches.length;
  $("#existing-count").textContent = `${matches.length} 件`;
  const items = $("#existing-list");
  items.replaceChildren();
  for (const monitor of matches.slice(0, 4)) {
    const row = el("div", "existing-row");
    const open = button("", null, null, "existing-item");
    open.append(el("span", "dot " + statusTone(monitor)), el("span", "existing-title", monitor.title));
    open.title = "監視の詳細を開く";
    open.addEventListener("click", () => openPage(`dashboard.html#${monitor.id}`));
    const check = button("確認", null, null, "text-button");
    check.disabled = !monitor.enabled;
    check.addEventListener("click", async () => {
      check.disabled = true;
      showMessage("確認しています…");
      try {
        const result = await send("check", { id: monitor.id });
        const failed = result.status === "error" || result.status === "verification";
        showMessage(failed ? result.error : "確認が完了しました。", failed);
        await refresh();
      } catch (error) { showMessage(error.message, true); check.disabled = false; }
    });
    row.append(open, check);
    items.append(row);
  }
  if (matches.length > 4) items.append(el("p", "hint", `ほか ${matches.length - 4} 件`));
}

async function updateNote() {
  const version = ++noteVersion;
  const url = currentUrl();
  const template = currentTemplate();
  const duplicate = url !== justRegistered && monitors.some(monitor => !monitor.trashedAt && monitor.url === url);
  const notes = duplicate ? ["この URL は登録済みです。"] : [];
  let warning = duplicate;
  if (url && url !== pageUrl && url !== justRegistered) notes.push("要素の有無は最初の確認時に調べます。");
  else if (url && url !== justRegistered && template?.selector) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["extract.js"] });
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (selector, ignore) => {
          try { return globalThis.__openWebMonitorExtract(selector, ignore).matchCount; } catch { return 0; }
        },
        args: [template.selector, template.ignoreSelectors]
      });
      if (!result) warning = true;
      notes.push(result ? `このページで ${result} 個の要素が見つかりました。` : "このページでは監視する要素が見つかりません。");
    } catch { /* The page does not allow inspection; the first check reports the result. */ }
  }
  if (version !== noteVersion) return;
  pageNote.textContent = notes.join(" ");
  pageNote.classList.toggle("warning", warning);
}

// --- Bookmark the URL in the form ---
let savedBookmark = null;
let bookmarkVersion = 0;
async function planCurrentBookmark() {
  const url = currentUrl();
  return planBookmarks([{ url, title: titleInput.value.trim() || readableUrl(url) }], await chrome.bookmarks.getTree());
}
async function updateBookmarkButton() {
  const version = ++bookmarkVersion;
  const url = currentUrl();
  if (savedBookmark?.url !== url) savedBookmark = null;
  $("#bookmark-place").hidden = !savedBookmark;
  const exists = Boolean(url && chrome.bookmarks) && !(await planCurrentBookmark()).add.length;
  if (version !== bookmarkVersion) return;
  $("#bookmark").disabled = !url || exists;
  $("#bookmark").textContent = exists ? "ブックマーク済み" : "ブックマークに保存";
}
$("#bookmark").addEventListener("click", async () => {
  $("#bookmark").disabled = true;
  try {
    if (!chrome.bookmarks) throw new Error("拡張機能を再読み込みしてください");
    const url = currentUrl();
    const [{ folders, add }, stored] = await Promise.all([planCurrentBookmark(), chrome.storage.local.get(BOOKMARK_FOLDER_KEY)]);
    if (add.length) {
      const folder = pickBookmarkFolder(folders, stored[BOOKMARK_FOLDER_KEY]);
      const { id } = await chrome.bookmarks.create({ parentId: folder.id, ...add[0] });
      savedBookmark = { id, url };
      $("#bookmark-folder").replaceChildren(...folders.map(item => new Option(item.path, item.id)));
      $("#bookmark-folder").value = folder.id;
      showMessage("ブックマークに保存しました。");
    }
  } catch (error) { showMessage(error.message, true); }
  await updateBookmarkButton().catch(error => showMessage(error.message, true));
});
$("#bookmark-folder").addEventListener("change", async event => {
  const parentId = event.target.value;
  try {
    await chrome.bookmarks.move(savedBookmark.id, { parentId });
    await chrome.storage.local.set({ [BOOKMARK_FOLDER_KEY]: parentId });
    showMessage("ブックマークの保存先を変更しました。");
  } catch (error) { showMessage(error.message, true); }
});

function sync() {
  const url = currentUrl();
  const changed = url !== pageUrl;
  if (!titleTouched) {
    titleInput.value = changed ? "" : tab?.title || "";
    titleInput.placeholder = "空欄なら最初の確認時にページ名を設定";
  }
  const template = currentTemplate();
  $("#details").hidden = Boolean(template);
  $("#summary").textContent = template ? describeSettings(template, tags) : "ページ全体を監視します。";
  $("#pick").disabled = !pageUrl;
  $("#pick").hidden = Boolean(template);
  $("#submit").disabled = !url;
  renderExisting();
  updateNote();
  updateBookmarkButton().catch(error => showMessage(error.message, true));
}

function suggestTemplate() {
  const host = siteHost(currentUrl());
  const previous = templateSelect.value;
  const suggested = templates.filter(item => host && item.host === host).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  templateOptions(templateSelect, templates, host, templateTouched ? previous : suggested?.id, "使わない");
}

async function refresh() {
  [monitors, templates, tags] = await Promise.all([send("list"), send("listTemplates"), send("listTags")]);
  renderVerificationAlert();
  renderUnread();
  suggestTemplate();
  sync();
}

urlInput.addEventListener("input", () => { showMessage(""); justRegistered = ""; suggestTemplate(); sync(); });
titleInput.addEventListener("input", () => { titleTouched = Boolean(titleInput.value.trim()); });
templateSelect.addEventListener("change", () => { templateTouched = true; sync(); });

$("#register").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = $("#submit");
  submit.disabled = true;
  try {
    const title = titleInput.value.trim();
    const template = currentTemplate();
    const url = cleanUrl(urlInput.value.trim());
    await send("create", { monitor: {
      url, title, autoTitle: !title, ...(template ? { templateId: template.id } : readSettings($("#details-body")))
    } });
    titleTouched = false;
    justRegistered = url;
    await refresh();
    showMessage("登録しました。約 1 分以内に最初の確認をします。");
  } catch (error) { showMessage(error.message, true); }
  finally { submit.disabled = !currentUrl(); }
});

$("#pick").addEventListener("click", async () => {
  try {
    const target = { tabId: tab.id };
    const details = { ...readSettings($("#details-body")), title: titleTouched ? titleInput.value.trim() : "", url: currentUrl() };
    await chrome.scripting.executeScript({ target, files: ["extract.js"] });
    await chrome.scripting.executeScript({ target, func: config => { globalThis.__openWebMonitorPickerConfig = config; }, args: [{ details }] });
    await chrome.scripting.executeScript({ target, files: ["picker.js"] });
    window.close();
  } catch (error) { showMessage(error.message, true); }
});

$("#unread-shortcut").addEventListener("click", () => openPage("dashboard.html?view=unread"));
$("#dashboard").addEventListener("click", () => openPage("dashboard.html"));
$("#open-settings").addEventListener("click", () => openPage("settings.html"));

try {
  await refresh();
  $("#details-body").append(settingsFields({}, tags, { selectors: false, onError: error => showMessage(error.message, true) }));
} catch (error) { showMessage(error.message, true); }
