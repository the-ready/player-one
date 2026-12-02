/* データの取得と正規化。
   このページは静的ホスティング上での配信を前提としており、file:// で直接開く
   ケースはサポートしない。取得先を1つに保つため、別のパスへのフォールバックは
   意図的に持たない——「今表示されているのがどのファイルの中身か」が分からなく
   なるほうが、読み込み失敗をそのままエラーとして見せるより有害なため。 */

import { txt, num, int, bool, fold, stableUid, jstYmd } from "./util.js";
import { mapRows, parseCsvObjects } from "./csv.js";
import { TABS, TAB_ORDER, venueNames } from "./config.js";
import {
  TODAY,
  statusOf,
  rankOf,
  displayDate,
  activeGuests,
  refreshToday as refreshTodayRaw,
} from "./schedule.js";

/* 「本日」は schedule.js が持つ。ここから再輸出しているのは、呼び出し側
   （絞り込み・カレンダー・描画）にとってはデータ層の一部に見えていたほうが
   自然で、import 元を分けるほどの区別ではないため。 */
export { TODAY } from "./schedule.js";

/* 「最終更新日」は日本時間の日付で表示する。
   閲覧者のタイムゾーンで換算すると、同じデータを見ている人どうしで表示が
   1日ずれる（例: 7/26 22:29 UTC のコミットは JST では 7/27）。 */
function toJstDate(value) {
  const t = new Date(value);
  return isNaN(t.getTime()) ? null : jstYmd(t.getTime());
}

/* ---------- 取得 ---------- */

// Service Worker がキャッシュから返したかどうか。オフライン表示の注記に使う。
export const dataStatus = { offline: false, tabs: {} };

/* データは毎回サーバーに確かめる（"no-cache"）。古いデータを黙って見せないためである。
   "no-store" にすると、手元にある前回の中身を使えず、毎回すべてを取り直すことになる
   （CSVは合わせて1MBを超え、週に1度しか変わらない）。"no-cache" なら、変わっていない
   ときはサーバーが中身なしの304で答え、ブラウザは手元の写しをそのまま渡す。 */
const FRESH = { cache: "no-cache" };

async function fetchText(path) {
  const res = await fetch(path, FRESH);
  if (!res.ok)
    throw new Error(
      `${path.replace("./", "")} の取得に失敗しました（HTTP ${res.status}）`,
    );
  const text = await res.text();
  if (!text || !text.trim())
    throw new Error(`${path.replace("./", "")} が空です`);
  if (res.headers.get("X-From-Cache") === "1") dataStatus.offline = true;
  return { text, lastModified: toJstDate(res.headers.get("Last-Modified")) };
}

/* data/updated.json は「そのCSVを最後に差し替えたコミットの日付」を
   デプロイ時に git の履歴から書き出したもの（.github/workflows/pages.yml）。
   これを最優先で使う。

   Last-Modified だけに頼れない理由: actions/checkout は全ファイルの mtime を
   チェックアウト時刻にそろえるので、GitHub Pages 上では3つのCSVの Last-Modified が
   「デプロイした日時」で揃ってしまい、タブごとの差が消える。 */
export const DATA_UPDATED = { event: null, movie: null, live: null };
let updatedManifest = null;

export async function loadUpdatedManifest() {
  try {
    const res = await fetch("./data/updated.json", FRESH);
    if (!res.ok) return; // 無い環境では Last-Modified に任せる
    const json = await res.json();
    if (json && typeof json === "object") updatedManifest = json;
  } catch {
    /* 取得も解析もできなければ Last-Modified に任せる */
  }
}

// updated.json の値は ISO8601 の日時。すでに日付だけの値ならそのまま使う
// （換算にかけるとUTCの0時と解釈されて前日にずれるため）。
function manifestToIso(v) {
  const s = txt(v);
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : toJstDate(s);
}
export function updatedFor(tabKey) {
  const fromManifest = updatedManifest
    ? manifestToIso(updatedManifest[tabKey])
    : null;
  return fromManifest || DATA_UPDATED[tabKey] || null;
}

