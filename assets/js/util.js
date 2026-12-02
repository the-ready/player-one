/* 小さな純粋関数だけを置く。ここは他のどのモジュールにも依存しない。 */

/* 外部サイトへ出る矢印。文字の ↗ は iPhone で絵文字に差し替わる（カラーで描かれる）ので、
   他のアイコンと同じくインラインSVGで描く。 */
export const EXT_ICON = `<svg class="ext-ico" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>`;

/* CSVの値はそのままHTMLに差し込むので、必ず esc() を通す。タイトルに " を含む行
   （例:『… "World 2"』）があると、素の埋め込みでは aria-label が途中で切れて
   壊れた属性が生えるため。 */
const ESC_MAP = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escChar = (c) => ESC_MAP[c];
export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, escChar);
}

/* href に入れてよいURLだけを通す。CSVは自分たちで書くものだが、
   javascript: や data: が1行混ざるだけでクリックが実行になるため、
   スキームの許可リストで塞いでおく（表示側で吸収するという第3.5節の契約の一部）。
   相対パス・ルート相対も許可する（自サイト内リンクを将来書けるように）。 */
const SAFE_SCHEME = /^(https?:|mailto:|tel:)/i;
export function safeUrl(u) {
  // ブラウザはURLを解釈する前にタブと改行を読み飛ばす。判定も同じ文字列に対して行う
  // （`java\tscript:` や `/\t/host` が、判定と実際の遷移先で別物に見えないようにするため）
  const s = (u == null ? "" : String(u)).replace(/[\t\n\r]/g, "").trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return SAFE_SCHEME.test(s) ? s : null;
  // プロトコル相対は出どころが読めないので落とす。ブラウザは `\` を `/` と同じに扱うので、
  // `/\host` も `//host` と同じく別のサイトを指す
  if (/^[/\\]{2}/.test(s)) return null;
  return s.startsWith("/") || s.startsWith("./") || s.startsWith("#")
    ? s
    : null;
}

// CSVの欠損・想定外の値を吸収するための小さなヘルパ。
// 空文字とパース不能をどちらも null に寄せて、以降の判定を「null かどうか」に統一する。
export const txt = (v) => {
  const s = (v == null ? "" : String(v)).trim();
  return s ? s : null;
};
export const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
export const int = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};
/* 「無料」の絞り込み用。price は自由記述なので、次の3つを満たすものだけを無料とみなす。
   1. 先頭が無料語（無料／入場無料／参加無料…）か 0円 で、そこで言い切っている。
      「一般300円／中学生以下無料」のような一部無料や、「無料観覧エリアあり」のように
      有料側が別にあるものを混ぜると、押して開いた先で料金が出て裏切るため。
   2. 補足に「料金・券が必要」「◯円が別途」がない。「参加無料（入園料 大人450円は別途）」は
      入るのにお金が要るので無料とは言わない。「入場無料（飲食代別）」「無料（要登録）」は
      入場そのものが無料なので残す。
   3. 空欄は無料ではなく不明として外す。推測で無料にしない（設計書 第7.2.3節）。 */
const FREE_HEAD =
  /^(?:(?:入場|入館|入園|参加|観覧|観戦|見学|拝観|体験)?無料|0円)(?:$|[\s（(・、。,/／])/;
const PAID_REQUIRED =
  /(?:料|券|チケット)[^）)]*必要|\d円[^）)]*別途|別途[^）)]*\d円/;
export const isFreePrice = (v) => {
  const s = txt(v);
  return !!s && FREE_HEAD.test(s) && !PAID_REQUIRED.test(s);
};
/* 会場名の照合用キー。お気に入りスポットの保存・名簿との突き合わせはすべてこれを通す。
   名簿（spots/venues/theaters.csv）と各行の会場表記は書き手が別で、全角半角・大文字小文字・
   空白の有無がゆれるため、同じ場所が別の場所に見えないよう NFKC・小文字化・空白除去でそろえる。
   tools/roster.py の `_norm`（find の照合）と同じ規則。 */
