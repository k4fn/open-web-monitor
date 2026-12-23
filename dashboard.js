import { cleanUrl, intervalParts, intervalFromParts, intervalLabel, verificationGroups } from "./lib.js";
import { visibleMonitorsForView, openMonitorLinks, selectableMonitorIds, monitorHosts } from "./watchlist.js";

const list = document.querySelector("#list");
const search = document.querySelector("#search");
const hostFilter = document.querySelector("#host-filter");
const statusFilter = document.querySelector("#status-filter");
const sort = document.querySelector("#sort");
const editDialog = document.querySelector("#edit-dialog");
const bulkDialog = document.querySelector("#bulk-dialog");
const bulkEditDialog = document.querySelector("#bulk-edit-dialog");
const bulkUrls = document.querySelector("#bulk-urls");
const bulkPreview = document.querySelector("#bulk-preview");
const bulkSubmit = document.querySelector("#bulk-submit");
let monitors = [];
let visibleMonitors = [];
const selectedIds = new Set();
let tags = [];
let view = new URLSearchParams(location.search).get("view") || "all";
let selectedTag = new URLSearchParams(location.search).get("tag");
const recentlyRead = new Set();
let toastTimer;
let pendingRefresh = false;
let refreshTimer;
let bulkPreviewTimer;
let bulkPreviewVersion = 0;

function bulkLines() { return bulkUrls.value.split(/\r?\n/); }

async function updateBulkPreview() {
  const version = ++bulkPreviewVersion;
  const urls = bulkLines();
  if (!urls.some(line => line.trim())) {
    bulkPreview.textContent = "URLを入力してください";
    bulkPreview.classList.remove("error"); bulkSubmit.disabled = true; return;
  }
  try {
    const result = await send("previewBulkDuplicate", { id: bulkDialog.dataset.id, urls });
    if (version !== bulkPreviewVersion) return;
    bulkPreview.textContent = `${result.count} 件を登録 · ${result.skipped} 件をスキップ`;
    bulkPreview.classList.remove("error"); bulkSubmit.disabled = result.count === 0;
  } catch (error) {
    if (version !== bulkPreviewVersion) return;
    bulkPreview.textContent = error.message;
    bulkPreview.classList.add("error"); bulkSubmit.disabled = true;
  }
}

function showToast(message, error = false) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4500);
}

async function send(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...payload });
  if (!result?.ok) throw new Error(result?.error === "不明な操作です" ? "拡張機能を再読み込みしてください" : result?.error || "操作に失敗しました");
  return result.value;
}

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, action, id, className = "small-button") {
  const node = el("button", className, label);
  node.type = "button";
  node.dataset.action = action;
  node.dataset.id = id;
  return node;
}