/* ---------- 日割りラインナップ（data/lineups.csv・第12.12節） ----------

   フェスは1公演＝1行なので、lives.csv の `artists` 列には主要な出演者しか入らない
   （200組を1セルに詰めるとカードもCSVも読めなくなる）。そこで「どの日に誰が出るか」
   だけを別ファイルに逃がし、`lives.csv` の `lineup_id` で引く。

   本体データと同時に読む（遅延読み込みにしない）。理由は2つある。
     ・出演者数をカード上に出したい。開くまで分からないと押す価値が伝わらない
     ・全出演者を検索の索引に入れたい（searchHay）。「Vaundy」で検索した人に、
       その名前がカードに出ていないフェスを見つけさせるのがこの層の主目的である
   読めなくても本体は動く（ボタンが出ないだけ）。 */

const LINEUPS = new Map(); // lineup_id -> 行の配列（CSVの並び順を保つ）
let lineupsLoaded = false;

export async function loadLineups() {
  if (lineupsLoaded) return;
  lineupsLoaded = true;
  try {
    const { text } = await fetchText("./data/lineups.csv");
    parseCsvObjects(text).forEach((row) => {
      const id = txt(row.lineup_id);
      const artist = txt(row.artist);
      if (!id || !artist) return;
      if (!LINEUPS.has(id)) LINEUPS.set(id, []);
      LINEUPS.get(id).push({
        date: txt(row.date),
        stage: txt(row.stage),
        artist,
        isHeadliner: bool(row.is_headliner),
        appleMusicUrl: txt(row.apple_music_url),
        note: txt(row.note),
      });
    });
  } catch {
    /* 「全出演者を見る」が出ないだけで、カードもタブも従来どおり表示される */
  }
}

/** その公演の日割り行（CSVの並び＝出演順・格上順を保つ）。 */
export function lineupRows(id) {
  return (id && LINEUPS.get(id)) || [];
}

/* 重複を除いた出演者名。同じアーティストが複数日に出ることがある。
   検索の索引づくりとカードの描画の両方から引かれ、1件が最大200組になるので、
   打鍵のたびに畳み直さないよう lineup_id 単位で覚えておく（CSVは読み込み後に
   変わらないので、無効化の仕組みは要らない）。 */
const artistNameCache = new Map();
export function lineupArtistNames(id) {
  if (!id) return [];
  if (!artistNameCache.has(id))
    artistNameCache.set(id, [...new Set(lineupRows(id).map((r) => r.artist))]);
  return artistNameCache.get(id);
}

export const lineupCount = (id) => lineupArtistNames(id).length;

/* ---------- 本体データ ---------- */

export const ITEMS = { event: [], movie: [], live: [] };

/* タブごとの読み込み状態。描画側が「読み込み中」「読み込めなかった」「0件」を
   出し分けるために持つ。以前は読み込み中のプレースホルダを描いた直後に
   一覧の再描画が走って「見つかりません」に上書きされていた。 */
export const LOAD = {
  event: { state: "idle", error: null },
  movie: { state: "idle", error: null },
  live: { state: "idle", error: null },
};

/* 検索用の畳み込み済み文字列を作る。打鍵のたびに全件を正規化しないための前計算。
   カテゴリ・ジャンル・上映形態などのラベルも含める——「アート」「グルメ」と
   打った人は、チップを探しているのではなく検索窓に言葉を入れているため。 */
function searchHay(tab, it) {
  const labels = tab.facets.flatMap((f) =>
    f.get(it).map((k) => f.meta(k).text),
  );
  return fold(
    [it.title, it.kana, it.venue, it.area, it.desc, it.note]
      .concat(it.venues || [])
      .concat(it.artists || [])
      // 出演者（イベント・映画）。**いま残っている出演者だけ**を索引に入れる。
      // 出演日を過ぎた人の名前で検索に当たると、カードのどこにも出演行が出ないのに
      // ヒットする（なぜ出たのか分からない）。日付をまたぐと refreshToday() が
      // 索引を作り直すので、期限切れは翌日から自然に外れる。
      .concat(activeGuests(it))
      // フェスは artists 列が主要8組までなので、それだけを索引にすると
      // 「出演するのに検索で出てこないアーティスト」が大量に生まれる。
      // 日割りラインナップ（第12.12節）の全出演者を索引に含める。
      .concat(lineupArtistNames(it.lineupId))
      .concat(labels)
      .filter(Boolean)
      .join(" "),
  );
}