/* カードを1枚描くたびに会場名ごとに引かれる（★の状態・名簿との突き合わせ）。NFKC の正規化は
   文字列を1から作り直すので、名前ごとに覚える。名前の種類は名簿と行の会場表記で頭打ちになるが、
   手入力で増え続けないよう上限を置く（下の artistKey と同じ考え方）。 */
const spotKeyMemo = new Map();
export const spotKey = (s) => {
  const raw = String(s == null ? "" : s);
  let k = spotKeyMemo.get(raw);
  if (k === undefined) {
    k = raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
    if (spotKeyMemo.size >= 20000) spotKeyMemo.clear();
    spotKeyMemo.set(raw, k);
  }
  return k;
};
// 前方一致用。空白は残す（`東京国際フォーラム ホールE` の区切りを見分けるため。roster.py の `_nfkc`）。
export const spotFold = (s) =>
  String(s == null ? "" : s)
    .normalize("NFKC")
    .trim()
    .toLowerCase();
/* アーティスト名の照合。お気に入りアーティストの保存・出演者との突き合わせはすべてこれを通す。

   出演者の表記は書き手（収集の生成AI）が毎週書くので、同じ人が `Knosis` と `knosis`、
   `THEカルテット` と `THE カルテット` のように書き分けられる。大文字小文字・全角半角・空白は
   spotKey と同じ畳み込みで吸収する。

   末尾の括弧は「補足」として外す。実データでは `U-KNOW(東方神起)`（所属）・`熊倉優(指揮)`（役割）・
   `Been Stellar (US)`（国）のように、名前の後ろに補足が付く。名前（括弧の前）で一致させるのは、
   所属グループ名まで拾うと、東方神起を登録した人に U-KNOW のソロ公演まで出てしまい、
   「(指揮)」「(Band Set)」のような役割の括弧とも区別できなくなるため。
   括弧の中が1文字のもの（`JUN SKY WALKER(S)`）は名前の一部とみなして外さない。
   複数人を1つに書いた表記（`A×B,C`）は割らない（`DISH//`・`Fear, and Loathing in Las Vegas` の
   ように区切り記号を含む正式名を壊すため）。 */
const ARTIST_ANNOT = /^(.*\S)\s*[（(]([^（()）]{2,})[）)]$/;
export const artistHead = (s) => {
  const t = String(s == null ? "" : s).trim();
  const m = ARTIST_ANNOT.exec(t);
  return m ? m[1].trim() : t;
};
/* 約1000の名前を、カードを描くたび・検索の打鍵のたびに引くので、名前ごとに覚える。
   名前の種類はデータの出演者数で頭打ちになるが、手入力で増え続けないよう上限を置く。 */
const artistKeyMemo = new Map();
export const artistKey = (s) => {
  const raw = String(s == null ? "" : s);
  let k = artistKeyMemo.get(raw);
  if (k === undefined) {
    k = spotKey(artistHead(raw));
    if (artistKeyMemo.size >= 20000) artistKeyMemo.clear();
    artistKeyMemo.set(raw, k);
  }
  return k;
};
/* お気に入りアーティストの印（人の形）。♡（行きたい）・★（場所）と形で見分けさせる。
   カード・シート・絞り込みチップのどこでも同じ絵にするため、文字列をここに1つ置く。 */
export const PERSON_ICON = `<svg class="person-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M4.8 20.2c.8-3.9 3.7-6 7.2-6s6.4 2.1 7.2 6z"/></svg>`;

export const list = (v) => {
  const s = txt(v);
  return s
    ? s
        .split("|")
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
};
// "0" や "false" を真と誤認しないよう、明示的に真を表す値だけを拾う。
export const bool = (v) =>
  ["1", "true", "yes"].includes(
    String(v == null ? "" : v)
      .trim()
      .toLowerCase(),
  );

