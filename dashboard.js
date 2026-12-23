import { cleanUrl, siteHost, readableUrl, intervalFromParts, intervalLabel, verificationGroups } from "./lib.js";
import { CHANGE_LABELS, changeLocation, changeSummary } from "./diff.js";
import { visibleMonitorsForView, openMonitorLinks, selectableMonitorIds, monitorHosts, planBookmarks } from "./watchlist.js";
import { send, el, button, field, textInput, urlStepper, templateOptions, describeSettings, settingsFields, readSettings } from "./ui.js";

const $ = selector => document.querySelector(selector);
const list = $("#list");
const search = $("#search");
const hostFilter = $("#host-filter");
const statusFilter = $("#status-filter");
const sort = $("#sort");
const detailPane = $("#detail");
const addDialog = $("#add-dialog");
const bulkDialog = $("#bulk-dialog");
const bulkEditDialog = $("#bulk-edit-dialog");
const bulkUrls = $("#bulk-urls");
const bulkPreview = $("#bulk-preview");
const bulkSubmit = $("#bulk-submit");
let monitors = [];
let visibleMonitors = [];
let tags = [];
let templates = [];
const selectedIds = new Set();
let view = new URLSearchParams(location.search).get("view") || "all";
let selectedTag = new URLSearchParams(location.search).get("tag");
const recentlyRead = new Set();
// Entries that were unread when their monitor was opened; they stay marked until another one is opened.
let freshEntries = new Set();
// { kind: "monitor" | "template", id, tab }; a template without an id is a new one.
let open = null;
let detailDirty = false;
let detailSignature = "";
let toastTimer;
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

const isUnread = monitor => Boolean(monitor.history?.some(entry => !entry.read));
const isVerification = monitor => monitor.pausedReason === "verification" || monitor.status === "verification";
const linkedMonitors = id => monitors.filter(monitor => monitor.templateId === id && !monitor.trashedAt);
const onError = error => showToast(error.message, true);

function statusOf(monitor) {
  if (monitor.trashedAt) return ["paused", "ごみ箱"];
  if (isVerification(monitor)) return ["verification", "認証待ち"];
  if (!monitor.enabled) return ["paused", "停止中"];
  if (monitor.status === "error") return ["error", "エラー"];
  return monitor.status === "new" ? ["new", "初回の確認待ち"] : ["ok", "稼働中"];
}

function latestSummary(monitor) {
  if (monitor.status === "error" || isVerification(monitor)) return monitor.error || "";
  const entry = monitor.history?.[0];
  if (entry?.changes?.length) return changeSummary(entry.changes[0]) + (entry.changeCount > 1 ? `　ほか ${entry.changeCount - 1} か所` : "");
  return monitor.text === null ? "初回の確認待ち" : monitor.text || "（空のテキスト）";
}

// --- Detail pane ---
function detailHead(title, url, status) {
  const head = el("div", "detail-head");
  const copy = el("div");
  copy.append(el("h2", "", title));
  if (url) {
    const link = el("a", "detail-url", readableUrl(url));
    link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
    copy.append(link);
  }
  if (status) copy.append(el("p", "detail-status", status));
  const close = button("✕", "closeDetail", null, "icon-button detail-close");
  close.setAttribute("aria-label", "詳細を閉じる");
  head.append(copy, close);
  return head;
}

function renderSegments(segments) {
  const text = el("p", "change-text");
  for (const [op, value] of segments) text.append(op ? el(op < 0 ? "del" : "ins", "", value) : value);
  return text;
}

function renderEntry(monitor, entry) {
  const article = el("article", "entry");
  const head = el("div", "entry-head");
  head.append(el("h3", "", entry.changes ? `${entry.changeCount} か所の変更` : "変更"));
  if (!entry.read || freshEntries.has(entry.id)) head.append(el("span", "unread-pill", "新着"));
  head.append(el("time", "", dateText(entry.at)));
  const items = el("ol", "change-list");
  if (entry.changes) {
    if (!monitor.trashedAt) {
      const show = button("ページで見る", "showChanges", monitor.id, "secondary");
      show.dataset.entry = entry.id;
      head.append(show);
    }
    entry.changes.forEach((change, index) => {
      const item = el("li"), copy = el("div"), place = el("div", "change-place");
      place.append(el("span", "change-type " + change.type, CHANGE_LABELS[change.type]), el("span", "", changeLocation(change)));
      copy.append(place, renderSegments(change.segments));
      item.append(el("span", "change-number", String(index + 1)), copy);
      items.append(item);
    });
    if (entry.changeCount > entry.changes.length) {
      const more = el("li");
      more.append(el("span"), el("span", "hint", `ほか ${entry.changeCount - entry.changes.length} か所は省略しました`));
      items.append(more);
    }
  } else {
    // Recorded before places were tracked separately.
    const item = el("li");
    const segments = [[0, entry.prefix || ""], [-1, entry.before || ""], [1, entry.after || ""], [0, entry.suffix || ""]].filter(segment => segment[1]);
    item.append(el("span", "change-number", "1"), renderSegments(segments));
    items.append(item);
  }
  article.append(head, items);
  return article;
}

