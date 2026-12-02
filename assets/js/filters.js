/* 絞り込み・並べ替えの判定。3タブとも同じ関数を通る。
   タブごとの違いは config.js のファセット宣言だけが持つ。 */

import { DAY_MS, haversineKm, searchTerms } from "./util.js";
import {
  CLOSED_ONSALE,
  MERGE_BY_TITLE_TABS,
  venueNames,
  catWording,
} from "./config.js";
import { TODAY, ITEMS } from "./data.js";
import { activeGuests, guestDays } from "./schedule.js";
import { isFav } from "./state.js";
import { isFavSpotItem, hasParking } from "./spots.js";
import { isFavArtistItem } from "./artists.js";

/* ---------- 日付まわり ---------- */

// TODAY からの日数。未来が正、過去が負。パースできない値は null。
export function daysFromToday(ymd) {
  if (!ymd) return null;
  const t = new Date(ymd + "T00:00:00");
  if (isNaN(t.getTime())) return null;
  return Math.round((t - new Date(TODAY() + "T00:00:00")) / DAY_MS);
}

// 発表から7日以内なら「NEW」。announced_date が空の行はNEW扱いしない（憶測で新着にしない）。
export function isNewlyAnnounced(it) {
  const d = daysFromToday(it.announcedDate);
  return d != null && d <= 0 && d >= -7;
}

/* 受付の開始・終了は「日付」ではなく「時刻まで含めた瞬間」で判定する。
   先着順のチケットは発売時刻ちょうどに動くもので、「8/1発売」と「8/1 10:00発売」では
   利用者がとる行動がまるで違う。日付だけで比べると、当日の朝に見た人に
   「もう発売中」と嘘をつくことになる。
   時刻が未登録なら、開始は0:00・締切は23:59とみなす。不明を理由に発売前の公演を
   早く開けたり、受付中の公演を早く閉じたりしないための寄せ方。

   組み立てで気をつけることが2つある。

   1. **時・分を2桁に揃える。** CSVの時刻列の書式は `H:MM`（設計書 第3.9.2節）で、
      実データにも `9:00` `8:30` が入っている。ところが `new Date()` に渡す
      ISO8601 は時が2桁でないと **Invalid Date** になる。null に落ちると
      「開始時刻が読めない＝発売前ではない」と解釈され、まだ発売していない公演が
      受付中として表示され、「受付中のものだけ」の絞り込みにも通ってしまう
      ——この関数がまさに防ごうとしている嘘を、書式のずれで再生産することになる。
   2. **日本時間として読む。** CSVの日時はすべて日本時間で書かれている。
      タイムゾーンを省くと閲覧者の端末の時刻として解釈されるので、日本国外から
      見た人には締切が数時間ずれる（第3.9.3節が「本日」を日本時間に固定したのと
      同じ理由。基準はデータ側の暦にそろえる）。 */
const JST_OFFSET = "+09:00";
function hhmm(hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || "").trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}
function onsaleAt(ymd, hm, fallbackHM) {
  if (!ymd) return null;
  const t = new Date(`${ymd}T${hhmm(hm) || fallbackHM}:00${JST_OFFSET}`);
  return isNaN(t.getTime()) ? null : t;
}
export const onsaleStartAt = (it) =>
  onsaleAt(it.onsaleStart, it.onsaleStartTime, "00:00");
export const onsaleEndAt = (it) =>
  onsaleAt(it.onsaleEnd, it.onsaleEndTime, "23:59");

/* 受付の状態。カード表面の表示・絞り込み・シリーズの他公演一覧で共通して使う。
     closed  … 終了・完売
     before  … 発売前（開始時刻がまだ来ていない）
     open    … 受付中
     unknown … 受付情報そのものが未確認 */
export function onsaleState(it) {
  const now = new Date();
  if (it.onsaleLabel && CLOSED_ONSALE.includes(it.onsaleLabel)) return "closed";
  const end = onsaleEndAt(it);
  if (end && end < now) return "closed";
  const start = onsaleStartAt(it);
  if (start && start > now) return "before";
  if (it.onsaleLabel || start) return "open";
  return "unknown";
}

// 締切までの残り日数。7日以内のときだけ「あと◯日」を添える（常時出すと目立たなくなる）。
export function deadlineDays(it) {
  if (onsaleState(it) !== "open") return null;
  const d = daysFromToday(it.onsaleEnd);
  return d == null || d < 0 || d > 7 ? null : d;
}
// 発売開始までの残り日数。締切より猶予があるので14日まで添える。
export function onsaleInDays(it) {
  if (onsaleState(it) !== "before") return null;
  const d = daysFromToday(it.onsaleStart);
  return d == null || d < 0 || d > 14 ? null : d;
}

