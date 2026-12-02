/* CSVパーサ。
   以前は PapaParse を CDN から同期読み込みしていたが、
     - `<head>` の同期 <script> がHTMLのパースを止める
     - CDN が落ちる/塞がれると一覧が丸ごと出ない
     - 外部スクリプトなので Service Worker のオフライン対応から外れる
   の3点が同時に問題になっていた。data/ のCSVは RFC 4180 に沿った素直な形
   （引用符つき・引用符の中にカンマと改行を許す）なので、必要な範囲だけを
   自前で持つほうが依存も速度も素直になる。 */

/** RFC 4180 準拠の最小パーサ。戻り値は行の配列（各行はセルの配列）。

    1文字ずつ見てセルに足していくと、1MB を超えるCSVでは文字数ぶんの連結が起きる。意味を持つ文字は
    引用符の外では `"` `,` 改行だけ、引用符の中では `"` だけなので、次のそれまでを探して、
    間をまとめて切り出す。読み方の規則は1文字ずつのときと同じである（tools/csv_parse_test.mjs が、
    1文字ずつの実装と突き合わせている）:
      ・引用符の中の `""` は `"` 1つ。引用符の中のカンマ・改行（CR も）はそのままセルの中身
      ・引用符の外の CR は捨てる（CRLF）。LF で行が終わる
      ・セルの途中に現れた引用符も、そこから引用の始まり・終わりとして扱い、引用符自体は中身に入れない */
const SPECIAL = /[",\r\n]/g;
export function parseCsv(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  // BOM は先頭の列名を壊すので落とす
  const s = String(text || "").replace(/^\uFEFF/, "");
  const n = s.length;

  let i = 0;
  while (i < n) {
    if (quoted) {
      const q = s.indexOf('"', i);
      if (q < 0) {
        // 閉じていない引用符。最後までをセルの中身として読む
        cell += s.slice(i);
        break;
      }
      cell += s.slice(i, q);
      if (s[q + 1] === '"') {
        cell += '"'; // "" はエスケープされた "
        i = q + 2;
      } else {
        quoted = false;
        i = q + 1;
      }
      continue;
    }
    SPECIAL.lastIndex = i;
    const m = SPECIAL.exec(s);
    if (!m) {
      cell += s.slice(i);
      break;
    }
    const at = m.index;
    if (at > i) cell += s.slice(i, at);
    const c = s[at];
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } // CRLF の CR は捨てる
    i = at + 1;
  }
  // 末尾に改行が無いファイルの最終行を取りこぼさない
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }

  // 完全な空行（区切りも値も無い行）は落とす
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/** ヘッダー行を見て、1行 = 1オブジェクトに畳む。 */
export function parseCsvObjects(text) {
  const rows = parseCsv(String(text || "").trim());
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cells) => {
    const o = {};
    header.forEach((h, i) => {
      o[h] = cells[i] != null ? cells[i] : "";
    });
    return o;
  });
}

/**
 * 列名 → 変換関数の対応表で行を写す。
 * 以前は parseEventsCSV / parseMoviesCSV / parseLivesCSV に同じ形の
 * マッピングを3回手書きしていた。列が増えるたびに3か所直す必要があり、
 * 1か所だけ忘れる事故が起きやすかったので、対応表をデータとして渡す形にした。
 *
 * columns: { 出力プロパティ名: [CSVの列名, 変換関数] }
 */
export function mapRows(text, columns, extra) {
  const objects = parseCsvObjects(text);
  const entries = Object.entries(columns);
  return objects.map((row, i) => {
    const out = {};
    for (const [prop, [col, cast]] of entries) out[prop] = cast(row[col]);
    return extra ? extra(out, row, i) : out;
  });
}
