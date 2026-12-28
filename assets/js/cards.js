/* カード1枚のHTMLを組み立てる。
   3タブで同じ内容を3か所に書くと片方だけ直す事故が起きるので、組み立てはこの1本にして、
   タブごとの違いは TABS 側の宣言（カテゴリ列・CTAの文言・受付の呼び方）だけで表す。
   骨格は3タブとも同一で、`tab.key === ...` による分岐は持たない。 */

import {
  esc,
  safeUrl,
  highlight,
  fmtDateWd,
  fmtDateWdShort,
  fmtSpan,
  fmtWhen,
  fold,
  fmtInt,
  haversineKm,
  artistKey,
  artistHead,
  PERSON_ICON,
  WD,
  EXT_ICON,
} from "./util.js";
import {
  LINEUP_VISIBLE,
  tableMeta,
  statusMeta,
  venueNames,
  catWording,
} from "./config.js";
import {
  venueMeta,
  isKnownChain,
  theaterMeta,
  lineupArtistNames,
} from "./data.js";
import {
  onsaleState,
  onsaleInDays,
  deadlineDays,
  isNewlyAnnounced,
  seriesSiblings,
  seriesHighlights,
} from "./filters.js";
import {
  schedulePhase,
  nextOpenDay,
  activeGuests,
  upcomingGuestDates,
} from "./schedule.js";
import { isFav, isFavSpot, isFavArtist } from "./state.js";
import { favArtistsOf, isNewSinceVisit } from "./artists.js";
import { matchSpots, parkingState, placePoints } from "./spots.js";

/* ---------- 小さな部品 ---------- */

