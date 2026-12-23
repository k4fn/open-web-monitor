// Form pieces shared by the popup and the dashboard.
import { intervalParts, intervalFromParts, intervalLabel, stepUrlNumber } from "./lib.js";

export async function send(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...payload });
  if (!result?.ok) throw new Error(result?.error === "不明な操作です" ? "拡張機能を再読み込みしてください" : result?.error || "操作に失敗しました");
  return result.value;
}

export function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

export function button(label, action, id, className = "secondary") {
  const node = el("button", className, label);
  node.type = "button";
  if (action) node.dataset.action = action;
  if (id) node.dataset.id = id;
  return node;
}

export function field(labelText, control, hint) {
  const label = el("label", "field");
  label.append(el("span", "field-label", labelText), control);
  if (hint) label.append(el("small", "hint", hint));
  return label;
}

export function textInput(name, value = "", attributes = {}) {
  const input = el("input");
  Object.assign(input, { type: "text", name, value, ...attributes });
  return input;
}

// Wraps a URL input with − / ＋ buttons that change its last number.
export function urlStepper(input) {
  const wrap = el("div", "url-stepper");
  const buttons = [[-1, "−", "末尾の数字を1減らす"], [1, "＋", "末尾の数字を1増やす"]].map(([delta, label, title]) => {
    const node = button(label, null, null, "step-button");
    node.title = title; node.setAttribute("aria-label", title);
    node.addEventListener("click", () => {
      const next = stepUrlNumber(input.value, delta);
      if (next === null) return;
      input.value = next;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return [node, delta];
  });
  const sync = () => { for (const [node, delta] of buttons) node.disabled = stepUrlNumber(input.value, delta) === null; };
  input.addEventListener("input", sync);
  sync();
  wrap.append(input, ...buttons.map(([node]) => node));
  return wrap;
}

export function templateOptions(select, templates, host, selected = "", emptyLabel = "テンプレートなし") {
  select.replaceChildren(new Option(emptyLabel, ""));
  const groups = [["このサイト", templates.filter(item => host && item.host === host)], ["その他", templates.filter(item => !host || item.host !== host)]];
  for (const [label, items] of groups) {
    if (!items.length) continue;
    const group = el("optgroup"); group.label = label;
    for (const item of [...items].sort((a, b) => a.name.localeCompare(b.name, "ja"))) group.append(new Option(item.name, item.id));
    select.append(group);
  }
  select.value = templates.some(item => item.id === selected) ? selected : "";
}

export function describeSettings(settings, tags) {
  const names = tags.filter(tag => settings.tagIds?.includes(tag.id)).map(tag => tag.name);
  return [
    settings.selector ? "ページの一部" : "ページ全体", `${intervalLabel(settings.intervalMinutes)}ごと`,
    ...(names.length ? [`タグ: ${names.join("、")}`] : []), settings.notificationsEnabled === false ? "通知OFF" : "通知ON"
  ].join(" · ");
}

// Selector, interval, tags and notification controls. Read them back with readSettings().
export function settingsFields(values, tags, { selectors = true, locked = false, onError = () => {} } = {}) {
  const root = el("fieldset", "settings-fields");
  root.disabled = locked;
  if (selectors) {
    const ignore = el("textarea"); ignore.name = "ignoreSelectors"; ignore.rows = 3; ignore.spellcheck = false;
    ignore.value = (values.ignoreSelectors || []).join("\n"); ignore.placeholder = ".advertisement";
    root.append(
      field("監視する要素", textInput("selector", values.selector || "", { spellcheck: false, placeholder: "#price", className: "mono" }), "CSS セレクターで指定します。空欄ならページ全体を監視します。"),
      field("無視する要素", ignore, "監視範囲から除く CSS セレクターを、1 行に 1 つ入力します。")
    );
    ignore.classList.add("mono");
  }

  const parts = intervalParts(values.intervalMinutes ?? 15);
  const amount = textInput("intervalValue", parts.value, { type: "number", min: "1", step: "1", required: true });
  amount.setAttribute("aria-label", "確認間隔");
  const unit = el("select"); unit.name = "intervalUnit"; unit.setAttribute("aria-label", "確認間隔の単位");
  for (const [value, text] of [["minute", "分"], ["hour", "時間"], ["day", "日"]]) unit.append(new Option(text, value));
  unit.value = parts.unit;
  const interval = el("div", "interval-row");
  interval.append(amount, unit);
  const presets = el("div", "presets");
  for (const minutes of [15, 60, 360, 1440, 10080]) {
    const preset = button(intervalLabel(minutes), null, null, "chip");
    preset.addEventListener("click", () => {
      const next = intervalParts(minutes);
      amount.value = next.value; unit.value = next.unit;
      amount.dispatchEvent(new Event("input", { bubbles: true }));
    });
    presets.append(preset);
  }
  const intervalGroup = el("div", "field");
  intervalGroup.append(el("span", "field-label", "確認間隔"), interval, presets);

  const tagGroup = el("div", "field");
  const choices = el("div", "tag-choices");
  const addChoice = (tag, checked) => {
    const label = el("label", "tag-choice");
    const checkbox = el("input"); Object.assign(checkbox, { type: "checkbox", name: "tagIds", value: tag.id, checked });
    label.append(checkbox, el("span", "", tag.name));
    choices.append(label);
  };
  for (const tag of tags) addChoice(tag, Boolean(values.tagIds?.includes(tag.id)));
  const tagName = textInput("", "", { placeholder: "新しいタグ", maxLength: 80 });
  tagName.setAttribute("aria-label", "新しいタグ名");
  const create = button("追加", null, null);
  const createTag = async () => {
    const name = tagName.value.trim();
    if (!name) { tagName.focus(); return; }
    create.disabled = true;
    try {
      const tag = await send("createTag", { name });
      if (!tags.some(item => item.id === tag.id)) tags.push(tag);
      addChoice(tag, true);
      tagName.value = "";
      choices.dispatchEvent(new Event("input", { bubbles: true }));
    } catch (error) { onError(error); }
    finally { create.disabled = false; }
  };
  create.addEventListener("click", createTag);
  tagName.addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); createTag(); } });
  const tagCreate = el("div", "tag-create");
  tagCreate.append(tagName, create);
  tagGroup.append(el("span", "field-label", "タグ"), choices, tagCreate);

  const notify = el("label", "check-row");
  const notifyInput = el("input"); Object.assign(notifyInput, { type: "checkbox", name: "notificationsEnabled", checked: values.notificationsEnabled !== false });
  notify.append(notifyInput, el("span", "", "変更が見つかったら通知する"));
  root.append(intervalGroup, tagGroup, notify);
  return root;
}

export function readSettings(root) {
  const get = name => root.querySelector(`[name="${name}"]`);
  const settings = {
    intervalMinutes: intervalFromParts(get("intervalValue").value, get("intervalUnit").value),
    tagIds: [...root.querySelectorAll('[name="tagIds"]:checked')].map(input => input.value),
    notificationsEnabled: get("notificationsEnabled").checked
  };
  if (get("selector")) Object.assign(settings, { selector: get("selector").value, ignoreSelectors: get("ignoreSelectors").value });
  return settings;
}