function renderHistory(monitor) {
  const panel = el("div");
  if (monitor.error) {
    const alert = el("div", "alert" + (isVerification(monitor) ? " verification" : ""));
    alert.append(el("p", "", monitor.error));
    if (isVerification(monitor)) alert.append(verificationActions(monitor.verificationUrl || monitor.url, siteHost(monitor.url)));
    panel.append(alert);
  }
  for (const entry of monitor.history || []) panel.append(renderEntry(monitor, entry));
  if (!monitor.history?.length) {
    const empty = el("div", "empty");
    empty.append(el("strong", "", "まだ変更はありません"), el("p", "", monitor.text === null ? "最初の確認で比較の基準を作ります。" : "次に内容が変わると、変更箇所をここに表示します。"));
    panel.append(empty);
  }
  return panel;
}

function renderContent(monitor) {
  const panel = el("div");
  const head = el("div", "snapshot-head");
  head.append(el("span", "hint", monitor.text === null ? "未取得" : `${monitor.text.length.toLocaleString()} 文字 · ${dateText(monitor.lastCheckAt)} に取得`));
  if (monitor.text) head.append(button("コピー", "copyText", monitor.id, "text-button"));
  panel.append(head, el("pre", "snapshot", monitor.text === null ? "最初の確認を待っています。" : monitor.text || "（空のテキスト）"));
  return panel;
}

function formFooter(...actions) {
  const footer = el("div", "form-footer");
  const save = button("保存", null, null, "primary"); save.type = "submit";
  footer.append(save, ...actions);
  return footer;
}

function renderMonitorSettings(monitor) {
  const form = el("form", "edit-form");
  form.dataset.form = "monitor"; form.dataset.id = monitor.id;
  const url = textInput("url", readableUrl(monitor.url), { type: "url", required: true, spellcheck: false });
  form.append(field("名前", textInput("title", monitor.title, { maxLength: 120 })), field("URL", urlStepper(url)));
  const template = templates.find(item => item.id === monitor.templateId);
  if (template) {
    const box = el("div", "linked");
    box.append(el("strong", "", `テンプレート「${template.name}」に連動中`), el("p", "", "下の設定はテンプレートで管理しています。"));
    const actions = el("div", "row-actions");
    actions.append(button("テンプレートを編集", "openTemplate", template.id), button("連動を解除して個別に編集", "unlinkTemplate", monitor.id));
    box.append(actions);
    form.append(box);
  } else {
    const row = el("div", "inline");
    const select = el("select"); select.name = "templateChoice";
    templateOptions(select, templates, siteHost(monitor.url), "", templates.length ? "選択してください" : "テンプレートがありません");
    select.setAttribute("aria-label", "適用するテンプレート");
    row.append(select, button("適用", "applyTemplate", monitor.id), button("この設定から作成", "saveAsTemplate", monitor.id));
    const group = el("div", "field");
    group.append(el("span", "field-label", "テンプレート"), row);
    const pick = el("div", "row-actions");
    pick.append(button("ページから要素を選び直す", "openPicker", monitor.id));
    form.append(group, pick);
  }
  form.append(settingsFields(monitor, tags, { locked: Boolean(template), onError }), formFooter());
  return form;
}

function renderMonitor(monitor) {
  const root = el("div", "detail");
  const status = [statusOf(monitor)[1], `最終確認 ${dateText(monitor.lastCheckAt)}`, ...(monitor.enabled && !monitor.trashedAt ? [nextCheckHint(monitor)] : [])].join(" · ");
  root.append(detailHead(monitor.title, monitor.url, status));
  const actions = el("div", "detail-actions");
  if (monitor.trashedAt) {
    actions.append(button("復元", "restore", monitor.id, "primary"), button("完全に削除", "deletePermanently", monitor.id, "secondary danger"));
  } else {
    const check = button("今すぐ確認", "check", monitor.id, "primary"); check.disabled = !monitor.enabled;
    actions.append(check, button(monitor.enabled ? "停止" : "再開", "toggle", monitor.id), button("複製", "duplicate", monitor.id),
      button("複数の URL に複製", "bulkDuplicate", monitor.id), button("ごみ箱へ", "delete", monitor.id, "secondary danger"));
  }
  const tabs = el("div", "detail-tabs");
  tabs.setAttribute("role", "tablist");
  const names = [["history", "変更"], ["content", "現在の内容"], ...(monitor.trashedAt ? [] : [["settings", "設定"]])];
  if (!names.some(([name]) => name === open.tab)) open.tab = "history";
  for (const [name, label] of names) {
    const tab = button(label, "tab", monitor.id, "detail-tab" + (open.tab === name ? " active" : ""));
    tab.dataset.tab = name; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(open.tab === name));
    tabs.append(tab);
  }
  root.append(actions, tabs, { history: renderHistory, content: renderContent, settings: renderMonitorSettings }[open.tab](monitor));
  return root;
}