function dateText(value) { return value ? new Date(value).toLocaleString("ja-JP") : "未確認"; }
function shortDateText(value) {
  if (!value) return "未確認";
  const date = new Date(value);
  const time = date.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function nextCheckHint(monitor) {
  if (!monitor.enabled) return "停止中";
  if (!monitor.nextCheckAt) return "まもなく確認";
  const diffMin = Math.max(0, Math.round((monitor.nextCheckAt - Date.now()) / 60000));
  if (diffMin <= 1) return "次回: まもなく";
  if (diffMin < 60) return `次回: 約 ${diffMin} 分後`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return mins ? `次回: 約 ${hours} 時間 ${mins} 分後` : `次回: 約 ${hours} 時間後`;
}

function editField(labelText, name, value, type = "text", className = "") {
  const label = el("label", className);
  label.append(el("span", "field-label", labelText));
  const input = el("input");
  input.name = name; input.type = type; input.value = value;
  label.append(input);
  return label;
}

function renderDiffParagraph(changed, prefix, suffix, markClass) {
  const p = el("p");
  if (prefix) p.append(el("span", "diff-context", prefix));
  if (changed) {
    const mark = el("mark", markClass, changed);
    p.append(mark);
  } else if (!prefix && !suffix) {
    p.append(el("span", "diff-context", "（空）"));
  }
  if (suffix) p.append(el("span", "diff-context", suffix));
  return p;
}

function renderDetail(monitor, initialTab = "settings") {
  const detail = el("div", "detail");
  const isVerification = monitor.pausedReason === "verification" || monitor.status === "verification";
  const historyCount = monitor.history?.length || 0;

  const head = el("div", "edit-head");
  const headCopy = el("div", "edit-head-copy");
  const titleLink = el("a", "edit-title-link", monitor.title || new URL(monitor.url).hostname);
  titleLink.href = monitor.url; titleLink.target = "_blank"; titleLink.rel = "noopener noreferrer";
  const heading = el("h3");
  heading.append(titleLink);
  headCopy.append(heading, el("p", "edit-url-sub", decodeURI(monitor.url)));
  const headActions = el("div", "edit-head-actions");
  const close = button("✕", "closeEdit", monitor.id, "small-button edit-close");
  close.setAttribute("aria-label", "詳細画面を閉じる");
  headActions.append(button("ページで要素を選び直す ↗", "openPicker", monitor.id, "secondary"), close);
  head.append(headCopy, headActions);
  detail.append(head);

  const tabBar = el("div", "detail-tabs");
  tabBar.setAttribute("role", "tablist");
  const settingsTab = el("button", "detail-tab" + (initialTab === "settings" ? " active" : ""), "監視の設定");
  settingsTab.type = "button"; settingsTab.dataset.tab = "settings"; settingsTab.setAttribute("role", "tab");
  const historyTab = el("button", "detail-tab" + (initialTab === "history" ? " active" : ""));
  historyTab.type = "button"; historyTab.dataset.tab = "history"; historyTab.setAttribute("role", "tab");
  historyTab.append(document.createTextNode("変更履歴・現在の内容 "));
  if (historyCount) historyTab.append(el("span", "tab-badge", String(historyCount)));
  tabBar.append(historyTab, settingsTab);
  detail.append(tabBar);

  // --- History & Current Content Panel ---
  const historyPanel = el("div", "detail-panel");
  historyPanel.dataset.panel = "history";
  historyPanel.hidden = initialTab !== "history";

  if (monitor.error) {
    const note = el("div", isVerification ? "detail-alert verification" : "detail-alert error");
    note.append(el("p", "", `${isVerification ? "認証待ち" : "前回のエラー"}: ${monitor.error}`));
    if (isVerification) {
      const noteActions = el("div", "detail-alert-actions");
      const openBtn = el("button", "secondary", "認証ページを開く ↗");
      openBtn.type = "button"; openBtn.dataset.action = "openVerification"; openBtn.dataset.url = monitor.verificationUrl || monitor.url;
      const resumeBtn = el("button", "primary", "認証後に再開");
      resumeBtn.type = "button"; resumeBtn.dataset.action = "resumeVerification"; resumeBtn.dataset.host = new URL(monitor.url).hostname.toLowerCase();
      noteActions.append(openBtn, resumeBtn);
      note.append(noteActions);
    }
    historyPanel.append(note);
  }

  const snapshotSection = el("section", "snapshot-section");
  const snapshotHead = el("div", "snapshot-head");
  snapshotHead.append(el("h4", "", "現在の取得内容"));
  const snapshotMeta = el("div", "snapshot-meta");
  const currentText = monitor.text === null ? "" : monitor.text;
  snapshotMeta.append(el("span", "", monitor.text === null ? "未取得" : `${currentText.length.toLocaleString()} 文字 · 最終確認 ${dateText(monitor.lastCheckAt)}`));
  if (currentText) {
    const copyBtn = button("コピー", "copyText", monitor.id, "small-button");
    snapshotMeta.append(copyBtn);
  }
  snapshotHead.append(snapshotMeta);
  snapshotSection.append(snapshotHead);
  const snapshotBody = el("pre", "snapshot-text", monitor.text === null ? "初回の確認待ちです。" : currentText || "（空のテキスト）");
  snapshotSection.append(snapshotBody);
  historyPanel.append(snapshotSection);

  historyPanel.append(el("h4", "history-title", "変更履歴"));
  if (!historyCount) {
    historyPanel.append(el("p", "empty-history", "まだ変更は記録されていません。"));
  } else {
    for (const entry of monitor.history || []) {
      const item = el("article", `history-item${entry.read ? "" : " new"}`);
      const itemHead = el("div", "history-item-head");
      itemHead.append(el("time", "", dateText(entry.at)));
      if (!entry.read) itemHead.append(el("span", "history-unread-tag", "未読"));
      item.append(itemHead);
      const removed = el("div", "diff-removed");
      removed.append(el("span", "diff-label", "変更前"), renderDiffParagraph(entry.before, entry.prefix, entry.suffix, "diff-mark-del"));
      const added = el("div", "diff-added");
      added.append(el("span", "diff-label", "変更後"), renderDiffParagraph(entry.after, entry.prefix, entry.suffix, "diff-mark-add"));
      item.append(removed, added);
      historyPanel.append(item);
    }
  }
  detail.append(historyPanel);

  // --- Settings Panel ---
  const settingsPanel = el("div", "detail-panel");
  settingsPanel.dataset.panel = "settings";
  settingsPanel.hidden = initialTab !== "settings";

  const form = el("form", "edit-form");
  form.dataset.id = monitor.id;

  const basics = el("div", "edit-section");
  basics.append(el("h4", "", "基本情報"));
  const basicsGrid = el("div", "edit-basics-grid");
  basicsGrid.append(editField("名前", "title", monitor.title), editField("監視する URL", "url", decodeURI(monitor.url), "url", "url-edit"));
  basics.append(basicsGrid);
  form.append(basics);

  const ruleGrid = el("div", "edit-rules-grid");
  const target = el("section", "edit-section");
  target.append(el("h4", "", "監視する要素"), el("p", "section-hint", "CSS セレクターを指定します。空欄ならページ全体を監視します。"));
  target.append(editField("CSS セレクター", "selector", monitor.selector, "text", "selector-edit"));
  ruleGrid.append(target);
  const ignore = el("section", "edit-section");
  ignore.append(el("h4", "", "無視する要素"), el("p", "section-hint", "監視範囲から除く CSS セレクターを、1 行に 1 つ入力します。"));
  const ignoreLabel = el("label", "ignore-edit");
  ignoreLabel.append(el("span", "field-label", "除外する CSS セレクター"));
  const ignoreInput = el("textarea"); ignoreInput.name = "ignoreSelectors";
  ignoreInput.rows = 4; ignoreInput.value = (monitor.ignoreSelectors || []).join("\n");
  ignoreInput.placeholder = ".advertisement\narticle header";
  ignoreLabel.append(ignoreInput); ignore.append(ignoreLabel); ruleGrid.append(ignore);
  form.append(ruleGrid);

  const tagSection = el("section", "edit-section");
  tagSection.append(el("h4", "", "タグ"));
  const tagChoices = el("div", "tag-choices");
  for (const tag of tags) {
    const label = el("label", "tag-choice");
    const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.name = "tagIds"; checkbox.value = tag.id;
    checkbox.checked = (monitor.tagIds || []).includes(tag.id);
    label.append(checkbox, el("span", "", tag.name)); tagChoices.append(label);
  }
  tagSection.append(tagChoices);
  const tagCreate = el("div", "tag-create");
  const tagName = el("input"); tagName.type = "text"; tagName.className = "tag-create-input";
  tagName.placeholder = "新しいタグ名"; tagName.maxLength = 80; tagName.setAttribute("aria-label", "新しいタグ名");
  tagCreate.append(tagName, button("タグを作成して選択", "createTagInEditor", monitor.id, "secondary"));
  tagSection.append(tagCreate); form.append(tagSection);

  const schedule = el("section", "edit-section schedule-section");
  schedule.append(el("h4", "", "確認間隔"), el("p", "section-hint", "1 分〜7 日。Chrome が起動中に確認します。"));
  const interval = el("div", "interval-editor");
  const parts = intervalParts(monitor.intervalMinutes);
  const amountLabel = editField("間隔", "intervalValue", parts.value, "number");
  const amount = amountLabel.querySelector("input"); amount.min = "1"; amount.step = "1"; amount.required = true;
  const unitLabel = el("label"); unitLabel.append(el("span", "field-label", "単位"));
  const unit = el("select"); unit.name = "intervalUnit";
  for (const [value, text] of [["minute", "分"], ["hour", "時間"], ["day", "日"]]) {
    const option = el("option", "", text); option.value = value; option.selected = value === parts.unit; unit.append(option);
  }
  unitLabel.append(unit); interval.append(amountLabel, unitLabel);
  schedule.append(interval);
  const presets = el("div", "interval-presets");
  presets.append(el("span", "", "よく使う間隔"));
  for (const [minutes, text] of [[15, "15 分"], [60, "1 時間"], [360, "6 時間"], [1440, "1 日"], [10080, "7 日"]]) {
    const preset = button(text, "intervalPreset", monitor.id, "preset-button"); preset.dataset.minutes = minutes; presets.append(preset);
  }
  schedule.append(presets); form.append(schedule);

  const notificationSection = el("section", "edit-section");
  notificationSection.append(el("h4", "", "変更通知"));
  const notificationLabel = el("label", "notification-toggle");
  const notificationInput = el("input"); notificationInput.type = "checkbox";
  notificationInput.name = "notificationsEnabled"; notificationInput.checked = monitor.notificationsEnabled !== false;
  notificationLabel.append(notificationInput, el("span", "", "この監視で変更が見つかったら通知する"));
  notificationSection.append(notificationLabel, el("p", "section-hint", "OFFでも変更履歴と未読表示は記録されます。"));
  form.append(notificationSection);

  const footer = el("div", "edit-footer");
  const save = button("変更を保存", "save", monitor.id, "primary");
  save.type = "submit";
  footer.append(save, button("この監視を複製", "duplicate", monitor.id, "secondary"), button("複数URLに複製", "bulkDuplicate", monitor.id, "secondary"), button("ごみ箱へ移動", "delete", monitor.id, "small-button danger"));
  form.append(footer);
  settingsPanel.append(form);
  detail.append(settingsPanel);

  tabBar.addEventListener("click", event => {
    const tab = event.target.closest(".detail-tab");
    if (!tab) return;
    const selected = tab.dataset.tab;
    for (const btn of tabBar.querySelectorAll(".detail-tab")) btn.classList.toggle("active", btn === tab);
    historyPanel.hidden = selected !== "history";
    settingsPanel.hidden = selected !== "settings";
  });

  return detail;
}

function renderHostOptions() {
  const hosts = monitorHosts(monitors);
  const previous = hostFilter.value;
  hostFilter.replaceChildren();
  const allOption = el("option", "", "すべてのサイト");
  allOption.value = "";
  hostFilter.append(allOption);
  for (const { host, count } of hosts) {
    const option = el("option", "", `${host} (${count})`);
    option.value = host;
    hostFilter.append(option);
  }
  hostFilter.value = hosts.some(item => item.host === previous) ? previous : "";
  hostFilter.hidden = view === "trash" || hosts.length < 2;
  statusFilter.hidden = view === "trash" || view === "error" || view === "verification";
  if (statusFilter.hidden) statusFilter.value = "all";
}

function renderNavigation() {
  const active = monitors.filter(m => !m.trashedAt);
  const verificationCount = active.filter(m => m.pausedReason === "verification" || m.status === "verification").length;
  const unreadCount = active.filter(m => m.history?.some(h => !h.read)).length;
  const errorCount = active.filter(m => m.status === "error").length;
  const runningCount = active.filter(m => m.enabled && m.pausedReason !== "verification").length;
  const pausedCount = active.filter(m => !m.enabled && m.pausedReason !== "verification").length;

  const counts = {
    all: active.length,
    unread: unreadCount,
    verification: verificationCount,
    error: errorCount,
    trash: monitors.length - active.length
  };
  document.querySelector("#nav-verification").hidden = verificationCount === 0 && view !== "verification";
  for (const name of ["all", "unread", "verification", "error", "trash"]) {
    const countNode = document.querySelector("#count-" + name);
    if (countNode) countNode.textContent = counts[name] || "";
    const navNode = document.querySelector('[data-view="' + name + '"]');
    if (navNode) navNode.classList.toggle("active", view === name);
  }
  const nav = document.querySelector("#tag-nav"); nav.replaceChildren();
  for (const tag of tags) {
    const row = el("div", "tag-nav-row");
    const item = button("", "viewTag", tag.id, "nav-item" + (view === "tag" && selectedTag === tag.id ? " active" : ""));
    const label = el("span", "nav-label");
    label.append(el("span", "tag-dot"), document.createTextNode(tag.name));
    item.append(label, el("span", "nav-count", active.filter(m => m.tagIds?.includes(tag.id)).length || ""));
    row.append(item, button("⋯", "tagMenu", tag.id, "tag-menu-button")); nav.append(row);
  }
  const title = view === "tag" ? tags.find(t => t.id === selectedTag)?.name || "タグ" :
    ({ all: "すべて", unread: "未読", verification: "認証待ち", error: "エラー", trash: "ごみ箱" })[view] || "すべて";
  document.querySelector("#view-title").textContent = title;

  const summaryParts = [];
  if (view === "trash") {
    summaryParts.push(`ごみ箱 ${counts.trash} 件`);
  } else {
    summaryParts.push(`稼働中 ${runningCount}`);
    if (pausedCount) summaryParts.push(`停止 ${pausedCount}`);
    if (unreadCount) summaryParts.push(`未読 ${unreadCount}`);
    if (verificationCount) summaryParts.push(`認証待ち ${verificationCount}`);
    if (errorCount) summaryParts.push(`エラー ${errorCount}`);
  }
  document.querySelector("#view-summary").textContent = summaryParts.join(" · ");

  const batch = document.querySelector("#batch-check");
  batch.hidden = !["all", "error"].includes(view);
  batch.textContent = view === "error" ? "エラーのみ確認" : "全て確認";
  document.querySelector("#add-panel").hidden = view === "trash";
  renderHostOptions();
}

function syncSelectionUI() {
  const eligibleIds = selectableMonitorIds(visibleMonitors);
  const visibleIds = new Set(eligibleIds);
  for (const id of selectedIds) if (!visibleIds.has(id)) selectedIds.delete(id);
  const selectAll = document.querySelector("#select-all");
  selectAll.disabled = eligibleIds.length === 0;
  selectAll.checked = eligibleIds.length > 0 && eligibleIds.every(id => selectedIds.has(id));
  selectAll.indeterminate = selectedIds.size > 0 && !selectAll.checked;
  document.querySelector("#selected-count").textContent = selectedIds.size;
  document.querySelector("#selection-bar").hidden = selectedIds.size === 0;
  document.querySelector("#selection-active-actions").hidden = view === "trash";
  document.querySelector("#selection-trash-actions").hidden = view !== "trash";
  const selectedHaveUnread = [...selectedIds].some(id => monitors.find(m => m.id === id)?.history?.some(h => !h.read));
  document.querySelector("#bulk-read-selected").hidden = !selectedHaveUnread;
  if (bulkEditDialog.open) {
    document.querySelector("#bulk-edit-count").textContent = selectedIds.size + " 件の監視を編集します";
    if (!selectedIds.size) document.querySelector("#bulk-edit-submit").disabled = true;
  }
  for (const checkbox of list.querySelectorAll(".monitor-select")) {
    checkbox.checked = selectedIds.has(checkbox.dataset.id);
    checkbox.closest(".monitor-card").classList.toggle("selected", checkbox.checked);
  }
}

function renderVerificationBanner() {
  const banner = document.querySelector("#verification-banner");
  const groups = verificationGroups(monitors);
  banner.replaceChildren();
  banner.hidden = !groups.length;
  for (const group of groups) {
    const item = el("div", "verification-item");
    const copy = el("div", "verification-copy");
    copy.append(
      el("strong", "", `${group.host} で人間確認が必要です`),
      el("p", "", `${group.count} 件の監視を一時停止しています。認証ページを開いて確認を完了したあと、再開してください。`)
    );
    const actions = el("div", "verification-actions");
    const open = el("button", "secondary", "認証ページを開く ↗");
    open.type = "button";
    open.dataset.action = "openVerification";
    open.dataset.url = group.url;
    const resume = el("button", "primary", "認証後に再開");
    resume.type = "button";
    resume.dataset.action = "resumeVerification";
    resume.dataset.host = group.host;
    actions.append(open, resume);
    item.append(copy, actions);
    banner.append(item);
  }
}

function render() {
  renderNavigation();
  renderVerificationBanner();
  const visible = visibleMonitorsForView(monitors, {
    view,
    selectedTag,
    query: search.value,
    recentlyRead,
    sort: sort.value,
    hostFilter: hostFilter.hidden ? "" : hostFilter.value,
    statusFilter: statusFilter.hidden ? "all" : statusFilter.value
  });
  visibleMonitors = visible;
  const visibleUnreadCount = visible.filter(m => !m.trashedAt && m.history?.some(h => !h.read)).length;
  const markAllReadBtn = document.querySelector("#mark-all-read");
  markAllReadBtn.hidden = view === "trash" || visibleUnreadCount === 0;
  markAllReadBtn.textContent = visibleUnreadCount ? `すべて既読 (${visibleUnreadCount})` : "すべて既読";

  document.querySelector("#open-all-links").disabled = !visible.length;
  document.querySelector("#visible-count").textContent = visible.length + " 件";
  list.replaceChildren();
  if (!visible.length) {
    const empty = el("div", "empty");
    const hasFilter = Boolean(search.value.trim() || (!hostFilter.hidden && hostFilter.value) || (!statusFilter.hidden && statusFilter.value !== "all"));
    empty.append(
      el("strong", "", hasFilter ? "条件に一致する監視はありません" : "ここに表示する監視はありません"),
      el("p", "", hasFilter ? "検索ワードや絞り込み条件を見直してください。" : view === "unread" ? "未読の変更はありません。" : "上の「＋ URL から監視を追加」または拡張アイコンから追加できます。")
    );
    list.append(empty);
    syncSelectionUI();
    return;
  }
  for (const monitor of visible) {
    const unread = (monitor.history || []).filter(h => !h.read).length;
    const historyCount = (monitor.history || []).length;
    const faded = view === "unread" && recentlyRead.has(monitor.id) && !unread;
    const isVerification = monitor.pausedReason === "verification" || monitor.status === "verification";
    const card = el("article", "monitor-card" + (unread ? " has-unread" : "") + (faded ? " recently-read" : "") + (isVerification ? " is-verification" : ""));
    const main = el("div", "monitor-main"), left = el("div", "monitor-info");
    const infoRow = el("div", "monitor-info-row");
    const checkbox = el("input", "monitor-select");
    checkbox.type = "checkbox"; checkbox.dataset.id = monitor.id;
    checkbox.checked = selectedIds.has(monitor.id);
    checkbox.setAttribute("aria-label", (monitor.title || monitor.url) + " を選択");
    infoRow.append(checkbox);
    const link = el("a", "title-link", monitor.title || new URL(monitor.url).hostname);
    link.href = monitor.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.dataset.monitorId = monitor.id;
    infoRow.append(link); left.append(infoRow);
    const tagNames = tags.filter(t => monitor.tagIds?.includes(t.id)).map(t => t.name);
    left.append(el("div", "meta", new URL(monitor.url).hostname + (monitor.selector ? " · 部分" : " · 全体") + (tagNames.length ? " · " + tagNames.join(", ") : "") + (monitor.notificationsEnabled === false ? " · 通知OFF" : "")));

    const summary = monitor.status === "error" || isVerification ? monitor.error : monitor.text === null ? "初回の確認待ち" : monitor.text || "（空のテキスト）";
    const excerptClass = "excerpt" + (isVerification ? " is-verification" : monitor.status === "error" ? " is-error" : "");
    const excerpt = el("div", excerptClass, String(summary || "").slice(0, 260));
    excerpt.title = String(summary || "").slice(0, 1000);

    const changes = el("button", "change-count " + (unread ? "has-changes" : historyCount ? "has-history" : "no-change"), unread ? unread + " 件" : historyCount ? historyCount + " 件" : "—");
    changes.type = "button";
    changes.dataset.action = "history";
    changes.dataset.id = monitor.id;
    changes.title = unread ? "未読の変更履歴を表示" : historyCount ? "変更履歴と現在の内容を表示" : "現在の取得内容を表示";

    const checked = el("div", "checked", shortDateText(monitor.lastCheckAt));
    checked.title = `最終確認: ${dateText(monitor.lastCheckAt)} / ${nextCheckHint(monitor)}`;

    const interval = el("div", "interval", intervalLabel(monitor.intervalMinutes));
    const actions = el("div", "monitor-actions");
    if (view === "trash") {
      actions.append(el("span", "status paused", "ごみ箱"), button("復元", "restore", monitor.id, "row-button"), button("完全削除", "deletePermanently", monitor.id, "row-button danger"));
    } else {
      const statusClass = isVerification ? "verification" : !monitor.enabled ? "paused" : monitor.status;
      const statusLabel = isVerification ? "認証待ち" : !monitor.enabled ? "停止中" : monitor.status === "error" ? "エラー" : monitor.status === "new" ? "初回待ち" : "稼働中";
      actions.append(el("span", "status " + statusClass, statusLabel));
      actions.append(button("確認", "check", monitor.id, "row-button"), button(monitor.enabled ? "停止" : "再開", "toggle", monitor.id, "row-button"), button("複製", "duplicate", monitor.id, "row-button"), button("編集", "edit", monitor.id, "row-button"));
    }
    main.append(left, excerpt, changes, checked, interval, actions); card.append(main); list.append(card);
  }
  syncSelectionUI();
}

async function openEditor(id, tab = "settings") {
  let monitor = monitors.find(item => item.id === id);
  if (!monitor) return;
  if (monitor.history?.some(entry => !entry.read)) {
    await send("markRead", { id });
    await refresh();
    monitor = monitors.find(item => item.id === id);
    if (!monitor) return;
  }
  if (editDialog.open) editDialog.close();
  editDialog.replaceChildren(renderDetail(monitor, tab));
  editDialog.showModal();
}

async function refresh() {
  [monitors, tags] = await Promise.all([send("list"), send("listTags")]);
  for (const id of recentlyRead) if (monitors.find(m => m.id === id)?.history?.some(h => !h.read)) recentlyRead.delete(id);
  render(); refreshBatchProgress().catch(() => {});
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (document.activeElement?.closest(".edit-form")) { pendingRefresh = true; return; }
    refresh().catch(error => showToast(error.message, true));
  }, 120);
}