/* ---------- シリーズ（ツアー／巡回展／特集上映） ---------- */

// 同じシリーズの他会場。「東京は取れないが横浜なら」という判断ができるようにする。
export function seriesSiblings(it, members = []) {
  if (!it.seriesId) return [];
  // まとめたカードの仲間は、同じカードの施設の並びに出ているので「他の会場」には数えない
  const same = new Set(members.map((m) => m.key));
  return seriesRows(it.tab, it.seriesId)
    .filter((x) => x.key !== it.key && !same.has(x.key))
    .sort((a, b) =>
      (a.startDate || "9999") < (b.startDate || "9999") ? -1 : 1,
    );
}

/* series_id → そのシリーズの行（CSVの並び順のまま）。シリーズを持つカードを1枚描くたびに、
   そのタブの全行から同じ series_id を探していた（カード表面の集計と「くわしく」の一覧で2回）ので、
   タブごとに1度だけ表にしておく。行の配列は読み込みのたびに差し替わるので、参照か長さが
   変わったときに作り直す。 */
const seriesIdx = new Map(); // タブ -> { rows, length, bySeries }
function seriesRows(tabKey, seriesId) {
  const rows = ITEMS[tabKey] || [];
  let idx = seriesIdx.get(tabKey);
  if (!idx || idx.rows !== rows || idx.length !== rows.length) {
    const bySeries = new Map();
    rows.forEach((x) => {
      if (!x.seriesId) return;
      const list = bySeries.get(x.seriesId);
      if (list) list.push(x);
      else bySeries.set(x.seriesId, [x]);
    });
    idx = { rows, length: rows.length, bySeries };
    seriesIdx.set(tabKey, idx);
  }
  return idx.bySeries.get(seriesId) || [];
}
// シリーズ内の他公演にだけ出ている枠を、このカードからも気づけるようにするための集計。
export function seriesHighlights(it, members = []) {
  const others = seriesSiblings(it, members);
  return {
    total: others.length,
    limited: others.filter((o) => !!o.limitedSale).length,
    before: others.filter((o) => onsaleState(o) === "before").length,
  };
}

/* 終了日を過ぎている行。開催状況を「本日」から計算するようにしたことで、
   CSVが1週間古いだけでも終わった催しが一覧に混じるようになった（以前は
   収集した日の判定が書き置かれていたので、古いデータでも「開催中」に見えていた）。
   終わった催しは既定では一覧から外す——探しているのは「これから行けるもの」が
   大半で、終了分が混じるほど本題が埋もれるため。ただし完全には消さない。
   「載っていない」と「終わった」を区別できなくなるのは別の害なので、
   `showEnded` フラグ（絞り込みの「終了のものも表示」チップ）で戻せるようにしてある
   （下の `matchesEndedFlag`）。

   予備日がまだ残っている行は、会期を過ぎていても終わったことにしない
   （本開催が流れていればその日にやる。schedule.js の backup 段階と同じ理由）。 */
export const hasEnded = (it) =>
  !!(
    it.endDate &&
    it.endDate < TODAY() &&
    !(it.backupDate || []).some((d) => d >= TODAY())
  );

/* いま出演者が残っているか（出演日を過ぎた行・会期が終わった行は含まない）。
   「出演あり」チップとカードの出演行・検索の索引が同じ答えを返すよう、判定は
   schedule.js の activeGuests に1本化してある。 */
export const hasGuests = (it) => activeGuests(it).length > 0;

/* flags の test に渡す判定ヘルパ。config.js が state/data を直接見なくて済むようにする。 */
const FLAG_HELPERS = {
  onsaleState,
  isNewlyAnnounced,
  isFav,
  isFavSpotItem,
  isFavArtistItem,
  hasParking,
  hasEnded,
  hasGuests,
};

/* ---------- 絞り込み ---------- */

function matchesQuery(st, it) {
  if (!st.q) return true;
  const terms = searchTerms(st.q);
  if (!terms.length) return true;
  return terms.every((t) => it._fold.includes(t)); // スペース区切りは AND
}