function renderTemplate(template) {
  const root = el("div", "detail");
  const linked = template ? linkedMonitors(template.id) : [];
  root.append(detailHead(template ? template.name : "新しいテンプレート", null, template ? `${linked.length} 件の監視で使用中` : "登録時に選ぶと、ここの設定がまとめて使われます。"));
  const form = el("form", "edit-form");
  form.dataset.form = "template";
  if (template) {
    form.dataset.id = template.id;
    const actions = el("div", "detail-actions");
    actions.append(button("ページから要素を選び直す", "openTemplatePicker", template.id), button("削除", "deleteTemplate", template.id, "secondary danger"));
    root.append(actions);
  } else form.style.marginTop = "18px";
  form.append(
    field("テンプレート名", textInput("name", template?.name || "", { required: true, maxLength: 80 })),
    field("対象サイト", textInput("host", template?.host || "", { placeholder: "example.com", spellcheck: false }), "任意。一致するサイトを登録するとき、最初から選ばれた状態になります。"),
    settingsFields(template || {}, tags, { onError }), formFooter()
  );
  root.append(form);
  if (linked.length) {
    const usage = el("ul", "usage-list");
    for (const monitor of linked) {
      const item = el("li");
      item.append(button(monitor.title, "openMonitor", monitor.id, "text-button"));
      usage.append(item);
    }
    root.append(el("h3", "subhead", "使用中の監視"), usage);
  }
  return root;
}

function renderDetail(force = false) {
  const item = open?.kind === "monitor" ? monitors.find(monitor => monitor.id === open.id) : open?.id ? templates.find(template => template.id === open.id) : null;
  if (open?.id && !item) { open = null; detailDirty = false; }
  document.body.classList.toggle("detail-open", Boolean(open));
  // A background check must not wipe out edits in progress.
  if (detailDirty && !force) return;
  const signature = JSON.stringify([open, item, tags, templates, open?.kind === "template" && open.id ? linkedMonitors(open.id).map(monitor => [monitor.id, monitor.title]) : 0]);
  if (!force && signature === detailSignature) return;
  const same = detailPane.dataset.key === `${open?.id}/${open?.tab}`;
  const scroll = same ? detailPane.scrollTop : 0;
  detailSignature = signature;
  detailDirty = false;
  detailPane.dataset.key = `${open?.id}/${open?.tab}`;
  if (open) detailPane.replaceChildren(open.kind === "monitor" ? renderMonitor(item) : renderTemplate(item));
  else {
    const empty = el("div", "empty");
    empty.append(el("strong", "", view === "templates" ? "テンプレートを選んでください" : "監視を選んでください"),
      el("p", "", view === "templates" ? "設定を直すと、使用中のすべての監視に反映されます。" : "変更箇所、現在の内容、設定をここに表示します。"));
    detailPane.replaceChildren(empty);
  }
  detailPane.scrollTop = scroll;
}

function canLeave() {
  if (!detailDirty) return true;
  if (!confirm("保存していない変更があります。破棄しますか？")) return false;
  detailDirty = false;
  return true;
}

async function openMonitor(id, tab = "history") {
  const monitor = monitors.find(item => item.id === id);
  if (!monitor || !canLeave()) return;
  if (open?.id !== id) freshEntries = new Set();
  open = { kind: "monitor", id, tab };
  if (isUnread(monitor) && !monitor.trashedAt) {
    freshEntries = new Set(monitor.history.filter(entry => !entry.read).map(entry => entry.id));
    if (view === "unread") recentlyRead.add(id);
    renderDetail(true);
    await send("markRead", { id });
    await refresh();
  } else { renderDetail(true); renderList(); }
}

function openTemplate(id = null) {
  if (!canLeave()) return;
  if (view !== "templates") navigate("templates");
  open = { kind: "template", id };
  renderDetail(true);
  renderList();
}