document.querySelector("#add-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector("#form-message");
  const data = Object.fromEntries(new FormData(form));
  try {
    data.url = cleanUrl(data.url);
    await send("create", { monitor: data });
    form.reset(); message.textContent = "追加しました。"; showToast("監視を追加しました"); await refresh();
  } catch (error) { message.textContent = error.message; }
});

editDialog.addEventListener("keydown", event => {
  if (event.key === "Enter" && event.target.matches(".tag-create-input")) {
    event.preventDefault();
    event.target.closest(".tag-create").querySelector("button").click();
  }
});

editDialog.addEventListener("submit", async event => {
  if (!event.target.matches(".edit-form")) return;
  event.preventDefault();
  try {
    const patch = Object.fromEntries(new FormData(event.target));
    patch.tagIds = [...event.target.querySelectorAll('input[name="tagIds"]:checked')].map(input => input.value);
    patch.notificationsEnabled = event.target.elements.notificationsEnabled.checked;
    patch.intervalMinutes = intervalFromParts(patch.intervalValue, patch.intervalUnit);
    delete patch.intervalValue; delete patch.intervalUnit;
    patch.url = cleanUrl(patch.url);
    await send("update", { id: event.target.dataset.id, patch });
    editDialog.close();
    await refresh(); showToast("設定を保存しました");
  } catch (error) { showToast(error.message, true); }
});

