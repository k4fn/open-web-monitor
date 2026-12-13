// Injected into the extension's isolated world in both the picker and check tabs.
globalThis.__openWebMonitorExtract = (selector, ignoreSelectors = []) => {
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
  for (const root of roots) {
    for (const rule of ignored) {
      if (root.matches(rule)) ignoredElements.add(root);
      for (const element of root.querySelectorAll(rule)) ignoredElements.add(element);
    }
    if (ignoredElements.has(root)) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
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
      if (!value) continue;
      chunks.push(value);
      length += value.length + 1;
      if (length >= 100_000) break;
    }
    if (length >= 100_000) break;
  }
  return {
    text: chunks.join(" ").replace(/\s+/g, " ").trim().slice(0, 100_000),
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