export const ICON = {
  heart: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.6-7-9.4A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.6C19 15.4 12 20 12 20z"/></svg>`,
  star: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8 6.8 19.5l1-5.8L3.6 9.6l5.8-.8z"/></svg>`,
  share: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 13v6h14v-6"/></svg>`,
  device: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><line x1="10.5" y1="18.5" x2="13.5" y2="18.5"/></svg>`,
  google: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.2 9h17.6M3.2 15h17.6"/><path d="M12 3a15 15 0 0 0 0 18a15 15 0 0 0 0-18z"/></svg>`,
  route: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 21 3 13 21 11 13 3 11"/></svg>`,
  cal: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="16" y1="3" x2="16" y2="7"/></svg>`,
};

// source が空だと「で確認する」のように動詞だけが残るので、その場合は主語なしの文言にする。
const ctaLabel = (source, cta) =>
  source ? `${source}${cta.suffix}` : cta.fallback;
const ctaAria = (title, source, cta) =>
  source
    ? `${title}を${source}${cta.ariaWith}`
    : `${title}の${cta.ariaWithout}`;

/* 出典名（it.source）は go-btn のラベル（「◯◯公式で確認する」）に既に出ているので、
   meta 欄にもう一度プレーンテキストで出すと同じ名前が2回現れる。
   代わりにこの行では「公式サイトを見る」のリンクを出す。official_url が url と
   同じ行では、同じ遷移先のリンクがカードに2つ並ぶので出さない。 */
function officialLinkHtml(it, label) {
  const href = safeUrl(it.officialUrl);
  if (!href || it.officialUrl === it.url) return "";
  return `<a class="official-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(it.title)}の公式サイトを開く">${esc(label)}</a>`;
}

/* 料金の原文（`price` 列）。カードの表面ではなく「くわしく」の中に置く（第5.6節）。

   price が空のとき、空の行が余白だけ残さないようにする。
   「要問合せ」の類は書いてあっても何も伝えていない（結局リンク先を見るしかない）ので、
   1行ぶんの余白を使ってまで出さない。 */
const NO_PRICE = ["要問合せ", "要問い合わせ", "要確認", "未定", "-", "—"];

// 距離バッジ。現在地ソート中は現在地から、地図で範囲指定中はその中心からの距離を出す。
function distBadgeHtml(it, st) {
  if (st.sortBy === "location" && st.userLoc && isFinite(it._dist))
    return `<span class="dist-badge">現在地から ${it._dist.toFixed(1)}km</span>`;
  if (st.mapArea && it.lat != null && it.lng != null) {
    const d = haversineKm(st.mapArea.lat, st.mapArea.lng, it.lat, it.lng);
    return `<span class="dist-badge">中心から ${d.toFixed(1)}km</span>`;
  }
  return "";
}

function pillList(keys, table) {
  return (keys || [])
    .map((k) => {
      const m = tableMeta(table, k);
      return `<span class="pill-cat" style="background:${m.c};color:var(--on-accent)">${esc(m.label)}</span>`;
    })
    .join("");
}

/* ---------- 出演者行 ---------- */

/* 検索語に当たる出演者を、表示枠の先頭に繰り上げる。

   ラインナップ（第12.12節）の全出演者は検索の索引に入っているので、`artists` 列の
   主要8組に入っていないアーティストで検索してもフェスのカードは出てくる。そのとき
   繰り上げが無いと、**なぜこのカードが結果に出たのか手がかりが1つも無い**
   （タイトルにも出演者行にも、打った名前がどこにも見えない）。 */
function matchesTerms(name, terms) {
  const folded = fold(name);
  return terms.some((t) => folded.includes(t));
}
function orderForTerms(names, extra, terms) {
  if (!terms || !terms.length) return names;
  const hits = extra.filter((n) => matchesTerms(n, terms));
  if (!hits.length) return names;
  return [...new Set([...hits, ...names])];
}

// フェスかどうか（= 日割りラインナップを持つか）。カード表面での
// 出演者の見せ方と、Apple Music リンクの要不要（第12.11節）の両方がこれで分かれる。
function hasLineup(it) {
  return lineupArtistNames(it.lineupId).length > 0;
}

/* 登録した人が出演行の枠に収まらず「ほか◯組」に隠れると、なぜこのカードが先頭にあるのか
   手がかりが消える。そこで登録した人は出演行の先頭に並べる。枠は、登録した人が全員見える
   まで広げる（上限まで。超えた分は「ほか」と「くわしく」に回る）。 */
const FAV_LINE_MAX = 8;
const isFavName = (n) => isFavArtist(artistHead(n));
const visibleCount = (names, base) =>
  Math.max(base, Math.min(names.filter(isFavName).length, FAV_LINE_MAX));

/* 出演行の並び。検索語に当たった人 → 登録した人 → そのほか（それぞれ元の並びのまま）。 */
function favNamesFirst(names, terms) {
  const rank = (n) =>
    terms && terms.length && matchesTerms(n, terms) ? 0 : isFavName(n) ? 1 : 2;
  return names
    .map((n, i) => [n, i])
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map((x) => x[0]);
}

/* 名前の並び。区切りの「・」は、前が登録した人のかたまり（丸い帯）でないときだけ置く。
   帯どうしは自分の余白（CSSの .art-item.is-fav）で離れていて、帯の後ろの「・」は行末に
   取り残されやすく、帯の形で区切りがもう見えているため。 */
function artistItemsHtml(names, terms) {
  return names
    .map(
      (n, i) =>
        `${i > 0 && !isFavName(names[i - 1]) ? "・" : ""}${artistItemHtml(n, terms)}`,
    )
    .join("");
}

/* フェスで、登録した人が出る日（これから先のもの）。日が決まっていなければ空。 */
function favDaysHtml(h) {
  if (!h.days.length) return "";
  const days = h.days.slice(0, FAV_DAYS).map(dayLabel).join("・");
  const more = h.days.length > FAV_DAYS ? "ほか" : "";
  return `<small class="fav-day">${esc(days)}${more}出演</small>`;
}

/* 3タブとも画像を持たない（権利者の許諾は自社サイトでの掲載に対するもので、
   第三者サイトへの転載・直リンクの許諾ではないため。docs/DESIGN.md 第7.1節）。
   カードの絵柄はカテゴリの色分けとタイポグラフィだけで作る。

   出演者は1組でもタイトル直下に並べる。名前の横の人のボタンがお気に入りアーティストの
   入口で、単独公演（出演者が1組）のカードにも入口が要るため。名前がタイトルと二重に並ぶ
   ことは、入口があることを優先して許している（設計書 第5.14節）。artists 列を持たない
   タブでは names が空になり、この関数は自然に何も返さない。
   「出演：」の語は出さない（名前が並ぶだけで出演者と読めるため）。読み上げには残す。

   フェスは日割りラインナップを持つので、出演者を列挙しても「全◯組の日程を見る」
   ボタンの中身と二重になる。そこでこの行は、登録した人（と出る日）とボタンだけにする
   （第12.12節）。検索中に主要8組へ入っていないアーティストがヒットしたときだけは、
   「なぜこのカードが出たか」の手がかりとして、その1組もボタンの前に出す。 */
function artistLineHtml(it, terms, canOpen = true) {
  const all = lineupArtistNames(it.lineupId);
  if (all.length) {
    const favs = favArtistsOf(it).slice(0, FAV_LINE_MAX);
    const hit =
      terms && terms.length ? all.find((n) => matchesTerms(n, terms)) : null;
    const hitIsFav = hit && favs.some((h) => h.key === artistKey(hit));
    const lead =
      favs.map((h) => artistItemHtml(h.name, terms, favDaysHtml(h))).join("") +
      (hit && !hitIsFav ? highlight(hit, terms) : "");
    const btn = `<button type="button" class="lineup-btn"
        aria-label="${esc(it.title)}の出演者を日程ごとに見る（全${all.length}組）"
      >全${all.length}組の日程を見る ▸</button>`;
    return `<p class="lineup-line">${lead}${btn}</p>`;
  }

  const names = favNamesFirst(
    orderForTerms(it.artists || [], all, terms),
    terms,
  );
  if (!names.length) return "";

  const shown = names.slice(0, visibleCount(names, LINEUP_VISIBLE));
  const rest = names.length - shown.length;
  const more = rest > 0 ? moreArtistsHtml(it, rest, "組", canOpen) : "";
  return `<p class="lineup-line"><span class="sr-only">出演：</span>${artistItemsHtml(shown, terms)}${more}</p>`;
}

/* ---------- お気に入りスポットの★ ----------
   押せる範囲は見た目より広く取る（CSSの .star-btn::after）。会場名のリンクのすぐ隣に
   あり、指で押し間違えやすいため。ラベルは状態で変えず aria-pressed に任せる
   （「追加する」「外す」を言い換えると、読み上げが二重に状態を告げる）。
   head は会場シートの見出しの横に置く版。文字を持たず、状態は塗りと aria-pressed だけで伝える
   （カードの★と同じ規則）。押す範囲は見た目の枠そのものを 44px 角にして、::after で広げない。
   見出しの隣には広げる余白が無く、閉じるボタンを押し間違えやすいため。 */
export function starBtnHtml(name, { head = false } = {}) {
  const on = isFavSpot(name);
  const label = `${name}をお気に入りスポットにする`;
  return `<button type="button" class="star-btn${head ? " star-head" : ""}" data-star="${esc(name)}" aria-pressed="${on}" title="${on ? "お気に入りスポットから外す" : "お気に入りスポットにする"}" aria-label="${esc(label)}">${ICON.star}</button>`;
}

/* ---------- お気に入りアーティスト（人のボタン） ----------
   ★（場所）と同じ作り。人のボタン（data-artist）が登録・解除で、名前のボタン
   （data-artist-open）がその人の出演予定のシートを開く。押せる範囲は見た目より広く取る
   （CSSの .art-btn::after）。ラベルは状態で変えず aria-pressed に任せる。
   保存・照合する名前は括弧の補足を外したもの（util.js の artistHead）。 */
export function artistBtnHtml(name, { big = false } = {}) {
  const head = artistHead(name);
  const on = isFavArtist(head);
  const label = `${head}をお気に入りアーティストにする`;
  if (big)
    return `<button type="button" class="star-big art-big" data-artist="${esc(head)}" aria-pressed="${on}" aria-label="${esc(label)}">${PERSON_ICON}<span data-artist-text>${on ? "お気に入りアーティスト（登録済み）" : "お気に入りアーティストにする"}</span></button>`;
  return `<button type="button" class="art-btn" data-artist="${esc(head)}" aria-pressed="${on}" title="${on ? "お気に入りアーティストから外す" : "お気に入りアーティストにする"}" aria-label="${esc(label)}">${PERSON_ICON}</button>`;
}
function artistItemHtml(name, terms, tail = "") {
  const head = artistHead(name);
  // 登録済みの人は、人のボタンと名前をひとかたまりの地色で囲む（CSS の .art-item.is-fav）。
  // ボタンの形（中抜き／塗り）の違いは小さく、名前を読みながらでは見落とすため。
  // tail は、かたまりの中に添える小さな文字（フェスの出演日）
  return `<span class="art-item${isFavArtist(head) ? " is-fav" : ""}">${artistBtnHtml(head)}<button type="button" class="art-link" data-artist-open="${esc(head)}" aria-label="${esc(head)}の出演予定を見る">${highlight(name, terms)}</button>${tail}</span>`;
}

/* 「ほか◯組」。出演行に収まらなかった人は「くわしく」の中に全員並んでいる（morePerformersHtml）
   が、「ほか」の文字は押せるように見えず、隠れた人を登録できることに気づけない。
   押すと「くわしく」を開いて、その一覧へ移る。まとめたカード（セール）は「くわしく」に
   出演者を出さないので、文字のままにする。 */
function moreArtistsHtml(it, rest, unit, canOpen) {
  if (!canOpen) return `　ほか${rest}${unit}`;
  return `<button type="button" class="art-more" data-more-open="1" aria-controls="desc-${esc(it.key)}" aria-label="ほか${rest}${unit}を一覧で見る">ほか${rest}${unit} ▾</button>`;
}

/* 「5/7(木)」。ラインナップの日は年が文脈で分かるので、月日と曜日だけにする。 */
export function dayLabel(ymd) {
  const t = new Date(`${ymd}T00:00:00`);
  return isNaN(t.getTime())
    ? ymd
    : `${t.getMonth() + 1}/${t.getDate()}(${WD[t.getDay()]})`;
}
const FAV_DAYS = 3; // 登録した人の出演日を並べる数。超えた分は「ほか」

/* 出演の行（ライブの出演者・イベントと映画の登壇者）と、その末尾の「前回から追加」。

   登録した人が出る公演には、以前は「なぜ先頭にあるか」の行を別に足していた。同じ名前が
   上の行と出演の行に2回並ぶため、いまは出演の行そのものに登録した人を先頭に出す（artistItemHtml）。
   日割りが決まっているフェスは、その人の出る日（これから先のもの）を名前に添える。出演日は
   イベントと映画では人ごとに分からないので、日は書かない（行全体の出演日を、その人の出演日として
   言い切らないため）。

   「前回から追加」は、**出演の行の末尾**に置く。日付の横のバッジ列に置くと、日付が長い行
   （開演時刻の注記つき）ではバッジの幅が足りず、文字が2行に折れる。この行は幅いっぱいを使え、
   札は折り返さない（CSSの .new-tag）。出演の行を持たない行（まとめたカードなど）でも、
   登録した人が出ることは伝える。 */
function personLinesHtml(tab, it, terms, merged) {
  let html =
    artistLineHtml(it, terms, !merged) +
    (merged ? "" : guestLineHtml(tab, it, terms));
  const favs = favArtistsOf(it);
  if (!favs.length) return html;
  if (!html)
    html = `<p class="lineup-line">${favs
      .slice(0, FAV_LINE_MAX)
      .map((h) => artistItemHtml(h.name, terms, favDaysHtml(h)))
      .join("")}</p>`;
  if (!isNewSinceVisit(it)) return html;
  const i = html.lastIndexOf("</p>");
  return `${html.slice(0, i)}<span class="new-tag">前回から追加</span>${html.slice(i)}`;
}

/* お気に入りの劇場のチェーンで公開中の新作。映画の新作はチェーン名でしか記録されて
   いない（どの劇場で上映するかは劇場のページを見ないと分からない）ので、劇場を★にした
   人に、カードを何十枚も並べる代わりに1行で案内して、劇場のページへ送る。 */
export function chainRowHtml(group, count, nowCount) {
  const links = group.theaters
    .filter((t) => safeUrl(t.url))
    .slice(0, 4)
    .map(
      (t) =>
        `<a class="chip-btn" href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener noreferrer">${esc(t.name)}の上映スケジュール${EXT_ICON}</a>`,
    )
    .join("");
  const names = group.theaters.map((t) => `★${t.name}`).join("・");
  return `<div class="chain-row">
      <span class="chain-head">${esc(group.chain)}で公開の新作 ${count}本${nowCount ? `<small>（うち上映中${nowCount}本）</small>` : ""}</span>
      <p>${esc(names)} のチェーンです。新作はチェーン単位でしか記録していないため、この劇場で上映するかは劇場のページで確認してください。</p>
      <div class="chain-acts">${links}<button type="button" class="chip-btn" data-chain-filter="${esc(group.chain)}" aria-label="${esc(group.chain)}の新作${count}本でしぼりこむ">この${count}本でしぼる</button></div>
    </div>`;
}