document.addEventListener("click", async event => {
  const link = event.target.closest("a[data-monitor-id]");
  if (link) {
    const id = link.dataset.monitorId;
    const monitor = monitors.find(item => item.id === id);
    if (monitor?.history?.some(entry => !entry.read)) {
      if (view === "unread") {
        recentlyRead.add(id);
        link.closest(".monitor-card")?.classList.add("recently-read");
      }
      send("markRead", { id }).then(refresh).catch(error => showToast(error.message, true));
    }
    return;
  }
  const target = event.target.closest("button[data-action]");
  if (!target) return;
  const { action, id } = target.dataset;
  if (action === "openVerification") {
    chrome.tabs.create({ url: target.dataset.url, active: true }).catch(error => showToast(error.message, true));
    return;
  }
  if (action === "resumeVerification") {
    const host = target.dataset.host;
    target.disabled = true;
    try {
      const result = await send("resumeVerification", { host });
      if (editDialog.open) editDialog.close();
      await refresh();
      showToast(`${host} の監視 ${result.resumed} 件を再開しました（約 1 分以内に確認します）`);
    } catch (error) { showToast(error.message, true); await refresh(); }
    return;
  }
  if (action === "viewTag") { navigate("tag", id); return; }
  if (action === "createTagInEditor") {
    const form = target.closest(".edit-form");
    const input = form.querySelector(".tag-create-input");
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    try {
      const tag = await send("createTag", { name });
      tags.push(tag);
      const label = el("label", "tag-choice");
      const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.name = "tagIds";
      checkbox.value = tag.id; checkbox.checked = true;
      label.append(checkbox, el("span", "", tag.name));
      form.querySelector(".tag-choices").append(label);
      input.value = "";
      renderNavigation();
      showToast("タグを作成しました。変更を保存すると監視に付きます");
    } catch (error) { showToast(error.message, true); }
    return;
  }
  if (action === "tagMenu") {
    const tag = tags.find(item => item.id === id); if (!tag) return;
    const name = prompt("タグ名を変更します。空欄にすると削除を確認します。", tag.name);
    if (name === null) return;
    try {
      if (name.trim()) await send("renameTag", { id, name });
      else if (confirm("「" + tag.name + "」を削除しますか？監視は残ります。")) await send("deleteTag", { id });
      await refresh();
    } catch (error) { showToast(error.message, true); } return;
  }
  const monitor = monitors.find(item => item.id === id);
  if (!monitor) return;
  try {
    if (action === "intervalPreset") {
      const { value, unit } = intervalParts(Number(target.dataset.minutes));
      const form = target.closest(".edit-form");
      form.elements.intervalValue.value = value;
      form.elements.intervalUnit.value = unit;
      for (const preset of form.querySelectorAll('[data-action="intervalPreset"]')) preset.classList.toggle("selected", preset === target);
      return;
    }
    if (action === "copyText") {
      await navigator.clipboard.writeText(monitor.text || "");
      showToast("取得テキストをコピーしました");
      return;
    }
    if (action === "history") {
      await openEditor(id, "history");
    } else if (action === "edit") {
      await openEditor(id, "settings");
    } else if (action === "closeEdit") {
      editDialog.close();
    } else if (action === "toggle") {
      await send("update", { id, patch: { enabled: !monitor.enabled } }); await refresh();
    } else if (action === "check") {
      target.disabled = true; target.textContent = "…";
      const checked = await send("check", { id }); await refresh();
      const isIssue = checked.status === "error" || checked.status === "verification";
      showToast(isIssue ? checked.error : "確認が完了しました", isIssue);
    } else if (action === "openPicker") {
      target.disabled = true; target.textContent = "ページを開いています…";
      await send("openPicker", { id });
      editDialog.close();
      showToast("開いたページで要素を選び直してください");
    } else if (action === "duplicate") {
      const copy = await send("duplicate", { id });
      if (editDialog.open) editDialog.close();
      await refresh();
      await openEditor(copy.id, "settings");
      showToast("監視を複製しました");
    } else if (action === "bulkDuplicate") {
      if (editDialog.open) editDialog.close();
      bulkDialog.dataset.id = id;
      document.querySelector("#bulk-source").textContent = `元の監視: ${monitor.title}`;
      bulkUrls.value = "";
      updateBulkPreview();
      bulkDialog.showModal();
      bulkUrls.focus();
    } else if (action === "delete") {
      if (!confirm("「" + monitor.title + "」をごみ箱へ移動しますか？")) return;
      await send("delete", { id }); if (editDialog.open) editDialog.close(); await refresh();
    } else if (action === "restore") {
      await send("restore", { id }); await refresh();
    } else if (action === "deletePermanently") {
      if (!confirm("「" + monitor.title + "」を完全に削除しますか？元に戻せません。")) return;
      await send("deletePermanently", { id }); await refresh();
    }
  } catch (error) { showToast(error.message, true); await refresh(); }
});

