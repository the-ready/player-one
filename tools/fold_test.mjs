/* 検索用の畳み込み（assets/js/util.js の fold / foldWithMap / highlight）の回帰テスト。DOM不要。

   fold は検索の索引づくり（全行ぶんの長い文字列）に使うので、位置の対応表を作らない別の経路を
   持っている。foldWithMap はハイライトのために対応表を作る。2つの畳み方がずれると、
   「検索には当たるのに、当たった箇所が光らない」「光る位置が1文字ずれる」という、
   どちらか片方だけを見ていては気づけない壊れ方をする。

     1. fold(s) は foldWithMap(s).text と必ず同じ（規則を突く入力・実データの全セル）
     2. 表記ゆれが吸収される（全角半角・かな・長音・半角カナ＋濁点）
     3. highlight は、当たった区間だけを <mark> で包み、それ以外はエスケープだけをする
        （1文字ずつ組み立てる素直な実装と同じ文字列になる）

   使い方（リポジトリのルートから）:
     node tools/fold_test.mjs
*/

import fs from "node:fs";
import {
  fold,
  foldWithMap,
  highlight,
  searchTerms,
  esc,
} from "../assets/js/util.js";
import { parseCsv } from "../assets/js/csv.js";

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(
    `${ok ? "  ok  " : "  NG  "} ${name}${detail ? "  — " + detail : ""}`,
  );
  if (!ok) failures.push(name);
};

console.log("\n--- fold と foldWithMap は同じ文字列を返す ---");
const SAMPLES = [
  "",
  null,
  undefined,
  0,
  "Zepp Haneda (TOKYO)",
  "ｚｅｐｐ　ＤｉｖｅｒＣｉｔｙ",
  "ディズニー・オン・アイス",
  "ﾃﾞｨｽﾞﾆｰ",
  "ﾊﾟﾘ",
  "ﾞ", // 濁点だけ
  "ｶﾞ", // 半角カナ＋濁点
  "ｶ", // 半角カナで終わる
  "ｶﾞｷﾞｸﾞ",
  "aﾞ", // 半角カナでない文字のあとの濁点
  "ヴァイオリン",
  "スーパー‐マーケット—ダッシュ−マイナス",
  "㈱①㍻", // NFKC で長さが変わる文字
  "🎪サーカス🎟",
  "A\tB\nC",
];
check(
  "規則を突く入力",
  SAMPLES.every((s) => fold(s) === foldWithMap(s).text),
);
check(
  "対応表は、畳んだ文字列と同じ長さ",
  SAMPLES.every((s) => {
    const { text, map } = foldWithMap(s);
    return map.length === text.length;
  }),
);

let cells = 0;
let bad = null;
for (const f of fs.readdirSync("data").filter((f) => f.endsWith(".csv"))) {
  for (const row of parseCsv(fs.readFileSync(`data/${f}`, "utf8")))
    for (const cell of row) {
      cells++;
      if (!bad && fold(cell) !== foldWithMap(cell).text) bad = cell;
    }
}
check(
  `実データの全セル（${cells}個）`,
  !bad,
  bad ? `食い違ったセル: ${JSON.stringify(bad).slice(0, 80)}` : "",
);

console.log("\n--- 表記ゆれの吸収 ---");
check("全角英数 → 半角・小文字", fold("ＺＥＰＰ") === "zepp");
check("カタカナ → ひらがな", fold("ディズニー") === fold("でぃずにー"));
check("半角カナ＋濁点", fold("ﾃﾞｨｽﾞﾆｰ") === fold("ディズニー"));
check("長音・ダッシュ類を1つに", fold("ー‐—−－-") === "------");
check(
  "検索語は空白で AND に割る",
  JSON.stringify(searchTerms("横浜　ロック")) ===
    JSON.stringify(["横浜", "ろっく"]),
);

console.log("\n--- highlight ---");
/* 正とする実装。1文字ずつ見て、当たりの切れ目で <mark> を開け閉めする。 */
function highlightByChar(src, terms) {
  const s = String(src == null ? "" : src);
  if (!terms || !terms.length) return esc(s);
  const { text, map } = foldWithMap(s);
  if (!text) return esc(s);
  const hits = new Array(s.length).fill(false);
  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    for (;;) {
      const at = text.indexOf(term, from);
      if (at < 0) break;
      for (let k = at; k < at + term.length && k < map.length; k++)
        hits[map[k]] = true;
      from = at + term.length;
    }
  }
  let out = "",
    open = false;
  for (let i = 0; i < s.length; i++) {
    if (hits[i] && !open) {
      out += "<mark>";
      open = true;
    } else if (!hits[i] && open) {
      out += "</mark>";
      open = false;
    }
    out += esc(s[i]);
  }
  return open ? out + "</mark>" : out;
}
const H = [
  ["Zepp Haneda (TOKYO)", "zepp"],
  ["Zepp Haneda (TOKYO)", "tokyo"],
  ["Zepp Haneda (TOKYO)", "zepp tokyo"],
  ["ディズニー・オン・アイス", "でぃずにー"],
  ["ﾃﾞｨｽﾞﾆｰ・ｵﾝ・ｱｲｽ", "ディズニー"],
  ['<b>"A&B"</b> の夜', "a&b"],
  ["<script>alert(1)</script>", "script"],
  ["あいうえお", "あ"],
  ["あいうえお", "お"],
  ["あいうえお", "あいうえお"],
  ["あいうえお", "か"],
  ["ああああ", "ああ"],
  ["", "あ"],
  ["東京", ""],
  ["㈱東京ドーム", "東京"],
  ["🎪サーカス🎟", "さーかす"],
  [null, "あ"],
];
const hBad = H.find(
  ([src, q]) =>
    highlight(src, searchTerms(q)) !== highlightByChar(src, searchTerms(q)),
);
check(
  "1文字ずつ組み立てる実装と同じ文字列になる",
  !hBad,
  hBad ? JSON.stringify(hBad) : "",
);
check(
  "当たった箇所だけを包む",
  highlight("Zepp Haneda", searchTerms("ｚｅｐｐ")) ===
    "<mark>Zepp</mark> Haneda",
);
check(
  "HTML はエスケープされる（包む・包まないの両方）",
  highlight('<a href="x">&', searchTerms("href")) ===
    "&lt;a <mark>href</mark>=&quot;x&quot;&gt;&amp;",
);
check(
  "検索語が無ければエスケープだけ",
  highlight("<b>", []) === "&lt;b&gt;" &&
    highlight("<b>", null) === "&lt;b&gt;",
);

let hCells = 0;
let hCellBad = null;
const terms = searchTerms("東京 ライブ the");
for (const f of ["events.csv", "lives.csv", "movies.csv"]) {
  const rows = parseCsv(fs.readFileSync(`data/${f}`, "utf8"));
  for (const row of rows.slice(0, 400))
    for (const cell of row) {
      hCells++;
      if (!hCellBad && highlight(cell, terms) !== highlightByChar(cell, terms))
        hCellBad = cell;
    }
}
check(
  `実データのセル（${hCells}個）で同じ文字列になる`,
  !hCellBad,
  hCellBad ? JSON.stringify(hCellBad).slice(0, 80) : "",
);

console.log(
  failures.length
    ? `\n${failures.length}件の失敗: ${failures.join(" / ")}`
    : "\nすべて通過",
);
process.exit(failures.length ? 1 : 0);