/* schedule.js の refreshToday() をラップし、日付が変わったときに検索インデックス
   （_fold）も塗り直す。

   status/rank/dateText はゲッタなので日付をまたげば自然に新しくなるが、_fold は
   ロード時に1回だけ作る前計算（打鍵のたびに全件を畳み込まないための最適化）で、
   その中には status のラベル文字列（例：「まもなく開催」）も畳み込んで入っている。
   ラベルだけが日付とともに変わるのに _fold を作り直さなければ、バッジは
   「本日開催」に変わっているのに検索窓に「本日開催」と打っても見つからない、
   という食い違いが起きる——ここで直そうとしていた「収集した日で時間が止まる」
   問題を、キャッシュの形を変えて再生産することになる。 */
export function refreshToday() {
  if (!refreshTodayRaw()) return false;
  TAB_ORDER.forEach((key) => {
    const tab = TABS[key];
    ITEMS[key].forEach((it) => {
      it._fold = searchHay(tab, it);
    });
  });
  return true;
}

/* 日程から決まる3つの値は、読むたびに計算する。

   読み込み時に1回だけ計算して持たせると、ページを開いたままにしている間だけ
   時間が止まる——CSVの `status` 列が「収集した日の判定」で止まっていたのと
   同じ壊れ方を、寿命を1日縮めただけで繰り返すことになる。ゲッタにしておけば
   日付をまたいだあとの再描画（main.js の visibilitychange）で自然に新しくなる。 */
function defineDerived(out) {
  /* status と rank は「本日」と行の中身だけで決まるので、本日が変わるまでは答えを覚えておく。
     並べ替えは比較のたびに rank を、チップの件数は行ごとに status を読むため、1回の描画で
     同じ行について何十回も日付の計算をやり直していた。日付をまたげば TODAY() が変わり、
     次に読まれたときに計算し直すので、「読むたびに新しい」という上の約束は変わらない。
     行の列は読み込み後に書き換えない前提である（書き換えるコードを足すなら、ここも見直すこと）。 */
  let statusDay = null,
    status,
    rankDay = null,
    rank;
  Object.defineProperties(out, {
    status: {
      get: () => {
        const today = TODAY();
        if (statusDay !== today) {
          status = statusOf(out);
          statusDay = today;
        }
        return status;
      },
      enumerable: true,
    },
    rank: {
      get: () => {
        const today = TODAY();
        if (rankDay !== today) {
          rank = rankOf(out);
          rankDay = today;
        }
        return rank;
      },
      enumerable: true,
    },
    dateText: { get: () => displayDate(out), enumerable: true },
  });
}

function finalize(tab, out, row, i) {
  out.key = `${tab.keyPrefix}${i}`; // DOMのid用（CSVのidの欠損・重複に影響されない）
  out.title =
    out.title || (tab.key === "live" ? "(公演名未設定)" : "(タイトル未設定)");
  out.tab = tab.key;
  defineDerived(out);
  // お気に入りは週次でCSVが差し替わっても残ってほしいので、行番号でも id でもなく
  // 内容から決まる安定キーを使う（id は収集のたびに振り直されることがある）。
  out.uid = `${tab.key}:${stableUid([out.title, out.startDate, out.venue])}`;
  out._fold = searchHay(tab, out);
  out._dist = Infinity;
  return out;
}

export async function loadTab(tabKey) {
  const tab = TABS[tabKey];
  LOAD[tabKey] = { state: "loading", error: null };
  try {
    // ラインナップは searchHay() が使うので、行を写す前に読み終えておく。
    // あとから読むと、検索の索引だけが出演者を知らないままになる。
    if (tabKey === "live") await loadLineups();
    const { text, lastModified } = await fetchText(tab.csv);
    DATA_UPDATED[tabKey] = lastModified;
    ITEMS[tabKey] = mapRows(text, tab.columns, (out, row, i) =>
      finalize(tab, out, row, i),
    );
    LOAD[tabKey] = { state: "done", error: null };
  } catch (err) {
    LOAD[tabKey] = { state: "error", error: err.message };
    throw err;
  }
  if (tabKey === "live" || tabKey === "movie") resolveVenues();
  return ITEMS[tabKey];
}

