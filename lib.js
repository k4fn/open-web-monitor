export const PREFIX = "monitor:";
export const MAX_HISTORY = 30;
export const MAX_TEXT = 100_000;

export function cleanUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("http または https の URL を入力してください");
  url.hash = "";
  return url.href;
}

// Adds delta to the last number in the path or query, keeping zero padding (page-09 -> page-10).
// Percent-encoded bytes such as %E3 are never treated as numbers.
export function stepUrlNumber(value, delta) {
  const text = String(value);
  const start = /^https?:\/\/[^/?#]*/i.exec(text)?.[0].length ?? 0;
  const end = text.includes("#") ? text.indexOf("#") : text.length;
  const found = [...text.slice(start, end).matchAll(/%[0-9a-f]{2}|\d+/gi)].filter(match => !match[0].startsWith("%")).at(-1);
  if (!found) return null;
  const next = BigInt(found[0]) + BigInt(delta);
  if (next < 0n) return null;
  const at = start + found.index;
  return text.slice(0, at) + String(next).padStart(found[0].startsWith("0") ? found[0].length : 0, "0") + text.slice(at + found[0].length);
}

export function readableUrl(url) {
  try { return decodeURI(url); } catch { return url; }
}

export function siteHost(value) {
  try { return new URL(value).hostname.toLowerCase(); }
  catch { return ""; }
}

const CHALLENGE_URL_PATTERNS = [
  /\/cdn-cgi\/challenge-platform\b/i,
  /\/cdn-cgi\/l\/chk_/i,
  /\/errors\/validatecaptcha\b/i,
  /^\/sorry(?:\/|$)/i
];

const CHALLENGE_TITLE_PATTERNS = [
  /^just a moment\.{0,3}$/i,
  /^attention required!/i,
  /\brobot check\b/i,
  /\bhuman verification\b/i,
  /\bpardon our interruption\b/i,
  /\bverify (?:that )?you(?:'re| are) (?:a )?human\b/i,
  /\bare you a (?:robot|human)\b/i,
  /\bsecurity check(?:point)?\b/i,
  /\baccess to this page has been denied\b/i,
  /\bddos-guard\b/i,
  /\bmaking sure you(?:'re| are) not a bot\b/i,
  /しばらくお待ちください/,
  /人間であることを確認/,
  /人間かどうか/,
  /ロボットではありません/,
  /セキュリティ(?:確認|チェック)/,
  /アクセス(?:確認|制限)/,
  /画像認証/
];

const LOADING_CHECK_TITLE_PATTERNS = [
  /^just a moment\.{0,3}$/i,
  /^checking(?:\s+now|\s+your\s+browser|\s+connection)?\.{0,3}$/i,
  /^verifying(?:\s+your\s+browser|\s+your\s+connection|\s+you\s+are\s+human)?\.{0,3}$/i,
  /^please wait\.{0,3}$/i,
  /\bvercel security checkpoint\b/i,
  /\bmaking sure you(?:'re| are) not a bot\b/i,
  /\bddos-guard\b/i,
  /^(?:ブラウザ|アクセス)?確認中\.{0,3}$/,
  /^しばらくお待ちください\.{0,3}$/
];

const LOADING_CHECK_BODY_PATTERNS = [
  /\bchecking now\.{0,3}\b/i,
  /\bchecking your browser\b/i,
  /\bchecking if the site connection is secure\b/i,
  /\bneeds to review the security of your connection\b/i,
  /\bverifying (?:your browser|your connection|you(?:'re| are) (?:a )?human|that you(?:'re| are) (?:a )?human)\b/i,
  /\bwe(?:'re| are) verifying your browser\b/i,
  /\bverification successful\b/i,
  /\bwaiting for .+ to respond\.{0,3}\b/i,
  /\bplease wait while we (?:check|verify|redirect)\b/i,
  /\bmaking sure you(?:'re| are) not a bot\b/i,
  /\bredirecting(?:\s+you)?\s+to\b/i,
  /ブラウザを確認しています/,
  /アクセスを確認しています/,
  /接続の安全性を確認しています/,
  /セキュリティチェックを実行中/
];

const STRONG_BODY_PATTERNS = [
  /\bverify (?:that )?you(?:'re| are) (?:a )?human\b/i,
  /\bconfirm (?:that )?you(?:'re| are) (?:a )?human\b/i,
  /\bprove (?:that )?you(?:'re| are) (?:a )?human\b/i,
  /\bchecking if the site connection is secure\b/i,
  /\bchecking your browser before accessing\b/i,
  /\bpardon our interruption\b/i,
  /\bunusual traffic from your computer network\b/i,
  /\baccess to this page has been denied\b/i,
  /\benable javascript and cookies to continue\b/i,
  /\bcomplete the security check to access\b/i,
  /\bpress (?:&|and) hold to confirm you are a human\b/i,
  /人間であることを確認/,
  /人間かどうかを確認/,
  /ロボットではないことを確認/,
  /自動アクセスが検出され/,
  /不審なアクセスが検出され/,
  /セキュリティ確認を完了/,
  /ボットではないことを確認/
];

const SUPPORTING_BODY_PATTERNS = [
  /\b(?:captcha|recaptcha|hcaptcha|turnstile|cloudflare|challenge|robot|bot|human|verify|verifying|checking|security|browser|cookie|javascript|denied|interruption|redirect|moment|wait)\b/i,
  /認証|確認|ロボット|ボット|人間|セキュリティ|アクセス|パズル|スライダー|画像|ブラウザ|お待ち|転送|リダイレクト/
];

const MANUAL_ONLY_MARKERS = new Set(["Amazon CAPTCHA", "Google CAPTCHA"]);

export function detectHumanVerification(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const markers = Array.isArray(snapshot.strongMarkers) ? snapshot.strongMarkers.filter(Boolean) : [];
  if (markers.length) {
    const manualOnly = markers.some(marker => MANUAL_ONLY_MARKERS.has(marker));
    return {
      kind: manualOnly ? "verification" : "checking",
      autoSettle: !manualOnly,
      reason: `人間確認ページを検出しました (${markers[0]})`
    };
  }
  const url = String(snapshot.url || "");
  try {
    const pathname = new URL(url).pathname;
    if (CHALLENGE_URL_PATTERNS.some(pattern => pattern.test(pathname))) {
      const manualOnly = /\/errors\/validatecaptcha\b|^\/sorry(?:\/|$)/i.test(pathname);
      return {
        kind: manualOnly ? "verification" : "checking",
        autoSettle: !manualOnly,
        reason: "人間確認ページを検出しました"
      };
    }
  } catch { /* ignore invalid url */ }

  const title = String(snapshot.title || "").trim();
  const bodyText = String(snapshot.bodyText || "").replace(/\s+/g, " ").trim();
  const bodyLength = Number.isFinite(snapshot.bodyTextLength) ? snapshot.bodyTextLength : bodyText.length;
  const hasVisibleWidget = Boolean(snapshot.hasVisibleCaptchaWidget);
  const hasPasswordInput = Boolean(snapshot.hasPasswordInput);

  if (!hasPasswordInput && bodyLength <= 600 && LOADING_CHECK_BODY_PATTERNS.some(pattern => pattern.test(bodyText))) {
    return {
      kind: "checking",
      autoSettle: true,
      reason: "アクセス確認画面（読み込み中）を検出しました"
    };
  }

  if (!hasPasswordInput && bodyLength <= 600 && LOADING_CHECK_TITLE_PATTERNS.some(pattern => pattern.test(title))) {
    if (hasVisibleWidget || bodyLength <= 150 || SUPPORTING_BODY_PATTERNS.some(pattern => pattern.test(bodyText))) {
      return {
        kind: "checking",
        autoSettle: true,
        reason: `アクセス確認画面を検出しました (${title.slice(0, 40)})`
      };
    }
  }

  if (bodyLength <= 2500 && CHALLENGE_TITLE_PATTERNS.some(pattern => pattern.test(title))) {
    if (hasVisibleWidget || bodyLength <= 200 || SUPPORTING_BODY_PATTERNS.some(pattern => pattern.test(bodyText))) {
      return {
        kind: "verification",
        autoSettle: true,
        reason: `人間確認ページを検出しました (${title.slice(0, 40)})`
      };
    }
  }

  if (hasVisibleWidget && !hasPasswordInput && bodyLength <= 2000) {
    if (bodyLength <= 600 || SUPPORTING_BODY_PATTERNS.some(pattern => pattern.test(bodyText))) {
      return {
        kind: "verification",
        autoSettle: true,
        reason: "CAPTCHA 認証を検出しました"
      };
    }
  }

  if (!hasPasswordInput && bodyLength <= 1500 && STRONG_BODY_PATTERNS.some(pattern => pattern.test(bodyText))) {
    return {
      kind: "verification",
      autoSettle: true,
      reason: "人間確認ページを検出しました"
    };
  }

  return null;
}

export function verificationGroups(monitors) {
  const groups = new Map();
  for (const monitor of monitors) {
    if (monitor.trashedAt || monitor.pausedReason !== "verification") continue;
    const host = siteHost(monitor.url) || monitor.url;
    const current = groups.get(host);
    const detectedAt = monitor.verificationDetectedAt || monitor.lastCheckAt || 0;
    if (!current) {
      groups.set(host, {
        host,
        url: monitor.verificationUrl || monitor.url,
        count: 1,
        detectedAt,
        error: monitor.error || "人間確認を検出したため一時停止しました",
        ids: [monitor.id]
      });
    } else {
      current.count++;
      current.ids.push(monitor.id);
      if (detectedAt > current.detectedAt) {
        current.detectedAt = detectedAt;
        current.url = monitor.verificationUrl || monitor.url;
        if (monitor.error) current.error = monitor.error;
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.detectedAt - a.detectedAt);
}

export function cleanInterval(value) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw new Error("間隔は 1〜10080 分で指定してください");
  return minutes;
}

export function cleanConcurrency(value) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("同時確認数は 1 以上の整数で指定してください");
  return count;
}

export function cleanSiteDelaySeconds(value) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 300) {
    throw new Error("同一サイトの待機時間は 0〜300 秒の整数で指定してください");
  }
  return seconds;
}

export async function runWithConcurrency(items, limit, task) {
  let next = 0;
  const errors = [];
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try { await task(item); }
      catch (error) { errors.push(error); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(cleanConcurrency(limit), items.length) }, worker));
  return errors;
}

export function intervalParts(minutes) {
  if (minutes % 1440 === 0) return { value: minutes / 1440, unit: "day" };
  if (minutes % 60 === 0) return { value: minutes / 60, unit: "hour" };
  return { value: minutes, unit: "minute" };
}

export function intervalFromParts(value, unit) {
  const multiplier = { minute: 1, hour: 60, day: 1440 }[unit];
  if (!multiplier) throw new Error("確認間隔の単位を選択してください");
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount < 1) throw new Error("確認間隔は 1 以上の整数で指定してください");
  return cleanInterval(amount * multiplier);
}

export function intervalLabel(minutes) {
  const { value, unit } = intervalParts(minutes);
  return `${value} ${ { minute: "分", hour: "時間", day: "日" }[unit] }`;
}

export function cleanIgnoreSelectors(value) {
  const selectors = Array.isArray(value) ? value : String(value || "").split(/\r?\n/);
  const result = selectors.map(item => String(item).trim()).filter(Boolean);
  if (result.length > 30 || result.some(item => item.length > 500)) throw new Error("無視する要素は 30 件以内、各 500 文字以内にしてください");
  return result;
}

export function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

export function difference(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return {
    before: before.slice(start, oldEnd).slice(0, 1500),
    after: after.slice(start, newEnd).slice(0, 1500)
  };
}

export function differenceWithContext(before, after, contextChars = 48) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const prefixStart = Math.max(0, start - contextChars);
  const suffixBefore = before.slice(oldEnd, oldEnd + contextChars);
  const suffixAfter = after.slice(newEnd, newEnd + contextChars);
  return {
    before: before.slice(start, oldEnd).slice(0, 1500),
    after: after.slice(start, newEnd).slice(0, 1500),
    prefix: (prefixStart > 0 ? "…" : "") + before.slice(prefixStart, start),
    suffix: (suffixAfter || suffixBefore) + (newEnd + contextChars < after.length ? "…" : "")
  };
}

export function monitorKey(id) { return PREFIX + id; }
export function isMonitorKey(key) { return key.startsWith(PREFIX); }

export function makeExportData(monitors, tags, templates = []) {
  return {
    version: 3,
    tags,
    templates: templates.map(({ id, name, host, selector, ignoreSelectors, intervalMinutes, tagIds, notificationsEnabled }) => ({
      id, name, host, selector, ignoreSelectors, intervalMinutes, tagIds, notificationsEnabled
    })),
    monitors: monitors.map(({ url, title, autoTitle, selector, ignoreSelectors, intervalMinutes, enabled, tagIds, trashedAt, notificationsEnabled, templateId }) => ({
      url, title, autoTitle, selector, ignoreSelectors, intervalMinutes, enabled,
      tagIds: tagIds || [], trashedAt: trashedAt || null, notificationsEnabled: notificationsEnabled !== false,
      templateId: templateId || null
    }))
  };
}