/* 日本時間の暦日（YYYY-MM-DD）。日本は通年 UTC+9 で夏時間が無いので、9時間進めた時刻を UTC として
   読んだ日付が、そのまま日本の日付になる。
   Intl.DateTimeFormat に timeZone を渡して求めることもできるが、その初期化はタイムゾーンと暦の
   データを読み込むぶん重く（遅い端末では数百ms）、モジュールの読み込み時に払うことになるので使わない。
   読めない時刻は null（西暦 1000〜9999 年の範囲で、Intl の en-CA の書式と同じ文字列になる）。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
export function jstYmd(ms) {
  const d = new Date(ms + JST_OFFSET_MS);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/* 数の3桁区切り（`1,234`）。Number の toLocaleString() は呼ぶたびに書式の部品を組み立て直すので、
   同じ既定の設定の書式を1つだけ作って使い回す（出る文字列は toLocaleString() と同じ）。
   価格と収容人数で、一覧を1回描くあいだに数百回呼ばれる。初めて使うときに作る。 */
let intFmt = null;
export function fmtInt(n) {
  if (!intFmt) intFmt = new Intl.NumberFormat();
  return intFmt.format(n);
}

export const iso = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const DAY_MS = 86400000;
export const WD = ["日", "月", "火", "水", "木", "金", "土"];

export function fmtDateDots(ymd) {
  if (!ymd) return null;
  const [y, m, d] = String(ymd).split("-");
  if (!y || !m || !d) return null;
  return `${y}.${parseInt(m, 10)}.${parseInt(d, 10)}`;
}
export function fmtDateJa(ymd) {
  if (!ymd) return null;
  const [y, m, d] = String(ymd).split("-");
  if (!y || !m || !d) return null;
  return `${y}年${parseInt(m, 10)}月${parseInt(d, 10)}日`;
}
/* 同じ日付は何枚ものカードに出る（会期・受付・ほかの会場の一覧）ので、日付ごとに覚える。
   その日の0時の曜日は、端末のタイムゾーンによらずその暦日の曜日なので、覚えた答えは変わらない。 */
const dateWdMemo = new Map();
export function fmtDateWd(ymd) {
  if (typeof ymd !== "string") return fmtDateWdRaw(ymd);
  let v = dateWdMemo.get(ymd);
  if (v === undefined) {
    v = fmtDateWdRaw(ymd);
    if (dateWdMemo.size >= 5000) dateWdMemo.clear();
    dateWdMemo.set(ymd, v);
  }
  return v;
}
function fmtDateWdRaw(ymd) {
  const base = fmtDateDots(ymd);
  if (!base) return null;
  const t = new Date(ymd + "T00:00:00");
  return isNaN(t.getTime()) ? base : `${base}(${WD[t.getDay()]})`;
}
// 日付＋時刻。時刻が未登録の行では日付だけを出す（0:00と書いて嘘をつかない）。
export function fmtWhen(ymd, hm) {
  const d = fmtDateWd(ymd);
  if (!d) return null;
  return hm ? `${d} ${hm}` : d;
}

/* ---------- 日程の表示文字列 ----------
   CSVには ISO の日付しか置かず、画面に出す文字列はここで毎回組み立てる。
   曜日を書き置きしないのはこのためで、書き置くと「日付を直したのに曜日が
   前のまま」という、読み手には気づけない嘘が残る。 */

// 2つ目以降の日付は、前の日付と重なる部分を落として短くする。
// 「2026.9.19(土)〜2026.9.20(日)」は年も月も繰り返していて、読む手間だけが増える。
export function fmtDateWdShort(ymd, prev) {
  const full = fmtDateWd(ymd);
  if (!full || !prev) return full;
  const [y, m, d] = String(ymd).split("-");
  const [py, pm] = String(prev).split("-");
  if (y !== py) return full;
  const wd = full.slice(full.indexOf("("));
  return m === pm
    ? `${parseInt(d, 10)}${wd}`
    : `${parseInt(m, 10)}.${parseInt(d, 10)}${wd}`;
}

// 飛び日程をそのまま全部並べるとカードの1行に収まらないので、この数で打ち切る。
export const SPAN_MAX_DAYS = 8;

