import test from "node:test";
import assert from "node:assert/strict";
import { diffBlocks, wordSegments, changeSummary, changeLocation, cleanBlocks } from "./diff.js";

const b = (t, h = "", k = "text") => ({ t, h, k });

test("separate places on one page become separate changes", () => {
  const before = [b("料金", "", "heading"), b("月額 1,000円", "料金"), b("変わらない説明文"), b("初月無料", "特典"), b("お問い合わせ")];
  const after = [b("料金", "", "heading"), b("月額 1,200円", "料金"), b("変わらない説明文"), b("お問い合わせ"), b("年末年始の営業について", "お知らせ", "item")];
  const changes = diffBlocks(before, after);
  assert.deepEqual(changes.map(change => change.type), ["change", "delete", "add"]);
  assert.deepEqual(changes[0].segments, [[0, "月額 "], [-1, "1,000"], [1, "1,200"], [0, "円"]]);
  assert.equal(changeLocation(changes[0]), "「料金」の下");
  assert.equal(changes[1].at, "変わらない説明文");
  assert.equal(changeLocation(changes[2]), "「お知らせ」の下 · リスト項目");
  assert.equal(changeSummary(changes[0]), "変更: 1,000 → 1,200");
});

test("similar blocks pair up when others are inserted around them", () => {
  const changes = diffBlocks([b("在庫は残り 5 個です")], [b("新着のお知らせがあります"), b("在庫は残り 3 個です")]);
  assert.deepEqual(changes.map(change => change.type), ["add", "change"]);
  assert.equal(changes[1].index, 1);
});

test("identical blocks have no changes and a full rewrite in place is one change", () => {
  assert.deepEqual(diffBlocks([b("a"), b("b")], [b("a"), b("b")]), []);
  assert.deepEqual(diffBlocks([b("x"), b("1"), b("y")], [b("x"), b("2"), b("y")]).map(change => change.type), ["change"]);
  assert.deepEqual(diffBlocks([], [b("a")]).map(change => change.type), ["add"]);
  assert.deepEqual(diffBlocks([b("a")], []).map(change => change.type), ["delete"]);
});

test("every change is found on a large page in reasonable time", () => {
  const before = Array.from({ length: 6000 }, (_, i) => b(`行 ${i} の内容`));
  const after = before.map((block, i) => i % 1000 === 500 ? b(`行 ${i} の更新`) : block);
  const started = Date.now();
  assert.deepEqual(diffBlocks(before, after).map(change => change.index), [500, 1500, 2500, 3500, 4500, 5500]);
  assert.ok(Date.now() - started < 3000);
});

test("text pushed past the extraction limit is not reported as deleted", () => {
  const long = Array.from({ length: 100 }, (_, i) => b(String(i).padStart(3, "0") + "x".repeat(1000)));
  const changes = diffBlocks(long, [b("新しい記事"), ...long.slice(0, 98)]);
  assert.deepEqual(changes.map(change => change.type), ["add"]);
});

test("long unchanged text is shortened and stored blocks are normalized", () => {
  const segments = wordSegments("あ".repeat(300) + " 旧", "あ".repeat(300) + " 新");
  assert.ok(segments[0][1].length < 60);
  assert.deepEqual(cleanBlocks([{ t: " a \n b ", k: "odd" }, { t: " " }]), [{ t: "a b", h: "", k: "text" }]);
  assert.equal(cleanBlocks(undefined), null);
});