/* 「出演あり」を立てて日程も絞っているときは、**期間の中に出演日がある行だけ**に
   絞る。会期が数週間続く展覧会で、トークが期間の外の1日だけなら、その人は
   「今週末に行く」人の探しているものではない。出演日が分からない行（guest_dates が
   空）は、不明を理由に落とさず、行の会期で判定する（不明は取りこぼさない）。

   `guestOn` を引数にしているのは、チップの件数（flagCounts）が「立てたら何件になるか」を
   数えるとき、まだ立っていないチップの分もこの絞り込みを効かせて数えるため。 */
function matchesGuestDay(st, it, guestOn) {
  if (!guestOn) return true;
  const days = guestDays(it);
  if (!days.length) return true;
  return days.some((d) => d >= st.rangeStart && d <= st.rangeEnd);
}

function matchesDate(st, it, guestOn = !!(st.flags && st.flags.guestOnly)) {
  if (!(st.rangeStart && st.rangeEnd)) return true;
  return matchesSpan(st, it) && matchesGuestDay(st, it, guestOn);
}

function matchesSpan(st, it) {
  // 予備日は会期の外にあるが、その日に開催されうる日ではある。
  // バッジが「本日予備日」と言っているのに、日程で今日を選ぶと消える——
  // という食い違いを作らないよう、ここでも拾う。
  if ((it.backupDate || []).some((d) => d >= st.rangeStart && d <= st.rangeEnd))
    return true;
  // 飛び日程の行は、会期の端ではなく**実際にやっている日**で判定する。
  // 「8.10・11・14・16 開催」を8.12で絞った人に出すのは、その日に行けると
  // 言っているのと同じで、開催状況のバッジ（本日は休み）とも食い違う。
  if (it.dates && it.dates.length)
    return it.dates.some((d) => d >= st.rangeStart && d <= st.rangeEnd);
  // 期間が重なっていれば表示。開始/終了が空欄＝不明または無期限として扱い、
  // その端は制約なしとみなす（不明を理由に取りこぼさないため）。
  if (it.endDate && it.endDate < st.rangeStart) return false;
  if (it.startDate && it.startDate > st.rangeEnd) return false;
  return true;
}

function matchesFacets(tab, st, it, exceptId) {
  return tab.facets.every((f) => {
    if (f.id === exceptId) return true;
    const sel = st.sets[f.id];
    if (!sel.size) return true;
    return f.get(it).some((v) => sel.has(v)); // 軸の中は OR
  });
}

function matchesFlags(tab, st, it, exceptId) {
  return tab.flags.every((f) => {
    // showEnded は他のフラグと on/off の意味が逆（立てると絞り込みが緩む）ので、
    // この汎用ループでは扱わず matchesEndedFlag に任せる。
    if (f.id === exceptId || f.id === "showEnded") return true;
    if (!st.flags[f.id]) return true;
    return f.test(it, FLAG_HELPERS);
  });
}

// 終了した行の既定非表示。matchesFlags の他のフラグは「立てたら絞り込む」向きだが、
// これは「立てたら緩む」逆向きなので専用の関数にしてある。
function matchesEndedFlag(st, it) {
  return st.flags.showEnded || !hasEnded(it);
}

// 円の中に入っているか。座標が未登録の行は判定できないため対象外にする。
export function withinArea(it, area) {
  if (it.lat == null || it.lng == null) return false;
  return haversineKm(area.lat, area.lng, it.lat, it.lng) <= area.radiusKm;
}

export function matchesArea(st, it) {
  if (st.venue) return venueNames(it).includes(st.venue);
  if (st.mapArea) return withinArea(it, st.mapArea);
  if (st.pref) return it.pref === st.pref;
  return true;
}

/* 場所以外の条件。地図シートの「この範囲に◯件」プレビューは、他の条件を
   効かせたまま円だけを差し替えて数えたいので、場所の判定と切り離してある。 */
export function matchesBaseFilters(tab, st, it) {
  return (
    matchesQuery(st, it) &&
    matchesDate(st, it) &&
    matchesFacets(tab, st, it) &&
    matchesFlags(tab, st, it) &&
    matchesEndedFlag(st, it)
  );
}

export function matchesFilters(tab, st, it) {
  return matchesBaseFilters(tab, st, it) && matchesArea(st, it);
}

/* ---------- 並べ替え ---------- */

/* 並べ替え用の実効日付。
   「近い順」で長期開催イベント/長期上映作品が開始日の古さだけで上位に来ないよう、
   起点（期間指定時はその開始日、未指定なら本日）より前の開始日は起点に丸める。 */
