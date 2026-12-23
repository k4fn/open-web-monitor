// Injected after extract.js. Outlines every changed place of one history entry and steps through them.
(() => {
  const config = globalThis.__openWebMonitorChanges;
  delete globalThis.__openWebMonitorChanges;
  if (!config) return;
  globalThis.__openWebMonitorCloseHighlight?.();

  const COLORS = { change: "#d99a1c", add: "#1f9d72", delete: "#d9574a" };
  const LABELS = { change: "変更", add: "追加", delete: "削除" };
  const changes = config.changes.map(change => ({ ...change, range: null }));
  let current = -1;
  let frame = 0;

  const overlays = document.createElement("div");
  Object.assign(overlays.style, { position: "fixed", inset: "0", zIndex: "2147483646", pointerEvents: "none" });
  overlays.setAttribute("aria-hidden", "true");
  const host = document.createElement("div");
  host.id = "open-web-monitor-changes";
  Object.assign(host.style, { position: "fixed", right: "16px", bottom: "16px", zIndex: "2147483647" });
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host{color-scheme:light dark}
      *{box-sizing:border-box}
      .panel{--bg:#fff;--text:#1d2524;--muted:#65716f;--line:#dde3e1;--soft:#f3f6f5;--del:#fbe6e3;--del-text:#93362c;--ins:#dcf3e8;--ins-text:#14613f;
        width:min(360px,calc(100vw - 32px));font:13px/1.55 system-ui,"Noto Sans JP",sans-serif;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 40px #0004;overflow:hidden}
      @media(prefers-color-scheme:dark){.panel{--bg:#1b2221;--text:#e6ecea;--muted:#98a5a2;--line:#333d3b;--soft:#252e2c;--del:#4a2622;--del-text:#ffb9b0;--ins:#173d2e;--ins-text:#9fe5c4}}
      header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}
      header strong{flex:1;font-size:13px}
      button{font:inherit;font-size:12px;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:5px 10px;cursor:pointer}
      button:hover{background:var(--soft)}button:focus-visible{outline:2px solid #1f9d72;outline-offset:1px}
      .close{border:0;padding:4px 8px}
      .body{padding:10px 12px;max-height:34vh;overflow:auto}
      .place{display:flex;gap:7px;align-items:baseline;color:var(--muted);font-size:12px;margin-bottom:6px}
      .tag{color:#fff;border-radius:5px;padding:1px 6px;font-weight:700;white-space:nowrap}
      p{margin:0;overflow-wrap:anywhere}del{background:var(--del);color:var(--del-text)}ins{background:var(--ins);color:var(--ins-text);text-decoration:none}
      .missing{margin-top:8px;color:var(--muted);font-size:12px}
      footer{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--line)}
      footer span{flex:1;text-align:center;color:var(--muted);font-variant-numeric:tabular-nums}
    </style>
    <div class="panel" role="dialog" aria-label="変更箇所">
      <header><strong></strong><button class="close" aria-label="閉じる">✕</button></header>
      <div class="body" aria-live="polite"></div>
      <footer><button class="prev">← 前へ</button><span></span><button class="next">次へ →</button></footer>
    </div>`;
  const $ = selector => shadow.querySelector(selector);
  $("strong").textContent = `${config.changeCount} か所の変更`;
  $("strong").title = new Date(config.at).toLocaleString("ja-JP");

  // The page may have moved on since the change was recorded, so match by text and prefer the nearest position.
  function locate() {
    let blocks;
    try { blocks = globalThis.__openWebMonitorExtract(config.selector, config.ignoreSelectors, true).blocks; }
    catch { blocks = []; }
    for (const change of changes) {
      change.range = null;
      if (!change.at) continue;
      let best = null;
      blocks.forEach((block, index) => {
        if (block.t.slice(0, 300) !== change.at) return;
        const distance = Math.abs(index - change.index);
        if (!best || distance < best.distance) best = { distance, range: block.range };
      });
      change.range = best?.range || null;
    }
  }

  function draw() {
    frame = 0;
    overlays.replaceChildren();
    changes.forEach((change, index) => {
      if (!change.range) return;
      const rect = change.range.getBoundingClientRect();
      if (!rect.width && !rect.height || rect.bottom < 0 || rect.top > innerHeight) return;
      const color = COLORS[change.type];
      const active = index === current;
      const box = document.createElement("div");
      const deleted = change.type === "delete";
      Object.assign(box.style, {
        position: "fixed", left: `${rect.left - 4}px`, width: `${rect.width + 8}px`, boxSizing: "border-box", borderRadius: "4px",
        top: `${deleted ? rect.bottom + 2 : rect.top - 3}px`, height: deleted ? "0" : `${rect.height + 6}px`,
        border: `${active ? 3 : 2}px ${deleted ? "dashed" : "solid"} ${color}`,
        background: deleted ? "none" : color + (active ? "33" : "1a"), boxShadow: active ? `0 0 0 4px ${color}40` : "none"
      });
      const tag = document.createElement("span");
      tag.textContent = `${index + 1} ${LABELS[change.type]}`;
      Object.assign(tag.style, {
        position: "absolute", left: "-2px", bottom: deleted ? "auto" : "100%", top: deleted ? "2px" : "auto", whiteSpace: "nowrap",
        background: color, color: "#fff", borderRadius: "4px", padding: "1px 6px", font: "bold 11px/1.5 system-ui,sans-serif"
      });
      box.append(tag);
      overlays.append(box);
    });
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(draw); }

  function show(index) {
    current = (index + changes.length) % changes.length;
    const change = changes[current];
    $("footer span").textContent = `${current + 1} / ${changes.length}`;
    const place = document.createElement("div");
    place.className = "place";
    const tag = document.createElement("span");
    tag.className = "tag"; tag.style.background = COLORS[change.type]; tag.textContent = LABELS[change.type];
    place.append(tag, change.heading ? `「${change.heading}」の下` : "ページ上部");
    const text = document.createElement("p");
    for (const [op, value] of change.segments) {
      if (!op) { text.append(value); continue; }
      const mark = document.createElement(op < 0 ? "del" : "ins");
      mark.textContent = value;
      text.append(mark);
    }
    $(".body").replaceChildren(place, text);
    if (!change.range) {
      const missing = document.createElement("p");
      missing.className = "missing";
      missing.textContent = change.type === "delete" ? "削除された場所は、現在のページでは特定できません。" : "現在のページでは見つかりません。";
      $(".body").append(missing);
    } else {
      const node = change.range.startContainer.parentElement;
      node?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    schedule();
  }

  function onKey(event) { if (event.key === "Escape") close(); }
  let retry;
  function close() {
    clearInterval(retry);
    cancelAnimationFrame(frame);
    removeEventListener("scroll", schedule, true);
    removeEventListener("resize", schedule);
    document.removeEventListener("keydown", onKey, true);
    host.remove(); overlays.remove();
    delete globalThis.__openWebMonitorCloseHighlight;
  }
  globalThis.__openWebMonitorCloseHighlight = close;

  $(".close").addEventListener("click", close);
  $(".prev").addEventListener("click", () => show(current - 1));
  $(".next").addEventListener("click", () => show(current + 1));
  addEventListener("scroll", schedule, true);
  addEventListener("resize", schedule);
  document.addEventListener("keydown", onKey, true);
  document.documentElement.append(overlays, host);

  locate();
  const firstFound = () => Math.max(0, changes.findIndex(change => change.range));
  show(firstFound());
  // Content that renders late gets a few more chances to be found.
  let attempts = 0;
  let touched = false;
  shadow.addEventListener("click", () => { touched = true; });
  retry = setInterval(() => {
    if (++attempts > 6 || changes.every(change => change.range)) { clearInterval(retry); return; }
    const before = changes.filter(change => change.range).length;
    locate();
    if (changes.filter(change => change.range).length !== before) show(touched ? current : firstFound());
  }, 700);
})();