function verificationActions(url, host) {
  const actions = el("div", "row-actions");
  const openPage = button("認証ページを開く", "openVerification"); openPage.dataset.url = url;
  const resume = button("認証後に再開", "resumeVerification", null, "primary"); resume.dataset.host = host;
  actions.append(openPage, resume);
  return actions;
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
    trash: monitors.length - active.length,
    templates: templates.length
  };
  document.querySelector("#nav-verification").hidden = verificationCount === 0 && view !== "verification";
  for (const name of ["all", "unread", "verification", "error", "trash", "templates"]) {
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
    row.append(item, button("⋯", "tagMenu", tag.id, "icon-button")); nav.append(row);
  }
  const title = view === "tag" ? tags.find(t => t.id === selectedTag)?.name || "タグ" :
    ({ all: "すべて", unread: "未読", verification: "認証待ち", error: "エラー", trash: "ごみ箱", templates: "テンプレート" })[view] || "すべて";
  document.querySelector("#view-title").textContent = title;

  const summaryParts = [];
  if (view === "templates") {
    summaryParts.push(`${templates.length} 件`);
  } else if (view === "trash") {
    summaryParts.push(`${counts.trash} 件`);
  } else {
    summaryParts.push(`稼働中 ${runningCount}`);
    if (pausedCount) summaryParts.push(`停止 ${pausedCount}`);
    if (unreadCount) summaryParts.push(`未読 ${unreadCount}`);
    if (verificationCount) summaryParts.push(`認証待ち ${verificationCount}`);
    if (errorCount) summaryParts.push(`エラー ${errorCount}`);
  }
  document.querySelector("#view-summary").textContent = summaryParts.join(" · ");

  const batch = $("#batch-check");
  batch.hidden = !["all", "error"].includes(view);
  batch.textContent = view === "error" ? "エラーを再確認" : "すべて確認";
  $("#add-monitor").hidden = view === "trash" || view === "templates";
  $("#add-template").hidden = view !== "templates";
  $("#filters").hidden = $("#list-tools").hidden = view === "templates";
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
  const banner = $("#verification-banner");
  const groups = verificationGroups(monitors);
  banner.replaceChildren();
  banner.hidden = !groups.length || view === "templates";
  for (const group of groups) {
    const item = el("div", "verification-item");
    item.append(el("strong", "", `${group.host} で人間確認が必要です（${group.count} 件を停止中）`), verificationActions(group.url, group.host));
    banner.append(item);
  }
}

function emptyList(title, text) {
  const empty = el("div", "empty");
  empty.append(el("strong", "", title), el("p", "", text));
  list.append(empty);
}

function renderTemplateList() {
  visibleMonitors = [];
  if (!templates.length) emptyList("テンプレートはまだありません", "監視する要素や確認間隔をまとめておくと、登録時に選ぶだけで済みます。");
  for (const template of [...templates].sort((a, b) => a.name.localeCompare(b.name, "ja"))) {
    const card = el("article", "monitor-card" + (open?.id === template.id ? " current" : ""));
    card.dataset.template = template.id;
    const copy = el("div"), title = el("div", "card-title");
    title.append(button(template.name, "openTemplate", template.id, ""));
    copy.append(title, el("div", "card-meta", template.host || "すべてのサイト"), el("div", "excerpt", describeSettings(template, tags)));
    card.append(el("span"), copy, el("div", "card-side", `${linkedMonitors(template.id).length} 件`));
    list.append(card);
  }
}

function renderMonitorList() {
  visibleMonitors = visibleMonitorsForView(monitors, {
    view, selectedTag, query: search.value, recentlyRead, sort: sort.value,
    hostFilter: hostFilter.hidden ? "" : hostFilter.value,
    statusFilter: statusFilter.hidden ? "all" : statusFilter.value
  });
  const unreadCount = visibleMonitors.filter(monitor => !monitor.trashedAt && isUnread(monitor)).length;
  $("#mark-all-read").hidden = view === "trash" || !unreadCount;
  $("#open-all-links").disabled = !visibleMonitors.length;
  $("#visible-count").textContent = visibleMonitors.length + " 件";
  if (!visibleMonitors.length) {
    const filtered = Boolean(search.value.trim() || (!hostFilter.hidden && hostFilter.value) || (!statusFilter.hidden && statusFilter.value !== "all"));
    if (filtered) emptyList("条件に一致する監視はありません", "検索語や絞り込みを変えてください。");
    else if (view === "all" || view === "tag") emptyList("監視はまだありません", "「監視を追加」か、見たいページで拡張機能のアイコンを押して登録します。");
    else emptyList("ここに表示する監視はありません", view === "unread" ? "変更が見つかるとここに並びます。" : "");
  }
  for (const monitor of visibleMonitors) {
    const unread = (monitor.history || []).filter(entry => !entry.read).length;
    const card = el("article", "monitor-card" + (unread ? " has-unread" : "") + (open?.id === monitor.id ? " current" : "") + (view === "unread" && !unread ? " recently-read" : ""));
    card.dataset.monitor = monitor.id;
    const checkbox = el("input", "monitor-select");
    checkbox.type = "checkbox"; checkbox.dataset.id = monitor.id;
    checkbox.setAttribute("aria-label", monitor.title + " を選択");
    const [tone, label] = statusOf(monitor);
    const dot = el("span", "dot " + tone); dot.title = label; dot.setAttribute("role", "img"); dot.setAttribute("aria-label", label);
    const copy = el("div"), title = el("div", "card-title");
    title.append(dot, button(monitor.title, "openMonitor", monitor.id, ""));
    const template = templates.find(item => item.id === monitor.templateId);
    const tagNames = tags.filter(tag => monitor.tagIds?.includes(tag.id)).map(tag => tag.name);
    const meta = [siteHost(monitor.url), ...(template ? [template.name] : []), ...tagNames, ...(monitor.notificationsEnabled === false ? ["通知OFF"] : [])];
    const summary = latestSummary(monitor).slice(0, 260);
    const excerpt = el("div", "excerpt" + (isVerification(monitor) ? " is-verification" : monitor.status === "error" ? " is-error" : ""), summary);
    copy.append(title, el("div", "card-meta", meta.join(" · ")), excerpt);
    const side = el("div", "card-side");
    const time = el("span", "", shortDateText(monitor.lastCheckAt));
    time.title = `最終確認: ${dateText(monitor.lastCheckAt)} / ${nextCheckHint(monitor)} / ${intervalLabel(monitor.intervalMinutes)}ごと`;
    side.append(time);
    if (unread) side.append(el("span", "unread-pill", String(unread)));
    const link = el("a", "text-button", "開く");
    link.href = monitor.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.dataset.monitorId = monitor.id;
    link.title = "ページを開く"; link.setAttribute("aria-label", monitor.title + " のページを開く");
    side.append(link);
    card.append(checkbox, copy, side);
    list.append(card);
  }
}