export function effectiveDate(st, it) {
  const anchor = st.rangeStart || TODAY();
  if (it.startDate) return it.startDate < anchor ? anchor : it.startDate;
  if (it.endDate) return it.endDate < anchor ? it.endDate : anchor;
  return anchor;
}

export function byDateThenRank(st) {
  return (a, b) => {
    const ea = hasEnded(a),
      eb = hasEnded(b);
    if (ea !== eb) return ea ? 1 : -1;
    const da = effectiveDate(st, a),
      db = effectiveDate(st, b);
    if (da !== db) return da < db ? -1 : 1;
    return a.rank - b.rank || (a.id ?? 0) - (b.id ?? 0);
  };
}

// 発表日の新しい順。発表日が無い行は末尾に置く（不明を「古い」と決めつけないが、
// 「今週なにが発表されたか」を見に来た人の邪魔もしない位置に寄せる）。
export function byAnnouncedDesc(st) {
  const fallback = byDateThenRank(st);
  return (a, b) => {
    const da = a.announcedDate,
      db = b.announcedDate;
    if (da && db && da !== db) return da < db ? 1 : -1;
    if (da && !db) return -1;
    if (!da && db) return 1;
    return fallback(a, b);
  };
}

export function sortItems(items, st) {
  if (st.sortBy === "location" && st.userLoc)
    return items.slice().sort((a, b) => a._dist - b._dist);
  if (st.sortBy === "announced") return items.slice().sort(byAnnouncedDesc(st));
  return items.slice().sort(byDateThenRank(st));
}

/* ---------- 同時開催のまとめ（セール） ----------
   同じ series_id で会期（開始日・終了日）まで同じ行を、描くとき1枚にまとめる。
   アウトレットのように関東5施設が同じ会期で一斉に行うセールは、行としては1施設1行で
   持つ（都県・地図・★・駐車場がどれも1か所の場所を前提にしているため）が、そのまま
   並べると、繁忙期に会期も題名も同じカードが何枚も続いて本題が埋もれる。

   まとめるのは**絞り込みと並べ替えのあと**。千葉県で絞れば木更津と幕張だけが残り、
   「関東2施設で同時開催」になる。会期が1日でも違う行（ららぽーとの施設ごとの会期）は
   別のカードのままにする。まとめるのは CAT_WORDING で merge を宣言したカテゴリだけ。
   先頭の行（並びの先頭＝いちばん早く出る行）が代表になり、代表の位置にカードが出る。 */
function mergeKey(it) {
  if (!it.seriesId) return null;
  const w = catWording(it);
  const byTitle = MERGE_BY_TITLE_TABS.has(it.tab);
  if (!(w && w.merge) && !byTitle) return null;
  return [
    it.tab,
    it.seriesId,
    byTitle ? it.title : "",
    it.startDate || "",
    it.endDate || "",
  ].join("|");
}

/** 並べ替え済みの行を、同時開催でまとめる。[{rep, members}] を元の並びのまま返す。 */
export function mergeSimultaneous(items) {
  const groups = new Map();
  const out = [];
  items.forEach((it) => {
    const k = mergeKey(it);
    if (!k) {
      out.push({ rep: it, members: [it] });
      return;
    }
    if (!groups.has(k)) {
      const g = { rep: it, members: [it] };
      groups.set(k, g);
      out.push(g);
    } else {
      groups.get(k).members.push(it);
    }
  });
  return out;
}

export function withDistances(items, st) {
  items.forEach((it) => {
    it._dist =
      st.userLoc && it.lat != null
        ? haversineKm(st.userLoc.lat, st.userLoc.lng, it.lat, it.lng)
        : Infinity;
  });
  return items;
}

/* ---------- チップに出す件数 ----------
   「押したら0件だった」を防ぐために、選択肢ごとに「これを足すと何件になるか」を出す。
   その軸自身の選択は数えるときだけ外す（軸の中は OR なので、外さないと
   すでに選んだチップ以外がすべて0に見えてしまう）。 */
export function facetCounts(tab, st, items) {
  return chipCounts(tab, st, items).facets;
}

export function flagCounts(tab, st, items) {
  return chipCounts(tab, st, items).flags;
}