/* ---------- 調査元サイト（data/sources.json） ---------- */
export const SOURCES = { event: [], movie: [], live: [] };
export async function loadSources() {
  try {
    const res = await fetch("./data/sources.json", FRESH);
    if (!res.ok) return;
    const json = await res.json();
    TAB_ORDER.forEach((k) => {
      if (Array.isArray(json[k])) SOURCES[k] = json[k];
    });
  } catch {
    /* 一覧が出ないだけで本体の表示には影響しない */
  }
}

/* ---------- 準静的なマスター ----------
   更新頻度が本体データと違うので分けてある（公演は毎週入れ替わるが、
   会場の座標とキャパは年単位でしか変わらない）。読み込めなくても本体は動く。 */

export let THEATERS = [];
export let VENUES = [];
// イベント施設の名簿。これまで収集側だけが使っていたが、お気に入りスポットと駐車場の
// 表示（spots.js）が「場所」の正本として読む。読めなくても本体は動く。
export let SPOTS = [];
// 日付(ISO) → 祝日名。祝日は法改正時以外ほぼ動かないので、他の準静的マスターと
// 同じくここに置く（出典・更新方法は tools/update_holidays.py のdocstring）。
export const HOLIDAYS = new Map();

export async function loadTheaters() {
  try {
    const { text } = await fetchText("./data/theaters.csv");
    THEATERS = parseCsvObjects(text).map((row) => ({
      chain: txt(row.chain),
      name: txt(row.name) || "(店舗名未設定)",
      pref: txt(row.pref),
      area: txt(row.area),
      lat: num(row.lat),
      lng: num(row.lng),
      url: txt(row.url),
      parking: txt(row.parking),
    }));
    resolveVenues();
  } catch {
    /* チェーン名がただの文字列になるだけ */
  }
}

export async function loadVenues() {
  try {
    const { text } = await fetchText("./data/venues.csv");
    VENUES = parseCsvObjects(text)
      .map((row) => ({
        venue: txt(row.venue),
        kind: txt(row.kind),
        pref: txt(row.pref),
        area: txt(row.area),
        capacity: int(row.capacity),
        lat: num(row.lat),
        lng: num(row.lng),
        url: txt(row.url),
        parking: txt(row.parking),
      }))
      .filter((v) => v.venue);
    resolveVenues();
  } catch {
    /* 会場種別で絞れなくなるだけ */
  }
}

export async function loadSpots() {
  try {
    const { text } = await fetchText("./data/spots.csv");
    SPOTS = parseCsvObjects(text)
      .map((row) => ({
        name: txt(row.name),
        kind: txt(row.kind),
        pref: txt(row.pref),
        area: txt(row.area),
        lat: num(row.lat),
        lng: num(row.lng),
        url: txt(row.url),
        parking: txt(row.parking),
      }))
      .filter((s) => s.name);
  } catch {
    /* ★と駐車場のバッジが出ないだけで、一覧は従来どおり表示される */
  }
}

export async function loadHolidays() {
  try {
    const { text } = await fetchText("./data/holidays.csv");
    for (const row of parseCsvObjects(text)) {
      const date = txt(row.date);
      if (date) HOLIDAYS.set(date, txt(row.name));
    }
  } catch {
    /* カレンダーの祝日ハイライトが出ないだけ */
  }
}

/* 名前から名簿を引く索引。カードを1枚描くたびに会場ごとに引かれる（約500枚 × 会場数）ので、
   配列を先頭から探さずに済むようにする。名簿は読み込みのたびに配列ごと差し替わるので、
   参照が変わったときだけ作り直す。同じ名前が2行あれば、先に出た行を採る
   （以前の find() と同じ答えにするため）。 */
const index = (rows, keyOf) => {
  const m = new Map();
  rows.forEach((r) => {
    const k = keyOf(r);
    if (k != null && !m.has(k)) m.set(k, r);
  });
  return m;
};
let venueIdx = { src: null, byName: new Map() };
let theaterIdx = { src: null, byName: new Map(), byChain: new Map() };
function venuesByName() {
  if (venueIdx.src !== VENUES)
    venueIdx = { src: VENUES, byName: index(VENUES, (v) => v.venue) };
  return venueIdx.byName;
}
function theaterIndex() {
  if (theaterIdx.src !== THEATERS) {
    const byChain = new Map();
    THEATERS.forEach((t) => {
      if (!byChain.has(t.chain)) byChain.set(t.chain, []);
      byChain.get(t.chain).push(t);
    });
    theaterIdx = {
      src: THEATERS,
      byName: index(THEATERS, (t) => t.name),
      byChain,
    };
  }
  return theaterIdx;
}