function renderList() {
  const scroll = list.scrollTop;
  list.replaceChildren();
  if (view === "templates") renderTemplateList(); else renderMonitorList();
  list.scrollTop = scroll;
  syncSelectionUI();
}

function render() {
  renderNavigation();
  renderVerificationBanner();
  renderList();
  renderDetail();
}

async function refresh() {
  [monitors, tags, templates] = await Promise.all([send("list"), send("listTags"), send("listTemplates")]);
  for (const id of recentlyRead) if (isUnread(monitors.find(monitor => monitor.id === id) || {})) recentlyRead.delete(id);
  render();
  refreshBatchProgress().catch(() => {});
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(onError), 120);
}

// --- Add dialog ---
function openAddDialog() {
  const form = el("form");
  const head = el("div", "dialog-head"), title = el("h2", "", "監視を追加"); title.id = "add-title";
  const close = button("✕", null, null, "icon-button"); close.setAttribute("aria-label", "閉じる");
  head.append(title, close);
  const url = textInput("url", "", { type: "url", required: true, autofocus: true, spellcheck: false, placeholder: "https://example.com/page-10" });
  const select = el("select");
  const summary = el("p", "hint");
  const settings = settingsFields({}, tags, { onError });
  const errorNote = el("p", "error-note"); errorNote.setAttribute("role", "alert");
  const actions = el("div", "dialog-actions"), submit = button("追加", null, null, "primary"), cancel = button("キャンセル");
  submit.type = "submit";
  actions.append(cancel, submit);
  const name = textInput("title", "", { maxLength: 120, placeholder: "空欄なら最初の確認時にページ名を設定" });
  form.append(head, field("URL", urlStepper(url)), field("名前", name), field("テンプレート", select), summary, settings, errorNote, actions);
  let touched = false;
  const sync = () => {
    const template = templates.find(item => item.id === select.value);
    settings.hidden = Boolean(template);
    settings.disabled = Boolean(template);
    summary.hidden = !template;
    summary.textContent = template ? describeSettings(template, tags) : "";
  };
  const suggest = () => {
    const host = siteHost(url.value);
    templateOptions(select, templates, host, touched ? select.value : templates.find(item => host && item.host === host)?.id, "使わない");
    sync();
  };
  url.addEventListener("input", suggest);
  select.addEventListener("change", () => { touched = true; sync(); });
  close.addEventListener("click", () => addDialog.close());
  cancel.addEventListener("click", () => addDialog.close());
  form.addEventListener("submit", async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const values = select.value ? { templateId: select.value } : readSettings(settings);
      const created = await send("create", { monitor: { url: cleanUrl(url.value.trim()), title: name.value.trim(), autoTitle: !name.value.trim(), ...values } });
      addDialog.close();
      await refresh();
      await openMonitor(created.id);
      showToast("監視を追加しました");
    } catch (error) { errorNote.textContent = error.message; submit.disabled = false; }
  });
  suggest();
  addDialog.replaceChildren(form);
  addDialog.showModal();
}
$("#add-monitor").addEventListener("click", openAddDialog);
$("#add-template").addEventListener("click", () => openTemplate());

// --- Detail events ---
for (const type of ["input", "change"]) detailPane.addEventListener(type, event => {
  if (event.target.closest(".edit-form") && event.target.name !== "templateChoice") detailDirty = true;
});

