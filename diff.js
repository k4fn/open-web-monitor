// Block-level diff: one entry per changed paragraph, heading, list item or table row.
const MAX_CELLS = 400_000;
const MAX_PAIR_CELLS = 10_000;
const PAIR_THRESHOLD = 0.35;
const EXTRACT_LIMIT = 99_000;
export const MAX_CHANGES = 200;

const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
function tokenize(text) { return Array.from(segmenter.segment(text), part => part.segment); }

function longestIncreasing(pairs) {
  const tails = [];
  const previous = new Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    let low = 0, high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[tails[mid]][1] < pairs[i][1]) low = mid + 1; else high = mid;
    }
    if (low > 0) previous[i] = tails[low - 1];
    tails[low] = i;
  }
  const result = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) result.unshift(pairs[i]);
  return result;
}

// Returns [oldIndex, newIndex] pairs of equal items, in order.
export function matchPairs(a, b) {
  const pairs = [];
  const visit = (a0, a1, b0, b1) => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs.push([a0++, b0++]);
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) pairs.push([--a1, --b1]);
    const n = a1 - a0, m = b1 - b0;
    if (!n || !m) return;
    if (n * m <= MAX_CELLS) {
      const width = m + 1;
      const table = new Uint16Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] = a[a0 + i] === b[b0 + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
      for (let i = 0, j = 0; i < n && j < m;) {
        if (a[a0 + i] === b[b0 + j]) { pairs.push([a0 + i, b0 + j]); i++; j++; }
        else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
        else j++;
      }
      return;
    }
    // Too large for an exact table: anchor on items that occur once on both sides.
    const countA = new Map(), countB = new Map();
    for (let i = a0; i < a1; i++) countA.set(a[i], countA.has(a[i]) ? -1 : i);
    for (let j = b0; j < b1; j++) countB.set(b[j], countB.has(b[j]) ? -1 : j);
    const unique = [];
    for (const [value, i] of countA) if (i >= 0 && (countB.get(value) ?? -1) >= 0) unique.push([i, countB.get(value)]);
    unique.sort((x, y) => x[0] - y[0]);
    let lastA = a0, lastB = b0;
    const anchors = longestIncreasing(unique);
    if (!anchors.length) return;
    for (const [i, j] of anchors) {
      visit(lastA, i, lastB, j);
      pairs.push([i, j]);
      lastA = i + 1; lastB = j + 1;
    }
    visit(lastA, a1, lastB, b1);
  };
  visit(0, a.length, 0, b.length);
  return pairs.sort((x, y) => x[0] - y[0]);
}

function similarity(a, b) {
  const counts = new Map();
  let sizeA = 0, sizeB = 0, common = 0;
  for (const token of a) if (token.trim()) { counts.set(token, (counts.get(token) || 0) + 1); sizeA++; }
  for (const token of b) if (token.trim()) {
    sizeB++;
    const left = counts.get(token) || 0;
    if (left) { common++; counts.set(token, left - 1); }
  }
  return sizeA + sizeB ? 2 * common / (sizeA + sizeB) : 1;
}

function clip(text, limit = 1500) { return text.length > limit ? text.slice(0, limit) + "…" : text; }

// Segments are [op, text] with op -1 (removed), 0 (unchanged) or 1 (added).
export function wordSegments(before, after) {
  const a = tokenize(before), b = tokenize(after);
  const groups = [];
  const push = (same, removed, added) => {
    const last = groups.at(-1);
    if (last && Boolean(last.same) === Boolean(same)) { last.same += same; last.removed += removed; last.added += added; }
    else groups.push({ same, removed, added });
  };
  let i = 0, j = 0;
  for (const [x, y] of [...matchPairs(a, b), [a.length, b.length]]) {
    if (x > i || y > j) push("", a.slice(i, x).join(""), b.slice(j, y).join(""));
    if (x < a.length) push(a[x], "", "");
    i = x + 1; j = y + 1;
  }
  // A lone space or punctuation mark between two edits reads better as part of one edit.
  const merged = [];
  groups.forEach((group, index) => {
    const bridge = group.same && index > 0 && index < groups.length - 1 && group.same.trim().length <= 1 && !/[\p{L}\p{N}]/u.test(group.same);
    const next = bridge ? { same: "", removed: group.same, added: group.same } : { ...group };
    const last = merged.at(-1);
    if (last && !last.same && !next.same) { last.removed += next.removed; last.added += next.added; }
    else merged.push(next);
  });
  const segments = [];
  merged.forEach((group, index) => {
    if (!group.same) {
      if (group.removed) segments.push([-1, clip(group.removed)]);
      if (group.added) segments.push([1, clip(group.added)]);
      return;
    }
    const text = group.same;
    if (text.length <= 90) segments.push([0, text]);
    else if (index === 0) segments.push([0, "…" + text.slice(-40)]);
    else if (index === merged.length - 1) segments.push([0, text.slice(0, 40) + "…"]);
    else segments.push([0, text.slice(0, 40) + " … " + text.slice(-40)]);
  });
  return segments;
}