/* 軸のチップと特別チップの件数を、行を1度だけなめて数える。

   数え方の定義は次のとおりで、どれも「いま効いている条件のうち、自分のぶんだけを外して数える」。
     軸のチップ     … 検索語・日程・ほかの軸・特別チップ・終了の既定非表示・場所
     特別チップ     … 検索語・日程・すべての軸・ほかの特別チップ・終了の既定非表示・場所 ＋ そのチップ自身の判定
                       （「出演あり」だけは、まだ立っていなくても日程の出演日しぼりを効かせる。matchesGuestDay）
     終了のものも表示 … 立てると何件増えるかを数えたいので、終了の既定非表示だけを外し、終了した行だけを数える

   チップごとに全行を絞り直すと、検索語の照合や日程の判定を、チップの数（十数個）だけ繰り返す
   ことになる。行ごとに「どの条件に落ちたか」を1度だけ求めれば、どのチップに数えるかは
   そこから決まる：軸に2つ以上落ちた行・立っている特別チップに2つ以上落ちた行は、どのチップにも
   数えない（外せるのは自分のぶん1つだけなので）。 */
export function chipCounts(tab, st, items) {
  const facets = {};
  tab.facets.forEach((f) => {
    facets[f.id] = {};
  });
  const flags = {};
  tab.flags.forEach((f) => {
    flags[f.id] = 0;
  });
  const tally = (f, it) =>
    f.get(it).forEach((v) => {
      facets[f.id][v] = (facets[f.id][v] || 0) + 1;
    });

  const terms = st.q ? searchTerms(st.q) : [];
  const hasRange = !!(st.rangeStart && st.rangeEnd);
  const guestOn = !!(st.flags && st.flags.guestOnly);
  const chosen = tab.facets.filter((f) => st.sets[f.id].size);
  const countsEnded = tab.flags.some((f) => f.id === "showEnded");
  const others = tab.flags.filter((f) => f.id !== "showEnded");
  const onFlags = others.filter((f) => st.flags[f.id]);
  const offFlags = others.filter((f) => !st.flags[f.id]);

  for (const it of items) {
    // 検索語・日程の会期・場所は、どのチップの件数にも効く
    if (terms.length && !terms.every((t) => it._fold.includes(t))) continue;
    if (hasRange && !matchesSpan(st, it)) continue;
    if (!matchesArea(st, it)) continue;
    // 期間の中に出演日があるか（「出演あり」を数えるときは、立っていなくても効かせる）
    const guestDay = !hasRange || matchesGuestDay(st, it, true);
    const dateOk = !guestOn || guestDay;

    let missedFacet = null,
      facetMisses = 0;
    for (const f of chosen) {
      const sel = st.sets[f.id];
      if (f.get(it).some((v) => sel.has(v))) continue;
      missedFacet = f;
      if (++facetMisses > 1) break;
    }
    if (facetMisses > 1) continue;

    let flagMisses = 0;
    for (const f of onFlags) {
      if (f.test(it, FLAG_HELPERS)) continue;
      if (++flagMisses > 1) break;
    }
    if (flagMisses > 1) continue;

    const ended = hasEnded(it);
    const endedOk = st.flags.showEnded || !ended;

    if (dateOk && !flagMisses && endedOk) {
      if (missedFacet) tally(missedFacet, it);
      else tab.facets.forEach((f) => tally(f, it));
    }
    if (facetMisses) continue; // 特別チップは、すべての軸に合う行だけを数える
    // 立っている特別チップに1つ落ちた行は、そのチップ自身の判定に落ちているので、どこにも数えない
    if (flagMisses) continue;
    if (countsEnded && dateOk && ended) flags.showEnded++;
    if (!endedOk) continue;

    for (const f of onFlags)
      if (f.id === "guestOnly" ? guestDay : dateOk) flags[f.id]++;
    for (const f of offFlags)
      if (
        (f.id === "guestOnly" ? guestDay : dateOk) &&
        f.test(it, FLAG_HELPERS)
      )
        flags[f.id]++;
  }
  return { facets, flags };
}

/** 会場ピッカー用。いま効いている他の条件のもとで、会場ごとに何件あるか。 */
export function venueCounts(tab, st, items) {
  const m = new Map();
  items.forEach((it) => {
    if (!(
      matchesQuery(st, it) &&
      matchesDate(st, it) &&
      matchesFacets(tab, st, it) &&
      matchesFlags(tab, st, it) &&
      matchesEndedFlag(st, it)
    ))
      return;
    venueNames(it).forEach((v) => m.set(v, (m.get(v) || 0) + 1));
  });
  return m;
}