detailPane.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  const { id } = form.dataset;
  try {
    if (form.dataset.form === "template") {
      const values = { name: form.elements.name.value, host: form.elements.host.value, ...readSettings(form) };
      if (!id) {
        const template = await send("createTemplate", { template: values });
        detailDirty = false;
        open = { kind: "template", id: template.id };
        await refresh();
        showToast("テンプレートを作成しました");
        return;
      }
      const count = linkedMonitors(id).length;
      if (count && !confirm(`使用中の ${count} 件の監視に反映します。\n監視する要素を変えた場合は、次の確認が新しい比較の基準になります。`)) return;
      const result = await send("updateTemplate", { id, patch: values });
      detailDirty = false;
      await refresh();
      showToast(result.affected ? `保存し、${result.affected} 件の監視に反映しました` : "保存しました");
      return;
    }
    const monitor = monitors.find(item => item.id === id);
    const patch = { title: form.elements.title.value, url: cleanUrl(form.elements.url.value.trim()), ...(monitor.templateId ? {} : readSettings(form)) };
    await send("update", { id, patch });
    detailDirty = false;
    await refresh();
    showToast("保存しました");
  } catch (error) { onError(error); }
});

document.addEventListener("click", async event => {
  const link = event.target.closest("a[data-monitor-id]");
  if (link) {
    const id = link.dataset.monitorId;
    const monitor = monitors.find(item => item.id === id);
    if (monitor?.history?.some(entry => !entry.read)) {
      if (view === "unread") {
        recentlyRead.add(id);
      }
      send("markRead", { id }).then(refresh).catch(error => showToast(error.message, true));
    }
    return;
  }
  const target = event.target.closest("button[data-action]");
  if (!target) {
    const card = event.target.closest(".monitor-card");
    if (!card || event.target.closest("input,a,button")) return;
    if (card.dataset.template) openTemplate(card.dataset.template);
    else await openMonitor(card.dataset.monitor).catch(onError);
    return;
  }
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
      await refresh();
      showToast(`${host} の監視 ${result.resumed} 件を再開しました（約 1 分以内に確認します）`);
    } catch (error) { showToast(error.message, true); await refresh(); }
    return;
  }
  if (action === "viewTag") { navigate("tag", id); return; }
  if (action === "closeDetail") {
    if (!canLeave()) return;
    open = null; renderDetail(true); renderList(); return;
  }
  if (action === "openTemplate") { openTemplate(id); return; }
  if (action === "openTemplatePicker" || action === "deleteTemplate") {
    const template = templates.find(item => item.id === id);
    if (!template) return;
    const count = linkedMonitors(id).length;
    try {
      if (action === "deleteTemplate") {
        const note = count ? `\n使用中の ${count} 件は、今の設定のまま連動だけ解除されます。` : "";
        if (!confirm(`テンプレート「${template.name}」を削除しますか？${note}`)) return;
        await send("deleteTemplate", { id });
        open = null; detailDirty = false;
        await refresh();
        showToast("テンプレートを削除しました");
        return;
      }
      if (detailDirty) { showToast("先に変更を保存してください", true); return; }
      let url;
      if (!count && !(url = prompt("要素を選ぶページの URL", template.host ? `https://${template.host}/` : "https://"))) return;
      showToast("ページを開いています…");
      await send("openTemplatePicker", { id, url });
    } catch (error) { onError(error); }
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
    if (action === "copyText") {
      await navigator.clipboard.writeText(monitor.text || "");
      showToast("取得テキストをコピーしました");
      return;
    }
    if (action === "openMonitor") {
      if (view === "templates") { if (!canLeave()) return; navigate("all"); }
      await openMonitor(id);
    } else if (action === "tab") {
      if (open.tab !== target.dataset.tab && canLeave()) { open.tab = target.dataset.tab; renderDetail(true); }
    } else if (action === "showChanges") {
      target.disabled = true;
      try { await send("showChanges", { id, entryId: target.dataset.entry }); } finally { target.disabled = false; }
    } else if (action === "applyTemplate" || action === "unlinkTemplate" || action === "saveAsTemplate") {
      if (detailDirty) { showToast("先に変更を保存してください", true); return; }
      if (action === "unlinkTemplate") {
        await send("update", { id, patch: { templateId: null } });
        await refresh(); showToast("連動を解除しました");
      } else if (action === "applyTemplate") {
        const templateId = target.closest("form").elements.templateChoice.value;
        if (!templateId) { showToast("テンプレートを選択してください", true); return; }
        await send("update", { id, patch: { templateId } });
        await refresh(); showToast("テンプレートを適用しました");
      } else {
        const name = prompt("テンプレート名", siteHost(monitor.url));
        if (!name?.trim()) return;
        const { selector, ignoreSelectors, intervalMinutes, tagIds, notificationsEnabled } = monitor;
        await send("createTemplate", { linkId: id, template: { name, host: siteHost(monitor.url), selector, ignoreSelectors, intervalMinutes, tagIds, notificationsEnabled } });
        await refresh(); showToast("テンプレートを作成し、この監視に適用しました");
      }
    } else if (action === "toggle") {
      await send("update", { id, patch: { enabled: !monitor.enabled } }); await refresh();
    } else if (action === "check") {
      target.disabled = true; target.textContent = "確認中…";
      const checked = await send("check", { id }).finally(() => { target.disabled = false; target.textContent = "今すぐ確認"; }); await refresh();
      const isIssue = checked.status === "error" || checked.status === "verification";
      showToast(isIssue ? checked.error : "確認が完了しました", isIssue);
    } else if (action === "openPicker") {
      if (detailDirty) { showToast("先に変更を保存してください", true); return; }
      showToast("ページを開いています…");
      await send("openPicker", { id });
    } else if (action === "duplicate") {
      if (!canLeave()) return;
      const copy = await send("duplicate", { id });
      await refresh();
      await openMonitor(copy.id, "settings");
      showToast("監視を複製しました");
    } else if (action === "bulkDuplicate") {
      bulkDialog.dataset.id = id;
      document.querySelector("#bulk-source").textContent = `元の監視: ${monitor.title}`;
      bulkUrls.value = "";
      updateBulkPreview();
      bulkDialog.showModal();
      bulkUrls.focus();
    } else if (action === "delete") {
      if (!confirm("「" + monitor.title + "」をごみ箱へ移動しますか？")) return;
      await send("delete", { id }); open = null; detailDirty = false; await refresh();
    } else if (action === "restore") {
      await send("restore", { id }); open = null; await refresh(); showToast("復元しました");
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
  if (!tags.length) choices.append(el("p", "hint", "タグがありません。サイドバーから作成してください。"));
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
    showToast(result.updated + " 件を更新しました" + (result.skipped ? ` · ${result.skipped} 件はテンプレート連動中のため対象外です` : ""));
  } catch (error) { errorNote.textContent = error.message; updateBulkEditControls(); }
});

