// Injected into the extension's isolated world in both the picker and check tabs.
// With keepNodes, each block also carries the DOM range it came from (used to highlight changes on the page).
globalThis.__openWebMonitorExtract = (selector, ignoreSelectors = [], keepNodes = false) => {
  const matched = [...document.querySelectorAll(selector || "body")];
  const matchedSet = new Set(matched);
  const roots = matched.filter(root => {
    for (let parent = root.parentElement; parent; parent = parent.parentElement) if (matchedSet.has(parent)) return false;
    return true;
  });
  if (!roots.length) throw new Error(`監視対象が見つかりません: ${selector}`);
  const ignored = ignoreSelectors.filter(Boolean);
  for (const rule of ignored) document.querySelectorAll(rule); // Validate every rule, including unmatched ones.
  const chunks = [];
  const ignoredElements = new Set();
  const hiddenCache = new WeakMap();
  let length = 0;

  const blocks = [];
  let block = null;
  let gap = false;
  const containerCache = new WeakMap();
  // The paragraph, heading, list item or table row that a piece of text belongs to.
  const containerOf = parent => {
    if (containerCache.has(parent)) return containerCache.get(parent);
    let container = parent;
    for (; container.parentElement; container = container.parentElement) {
      const display = getComputedStyle(container).display;
      if (display === "table-cell") {
        const row = container.parentElement;
        if (getComputedStyle(row).display === "table-row") container = row;
        break;
      }
      if (!display.startsWith("inline") && !display.startsWith("ruby") && display !== "contents") break;
    }
    containerCache.set(parent, container);
    return container;
  };
  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")]
    .filter(heading => !ignored.some(rule => heading.closest(rule)));
  let headingIndex = 0;
  let headingText = "";
  const headingBefore = node => {
    while (headingIndex < headings.length) {
      const heading = headings[headingIndex];
      if (heading.contains(node) || !(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      headingText = heading.textContent.replace(/\s+/g, " ").trim().slice(0, 60) || headingText;
      headingIndex++;
    }
    return headingText;
  };
  const addToBlock = (node, parent) => {
    const container = containerOf(parent);
    const cell = parent.closest("td,th");
    if (!block || block.container !== container) {
      block = {
        container, cell, t: "", h: headingBefore(node), first: node, last: node,
        k: /^H[1-6]$/.test(container.tagName) || container.getAttribute("role") === "heading" ? "heading"
          : container.tagName === "LI" ? "item" : container.tagName === "TR" ? "row" : "text"
      };
      blocks.push(block);
    } else if (gap || block.cell !== cell) block.t += " ";
    gap = false;
    block.cell = cell;
    block.last = node;
    block.t += node.nodeValue;
  };
  for (const root of roots) {
    for (const rule of ignored) {
      if (root.matches(rule)) ignoredElements.add(root);
      for (const element of root.querySelectorAll(rule)) ignoredElements.add(element);
    }
    if (ignoredElements.has(root)) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType !== Node.TEXT_NODE) { if (node.tagName === "BR") gap = true; continue; }
      const parent = node.parentElement;
      if (!parent || parent.closest("script,style,noscript,template,[hidden]")) continue;
      if (ignored.some(rule => parent.closest(rule))) continue;
      let hidden = false;
      for (let element = parent; element; element = element.parentElement) {
        if (hiddenCache.has(element)) { hidden = hiddenCache.get(element); break; }
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") { hidden = true; break; }
        if (element === root) break;
      }
      hiddenCache.set(parent, hidden);
      if (hidden) continue;
      const value = node.nodeValue.trim();
      if (!value) { gap = true; continue; }
      addToBlock(node, parent);
      chunks.push(value);
      length += value.length + 1;
      if (length >= 100_000) break;
    }
    if (length >= 100_000) break;
  }
  return {
    text: chunks.join(" ").replace(/\s+/g, " ").trim().slice(0, 100_000),
    blocks: blocks.map(({ t, h, k, first, last }) => {
      const result = { t: t.replace(/\s+/g, " ").trim(), h, k };
      if (keepNodes) {
        result.range = document.createRange();
        result.range.setStart(first, 0);
        result.range.setEnd(last, last.nodeValue.length);
      }
      return result;
    }),
    title: document.title,
    matchCount: roots.length,
    ignoredCount: ignoredElements.size
  };
};

globalThis.__openWebMonitorInspectChallenge = () => {
  const isVisible = (element) => {
    if (!element) return false;
    for (let current = element; current && current.nodeType === 1; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const strongMarkers = [];
  const checkMarker = (selector, label) => {
    try { if (document.querySelector(selector)) strongMarkers.push(label); } catch { /* ignore */ }
  };

  checkMarker('#cf-challenge-running, #challenge-running, #challenge-stage, .cf-browser-verification, #cf-please-wait, form[action*="__cf_chl_"], form[action*="/cdn-cgi/l/chk_"], input[name="cf_chl_tk"], input[name="cf_chl_opt"], meta[http-equiv="refresh"][content*="__cf_chl_"]', "Cloudflare");
  checkMarker('#challenge-form, [data-captcha-widget]', "ボット確認");
  checkMarker('form[action*="/errors/validateCaptcha"], input#captchacharacters', "Amazon CAPTCHA");
  checkMarker("#px-captcha, #px-captcha-wrapper", "PerimeterX");
  checkMarker('iframe[src*="captcha-delivery.com"]', "DataDome");
  checkMarker('iframe[src*="_Incapsula_Resource"], #main-iframe[src*="Incapsula"]', "Imperva");
  checkMarker("awswaf-captcha", "AWS WAF");
  if (document.querySelector("#captcha-container") && document.querySelector('script[src*="awswaf.com"]')) {
    strongMarkers.push("AWS WAF");
  }
  if (location.pathname.startsWith("/sorry") && document.querySelector('form#captcha-form, .g-recaptcha, iframe[src*="recaptcha"]')) {
    strongMarkers.push("Google CAPTCHA");
  }

  let hasVisibleCaptchaWidget = false;
  const widgetSelectors = [
    "[data-captcha-widget]",
    ".cf-turnstile",
    'iframe[src*="challenges.cloudflare.com"]',
    ".h-captcha",
    'iframe[src*="hcaptcha.com"]',
    '.g-recaptcha:not([data-size="invisible"])',
    'iframe[src*="recaptcha/api2/anchor"]',
    'iframe[src*="recaptcha/enterprise/anchor"]',
    'iframe[src*="arkoselabs.com"]',
    'iframe[src*="funcaptcha.com"]',
    ".geetest_captcha",
    ".geetest_holder",
    'form[action*="captcha" i]',
    'input[name*="captcha" i]'
  ];
  for (const selector of widgetSelectors) {
    let nodes = [];
    try { nodes = [...document.querySelectorAll(selector)]; } catch { continue; }
    for (const node of nodes) {
      if (node.closest(".grecaptcha-badge")) continue;
      if (node.tagName === "IFRAME" && /size=invisible/i.test(node.getAttribute("src") || "")) continue;
      if (isVisible(node)) { hasVisibleCaptchaWidget = true; break; }
    }
    if (hasVisibleCaptchaWidget) break;
  }

  const rawBody = String(document.body?.innerText || "").replace(/\s+/g, " ").trim();
  const hasPasswordInput = Boolean(document.querySelector('input[type="password"]'));
  return {
    url: location.href,
    title: document.title || "",
    bodyText: rawBody.slice(0, 4000),
    bodyTextLength: rawBody.length,
    strongMarkers,
    hasVisibleCaptchaWidget,
    hasPasswordInput
  };
};