/* ---------- 駐車場のバッジ（P） ----------
   タイトルの末尾に置く。車で行くかどうかは、行き先を決める段階で知りたい情報なので、
   「くわしく」を開かなくても見えるようにする。常設の駐車場の有無（名簿）と、その催しの
   日だけの事情（臨時駐車場・当日の閉鎖）を、別々のバッジで重ねる。

   色だけに頼らず、「近隣」「なし」「臨時」「当日不可」を文字でも出し、読み上げ用の
   ラベルも付ける（WCAG 1.4.1）。未確認（名簿が空欄）は何も出さない——「なし」と
   「未確認」を混ぜると、確かめていない場所に「駐車場なし」と言い切ることになる。 */
const PK_LABEL = {
  yes: "駐車場あり",
  nearby: "専用駐車場はなく、近隣の駐車場を案内",
  no: "駐車場なし",
  closed: "この日は常設の駐車場を利用できません",
  temp: "臨時駐車場あり",
};
export function parkBadgeHtml(kind, extraClass = "") {
  const c = `pk ${kind}${extraClass ? " " + extraClass : ""}`;
  const label = `<span class="sr-only">${esc(PK_LABEL[kind])}</span>`;
  switch (kind) {
    case "yes":
      return `<span class="${c}" title="${PK_LABEL.yes}"><span aria-hidden="true">P</span>${label}</span>`;
    case "nearby":
      return `<span class="${c}" title="${PK_LABEL.nearby}"><span aria-hidden="true">P<small>近隣</small></span>${label}</span>`;
    case "no":
      return `<span class="${c}" title="${PK_LABEL.no}"><span aria-hidden="true">P<small>なし</small></span>${label}</span>`;
    case "closed":
      return `<span class="${c}" title="${PK_LABEL.closed}"><span aria-hidden="true">P<small>当日不可</small></span>${label}</span>`;
    case "temp":
      return `<span class="${c}" title="${PK_LABEL.temp}"><span aria-hidden="true">臨時P</span>${label}</span>`;
    default:
      return "";
  }
}
/** 行のバッジ（HTML）。出すものが無ければ空文字。 */
export function parkingBadgesHtml(it) {
  const { base, ep } = parkingState(it);
  const out = [];
  if (ep === "closed" || ep === "temp_only") out.push(parkBadgeHtml("closed"));
  else if (base) out.push(parkBadgeHtml(base));
  if (ep === "temp" || ep === "temp_only") out.push(parkBadgeHtml("temp"));
  return out.join("");
}