// --- Apply a template to the selected monitors ---
const bulkTemplateDialog = $("#bulk-template-dialog");
const bulkTemplateSelect = $("#bulk-template-select");
let bulkTemplateIds = [];
function updateBulkTemplateNote() {
  const template = templates.find(item => item.id === bulkTemplateSelect.value);
  const targets = monitors.filter(monitor => bulkTemplateIds.includes(monitor.id));
  const changing = targets.filter(monitor => monitor.templateId !== template?.id);
  const lines = [];
  if (!templates.length) lines.push(["テンプレートがありません。先に「テンプレート」画面で作成してください。"]);
  if (template) {
    lines.push([describeSettings(template, tags)]);
    if (changing.length < targets.length) lines.push([`${targets.length - changing.length} 件はすでに使用中です。`]);
    if (changing.length) lines.push(["監視する要素、確認間隔、タグ、通知の設定はテンプレートの内容に置き換わります。監視する要素が変わる場合は、次の確認が新しい比較の基準になります。"]);
    const switching = changing.filter(monitor => monitor.templateId).length;
    if (switching) lines.push([`${switching} 件は別のテンプレートから切り替わります。`]);
    const elsewhere = template.host ? changing.filter(monitor => siteHost(monitor.url) !== template.host).length : 0;
    if (elsewhere) lines.push([`${elsewhere} 件は対象サイト（${template.host}）と異なるため、監視する要素が見つからないことがあります。`, true]);
  }
  $("#bulk-template-note").replaceChildren(...lines.map(([text, warning]) => el("p", warning ? "warning" : "", text)));
  $("#bulk-template-submit").disabled = !template || !changing.length;
  $("#bulk-template-submit").textContent = changing.length && template ? `${changing.length} 件に適用` : "適用";
}
$("#bulk-template-open").addEventListener("click", () => {
  if (!selectedIds.size || !canLeave()) return;
  renderDetail(true);
  bulkTemplateIds = [...selectedIds];
  const hosts = new Set(monitors.filter(monitor => selectedIds.has(monitor.id)).map(monitor => siteHost(monitor.url)));
  const host = hosts.size === 1 ? [...hosts][0] : "";
  templateOptions(bulkTemplateSelect, templates, host, templates.find(item => host && item.host === host)?.id, "選択してください");
  $("#bulk-template-count").textContent = `${bulkTemplateIds.length} 件の監視を選択中`;
  $("#bulk-template-error").textContent = "";
  updateBulkTemplateNote();
  bulkTemplateDialog.showModal();
});
bulkTemplateSelect.addEventListener("change", updateBulkTemplateNote);
for (const id of ["#bulk-template-close", "#bulk-template-cancel"]) $(id).addEventListener("click", () => bulkTemplateDialog.close());
$("#bulk-template-form").addEventListener("submit", async event => {
  event.preventDefault();
  $("#bulk-template-submit").disabled = true;
  try {
    const result = await send("bulkApplyTemplate", { ids: bulkTemplateIds, templateId: bulkTemplateSelect.value });
    bulkTemplateDialog.close();
    selectedIds.clear();
    await refresh();
    showToast(`${result.updated} 件にテンプレートを適用しました`);
  } catch (error) { $("#bulk-template-error").textContent = error.message; $("#bulk-template-submit").disabled = false; }
});