function pairHunk(oldItems, newItems) {
  const n = oldItems.length, m = newItems.length;
  if (!n || !m) return [];
  if (n * m > MAX_PAIR_CELLS) return [];
  const oldTokens = oldItems.map(item => tokenize(item.t));
  const newTokens = newItems.map(item => tokenize(item.t));
  const score = oldTokens.map(a => newTokens.map(b => {
    const value = similarity(a, b);
    return value >= PAIR_THRESHOLD ? value : 0;
  }));
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] ? score[i][j] + best[i + 1][j + 1] : 0);
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (score[i][j] && best[i][j] === score[i][j] + best[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  // One old and one new block left in the same gap are the same place, even if fully reworded.
  const complete = [];
  let i = 0, j = 0;
  for (const [x, y] of [...pairs, [n, m]]) {
    if (x - i === 1 && y - j === 1 && oldItems[i].k === newItems[j].k) complete.push([i, j]);
    if (x < n) complete.push([x, y]);
    i = x + 1; j = y + 1;
  }
  return complete;
}

const totalLength = blocks => blocks.reduce((sum, block) => sum + block.t.length + 1, 0);

/**
 * Blocks are { t: text, h: nearest preceding heading, k: "text" | "heading" | "item" | "row" }.
 * Returns every changed place in page order. `at` and `index` locate the block on the page;
 * for a deletion, `at` is the block that now precedes the removed one.
 */
export function diffBlocks(before, after) {
  const truncated = totalLength(before) >= EXTRACT_LIMIT || totalLength(after) >= EXTRACT_LIMIT;
  const changes = [];
  let i = 0, j = 0;
  const matches = matchPairs(before.map(block => block.t), after.map(block => block.t));
  for (const [x, y] of [...matches, [before.length, after.length]]) {
    const oldItems = before.slice(i, x), newItems = after.slice(j, y);
    const atCut = truncated && x === before.length && y === after.length;
    let oi = 0, nj = 0;
    const flush = (oldEnd, newEnd) => {
      if (!atCut) {
        for (; oi < oldEnd; oi++) changes.push({
          type: "delete", heading: oldItems[oi].h || "", kind: oldItems[oi].k,
          segments: [[-1, clip(oldItems[oi].t)]], at: (after[j + nj - 1]?.t || "").slice(0, 300), index: Math.max(0, j + nj - 1)
        });
        for (; nj < newEnd; nj++) changes.push({
          type: "add", heading: newItems[nj].h || "", kind: newItems[nj].k,
          segments: [[1, clip(newItems[nj].t)]], at: newItems[nj].t.slice(0, 300), index: j + nj
        });
      }
      oi = oldEnd; nj = newEnd;
    };
    for (const [p, q] of pairHunk(oldItems, newItems)) {
      flush(p, q);
      changes.push({
        type: "change", heading: newItems[q].h || "", kind: newItems[q].k,
        segments: wordSegments(oldItems[p].t, newItems[q].t), at: newItems[q].t.slice(0, 300), index: j + q
      });
      oi = p + 1; nj = q + 1;
    }
    flush(oldItems.length, newItems.length);
    i = x + 1; j = y + 1;
  }
  return changes;
}

export function cleanBlocks(value) {
  if (!Array.isArray(value)) return null;
  return value.map(block => ({
    t: String(block?.t ?? "").replace(/\s+/g, " ").trim(),
    h: String(block?.h ?? "").slice(0, 60),
    k: ["heading", "item", "row"].includes(block?.k) ? block.k : "text"
  })).filter(block => block.t);
}

export const CHANGE_LABELS = { change: "変更", add: "追加", delete: "削除" };
const KIND_LABELS = { heading: "見出し", item: "リスト項目", row: "表の行" };

export function changeLocation(change) {
  const place = change.heading ? `「${change.heading}」の下` : "ページ上部";
  return KIND_LABELS[change.kind] ? `${place} · ${KIND_LABELS[change.kind]}` : place;
}

export function changeSummary(change) {
  const pick = op => change.segments.filter(segment => segment[0] === op).map(segment => segment[1].trim()).filter(Boolean).join(" ");
  const removed = pick(-1), added = pick(1);
  const body = change.type === "add" ? added : change.type === "delete" ? removed : `${removed || "（なし）"} → ${added || "（なし）"}`;
  return `${CHANGE_LABELS[change.type]}: ${body}`;
}