bulkUrls.addEventListener("input", () => {
  clearTimeout(bulkPreviewTimer);
  bulkPreviewTimer = setTimeout(updateBulkPreview, 250);
});
document.querySelector("#bulk-close").addEventListener("click", () => bulkDialog.close());
document.querySelector("#bulk-cancel").addEventListener("click", () => bulkDialog.close());
document.querySelector("#bulk-form").addEventListener("submit", async event => {
  event.preventDefault();
  bulkSubmit.disabled = true;
  try {
    const result = await send("bulkDuplicate", { id: bulkDialog.dataset.id, urls: bulkLines() });
    bulkDialog.close();
    await refresh();
    showToast(`${result.created} 件を登録、${result.skipped} 件をスキップしました`);
  } catch (error) {
    bulkPreview.textContent = error.message;
    bulkPreview.classList.add("error");
    bulkSubmit.disabled = false;
  }
});

function updateBulkEditControls() {
  const intervalEnabled = document.querySelector("#bulk-set-interval").checked;
  const tagMode = document.querySelector("#bulk-tag-mode").value;
  const notificationMode = document.querySelector("#bulk-notification-mode").value;
  document.querySelector("#bulk-interval-value").disabled = !intervalEnabled;
  document.querySelector("#bulk-interval-unit").disabled = !intervalEnabled;
  const tagCheckboxes = [...document.querySelectorAll('#bulk-tag-choices input[type="checkbox"]')];
  for (const checkbox of tagCheckboxes) checkbox.disabled = tagMode === "none";
  const hasChosenTags = tagCheckboxes.some(checkbox => checkbox.checked);
  document.querySelector("#bulk-edit-submit").disabled =
    !selectedIds.size || (!intervalEnabled && tagMode === "none" && notificationMode === "none") || (tagMode !== "none" && !hasChosenTags);
}