/* ---------- 出演者行（イベント・映画。設計書 第5.4.2節） ----------

   「芸能人・著名人の出演あり」「舞台挨拶・ゲスト登壇あり」で絞った人にも、検索で
   名前を打った人にも、**なぜこのカードが出たのか**がタイトル直下で分かるようにする。
   ライブの出演者行（上の artistLineHtml）と違って、出演者が1人でも出す——ライブは
   単独公演のタイトルに本人の名前が出ているが、イベントや映画の題に人名は出ない。

   出すのは `activeGuests`（いま残っている出演者）だけ。出演日を過ぎた人は、行そのものが
   会期中でも出さない。出演日が決まっていれば、これからの日だけを名前の後ろに添える。
   検索語に当たった名前と登録した人は先頭へ繰り上げる（4人目以降に隠れると手がかりが無くなる）。
   guestWords を持たないタブ（ライブ）では何も返さない。 */
const GUEST_VISIBLE = 3;
function guestLineHtml(tab, it, terms) {
  const words = tab.guestWords;
  const names = words ? activeGuests(it) : [];
  if (!names.length) return "";

  const ordered = favNamesFirst(names, terms);
  const shown = ordered.slice(0, visibleCount(names, GUEST_VISIBLE));
  const rest = names.length - shown.length;
  const more = rest > 0 ? moreArtistsHtml(it, rest, "名", true) : "";
  const days = upcomingGuestDates(it);
  const when = days.length
    ? `<span class="guest-when">（${esc(fmtSpan(null, null, days))}）</span>`
    : "";
  return `<p class="guest-line"><span class="guest-label">${esc(words.label)}</span>${artistItemsHtml(shown, terms)}${more}${when}</p>`;
}

/* 「くわしく」の中の補足（いつ・どんな形で出るか）。guest_note は出演者がいま残って
   いるときだけ出す——出演が終わった行に「10/25 14時 トークショー」だけが残ると、
   終わった案内を現在形で読ませることになる。 */
function guestDetailHtml(tab, it) {
  if (!tab.guestWords || !it.guestNote || !activeGuests(it).length) return "";
  return `<p class="fact-list"><span class="vd-row"><span class="vd-label">${esc(tab.guestWords.note)}</span>${esc(it.guestNote)}</span></p>`;
}

/* 出演行（「A・B・C・D ほか2組」）に収まらなかった人を、「くわしく」の中に全員並べる。
   隠れた人にも人のボタンを届けるため。出演行に全員が出ているカードには出さない。
   フェスは出演者シートが全員を持つので出さない。 */
function morePerformersHtml(tab, it) {
  if (hasLineup(it)) return "";
  const names = tab.guestWords ? activeGuests(it) : it.artists || [];
  const visible = visibleCount(
    names,
    tab.guestWords ? GUEST_VISIBLE : LINEUP_VISIBLE,
  );
  if (names.length <= visible) return "";
  return `<p class="art-detail"><span class="vd-label">${esc(tab.guestWords ? tab.guestWords.label : "出演")}者</span><span class="art-list">${names.map((n) => artistItemHtml(n)).join("")}</span></p>`;
}

/* ---------- 会場行 ---------- */

// その名前で会場モーダル（地図＋これからの予定）が開けるか。
function hasPlaceInfo(name, it) {
  return (
    isKnownChain(name) ||
    !!venueMeta(name) ||
    !!theaterMeta(name) ||
    (it.lat != null && it.lng != null) ||
    // イベント施設の名簿（spots.csv）にだけ載っている場所。行に座標が無くても名簿の座標で開ける
    placePoints(name).length > 0
  );
}

function placeLineHtml(it, terms) {
  const names = venueNames(it);
  // 駐車場のバッジ（P）は会場名のすぐ右に小さく添える。車で行けるかは場所の事実で、
  // タイトル（催し）に付けるものではないため
  const park = parkingBadgesHtml(it);
  if (!names.length) return `${highlight(it.area || "", terms)}${park}`;

  const siteUrl = safeUrl(it.venueUrl || it.theaterUrl);
  /* ★は、会場名が名簿のちょうど1か所に当たるときだけ付ける。2か所以上に当たる表記
     （`A／B`）は、どちらの★か決められないので付けず、会場名を開いたシートで選ばせる。
     チェーン名（`TOHOシネマズ`）は場所ではないので付かない。 */
  const starFor = (v) => {
    const spots = matchSpots(v);
    return spots.length === 1 ? starBtnHtml(spots[0].name) : "";
  };
  const rendered = names
    .map((v) => {
      if (hasPlaceInfo(v, it)) {
        return `<span class="place-item">${starFor(v)}<button type="button" class="place-link" data-place="${esc(v)}" aria-label="${esc(v)}の場所とこれからの予定を見る">${highlight(v, terms)}</button></span>`;
      }
      // 単一会場の行だけリンクにする。複数会場を1つのURLでまとめて代表させると、
      // どの会場のサイトなのか分からなくなるため。
      if (siteUrl && names.length === 1) {
        return `<span class="place-item">${starFor(v)}<a class="place-link" href="${esc(siteUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(v)}の会場サイトを開く">${highlight(v, terms)}</a></span>`;
      }
      return `<span class="place-item">${starFor(v)}${highlight(v, terms)}</span>`;
    })
    .join("・");

  // チェーン名だけの行（新作・複数館で一斉上映する特別上映）は「チェーン名」だけで足り、
  // エリアを足すと代表の1館の所在地が全館の所在地のように読めてしまう。
  const showArea = it.area && !names.every(isKnownChain);
  return `${rendered}${park}${showArea ? "／" + highlight(it.area, terms) : ""}`;
}

/* 同時開催でまとめたカード（セール）の施設の並び。共通の先頭（`三井アウトレットパーク `）は
   見出しの題名にもう出ているので、施設名は違う部分だけにする。 */
