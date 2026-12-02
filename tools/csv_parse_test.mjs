/* CSVパーサ（assets/js/csv.js の parseCsv）の回帰テスト。DOM不要。

   parseCsv は、意味を持つ文字（`"` `,` 改行）までをまとめて切り出して読む。速さのための書き方で、
   読み方の規則は「1文字ずつ見る」素直な実装と同じでなければならない。ずれると、引用符の中の
   カンマや改行を含むセル（desc・note・price）だけが、黙って別の列へずれる。

   ここでは、1文字ずつ見る実装（下の parseCsvByChar。置き換える前の実装そのもの）を正として、
     1. 規則を1つずつ突く短い入力
     2. data/ の実データ全部
     3. 意味を持つ文字を多めに混ぜた乱数の入力（種は固定。毎回同じ入力になる）
   の3つで、結果が完全に一致することを見る。

   使い方（リポジトリのルートから）:
     node tools/csv_parse_test.mjs
*/

import fs from "node:fs";
import { parseCsv, parseCsvObjects } from "../assets/js/csv.js";

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(
    `${ok ? "  ok  " : "  NG  "} ${name}${detail ? "  — " + detail : ""}`,
  );
  if (!ok) failures.push(name);
};

/* 正とする実装。1文字ずつ見て、セルに1文字ずつ足す。 */
function parseCsvByChar(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  const s = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"') {
      quoted = true;
      continue;
    }
    if (c === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (c === "\r") continue;
    if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

const same = (text) =>
  JSON.stringify(parseCsv(text)) === JSON.stringify(parseCsvByChar(text));

console.log("\n--- 規則を1つずつ ---");
const CASES = {
  空文字: "",
  "null・undefined": null,
  ヘッダーだけ: "a,b,c",
  末尾に改行なし: "a,b\n1,2",
  末尾に改行あり: "a,b\n1,2\n",
  CRLF: "a,b\r\n1,2\r\n",
  "引用符の外の CR だけ": "a\rb,c\n",
  先頭のBOM: "﻿a,b\n1,2\n",
  "途中のBOM（落とさない）": "a,﻿b\n",
  空のセル: ",,\n,x,\n",
  空行をはさむ: "a,b\n\n1,2\n\n\n3,4\n",
  空白だけの行: "a,b\n   \n1,2\n",
  引用符の中のカンマ: 'a,"b,c",d\n',
  引用符の中の改行: 'a,"b\nc",d\n',
  "引用符の中の CRLF（CR を残す）": 'a,"b\r\nc",d\n',
  '"" は " 1つ': 'a,"b ""c"" d",e\n',
  '"" だけのセル': 'a,"""",b\n',
  空の引用: 'a,"",b\n',
  引用のあとに続く文字: 'a,"bc"de,f\n',
  セルの途中から引用: 'a,b"c,d"e,f\n',
  閉じていない引用符: 'a,"b,c\nd',
  "閉じていない引用符（末尾が引用符2つ）": 'a,"b""',
  末尾が引用符: 'a,"b"',
  引用符のあとが文字列の終わり: '"',
  引用符だけ3つ: '"""',
  カンマだけ: ",",
  改行だけ: "\n\n\n",
  最後の行がカンマで終わる: "a,b\n1,",
  日本語と全角の記号: '題名,"「東京、横浜」\n（雨天中止）",１２３\n',
  "絵文字（サロゲートペア）": 'a,"🎪,🎟\n"\n',
};
for (const [name, text] of Object.entries(CASES))
  check(name, same(text), JSON.stringify(parseCsv(text)).slice(0, 80));

check(
  "引用符の中のカンマと改行は1つのセルに入る",
  JSON.stringify(parseCsv('a,"b,\nc",d\n')) === '[["a","b,\\nc","d"]]',
);
check(
  "parseCsvObjects は足りない列を空文字で埋める",
  JSON.stringify(parseCsvObjects("a,b,c\n1,2\n")) ===
    '[{"a":"1","b":"2","c":""}]',
);

console.log("\n--- 実データ ---");
for (const f of fs.readdirSync("data").filter((f) => f.endsWith(".csv"))) {
  const text = fs.readFileSync(`data/${f}`, "utf8");
  const rows = parseCsv(text);
  check(`${f} が1文字ずつの実装と一致する`, same(text), `${rows.length}行`);
  check(
    `${f} は全行の列数がヘッダーと同じ`,
    rows.every((r) => r.length === rows[0].length),
  );
  // CRLF にしても、BOM を付けても、読める中身は変わらない
  const crlf = text.replace(/\r?\n/g, "\r\n");
  check(`${f} を CRLF・BOM つきにしても一致する`, same("﻿" + crlf));
}

console.log("\n--- 乱数の入力（種は固定） ---");
let seed = 20261202;
const rnd = () => {
  // xorshift32。Math.random は種を固定できないので使わない
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
};
const ALPHABET = [
  '"',
  '"',
  ",",
  ",",
  "\n",
  "\r",
  "\r\n",
  '""',
  " ",
  "a",
  "あ",
  "1",
  "﻿",
  "🎪",
];
let bad = null;
const N = 20000;
for (let i = 0; i < N && !bad; i++) {
  let text = "";
  const len = Math.floor(rnd() * 24);
  for (let k = 0; k < len; k++)
    text += ALPHABET[Math.floor(rnd() * ALPHABET.length)];
  if (!same(text)) bad = text;
}
check(
  `${N}件の乱数の入力で一致する`,
  !bad,
  bad ? `食い違った入力: ${JSON.stringify(bad)}` : "",
);

console.log(
  failures.length
    ? `\n${failures.length}件の失敗: ${failures.join(" / ")}`
    : "\nすべて通過",
);
process.exit(failures.length ? 1 : 0);