document.querySelector("#bulk-edit-open").addEventListener("click", () => {
  if (!selectedIds.size) return;
  document.querySelector("#bulk-edit-count").textContent = selectedIds.size + " 件の監視を編集します";
  document.querySelector("#bulk-edit-error").textContent = "";
  document.querySelector("#bulk-edit-form").reset();
  const choices = document.querySelector("#bulk-tag-choices"); choices.replaceChildren();
  for (const tag of tags) {
    const label = el("label", "tag-choice");
    const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.value = tag.id;
    label.append(checkbox, el("span", "", tag.name)); choices.append(label);
  }
  if (!tags.length) choices.append(el("p", "section-hint", "タグがありません。サイドバーから作成してください。"));
  updateBulkEditControls();
  bulkEditDialog.showModal();
});
document.querySelector("#bulk-edit-close").addEventListener("click", () => bulkEditDialog.close());
document.querySelector("#bulk-edit-cancel").addEventListener("click", () => bulkEditDialog.close());
document.querySelector("#bulk-set-interval").addEventListener("change", updateBulkEditControls);
document.querySelector("#bulk-tag-mode").addEventListener("change", updateBulkEditControls);
document.querySelector("#bulk-notification-mode").addEventListener("change", updateBulkEditControls);
document.querySelector("#bulk-tag-choices").addEventListener("change", updateBulkEditControls);
document.querySelector("#bulk-edit-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = document.querySelector("#bulk-edit-submit");
  const errorNote = document.querySelector("#bulk-edit-error");
  const ids = [...selectedIds];
  const tagMode = document.querySelector("#bulk-tag-mode").value;
  const notificationMode = document.querySelector("#bulk-notification-mode").value;
  const payload = { ids, tagMode };
  try {
    if (document.querySelector("#bulk-set-interval").checked) {
      payload.intervalMinutes = intervalFromParts(
        document.querySelector("#bulk-interval-value").value,
        document.querySelector("#bulk-interval-unit").value
      );
    }
    if (tagMode !== "none") {
      payload.tagIds = [...document.querySelectorAll('#bulk-tag-choices input[type="checkbox"]:checked')].map(input => input.value);
      if (!payload.tagIds.length) throw new Error("変更するタグを選択してください");
    }
    if (notificationMode !== "none") payload.notificationsEnabled = notificationMode === "on";
    submit.disabled = true;
    const result = await send("bulkUpdate", payload);
    bulkEditDialog.close();
    selectedIds.clear();
    await refresh();
    showToast(result.updated + " 件の監視を更新しました");
  } catch (error) { errorNote.textContent = error.message; updateBulkEditControls(); }
});