/**
 * 会期の表示。days（飛び日程の実開催日）があればそちらが優先で、
 * 無ければ start〜end の連続した会期として扱う。
 * end が空なのは「終了日が未定」の意味なので、開いた範囲（`〜` で終わる）にする。
 */
export function fmtSpan(start, end, days) {
  if (days && days.length) {
    const shown =
      days.length > SPAN_MAX_DAYS ? days.slice(0, SPAN_MAX_DAYS - 1) : days;
    const rest = days.length - shown.length;
    const body = shown
      .map((d, i) => (i === 0 ? fmtDateWd(d) : fmtDateWdShort(d, shown[i - 1])))
      .filter(Boolean)
      .join("・");
    return rest > 0 ? `${body}・ほか${rest}日` : body;
  }
  if (start && end && start !== end)
    return `${fmtDateWd(start)}〜${fmtDateWdShort(end, start)}`;
  if (start && !end) return `${fmtDateWd(start)}〜`;
  if (start) return fmtDateWd(start);
  if (end) return `〜${fmtDateWd(end)}`;
  return null;
}

/**
 * 時刻の表示。開場・開演の呼び方はタブごとに違う（公演は「開演」、上映は「上映」）ので
 * 語だけを words で受け取り、組み立ての規則は3タブで1つに保つ。
 * 未登録の時刻は書かない——0:00 と書くのは、書かないより悪い。
 */