export function venueMeta(name) {
  return name ? venuesByName().get(name) || null : null;
}
export function chainBranches(chain) {
  return (theaterIndex().byChain.get(chain) || []).slice();
}
export function isKnownChain(name) {
  return theaterIndex().byChain.has(name);
}
export function theaterMeta(name) {
  return theaterIndex().byName.get(name) || null;
}

/* マスターから座標を補う。ツアーや長期上映は同じ会場が何行にも出てくるので、
   毎行に緯度経度を書かせると表記ゆれと座標のずれの温床になる。
   CSV側に値がある行は上書きしない（臨時会場はそちらが正しいため）。 */
export function resolveVenues() {
  coordsVersion++; // 座標を埋めるので、座標から引く表（firstRowWithCoords）を作り直させる
  ITEMS.live.forEach((lv) => {
    const v = venueMeta(lv.venue);
    if (!v) return;
    if (lv.lat == null) lv.lat = v.lat;
    if (lv.lng == null) lv.lng = v.lng;
  });
  ITEMS.movie.forEach((mv) => {
    if (mv.lat != null) return;
    const names = venueNames(mv);
    // 単館の行だけ補う。チェーン名の行に座標を入れると、そのチェーンの
    // どこか1店舗の位置を作品の位置として扱ってしまう。
    if (names.length !== 1) return;
    const t = theaterMeta(names[0]);
    if (t && t.lat != null) {
      mv.lat = t.lat;
      mv.lng = t.lng;
    }
  });
}

/** その会場（チェーン名含む）に紐づく地図上の点を返す。 */
export function pointsForPlace(name) {
  if (isKnownChain(name)) {
    return chainBranches(name)
      .filter((b) => b.lat != null && b.lng != null)
      .map((b) => ({
        name: b.name,
        area: b.area,
        lat: b.lat,
        lng: b.lng,
        url: b.url,
      }));
  }
  const v = venueMeta(name);
  if (v && v.lat != null)
    return [
      { name: v.venue, area: v.area, lat: v.lat, lng: v.lng, url: v.url },
    ];
  const t = theaterMeta(name);
  if (t && t.lat != null)
    return [{ name: t.name, area: t.area, lat: t.lat, lng: t.lng, url: t.url }];
  // マスターに無い臨時会場は、その会場を使っている行の座標から代表点を拾う
  const hit = firstRowWithCoords(name);
  return hit
    ? [{ name, area: hit.area, lat: hit.lat, lng: hit.lng, url: hit.venueUrl }]
    : [];
}

/* 会場名 → その会場を使っていて座標を持つ最初の行（タブは TAB_ORDER の順、行はCSVの並び順）。
   名簿に無い会場のカードを1枚描くたびに、全タブの行を先頭から探していた（約1,400行 × 枚数）ので、
   1度だけ全行をなめて表にしておく。行の配列が差し替わったとき（読み込み）と、座標が埋まったとき
   （resolveVenues）に作り直す。 */
let coordsVersion = 0;
let rowIdx = { version: -1, src: [], byVenue: new Map() };
function firstRowWithCoords(name) {
  const fresh =
    rowIdx.version === coordsVersion &&
    TAB_ORDER.every((key, i) => {
      const s = rowIdx.src[i];
      return s && s.rows === ITEMS[key] && s.length === ITEMS[key].length;
    });
  if (!fresh) {
    const byVenue = new Map();
    TAB_ORDER.forEach((key) =>
      ITEMS[key].forEach((it) => {
        if (it.lat == null) return;
        venueNames(it).forEach((v) => {
          if (!byVenue.has(v)) byVenue.set(v, it);
        });
      }),
    );
    rowIdx = {
      version: coordsVersion,
      src: TAB_ORDER.map((key) => ({
        rows: ITEMS[key],
        length: ITEMS[key].length,
      })),
      byVenue,
    };
  }
  return rowIdx.byVenue.get(name) || null;
}