// --- Bookmark the selected monitors ---
const bookmarkDialog = $("#bookmark-dialog");
const bookmarkFolder = $("#bookmark-folder");
const BOOKMARK_FOLDER_KEY = "bookmarkFolderId";
const NEW_FOLDER = "new";
let bookmarkTargets = [];
let bookmarkParentId = null;
async function bookmarkPlan() { return planBookmarks(bookmarkTargets, await chrome.bookmarks.getTree()); }
function syncBookmarkFolder() {
  const creating = bookmarkFolder.value === NEW_FOLDER;
  $("#bookmark-name-row").hidden = !creating;
  $("#bookmark-name").required = creating;
}
$("#bookmark-open").addEventListener("click", async () => {
  if (!chrome.bookmarks) { showToast("拡張機能を再読み込みしてください", true); return; }
  try {
    bookmarkTargets = visibleMonitors.filter(monitor => selectedIds.has(monitor.id));
    if (!bookmarkTargets.length) return;
    const [plan, stored] = await Promise.all([bookmarkPlan(), chrome.storage.local.get(BOOKMARK_FOLDER_KEY)]);
    const fallback = plan.folders.find(folder => folder.type === "other") || plan.folders[0];
    if (!fallback) throw new Error("保存できるブックマークフォルダーがありません");
    bookmarkParentId = fallback.id;
    bookmarkFolder.replaceChildren(...plan.folders.map(folder => new Option(folder.path, folder.id)), new Option("新しいフォルダーを作成…", NEW_FOLDER));
    bookmarkFolder.value = plan.folders.some(folder => folder.id === stored[BOOKMARK_FOLDER_KEY]) ? stored[BOOKMARK_FOLDER_KEY] : fallback.id;
    $("#bookmark-name").value = "Web Monitor";
    $("#bookmark-parent").textContent = `「${fallback.path}」の中に作成します。`;
    $("#bookmark-count").textContent = `${plan.add.length} 件を保存` + (plan.skipped ? ` · ${plan.skipped} 件は同じ URL があるためスキップ` : "");
    $("#bookmark-submit").disabled = !plan.add.length;
    $("#bookmark-error").textContent = "";
    syncBookmarkFolder();
    bookmarkDialog.showModal();
  } catch (error) { onError(error); }
});
bookmarkFolder.addEventListener("change", syncBookmarkFolder);
for (const id of ["#bookmark-close", "#bookmark-cancel"]) $(id).addEventListener("click", () => bookmarkDialog.close());
$("#bookmark-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = $("#bookmark-submit");
  submit.disabled = true;
  let saved = 0;
  try {
    // Plan again: bookmarks may have changed while the dialog was open.
    const plan = await bookmarkPlan();
    let parentId = bookmarkFolder.value;
    if (parentId === NEW_FOLDER && plan.add.length) {
      const title = $("#bookmark-name").value.trim();
      if (!title) throw new Error("フォルダー名を入力してください");
      const folder = await chrome.bookmarks.create({ parentId: bookmarkParentId, title });
      parentId = folder.id;
      // A retry after a failure reuses this folder.
      bookmarkFolder.prepend(new Option(title, parentId));
      bookmarkFolder.value = parentId;
      syncBookmarkFolder();
    }
    for (const item of plan.add) { await chrome.bookmarks.create({ parentId, ...item }); saved++; }
    if (parentId !== NEW_FOLDER) await chrome.storage.local.set({ [BOOKMARK_FOLDER_KEY]: parentId });
    bookmarkDialog.close();
    selectedIds.clear();
    syncSelectionUI();
    showToast(`${saved} 件をブックマークに保存しました` + (plan.skipped ? ` · ${plan.skipped} 件はスキップ` : ""));
  } catch (error) {
    $("#bookmark-error").textContent = (saved ? `${saved} 件を保存したところで失敗しました: ` : "") + error.message;
    submit.disabled = false;
  }
});

function navigate(next, tagId = null) {
  if (!canLeave()) return;
  selectedIds.clear();
  recentlyRead.clear();
  if ((next === "templates") !== (view === "templates") || (next === "trash") !== (view === "trash")) open = null;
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
  selectedIds.clear(); open = null; detailDirty = false;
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
  const label = job.scope === "error" ? "エラーを再確認" : job.scope === "selected" ? "選択した監視を確認" : "すべて確認";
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
  if (document.querySelector("dialog[open]")) return;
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
addEventListener("beforeunload", event => { if (detailDirty) event.preventDefault(); });
refresh().then(async () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id) await openMonitor(id);
}).catch(error => { list.textContent = error.message; });