export function fmtTimes(open, start, end, words) {
  const seg = [];
  if (open) seg.push(`${words.open}${open}`);
  if (start) seg.push(`${words.start}${start}${end ? `〜${end}` : ""}`);
  else if (end) seg.push(`〜${end}`);
  return seg.length ? seg.join("／") : null;
}
export function fmtKm(km) {
  return km < 10 ? `${km.toFixed(1)}km` : `${Math.round(km)}km`;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180,
    dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* ---------- 日本語検索のための正規化 ----------
   「ｚｅｐｐ」で「Zepp」が、「でぃずにー」で「ディズニー」が引けないのは
   検索が使えないのと同じなので、照合の前に次の3つをそろえる。
     1. NFKC（全角英数→半角、半角カナ→全角カナ）
     2. カタカナ→ひらがな（どちらで打っても当たるように）
     3. 長音記号・ダッシュ類の統一と、空白の畳み込み

   ハイライトのために「正規化後の位置 → 元の文字列の位置」を保てるよう、
   文字単位（半角カナ＋濁点は2文字で1単位）で畳んで対応表を作る。
   全体を一括で normalize すると "ﾃﾞ"(2文字) → "デ"(1文字) のような
   長さの変化で位置がずれ、ハイライトが1文字ずつ後ろへ流れていく。 */
// 半角カナ（ｦ〜ﾝ）と、半角の濁点・半濁点（ﾞﾟ）。1文字ずつ見るので、正規表現ではなく符号位置で比べる
const isHalfwidthKana = (c) => c >= 0xff66 && c <= 0xff9d;
const isVoicedMark = (c) => c === 0xff9e || c === 0xff9f;

/* 畳み込みは1単位ごとに決まる（前後の文字に左右されない）ので、単位ごとに覚えておく。
   読み込み時と日付をまたいだときに、全行（約1,400行）の検索用文字列をまとめて畳むが、
   NFKC と置換を1文字ずつ毎回かけると、遅い端末ではそれだけで数百msかかる。
   日本語の文はおなじ文字の繰り返しが多く、出てくる単位は数千種類に収まる。 */
const foldCache = new Map();

function foldUnit(u) {
  let s = u.normalize("NFKC").toLowerCase();
  // カタカナ→ひらがな（ヴ・小書きも含む可視範囲）
  s = s.replace(/[ァ-ヶ]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
  // 長音・ダッシュ・ハイフン類を1つに寄せる（範囲指定にならないよう1文字ずつ並べる）
  s = s.replace(/[ー‐‑‒–—―−－-]/g, "-");
  return s;
}

/** 元文字列 → {text: 正規化後, map: 正規化後の各文字が元文字列のどこ由来か} */
export function foldWithMap(src) {
  const s = String(src == null ? "" : src);
  let text = "";
  const map = []; // map[i] = 元文字列のインデックス
  for (let i = 0; i < s.length; i++) {
    let unit = s[i],
      consumed = 1;
    // 半角カナ＋濁点/半濁点は2文字で1文字ぶん。先に合成しないと "ﾃﾞ" が "て゛" になる
    if (
      isHalfwidthKana(s.charCodeAt(i)) &&
      i + 1 < s.length &&
      isVoicedMark(s.charCodeAt(i + 1))
    ) {
      unit = s[i] + s[i + 1];
      consumed = 2;
    }
    let folded = foldCache.get(unit);
    if (folded === undefined) {
      folded = foldUnit(unit);
      foldCache.set(unit, folded);
    }
    for (const ch of folded) {
      text += ch;
      map.push(i);
    }
    if (consumed === 2) i++;
  }
  return { text, map, src: s };
}

/** 照合用にだけ使う軽い正規化（位置対応が要らない場面向け）。
    foldWithMap と同じ単位で畳むが、位置の対応表は作らない。検索の索引づくりは全行ぶんの長い文字列を
    ここへ通すので、使わない対応表（1文字ごとに配列へ1要素）を積むぶんがそのまま無駄になる。
    単位の切り方を変えるときは、foldWithMap と必ずそろえること（tools/fold_test.mjs が突き合わせる）。 */
export function fold(src) {
  const s = String(src == null ? "" : src);
  let text = "";
  for (let i = 0; i < s.length; i++) {
    let unit = s[i];
    if (
      isHalfwidthKana(s.charCodeAt(i)) &&
      i + 1 < s.length &&
      isVoicedMark(s.charCodeAt(i + 1))
    ) {
      unit = s[i] + s[i + 1];
      i++;
    }
    let folded = foldCache.get(unit);
    if (folded === undefined) {
      folded = foldUnit(unit);
      foldCache.set(unit, folded);
    }
    text += folded;
  }
  return text;
}

/** 検索語をAND条件の配列に割る。「横浜 ロック」→ ["よこはま","ろっく"]
    絞り込みの判定は1行ずつこれを呼ぶ。件数チップの集計まで含めると、1回の描画で数千回になる。
    検索語は描画のあいだ変わらないので、直前の1件だけを覚えて使い回す。
    返す配列は共有されるため、呼び出し側では書き換えないこと。 */
let lastTermsQ = null;
let lastTerms = [];
export function searchTerms(q) {
  if (q === lastTermsQ) return lastTerms;
  lastTerms = fold(q)
    .split(/[\s　]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  lastTermsQ = q;
  return lastTerms;
}

/**
 * 元の文字列を HTML エスケープしつつ、terms に当たる箇所を <mark> で包む。
 * 一致判定は正規化後の文字列で行い、対応表で元の文字位置へ戻す。
 */
export function highlight(src, terms) {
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
  // 当たった区間と当たらなかった区間を交互に出す。エスケープは1文字ごとに決まるので、
  // 区間をまとめて通しても、1文字ずつ通したときと同じ文字列になる
  let out = "",
    from = 0;
  for (let i = 1; i <= s.length; i++) {
    if (i < s.length && hits[i] === hits[from]) continue;
    const seg = esc(s.slice(from, i));
    out += hits[from] ? `<mark>${seg}</mark>` : seg;
    from = i;
  }
  return out;
}

/** 会場名はボタンに収まらない長さのことがある（「国立代々木競技場第一体育館」など）。 */
export function shortLabel(s, max = 7) {
  const v = String(s == null ? "" : s);
  return v.length > max ? v.slice(0, max) + "…" : v;
}

/** 安定したキーを作る。CSVの行順や id の付け替えに左右されないようにする
    （お気に入りが週次更新のたびに別の行へ移らないため）。 */
export function stableUid(parts) {
  const s = parts.filter(Boolean).join("|");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    if (!ms) {
      fn(...args);
      return;
    }
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}