function navigate(next, tagId = null) {
  selectedIds.clear();
  view = next; selectedTag = tagId;
  const params = new URLSearchParams();
  if (view !== "all") params.set("view", view);
  if (tagId) params.set("tag", tagId);
  history.pushState(null, "", location.pathname + (params.size ? "?" + params : ""));
  render();
}
document.querySelectorAll(".sidebar [data-view]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.view)));
document.querySelector("#add-tag").addEventListener("click", async () => {
  const name = prompt("新しいタグ名"); if (!name?.trim()) return;
  try { const tag = await send("createTag", { name }); await refresh(); navigate("tag", tag.id); }
  catch (error) { showToast(error.message, true); }
});
window.addEventListener("popstate", () => {
  selectedIds.clear();
  const params = new URLSearchParams(location.search);
  view = params.get("view") || "all"; selectedTag = params.get("tag"); render();
});
async function refreshBatchProgress() {
  const job = await send("getBatchJob");
  const node = document.querySelector("#batch-progress");
  const textNode = document.querySelector("#batch-progress-text");
  const fillNode = document.querySelector("#batch-progress-fill");
  if (!job || job.status !== "running") {
    textNode.textContent = "";
    fillNode.style.width = "0%";
    node.hidden = true;
    document.querySelector("#batch-check").disabled = false;
    return;
  }
  const label = job.scope === "error" ? "エラーのみ確認" : job.scope === "selected" ? "選択した監視を確認" : "全て確認";
  const pct = job.ids.length ? Math.round((job.done / job.ids.length) * 100) : 0;
  node.hidden = false;
  textNode.textContent = `${label} ${job.done}/${job.ids.length}`;
  fillNode.style.width = `${pct}%`;
  document.querySelector("#batch-check").disabled = true;
}
document.querySelector("#batch-cancel").addEventListener("click", async () => {
  try {
    await send("cancelBatch");
    await refreshBatchProgress();
    showToast("一括確認を中止しました");
  } catch (error) { showToast(error.message, true); }
});
document.querySelector("#mark-all-read").addEventListener("click", async () => {
  const ids = visibleMonitors.filter(m => !m.trashedAt && m.history?.some(h => !h.read)).map(m => m.id);
  if (!ids.length) return;
  try {
    const result = await send("markAllRead", { ids });
    recentlyRead.clear();
    await refresh();
    showToast(`${result.updated} 件を既読にしました`);
  } catch (error) { showToast(error.message, true); }
});
document.querySelector("#open-all-links").addEventListener("click", async event => {
  const button = event.currentTarget;
  const targets = [...visibleMonitors];
  if (!targets.length) return;
  const openingUnread = view === "unread";
  button.disabled = true;
  try {
    const result = await openMonitorLinks(targets, {
      createTab: url => chrome.tabs.create({ url, active: false }),
      markRead: id => send("markRead", { id }),
      onOpened: monitor => { if (openingUnread) recentlyRead.add(monitor.id); }
    });
    await refresh();
    const issues = [
      result.failed ? "開けなかったリンク " + result.failed + " 件" : "",
      result.readFailed ? "既読処理失敗 " + result.readFailed + " 件" : ""
    ].filter(Boolean);
    showToast(result.opened + " 件のリンクを開きました" + (issues.length ? " · " + issues.join(" · ") : ""), Boolean(issues.length));
  } catch (error) { showToast(error.message, true); }
  finally { button.disabled = !visibleMonitors.length; }
});
document.querySelector("#batch-check").addEventListener("click", async () => {
  try { await send("startBatch", { scope: view === "error" ? "error" : "all" }); await refreshBatchProgress(); }
  catch (error) { showToast(error.message, true); }
});
async function runSelectedAction(action) {
  const ids = [...selectedIds];
  if (!ids.length) return;
  for (const node of document.querySelectorAll("#selection-bar button")) node.disabled = true;
  try {
    if (action === "check") {
      const job = await send("startBatch", { scope: "selected", ids });
      await refreshBatchProgress();
      showToast(job.ids.length + " 件の確認を開始しました");
    } else if (action === "read") {
      const result = await send("markAllRead", { ids });
      selectedIds.clear();
      await refresh();
      showToast(result.updated + " 件を既読にしました");
    } else {
      const enabled = action === "resume";
      const result = await send("bulkUpdate", { ids, tagMode: "none", enabled });
      selectedIds.clear();
      await refresh();
      showToast(result.updated + " 件を" + (enabled ? "再開" : "停止") + "しました");
    }
  } catch (error) { showToast(error.message, true); }
  finally {
    for (const node of document.querySelectorAll("#selection-bar button")) node.disabled = false;
    syncSelectionUI();
  }
}
document.querySelector("#bulk-check-selected").addEventListener("click", () => runSelectedAction("check"));
document.querySelector("#bulk-read-selected").addEventListener("click", () => runSelectedAction("read"));
document.querySelector("#bulk-stop-selected").addEventListener("click", () => runSelectedAction("stop"));
document.querySelector("#bulk-resume-selected").addEventListener("click", () => runSelectedAction("resume"));
document.querySelector("#bulk-trash-selected").addEventListener("click", async () => {
  const ids = [...selectedIds];
  if (!ids.length || !confirm(ids.length + " 件の監視をごみ箱へ移動しますか？")) return;
  try {
    const result = await send("bulkTrash", { ids });
    selectedIds.clear();
    await refresh();
    showToast(result.updated + " 件をごみ箱へ移動しました");
  } catch (error) { showToast(error.message, true); }
});
document.querySelector("#bulk-restore-selected").addEventListener("click", async () => {
  const ids = [...selectedIds];
  if (!ids.length) return;
  try {
    const result = await send("bulkRestore", { ids });
    selectedIds.clear();
    await refresh();
    showToast(result.updated + " 件を復元しました");
  } catch (error) { showToast(error.message, true); }
});
document.querySelector("#bulk-delete-selected").addEventListener("click", async () => {
  const ids = [...selectedIds];
  if (!ids.length || !confirm(ids.length + " 件の監視を完全に削除しますか？元に戻せません。")) return;
  try {
    const result = await send("bulkDeletePermanently", { ids });
    selectedIds.clear();
    await refresh();
    showToast(result.deleted + " 件を完全に削除しました");
  } catch (error) { showToast(error.message, true); }
});
document.querySelector("#bulk-clear-selection").addEventListener("click", () => { selectedIds.clear(); syncSelectionUI(); });
search.addEventListener("input", () => { selectedIds.clear(); render(); });
hostFilter.addEventListener("change", () => { selectedIds.clear(); render(); });
statusFilter.addEventListener("change", () => { selectedIds.clear(); render(); });
document.querySelector("#select-all").addEventListener("change", event => {
  selectedIds.clear();
  if (event.target.checked) for (const id of selectableMonitorIds(visibleMonitors)) selectedIds.add(id);
  syncSelectionUI();
});
list.addEventListener("change", event => {
  if (!event.target.matches(".monitor-select")) return;
  if (event.target.checked) selectedIds.add(event.target.dataset.id);
  else selectedIds.delete(event.target.dataset.id);
  syncSelectionUI();
});
sort.addEventListener("change", render);
document.addEventListener("keydown", event => {
  if (editDialog.open || bulkDialog.open || bulkEditDialog.open) return;
  const tag = document.activeElement?.tagName;
  const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
  if (event.key === "/" && !editing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    search.focus();
    search.select();
  } else if (event.key === "Escape" && selectedIds.size && !editing) {
    selectedIds.clear();
    syncSelectionUI();
  }
});
chrome.storage.onChanged.addListener((_changes, area) => { if (area === "local") scheduleRefresh(); });
editDialog.addEventListener("focusout", () => setTimeout(() => {
  if (pendingRefresh && !document.activeElement?.closest(".edit-form")) { pendingRefresh = false; scheduleRefresh(); }
}, 0));
editDialog.addEventListener("close", () => { if (pendingRefresh) { pendingRefresh = false; scheduleRefresh(); } });
refresh().then(() => {
  if (location.hash.length > 1) openEditor(decodeURIComponent(location.hash.slice(1)), "settings").catch(error => showToast(error.message, true));
}).catch(error => { list.textContent = error.message; });