function shortNames(names) {
  if (names.length < 2) return names;
  let prefix = names[0];
  names.forEach((n) => {
    while (prefix && !n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  });
  const cut = Math.max(
    prefix.lastIndexOf(" "),
    prefix.lastIndexOf("　"),
    prefix.lastIndexOf("・"),
  );
  prefix = cut >= 0 ? prefix.slice(0, cut + 1) : "";
  return names.map((n) => n.slice(prefix.length) || n);
}

/* 施設ごとに、★・施設名（会場シートへ）・駐車場バッジを並べる。お気に入りの施設は先頭に置く
   （まとめたカードの中でも「よく行く場所が上」を保つ）。 */
function groupPlaceHtml(members, terms) {
  const venues = members.map((m) => venueNames(m)[0] || m.area || "");
  const labels = shortNames(venues);
  const rows = members.map((m, i) => ({ m, v: venues[i], label: labels[i] }));
  const favFirst = (r) => {
    const spots = matchSpots(r.v);
    return spots.length === 1 && isFavSpot(spots[0].name) ? 0 : 1;
  };
  rows.sort((a, b) => favFirst(a) - favFirst(b));
  const items = rows
    .map(({ m, v, label }) => {
      const spots = matchSpots(v);
      const star = spots.length === 1 ? starBtnHtml(spots[0].name) : "";
      const name = hasPlaceInfo(v, m)
        ? `<button type="button" class="place-link" data-place="${esc(v)}" aria-label="${esc(v)}の場所とこれからの予定を見る">${highlight(label, terms)}</button>`
        : highlight(label, terms);
      return `<li${favFirst({ v }) === 0 ? ' class="is-fav"' : ""}>${star}${name}<span class="grow"></span>${parkingBadgesHtml(m)}</li>`;
    })
    .join("");
  return `<p class="fac-head">${members.length}施設で同時開催<span class="fac-tag">一斉</span></p>
      <ul class="fac-list">${items}</ul>`;
}

// 会場の規模。同じアーティストでもドームとライブハウスでは体験が違い、
// チケットの取りやすさの目安にもなる。マスターに無い会場では何も出さない。
function venueCapHtml(it) {
  const names = venueNames(it);
  if (names.length !== 1) return "";
  const v = venueMeta(names[0]);
  if (!v) return "";
  const kindLabel = v.kind ? VENUE_KIND_LABEL[v.kind] || v.kind : null;
  const parts = [
    kindLabel,
    v.capacity ? `約${fmtInt(v.capacity)}人` : null,
  ].filter(Boolean);
  return parts.length
    ? `<br><span class="venue-cap">${esc(parts.join("／"))}</span>`
    : "";
}
// 循環importを避けるため、ラベルだけここに置く（config.js の VENUE_KINDS と同じ内容）。
const VENUE_KIND_LABEL = {
  dome: "ドーム・スタジアム",
  arena: "アリーナ",
  hall: "ホール",
  livehouse: "ライブハウス",
  outdoor: "野外・フェス会場",
};

/* ---------- 受付情報ブロック（カード表面） ----------
   受付の状態と発売日時は「くわしく」を開かずに読めなければ意味がない。
   最初に知りたいのは「そもそも今からでも申し込めるのか」で、それが折りたたまれて
   いると、開かなかった人には無いのと同じになる。 */
function ticketBlockHtml(tab, it, members) {
  const onsale = onsaleState(it); // ここで state という名前を使わない（絞り込み状態と紛れるため）
  const hi = seriesHighlights(it, members);
  if (onsale === "unknown" && !it.limitedSale && !hi.limited && !hi.before)
    return "";

  const words = tab.onsaleWords;
  const rows = [];
  if (onsale === "before") {
    const n = onsaleInDays(it);
    const when = fmtWhen(it.onsaleStart, it.onsaleStartTime);
    if (when)
      rows.push(
        `<span class="ti-row"><b>${esc(when)}</b> 受付開始${n != null ? `（${n === 0 ? "本日" : `あと${n}日`}）` : ""}</span>`,
      );
    const endWhen = fmtWhen(it.onsaleEnd, it.onsaleEndTime);
    if (endWhen)
      rows.push(`<span class="ti-row ti-sub">締切 ${esc(endWhen)}</span>`);
  } else if (onsale === "open") {
    const startWhen = fmtWhen(it.onsaleStart, it.onsaleStartTime);
    if (startWhen)
      rows.push(
        `<span class="ti-row ti-sub">${esc(startWhen)} より受付中</span>`,
      );
    const d = deadlineDays(it);
    const endWhen = fmtWhen(it.onsaleEnd, it.onsaleEndTime);
    if (endWhen)
      // この行が言っているのは会期ではなく**受付の締切**なので、当日は「本日締切」。
      // （開催状況バッジの `本日まで`→`本日開催` の改称が、無関係なこの文字列まで
      //   巻き込んで「締切 8.16(日)（本日開催）」という意味の通らない表示になっていた）
      rows.push(
        `<span class="ti-row">締切 <b>${esc(endWhen)}</b>${d != null ? `（${d === 0 ? "本日締切" : `あと${d}日`}）` : ""}</span>`,
      );
  }
  if (it.limitedSale)
    rows.push(
      `<span class="ti-row ti-limited">限定・追加販売：${esc(it.limitedSale)}</span>`,
    );

  // シリーズ内の他会場にだけ出ている枠を知らせる。**この行に無いものだけ**を出す。
  // 自分も同じ状態なのに「他N件が発売前」と書くと、他にだけ何かあるように読めてしまう。
  const notes = [];
  if (hi.limited && !it.limitedSale)
    notes.push(`他${hi.limited}件に限定・追加販売あり`);
  if (hi.before && onsale !== "before")
    notes.push(`他${hi.before}件が${words.before}`);
  if (notes.length)
    rows.push(
      `<span class="ti-row ti-sub">${esc(tab.seriesLabel.replace(/の他の.*$/, ""))}：${esc(notes.join("／"))}</span>`,
    );

  // 受付終了は右上のバッジ列（cardHtml側）で伝えるので、他に出す情報が無い
  // 受付終了だけの行では、ラベルだけの帯をカード中央にもう一つ作らない。
  if (onsale === "closed" && !rows.length) return "";

  const urgent = onsale === "open" && deadlineDays(it) != null;
  return `<div class="ticket-info ${onsale}${urgent ? " urgent" : ""}">
      <span class="ti-head">
        ${onsale !== "unknown" && onsale !== "closed" ? `<span class="ti-badge">${esc(words[onsale])}</span>` : ""}
        ${it.onsaleLabel && onsale !== "closed" ? `<span class="ti-label">${esc(it.onsaleLabel)}</span>` : ""}
      </span>
      ${rows.join("")}
    </div>`;
}

/* シリーズの他会場は、日付と会場だけでなく受付の状態も並べる。
   「東京は完売だが仙台はこれから発売」を、1枚のカードから把握できるようにする。 */
function seriesOthersHtml(tab, it, members) {
  const others = seriesSiblings(it, members);
  if (!others.length) return "";
  const words = tab.onsaleWords;
  return `<div class="series-others">
      <span class="series-head">${esc(tab.seriesLabel)}（${others.length}件）</span>
      <ul>${others
        .map((o) => {
          const s = onsaleState(o);
          const tag =
            s === "unknown"
              ? ""
              : `<span class="ts-tag ${s}">${esc(words[s])}</span>`;
          const lim = o.limitedSale
            ? `<span class="ts-tag limited">限定・追加販売</span>`
            : "";
          return `<li>${esc([fmtDateWd(o.startDate) || o.dateText, ...venueNames(o)].filter(Boolean).join("／"))}${tag}${lim}</li>`;
        })
        .join("")}</ul>
    </div>`;
}

/* 会場のくわしい情報（駐車場・最寄り駅）。venue列と違い会場マスターを持たない
   イベント・ライブ双方で使える、行ごとの補足情報として持たせてある。
   どちらか一方だけでも出す。両方空なら行自体を出さない（3.5節の欠損耐性と同じ扱い）。 */
function venueDetailHtml(it) {
  const rows = [];
  if (it.nearestStation)
    rows.push(
      `<span class="vd-row"><span class="vd-label">最寄り駅</span>${esc(it.nearestStation)}</span>`,
    );
  /* 駐車場の行は、バッジ（名簿・臨時・当日不可）と、公式の案内文（`parking` 列。台数・料金・
     臨時駐車場の場所や予約の要否）を並べる。バッジだけでは「どこに・いくら」が分からず、
     文だけでは一覧のバッジと同じ事実だと気づけないので、同じ行に置く。 */
  const badges = parkingBadgesHtml(it);
  if (badges || it.parking)
    rows.push(
      `<span class="vd-row"><span class="vd-label">駐車場</span><span class="vd-park">${badges}${it.parking ? esc(it.parking) : ""}</span></span>`,
    );
  return rows.length ? `<p class="venue-detail">${rows.join("")}</p>` : "";
}

/* 日程の補足（予備日・次の開催日）。カード表面の日付欄ではなく「くわしく」に置く。

   予備日を日付欄に出さないのは、**多くの場合それが使われずに終わる日**だからである。
   「2026.8.8(土)（予備日8.9）」と並べて書くと、本開催の日付と同じ強さで目に入り、
   8/9も何かある日のように読める。予備日が意味を持つのは荒天のときだけで、そのときは
   利用者はどのみち公式サイトを見に行く。カードの一等地は「いつ行くか」に使う。 */
function scheduleDetailHtml(it) {
  const rows = [];
  const next = schedulePhase(it) === "gap" ? nextOpenDay(it) : null;
  if (next)
    rows.push(
      `<span class="vd-row"><span class="vd-label">次の開催</span>${esc(fmtDateWd(next))}</span>`,
    );
  const backup = it.backupDate || [];
  if (backup.length) {
    const txt = backup
      .map((d, i) =>
        i === 0 ? fmtDateWd(d) : fmtDateWdShort(d, backup[i - 1]),
      )
      .filter(Boolean)
      .join("・");
    if (txt)
      rows.push(
        `<span class="vd-row"><span class="vd-label">予備日</span>${esc(txt)}（荒天などで順延された場合）</span>`,
      );
  }
  return rows.length ? `<p class="fact-list">${rows.join("")}</p>` : "";
}

/* ライブ・フェスのメインアーティストの Apple Music アーティストページへのリンク。
   共有・カレンダー・道案内と並ぶ操作ボタンとして、♪ アイコンで置く
   （フェスの日割りラインナップ内で使っている見た目と揃える。第12.11節・第12.12節）。
   appleMusicUrl は events.csv / movies.csv には列が無く常に undefined → safeUrl(undefined) は
   null になるため、tab を判定しなくてもライブ以外では自然に何も出ない。
   フェス（hasLineup）は日割りラインナップ側に出演者ごとの ♪ リンクがすでにあるので、
   ここには出さない——同じ役割のリンクをカードに2つ持たせないため。 */
function appleMusicBtnHtml(it) {
  if (hasLineup(it)) return "";
  const href = safeUrl(it.appleMusicUrl);
  if (!href) return "";
  return `<a class="act-btn am-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Apple Musicで聴く" aria-label="${esc(it.title)}のApple Musicアーティストページを開く">♪</a>`;
}

/* 行きたい（♡）は、タイトルの文字の前（行頭・左端）に置く。★（場所）・人のボタンが名前の隣にあるのと同じく、
   「名前の隣のアイコンを押すと登録できる」並びにそろえるため。文字の終わりに置くと、タイトルの長さで
   ♡の位置が変わり、どのカードでも同じ場所を押す、ということができない。左端なら、どのカードでも同じ場所にある。
   ♡ だけを文字の続きに置くとイベント名の一部（記号）に見えて紛らわしいので、四角い枠（カードと同じ
   太い縁と影のミニボタン）で囲み、押せる部品だと分かる形にする（CSS の .fav-btn）。
   枠は文字と同じ行に並ぶ幅を持つ箱（CSS の .title-fav）に入れる。折り返した行は左端から始まる
   （会場の行の ★ と同じ並び）。枠は行頭にあるので、最後の行が文字でちょうど埋まっても枠だけが
   次の行へ落ちることはなく、右の余白を空けておく必要もない。 */
function favBtnHtml(it, fav) {
  return `<span class="title-fav"><button type="button" class="fav-btn" data-act="fav" aria-pressed="${fav}" title="${fav ? "行きたいリストから外す" : "行きたいリストに追加"}" aria-label="${esc(it.title)}を行きたいリストに${fav ? "登録済み。外す" : "追加する"}">${ICON.heart}</button></span>`;
}

/* 会場への道案内（Googleマップ）。出発地を付けない dir は、開いた側の端末が現在地を出発地にする
   （こちらで位置情報を読む必要がなく、許可していない人にも使える）。
   行き先は座標で渡す。会場名の文字列で渡すと、同名の別の場所へ案内されることがあるため。
   行き先が1か所に決まらないカードには出さない：同時開催でまとめたカード・複数会場の行・
   チェーン名の行（どの店舗か決められない）・座標が分からない会場。 */
export function routeUrl(it, merged = false) {
  if (merged) return null;
  const names = venueNames(it);
  if (names.length > 1) return null;
  let lat = it.lat;
  let lng = it.lng;
  if ((lat == null || lng == null) && names.length === 1) {
    if (isKnownChain(names[0])) return null;
    const pts = placePoints(names[0]);
    if (pts.length !== 1) return null;
    lat = pts[0].lat;
    lng = pts[0].lng;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

function routeBtnHtml(it, merged) {
  const href = routeUrl(it, merged);
  if (!href) return "";
  return `<a class="act-btn route-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="現在地からの行き方をGoogleマップで見る" aria-label="${esc(it.title)}の会場への行き方をGoogleマップで見る（新しいタブで開く）">${ICON.route}</a>`;
}

/* 価格の内訳。以前は検証済みの比較（price_official/price_best）を緑枠の中に、
   料金の原文（price列）をその外にプレーンテキストで別立てにしていたため、
   同じ1件の値段の確認先が2か所に分かれていた。値段を確認したい人がこの枠さえ
   見れば済むよう、原文も同じ緑枠の中に1行として合流させる。
   比較値が片方しかない場合に割引率を推定して表示することは絶対にしない。
   price_condition（「au会員・月曜のみ」など）がある行は必ず条件を併記する——
   条件付きの価格を無条件に見せるのは、値段を出さないより有害なため。 */
function priceBlock(it, hasPrice) {
  const cond = it.priceCondition
    ? `<span class="pc-cond">適用条件：${esc(it.priceCondition)}</span>`
    : "";
  const detail =
    it.price && !NO_PRICE.includes(it.price.trim())
      ? `<span class="pc-row pc-detail"><span class="pc-label">料金</span><span class="pc-value"><span class="pc-detail-body">${esc(it.price)}</span></span></span>`
      : "";

  if (hasPrice && it.priceOfficial && it.priceBest && it.bestSource) {
    const saved = it.priceOfficial - it.priceBest;
    return `<p class="price-compare">
      <span class="pc-row"><span class="pc-label">通常</span><span class="pc-value"><s>${fmtInt(it.priceOfficial)}円</s></span></span>
      <span class="pc-row"><span class="pc-label">${esc(it.bestSource)}</span><span class="pc-value"><b>${fmtInt(it.priceBest)}円</b>
        ${saved > 0 ? `<span class="pc-saved">${fmtInt(saved)}円お得</span>` : ""}</span></span>
      ${cond}
      ${detail}
      ${it.priceChecked ? `<span class="pc-checked">${esc(it.priceChecked)} 時点・大人1名</span>` : ""}
    </p>`;
  }
  if (hasPrice && it.priceOfficial) {
    return `<p class="price-compare">
      <span class="pc-row"><span class="pc-label">通常</span><span class="pc-value"><b>${fmtInt(it.priceOfficial)}円</b></span></span>
      ${cond}
      ${detail}
      <span class="pc-checked">他サイトの価格は未確認${it.priceChecked ? `／${esc(it.priceChecked)} 時点` : ""}</span>
    </p>`;
  }
  if (detail) {
    return `<p class="price-compare">${detail}${cond}</p>`;
  }
  return "";
}

/* ---------- カレンダー連携 ----------
   会期がある催し（美術展など、時に数ヶ月続く）をそのまま終日イベントに
   すると、行く1日ではなく会期全体が予定表に載ってしまう。呼び出し側
   （ui-caladd.js）が「日時を選ぶシート」で決めた1日・時刻を override で
   渡せば、その日だけの予定として組む。override が無ければ、これまでどおり
   行の会期全体を終日イベントとして扱う（呼び出し元を増やさないための互換）。 */

const icsDate = (ymd) => String(ymd || "").replace(/-/g, "");
function icsEscape(s) {
  return String(s == null ? "" : s)
    .replace(/[\\;,]/g, (m) => "\\" + m)
    .replace(/\r?\n/g, "\\n");
}
const pad2 = (n) => String(n).padStart(2, "0");
const fmtIso = (d) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** 終日区間の [開始, 翌日=排他の終了] を YYYYMMDD で返す。無効な日付は null。 */
function allDaySpan(startYmd, endYmd) {
  const end = new Date(endYmd + "T00:00:00");
  if (isNaN(end.getTime())) return null;
  end.setDate(end.getDate() + 1);
  return { allDay: true, start: icsDate(startYmd), end: icsDate(fmtIso(end)) };
}

// 日本は通年UTC+9（DSTなし）なので、TZID/VTIMEZONEを持たずに素のUTCへ変換できる。
const icsDateTimeUtc = (ymd, hm) =>
  new Date(`${ymd}T${hm}:00+09:00`)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

// 終了未入力・開始以前は「開始の2時間後」を補う（コンサート等の目安の長さ）。
function addHours(hm, h) {
  const [hh, mm] = hm.split(":").map(Number);
  const total = (hh * 60 + mm + h * 60) % (24 * 60);
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** その行が指すイベント区間。override があればユーザーが選んだ1日・時刻を、
 *  無ければ行の会期全体（終日）を使う。日付が無ければ null。
 *  終日にするかどうかは別のフラグを持たず、開始時刻の有無だけで決める
 *  （画面側も同じ規則で、モードを選ばせない。設計書 第5.10節）。 */
function resolveSpan(it, override) {
  if (override) {
    const { date, startTime, endTime } = override;
    if (!startTime) return allDaySpan(date, date);
    const end =
      endTime && endTime > startTime ? endTime : addHours(startTime, 2);
    return {
      allDay: false,
      start: icsDateTimeUtc(date, startTime),
      end: icsDateTimeUtc(date, end),
    };
  }
  const start = it.startDate || it.endDate;
  if (!start) return null;
  return allDaySpan(start, it.endDate || it.startDate);
}

/** .ics を組む。override（{date, startTime, endTime}）を渡すと、
 *  行の会期全体ではなくその1日・時刻だけの予定になる。 */
export function buildIcs(it, override) {
  const span = resolveSpan(it, override);
  if (!span) return null;
  const where = [...venueNames(it), it.area].filter(Boolean).join(" ");
  const url = safeUrl(it.url || it.officialUrl) || "";
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+/, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//eventboard//JP",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${it.uid}@eventboard`,
    `DTSTAMP:${stamp}`,
    span.allDay ? `DTSTART;VALUE=DATE:${span.start}` : `DTSTART:${span.start}`,
    span.allDay ? `DTEND;VALUE=DATE:${span.end}` : `DTEND:${span.end}`,
    `SUMMARY:${icsEscape(it.title)}`,
    where ? `LOCATION:${icsEscape(where)}` : "",
    `DESCRIPTION:${icsEscape([it.desc, url].filter(Boolean).join("\n"))}`,
    url ? `URL:${icsEscape(url)}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

/** Googleカレンダーの作成画面URL。override の扱いは buildIcs と同じ。 */
export function gcalUrl(it, override) {
  const span = resolveSpan(it, override);
  if (!span) return null;
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: it.title,
    dates: `${span.start}/${span.end}`,
    details: [it.desc, safeUrl(it.url || it.officialUrl)]
      .filter(Boolean)
      .join("\n"),
    location: [...venueNames(it), it.area].filter(Boolean).join(" "),
  });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}

/* ---------- カード本体 ---------- */

/* section: お気に入りの先頭セクションに出すカードの目印（"want"＝♡・"art"＝人・"spot"＝場所）。data-fav として
   付けるだけで、見た目は変えない（render.js の artistSectionHtml）。 */
export function cardHtml(tab, it, st, terms, members = [it], section = "") {
  const badge = statusMeta(tab.statusTable, it.status);
  const onsale = onsaleState(it);
  const href = safeUrl(it.url || it.officialUrl);
  // 同時開催でまとめたカード（セール）は、施設ごとの情報を施設の並びに出す。代表の行1つの
  // 最寄り駅・駐車場・距離を、カード全体の事実として出さないため。
  const merged = members.length > 1;
  // セールなど、予約するものではないカテゴリは主ボタンの文言が違う（config.js の CAT_WORDING）
  const ctaDef = (catWording(it) || {}).cta || tab.cta;
  const cta = ctaLabel(it.source, ctaDef);
  // まとめたカードは、並び順やエリアの絞り込みで代表の行が入れ替わる。代表だけを見ると、♡を付けた
  // はずのカードが未登録に見えるので、まとめた行のどれかに付いていれば登録済みとして描く
  const fav = members.some(isFav);
  const officialLink = officialLinkHtml(it, tab.officialLabel);

  /* 左上のバッジは主カテゴリ（tab.cat が指す列の先頭）。同じ値を本文のピル一覧にも
     出すとバッジと本文で同じタグが二重に見えるので、ピルは2件目以降だけにする。
     形態（上映形態・公演形態）はカテゴリとは別軸なので、あるタブでは先頭に足す。
     映画の上映フォーマット（IMAX・4DX）も別軸で、形態の次に置く。 */
  const catKeys = it[tab.cat.field] || [];
  const mainCat = catKeys.length ? tableMeta(tab.cat.table, catKeys[0]) : null;
  const pills =
    (tab.type ? pillList(it[tab.type.field], tab.type.table) : "") +
    (tab.formats ? pillList(it[tab.formats.field], tab.formats.table) : "") +
    pillList(catKeys.slice(mainCat ? 1 : 0), tab.cat.table);

  /* お金の話（価格比較・料金の原文・クーポン）は説明のすぐ下に置く。
     「くわしく」を開く動機の多くは値段の確認なので、駐車場や予備日より先に来る。
     以前は料金の原文だけがカードの表面（「くわしく」の外）にあり、
     同じ1件の値段が2か所に分かれていた（第5.6節）。さらに「くわしく」の中に
     移した後も、比較値と原文が別々の見た目（緑枠あり／なし）で並んでいたため、
     今は1つの緑枠（price-compare）に統合してある。 */
  const detailBody = [
    it.desc ? `<p class="desc-body">${highlight(it.desc, terms)}</p>` : "",
    priceBlock(it, tab.hasPrice),
    it.couponNote
      ? `<p class="coupon-note"><span class="coupon-tag">クーポン</span>${esc(it.couponNote)}</p>`
      : "",
    scheduleDetailHtml(it),
    guestDetailHtml(tab, it),
    merged ? "" : morePerformersHtml(tab, it),
    merged ? "" : venueDetailHtml(it),
    seriesOthersHtml(tab, it, members),
    it.note
      ? `<p class="coupon-note"><span class="coupon-tag">注意</span>${esc(it.note)}</p>`
      : "",
  ].join("");

  const descId = `desc-${it.key}`;
  const toggle = detailBody.trim()
    ? `<button type="button" class="detail-toggle" data-target="${descId}" data-title="${esc(it.title)}" aria-expanded="false" aria-controls="${descId}" aria-label="${esc(it.title)}のくわしい説明を見る">くわしく ▾</button>`
    : "";
  // 共有・カレンダー・道案内は「くわしく」と同じ行の右側に置く（行きたい♡はタイトルの行頭。favBtnHtml）。
  // カレンダーのボタンは、予定を組める日付があるときだけ出す（buildIcs が null を返すのと同じ条件。
  // .ics の本文まで組むと、カード1枚ごとに使わない文字列を作ることになる）。
  // Apple Music の ♪ ボタンは列の左端、道案内は右端に置く。
  const actions = `<div class="card-actions">
      ${appleMusicBtnHtml(it)}
      <button type="button" class="act-btn" data-act="share" title="共有" aria-label="${esc(it.title)}を共有する">${ICON.share}</button>
      ${resolveSpan(it) ? `<button type="button" class="act-btn" data-act="cal" title="カレンダーに追加" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(it.title)}をカレンダーに追加する">${ICON.cal}</button>` : ""}
      ${routeBtnHtml(it, merged)}
    </div>`;
  const detail = `<div class="detail-row">${toggle}${actions}</div>
      ${detailBody.trim() ? `<div class="desc" id="${descId}">${detailBody}</div>` : ""}`;

  return `
  <article class="card" data-key="${esc(it.key)}"${section ? ` data-fav="${esc(section)}"` : ""}>
    ${mainCat ? `<span class="cat-badge" style="background:${mainCat.c};color:var(--on-accent)">${esc(mainCat.label)}</span>` : ""}
    ${isNewlyAnnounced(it) ? `<span class="new-badge">NEW</span>` : ""}
    <div class="card-body">
      <div class="top-row">
        <span class="date-txt${tab.dateClass ? " " + tab.dateClass : ""}">${esc(it.dateText || "")}</span>
        <span class="badge-stack">
          ${it.isAdditional ? `<span class="add-badge">${esc(tab.additionalLabel)}</span>` : ""}
          ${it.status ? `<span class="status-badge" style="background:${badge.bg};color:${badge.c}">${esc(it.status)}</span>` : ""}
          ${onsale === "closed" ? `<span class="status-badge closed-badge">${esc(tab.onsaleWords.closed)}</span>` : ""}
        </span>
      </div>
      <h3 class="title">${favBtnHtml(it, fav)}${highlight(it.title, terms)}</h3>
      ${personLinesHtml(tab, it, terms, merged)}
      ${
        merged
          ? `${groupPlaceHtml(members, terms)}${officialLink ? `<p class="meta">${officialLink}</p>` : ""}`
          : `<p class="meta">${placeLineHtml(it, terms)}${venueCapHtml(it)}${officialLink ? `<br>${officialLink}` : ""}${distBadgeHtml(it, st)}</p>`
      }
      <div class="cats">${pills}</div>
      ${ticketBlockHtml(tab, it, members)}
      ${detail}
      ${href ? `<a class="go-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(ctaAria(it.title, it.source, ctaDef))}">${esc(cta)}</a>` : ""}
    </div>
  </article>`;
}
