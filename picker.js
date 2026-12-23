(() => {
  if (globalThis.__openWebMonitorPicker) return;
  globalThis.__openWebMonitorPicker = true;
  const config = globalThis.__openWebMonitorPickerConfig || null;
  const templateId = config?.templateId || null;
  const isNew = !config?.id && !templateId;
  const details = config?.details || {};
  let newTemplateId = null;
  delete globalThis.__openWebMonitorPickerConfig;
  const include = config?.selector ? [{ value: config.selector, candidates: [] }] : [];
  const ignore = (config?.ignoreSelectors || []).map(value => ({ value, candidates: [] }));
  let mode = "include";
  let hovered = null;
  let oldOutline = "";
  let oldOffset = "";

  const host = document.createElement("div");
  host.id = "open-web-monitor-picker";
  Object.assign(host.style, { position: "fixed", bottom: "0", left: "0", right: "0", zIndex: "2147483647" });
  const shadow = host.attachShadow({ mode: "open" });
  const overlays = document.createElement("div");
  Object.assign(overlays.style, { position: "fixed", inset: "0", zIndex: "2147483646", pointerEvents: "none" });
  overlays.setAttribute("aria-hidden", "true");
  document.documentElement.append(overlays);
  shadow.innerHTML = `
    <style>
      :host{color-scheme:light dark}
      *{box-sizing:border-box}[hidden]{display:none!important}
      .panel{--bg:#fff;--text:#1d2524;--muted:#5f6c69;--line:#dfe5e3;--strong:#c8d1ce;--soft:#f4f6f5;--hover:#eaefed;--accent:#1c7a66;--on:#fff;--inc:#e3f0ec;--ign:#fbeae7;--danger:#b13f34;
        font:13px/1.5 system-ui,"Yu Gothic UI","Noto Sans JP",sans-serif;color:var(--text);background:var(--bg);border-top:2px solid var(--accent);box-shadow:0 -12px 44px #0004;max-height:62vh;display:flex;flex-direction:column}
      @media(prefers-color-scheme:dark){.panel{--bg:#1a201f;--text:#e5ebe9;--muted:#98a6a2;--line:#2c3533;--strong:#414d4a;--soft:#131817;--hover:#28312f;--accent:#54b79d;--on:#0d1f1a;--inc:#1f3a33;--ign:#3b2320;--danger:#ef8c80}}
      button,input,select{font:inherit;color:inherit}
      button{cursor:pointer;border:1px solid var(--strong);border-radius:7px;background:var(--bg);padding:5px 11px;white-space:nowrap}
      button:hover:not(:disabled){background:var(--hover)}button:disabled{opacity:.5;cursor:not-allowed}
      :focus-visible{outline:2px solid var(--accent);outline-offset:1px}
      input:not([type=checkbox]),select{min-width:0;border:1px solid var(--strong);border-radius:7px;background:var(--bg);padding:5px 9px}
      input[type=checkbox]{width:15px;height:15px;margin:0;accent-color:var(--accent)}
      .resize{flex:none;display:grid;place-items:center;height:12px;cursor:ns-resize;touch-action:none}
      .resize::before{content:"";width:44px;height:4px;border-radius:2px;background:var(--strong)}
      .resize:hover::before,.resize.dragging::before{background:var(--accent)}
      .resize:focus-visible{outline-offset:-2px}
      .bar{padding-top:4px!important}
      .bar,.url-row{display:flex;flex:none;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 14px;border-bottom:1px solid var(--line)}
      .bar strong{margin-right:6px}.spacer{flex:1}
      .mode.active.include{background:var(--inc);border-color:var(--accent);font-weight:600}
      .mode.active.ignore{background:var(--ign);border-color:var(--danger);font-weight:600}
      .bar .save{background:var(--accent);border-color:var(--accent);color:var(--on);font-weight:700}
      .bar .save:hover:not(:disabled){background:var(--accent);filter:brightness(1.08)}
      .close{border:0}
      .url-row label{font-weight:600}.url-row input{flex:1 1 260px}.url-row small,.muted,.empty{color:var(--muted);font-size:12px}
      .content{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.2fr);grid-template-rows:minmax(0,1fr);flex:1 1 auto;min-height:0;overflow:hidden}
      .content.compact{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
      .content>section{padding:12px 14px;overflow:auto;min-width:0}
      .content>section+section{border-left:1px solid var(--line)}
      .group-head{margin-bottom:5px;font-weight:600}.group-head+.muted{margin:0}
      .group+.group{margin-top:14px}
      .rule{display:grid;grid-template-columns:96px minmax(0,1fr) auto auto;gap:6px;align-items:center;margin-bottom:6px}
      .rule input{font-family:ui-monospace,Consolas,monospace;font-size:12px}.rule small{color:var(--muted);font-variant-numeric:tabular-nums}
      .remove{border:0;padding:4px 8px}
      p{margin:0}.empty{padding:2px 0}
      .register{display:grid;gap:11px;align-content:start}
      .register .label{display:block;margin-bottom:3px;color:var(--muted);font-size:12px;font-weight:600}
      .register label.wide input{width:100%}
      .interval{display:flex;gap:6px}.interval input{width:80px}
      .tags{display:flex;flex-wrap:wrap;gap:5px 12px}.check{display:flex;align-items:center;gap:7px;cursor:pointer}
      .preview-side{background:var(--soft)}
      .preview-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}.preview-head strong{flex:1}
      .preview{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:6px}
      .status{padding:0 14px 9px;color:var(--danger)}.status:empty{display:none}
      .status{padding-top:8px;border-top:1px solid var(--line)}
      @media(max-width:860px){.panel{max-height:75vh}.content,.content.compact{display:block;overflow:auto}.content>section+section{border-left:0;border-top:1px solid var(--line)}}
    </style>
    <div class="panel" role="dialog" aria-label="監視する要素を選択">
      <div class="resize" role="separator" aria-orientation="horizontal" aria-label="パネルの高さ" tabindex="0" title="ドラッグで高さを調整（ダブルクリックで元に戻す）"></div>
      <div class="bar"><strong id="heading"></strong>
        <button class="mode include active" data-mode="include">監視する要素を選ぶ</button><button class="mode ignore" data-mode="ignore">無視する要素を選ぶ</button><button class="whole">ページ全体</button>
        <span class="spacer"></span><button class="save"></button><button class="close" aria-label="閉じる">✕</button></div>
      <div class="url-row"><label for="target-url">URL</label><input id="target-url" type="url" spellcheck="false"><button id="step-down" title="末尾の数字を1減らす" aria-label="末尾の数字を1減らす">−</button><button id="step-up" title="末尾の数字を1増やす" aria-label="末尾の数字を1増やす">＋</button><button id="open-url">開いて確認</button><small id="url-note"></small></div>
      <div class="content">
        <section><div class="group"><div class="group-head">監視する要素</div><div id="include-list"></div></div><div class="group"><div class="group-head">無視する要素</div><div id="ignore-list"></div></div></section>
        <section class="register">
          <label class="wide"><span class="label">名前</span><input id="title" maxlength="120" placeholder="空欄なら最初の確認時に設定"></label>
          <div><span class="label">確認間隔</span><div class="interval"><input id="interval" type="number" min="1" step="1" aria-label="確認間隔"><select id="unit" aria-label="確認間隔の単位"><option value="1">分</option><option value="60">時間</option><option value="1440">日</option></select></div></div>
          <div id="tag-group"><span class="label">タグ</span><div class="tags"></div></div>
          <label class="check"><input id="notify" type="checkbox">変更が見つかったら通知する</label>
          <label class="check"><input id="as-template" type="checkbox">テンプレートとして保存</label>
          <label class="wide" id="template-row" hidden><span class="label">テンプレート名</span><input id="template-name" maxlength="80"></label>
        </section>
        <section class="preview-side"><div class="preview-head"><strong>取得される内容</strong><button id="refresh-preview">更新</button></div><small id="counts" class="muted"></small><div id="preview" class="preview"></div></section>
      </div>
      <div id="status" class="status" role="alert"></div>
    </div>`;
  document.documentElement.append(host);

  const $ = selector => shadow.querySelector(selector);
  const urlField = $("#target-url");
  let titleTouched = Boolean(details.title);
  const initialUrl = details.url || location.href;
  try { urlField.value = decodeURI(initialUrl); }
  catch { urlField.value = initialUrl; }
  // --- Panel height: drag the top edge, use the arrow keys, or double-click to reset. ---
  const panel = $(".panel");
  const handle = $(".resize");
  const HEIGHT_KEY = "pickerHeight";
  function setHeight(height) {
    if (!height) { panel.style.height = panel.style.maxHeight = ""; return; }
    // Leave part of the page visible, also when the window shrinks later.
    panel.style.maxHeight = "calc(100vh - 80px)";
    panel.style.height = `${Math.round(Math.max(150, Math.min(height, innerHeight - 80)))}px`;
  }
  function saveHeight() {
    const height = parseInt(panel.style.height, 10) || null;
    chrome.storage.local.set({ [HEIGHT_KEY]: height }).catch(() => { /* only the remembered size is lost */ });
  }
  let drag = null;
  let resized = false;
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    drag = { y: event.clientY, height: panel.getBoundingClientRect().height, moved: false };
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
  });
  handle.addEventListener("pointermove", event => {
    if (!drag || (!drag.moved && Math.abs(event.clientY - drag.y) < 3)) return;
    drag.moved = resized = true;
    setHeight(drag.height + drag.y - event.clientY);
  });
  handle.addEventListener("lostpointercapture", () => {
    if (drag?.moved) saveHeight();
    drag = null;
    handle.classList.remove("dragging");
  });
  handle.addEventListener("dblclick", () => { resized = true; setHeight(null); saveHeight(); });
  handle.addEventListener("keydown", event => {
    const delta = { ArrowUp: 30, ArrowDown: -30 }[event.key];
    if (!delta) return;
    event.preventDefault();
    resized = true;
    setHeight(panel.getBoundingClientRect().height + delta);
    saveHeight();
  });
  chrome.storage.local.get(HEIGHT_KEY).then(data => { if (!resized) setHeight(data[HEIGHT_KEY]); }).catch(() => {});

  function selectedUrl() {
    const url = new URL(urlField.value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("http または https の URL を入力してください");
    url.hash = "";
    return url.href;
  }
  function pageUrl() { const url = new URL(location.href); url.hash = ""; return url.href; }
  function updateUrlNote() {
    let url = "";
    try { url = selectedUrl(); } catch { /* shown below */ }
    const same = url === pageUrl();
    $("#url-note").textContent = !url ? "URL を確認してください" : same ? "" : "このまま登録できます。要素の有無は最初の確認時に調べます。";
    $("#open-url").disabled = !url || same;
    if (isNew && !titleTouched) $("#title").value = same ? document.title : "";
  }
  async function step(delta) {
    const response = await chrome.runtime.sendMessage({ type: "stepUrl", url: urlField.value.trim(), delta });
    if (!response?.ok) { $("#status").textContent = response?.error || "URL を変更できませんでした"; return; }
    if (response.value === null) { $("#status").textContent = "変更できる数字が URL にありません。"; return; }
    $("#status").textContent = "";
    urlField.value = response.value;
    updateUrlNote();
  }
  function readDetails() {
    return {
      title: $("#title").value.trim(), intervalMinutes: Number($("#interval").value) * Number($("#unit").value),
      tagIds: [...shadow.querySelectorAll(".tags input:checked")].map(input => input.value),
      notificationsEnabled: $("#notify").checked, templateName: $("#as-template").checked ? $("#template-name").value.trim() : ""
    };
  }
  async function setupDetails() {
    const minutes = details.intervalMinutes || 15;
    const unit = [1440, 60, 1].find(size => minutes % size === 0);
    $("#interval").value = minutes / unit; $("#unit").value = unit;
    $("#notify").checked = details.notificationsEnabled !== false;
    $("#title").value = details.title || "";
    $("#template-name").value = details.templateName || "";
    $("#as-template").checked = Boolean(details.templateName);
    $("#template-row").hidden = !details.templateName;
    $("#title").addEventListener("input", () => { titleTouched = Boolean($("#title").value.trim()); });
    $("#as-template").addEventListener("change", event => {
      $("#template-row").hidden = !event.target.checked;
      if (event.target.checked) { $("#template-name").value ||= location.hostname; $("#template-name").select(); }
    });
    const response = await chrome.runtime.sendMessage({ type: "listTags" });
    const tags = response?.ok ? response.value : [];
    $("#tag-group").hidden = !tags.length;
    for (const tag of tags) {
      const label = document.createElement("label"); label.className = "check";
      const input = document.createElement("input");
      input.type = "checkbox"; input.value = tag.id; input.checked = Boolean(details.tagIds?.includes(tag.id));
      label.append(input, tag.name);
      shadow.querySelector(".tags").append(label);
    }
  }
  function toast(text) {
    const node = document.createElement("div");
    node.textContent = text; node.setAttribute("role", "status");
    Object.assign(node.style, {
      position: "fixed", right: "20px", bottom: "20px", zIndex: "2147483647", padding: "11px 16px", borderRadius: "10px",
      background: "#1d2a27", color: "#fff", font: "13px/1.5 system-ui,sans-serif", boxShadow: "0 12px 40px #0005"
    });
    document.documentElement.append(node);
    setTimeout(() => node.remove(), 4000);
  }
  function clearHover() {
    if (hovered) { hovered.style.outline = oldOutline; hovered.style.outlineOffset = oldOffset; hovered = null; }
  }
  function close() {
    clearHover();
    document.removeEventListener("pointerover", onHover, true);
    document.removeEventListener("click", onPick, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", renderOverlays, true);
    window.removeEventListener("resize", renderOverlays);
    host.remove();
    overlays.remove();
    delete globalThis.__openWebMonitorPicker;
  }
  function selectorFor(element) {
    const parts = [];
    for (let current = element; current && current !== document.documentElement; current = current.parentElement) {
      if (current.id) { parts.unshift(`#${CSS.escape(current.id)}`); break; }
      const tag = current.tagName.toLowerCase();
      const siblings = current.parentElement ? [...current.parentElement.children].filter(child => child.tagName === current.tagName) : [];
      parts.unshift(tag + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(current) + 1})` : ""));
    }
    return parts.join(" > ");
  }
  function selectorCandidates(element) {
    const options = [];
    const seen = new Set();
    const add = (value, label) => {
      if (!value || seen.has(value)) return;
      seen.add(value);
      const count = document.querySelectorAll(value).length;
      options.push({ value, label: `${label} · ${count} 件` });
    };
    const path = selectorFor(element);
    for (let current = element, depth = 0; current && depth < 6; current = current.parentElement, depth++) {
      const prefix = depth ? `親${depth}: ` : "";
      if (current.id) add(`#${CSS.escape(current.id)}`, `${prefix}#${current.id}`);
      const classes = [...current.classList].sort((a, b) => Number(/^js[-_]/i.test(b)) - Number(/^js[-_]/i.test(a)));
      for (const name of classes.slice(0, 4)) add(`.${CSS.escape(name)}`, `${prefix}.${name}`);
      if (depth) add(selectorFor(current), `${prefix}詳細パス`);
    }
    add(path, "クリック位置への詳細パス");
    const jsClass = [...element.classList].find(name => /^js[-_]/i.test(name));
    const initial = jsClass ? `.${CSS.escape(jsClass)}` : element.id ? `#${CSS.escape(element.id)}` : path;
    return { value: initial, candidates: options };
  }
  function renderOverlays() {
    overlays.replaceChildren();
    for (const [rules, color, tint, label] of [[include, "#17b89c", "#17b89c19", "監視"], [ignore, "#f17668", "#f176681c", "無視"]]) {
      let shown = 0;
      for (const rule of rules) {
        if (!rule.value.trim()) continue;
        let elements;
        try { elements = document.querySelectorAll(rule.value); } catch { continue; }
        for (const element of elements) {
          if (element === host || element === overlays || host.contains(element) || overlays.contains(element)) continue;
          const rect = element.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) continue;
          const frame = document.createElement("div");
          Object.assign(frame.style, {
            position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
            border: `2px solid ${color}`, background: tint, boxSizing: "border-box", boxShadow: `0 0 0 1px ${color}66`
          });
          if (shown < 10) {
            const tag = document.createElement("span");
            tag.textContent = label;
            Object.assign(tag.style, { position: "absolute", top: "0", left: "0", background: color, color: "white", padding: "1px 4px", font: "bold 10px system-ui,sans-serif" });
            frame.append(tag);
          }
          overlays.append(frame);
          if (++shown >= 200) break;
        }
        if (shown >= 200) break;
      }
    }
  }
  function setMode(next) {
    mode = next;
    for (const button of shadow.querySelectorAll(".mode")) button.classList.toggle("active", button.dataset.mode === mode);
    clearHover();
  }
  function renderRules(kind, rules) {
    const container = $(`#${kind}-list`);
    container.replaceChildren();
    if (!rules.length) {
      const empty = document.createElement("p"); empty.className = "empty";
      empty.textContent = kind === "include" ? "ページ上の監視したい場所をクリックしてください。複数選べます。" : "上のボタンで切り替えてから、除きたい場所をクリックしてください。";
      container.append(empty);
    }
    rules.forEach((rule, index) => {
      const row = document.createElement("div"); row.className = "rule";
      const picker = document.createElement("select"); picker.setAttribute("aria-label", "CSS セレクター候補");
      const prompt = document.createElement("option"); prompt.textContent = "CSS 候補"; prompt.value = ""; picker.append(prompt);
      for (const candidate of rule.candidates) {
        const option = document.createElement("option"); option.value = candidate.value; option.textContent = candidate.label; option.title = candidate.label; picker.append(option);
      }
      picker.addEventListener("change", () => { if (picker.value) { rule.value = picker.value; input.value = picker.value; updateCount(); updatePreview(); } });
      const input = document.createElement("input"); input.value = rule.value; input.setAttribute("aria-label", `${kind === "include" ? "監視" : "無視"}セレクター ${index + 1}`);
      input.placeholder = ".js-replyNewMessageContainer などを入力";
      const count = document.createElement("small");
      function updateCount() { try { count.textContent = `${document.querySelectorAll(rule.value).length} 件`; } catch { count.textContent = "無効"; } }
      input.addEventListener("input", () => {
        rule.value = input.value;
        updateCount();
        updatePreview();
      });
      updateCount();
      const remove = document.createElement("button"); remove.className = "remove"; remove.textContent = "×"; remove.title = "削除";
      remove.addEventListener("click", () => { rules.splice(index, 1); render(); });
      row.append(picker, input, count, remove); container.append(row);
    });
  }
  function updatePreview() {
    const preview = $("#preview");
    const counts = $("#counts");
    const status = $("#status");
    status.textContent = "";
    renderOverlays();
    if (!include.length) { preview.textContent = "監視する要素を選択すると、ここに抽出結果を表示します。"; counts.textContent = ""; return; }
    try {
      const result = globalThis.__openWebMonitorExtract(include.map(rule => rule.value.trim()).filter(Boolean).join(", "), ignore.map(rule => rule.value.trim()).filter(Boolean));
      const original = ignore.some(rule => rule.value.trim())
        ? globalThis.__openWebMonitorExtract(include.map(rule => rule.value.trim()).filter(Boolean).join(", "), [])
        : result;
      preview.textContent = result.text.slice(0, 12_000) || "（抽出テキストがありません）";
      counts.textContent = `${result.matchCount} 要素 · ${result.ignoredCount} 除外 · ${result.text.length.toLocaleString()} / ${original.text.length.toLocaleString()} 文字`;
      if (original.text.length > 100 && result.text.length < original.text.length * 0.25) status.textContent = "除外後に元のテキストの 25% 未満しか残っていません。赤枠の範囲を確認してください。";
      else if (result.text.length > 12_000) status.textContent = "プレビューは先頭 12,000 文字を表示しています。";
    } catch (error) { preview.textContent = ""; counts.textContent = ""; status.textContent = error.message; }
  }
  function render() { renderRules("include", include); renderRules("ignore", ignore); updatePreview(); }
  function isPanelEvent(event) { return event.composedPath().includes(host); }
  function onHover(event) {
    if (isPanelEvent(event)) { clearHover(); return; }
    const target = event.target;
    if (!(target instanceof Element) || target === hovered) return;
    clearHover(); hovered = target; oldOutline = target.style.outline; oldOffset = target.style.outlineOffset;
    target.style.outline = `3px solid ${mode === "include" ? "#17b89c" : "#e58a6b"}`;
    target.style.outlineOffset = "2px";
  }
  function onPick(event) {
    if (isPanelEvent(event)) return;
    const target = hovered || event.target;
    if (!(target instanceof Element)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const candidate = selectorCandidates(target);
    clearHover();
    const rules = mode === "include" ? include : ignore;
    if (!rules.some(rule => rule.value === candidate.value)) rules.push(candidate);
    render();
  }
  function onKey(event) { if (event.key === "Escape") close(); }

  shadow.querySelectorAll(".mode").forEach(button => button.addEventListener("click", () => setMode(button.dataset.mode)));
  $(".whole").addEventListener("click", () => { include.splice(0, include.length, { value: "body", candidates: [] }); render(); });
  $("#refresh-preview").addEventListener("click", render);
  $("#heading").textContent = templateId ? `テンプレート「${config.templateName}」` : isNew ? "監視を登録" : "監視する要素を変更";
  $(".save").textContent = isNew ? "登録" : "保存";
  $(".register").hidden = !isNew;
  $(".content").classList.toggle("compact", !isNew);
  $(".url-row").hidden = Boolean(templateId);
  $("#step-down").addEventListener("click", () => step(-1));
  $("#step-up").addEventListener("click", () => step(1));
  // Keep page shortcuts from reacting to typing in the panel.
  for (const type of ["keydown", "keypress", "keyup"]) host.addEventListener(type, event => event.stopPropagation());
  urlField.addEventListener("input", updateUrlNote);
  $("#open-url").addEventListener("click", async () => {
    try {
      const url = selectedUrl();
      if (url === pageUrl()) { $("#status").textContent = "現在のページを表示しています。"; return; }
      const button = $("#open-url"); button.disabled = true;
      const response = await chrome.runtime.sendMessage({
        type: "pickerNavigate", url,
        draft: {
          id: config?.id || null, ...(isNew ? { details: { ...readDetails(), title: titleTouched ? $("#title").value.trim() : "" } } : {}),
          selector: include.map(rule => rule.value.trim()).filter(Boolean).join(", "), ignoreSelectors: ignore.map(rule => rule.value.trim()).filter(Boolean)
        }
      });
      if (!response?.ok) throw new Error(response?.error || "ページを開けませんでした");
      close();
    } catch (error) { $("#status").textContent = error.message; $("#open-url").disabled = false; }
  });
  $(".close").addEventListener("click", close);
  $(".save").addEventListener("click", async () => {
    const selector = include.map(rule => rule.value.trim()).filter(Boolean).join(", ");
    const ignoreSelectors = ignore.map(rule => rule.value.trim()).filter(Boolean);
    if (!selector) { $("#status").textContent = "監視する要素を選択してください。"; return; }
    if (selector.length > 500) { $("#status").textContent = "監視セレクターは 500 文字以内にしてください。"; return; }
    try {
      const url = selectedUrl();
      if (url === pageUrl() || templateId) {
        const result = globalThis.__openWebMonitorExtract(selector, ignoreSelectors);
        if (!result.text) throw new Error("抽出テキストがありません。選択を見直してください。");
      } else {
        for (const rule of [selector, ...ignoreSelectors]) document.querySelector(rule); // Syntax check only.
      }
      const values = readDetails();
      if (isNew && $("#as-template").checked && !values.templateName) throw new Error("テンプレート名を入力してください");
      if (templateId && config.linkedCount && !confirm(`このテンプレートを使用中の ${config.linkedCount} 件の監視に反映します。次の確認が新しい比較の基準になります。`)) return;
      $(".save").disabled = true;
      const request = async message => {
        const response = await chrome.runtime.sendMessage(message);
        if (!response?.ok) throw new Error(response?.error || "保存に失敗しました");
        return response.value;
      };
      if (templateId) {
        const { affected } = await request({ type: "updateTemplate", id: templateId, patch: { selector, ignoreSelectors } });
        toast(affected ? `テンプレートを保存し、${affected} 件の監視に反映しました` : "テンプレートを保存しました");
      } else if (config?.id) {
        await request({ type: "update", id: config.id, patch: { url, selector, ignoreSelectors } });
        toast("監視する要素を保存しました");
      } else {
        const { title, templateName, ...settings } = values;
        if (templateName && !newTemplateId) {
          newTemplateId = (await request({ type: "createTemplate", template: { name: templateName, host: new URL(url).hostname, selector, ignoreSelectors, ...settings } })).id;
        }
        await request({ type: "create", monitor: { url, title, autoTitle: !title, selector, ignoreSelectors, ...settings, templateId: templateName ? newTemplateId : null } });
        toast(templateName ? "監視を登録し、テンプレートを保存しました" : "監視を登録しました");
      }
      close();
    } catch (error) { $("#status").textContent = error.message; $(".save").disabled = false; }
  });
  document.addEventListener("pointerover", onHover, true);
  document.addEventListener("click", onPick, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", renderOverlays, true);
  window.addEventListener("resize", renderOverlays);
  updateUrlNote();
  if (isNew) setupDetails().then(updateUrlNote).catch(error => { $("#status").textContent = error.message; });
  render();
})();
