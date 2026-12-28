/* 行きたい（♡）を一覧の先頭にまとめる動きの回帰テスト。DOM不要（render.js は要素の置き物で動かす）。

   壊れ方は「画面ではたまたま出ない」としか見えないので、ここで固定する。
     1. あるタブだけ先頭に出ない — ★では先頭に出せない映画（新作はチェーン名の行）で特に困る
     2. 同じカードが2回出る／消える — ♡・人・場所のいくつかに当たる公演
     3. まとめたカード（同時開催・複数館）で、代表の行が入れ替わると♡が外れて見える
   件数は毎週変わるので、実データから別の方法で求めた値と突き合わせる。

   使い方（リポジトリのルートから）:
     node tools/fav_wants_test.mjs
*/

import fs from "node:fs";

globalThis.fetch = async (p) => {
  const path = String(p).replace(/^\.\//, "");
  if (!fs.existsSync(path))
    return { ok: false, status: 404, headers: { get: () => null } };
  const text = fs.readFileSync(path, "utf8");
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const els = new Map();
const el = (k) => {
  if (!els.has(k))
    els.set(k, {
      hidden: true,
      textContent: "",
      innerHTML: "",
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute() {},
    });
  return els.get(k);
};
globalThis.document = {
  getElementById: el,
  querySelector: el,
  querySelectorAll: () => [],
  addEventListener() {},
};
globalThis.window = {
  matchMedia: () => ({ matches: true }),
  addEventListener() {},
};

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(
    `${ok ? "  ok  " : "  NG  "} ${name}${detail ? "  — " + detail : ""}`,
  );
  if (!ok) failures.push(name);
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const D = await import("../assets/js/data.js");
const S = await import("../assets/js/spots.js");
const A = await import("../assets/js/artists.js");
const ST = await import("../assets/js/state.js");
const F = await import("../assets/js/filters.js");
const { TABS, TAB_ORDER } = await import("../assets/js/config.js");
const { cardHtml } = await import("../assets/js/cards.js");
const R = await import("../assets/js/render.js");

await Promise.all([D.loadSpots(), D.loadTheaters(), D.loadVenues()]);
for (const k of TAB_ORDER) await D.loadTab(k);

const reset = () => {
  TAB_ORDER.forEach((k) => {
    ST.resetState(k);
    ST.setWantSecMoreOpen(k, false);
  });
  store.clear();
  ST.loadFavorites();
  ST.loadWantView();
  ST.loadFavSpots();
  ST.loadFavView();
  ST.loadFavArtists();
  ST.loadFavArtistView();
};
const draw = (k) => {
  ST.setActiveTabKey(k);
  R.renderList();
  return els.get(TABS[k].listId).innerHTML;
};
const keysIn = (h) =>
  [...h.matchAll(/<article class="card" data-key="([^"]+)"/g)].map((x) => x[1]);
const pinnedKeys = (h, kind) =>
  [
    ...h.matchAll(
      new RegExp(
        `<article class="card" data-key="([^"]+)" data-fav="${kind}"`,
        "g",
      ),
    ),
  ].map((x) => x[1]);
const entriesOf = (k) => F.mergeSimultaneous(R.visibleItems(k));

for (const k of TAB_ORDER) {
  console.log(`\n--- ${TABS[k].label} ---`);
  reset();
  const base = entriesOf(k);
  if (base.length < 12) {
    check("（予定が少ないのでスキップ）", true, `${base.length}件`);
    continue;
  }
  check(
    "♡が無ければ、先頭セクションも区切りも出ない",
    (() => {
      const h = draw(k);
      return !h.includes("data-fav=") && !h.includes("list-divider");
    })(),
  );

  // 一覧の後ろのほうの2件に♡を付ける（もともと先頭にあるカードでは、動いたか分からない）
  const picks = [base[base.length - 1], base[base.length - 3]];
  picks.forEach((e) => ST.toggleFav(e.rep));
  const wantKeys = [picks[1], picks[0]].map((e) => e.rep.key);
  let h = draw(k);
  check(
    "♡を付けた催しが、いまの並び順のまま一覧の先頭に出る",
    eq(pinnedKeys(h, "want"), wantKeys) && eq(keysIn(h).slice(0, 2), wantKeys),
  );
  check(
    "後ろに「そのほか」の区切りが残り、全カードが1回ずつ出る",
    h.includes("list-divider") &&
      keysIn(h).length === base.length &&
      new Set(keysIn(h)).size === base.length,
  );

  ST.setPinWants(false);
  check(
    "「まとめない」設定では、もとの並びのまま",
    eq(
      keysIn(draw(k)),
      base.map((e) => e.rep.key),
    ),
  );
  ST.loadWantView();
  check("設定は端末に残る", ST.pinWants() === false);
  ST.setPinWants(true);

  ST.STATES[k].flags.favOnly = true;
  h = draw(k);
  check(
    "「行きたいだけ」では、該当だけを区切りなしで並べる",
    eq(keysIn(h), wantKeys) &&
      !h.includes("data-fav=") &&
      !h.includes("list-divider"),
  );
  ST.STATES[k].flags.favOnly = false;

  // 条件で隠れたときは、黙って消えたように見せない
  const other = base.find(
    (e) =>
      e.rep.title.length >= 4 &&
      !picks.some((p) => p.rep.title.includes(e.rep.title)),
  );
  ST.STATES[k].q = other.rep.title;
  h = draw(k);
  if (!pinnedKeys(h, "want").length)
    check(
      "条件で隠れたときは、理由の1行が出る",
      h.includes("行きたいリストの"),
    );
  ST.STATES[k].q = "";

  // 上限
  reset();
  base.slice(-8).forEach((e) => ST.toggleFav(e.rep));
  h = draw(k);
  check(
    "先頭は6件までで、残りは「行きたいリストのほか2件を表示」で開く",
    pinnedKeys(h, "want").length === 6 &&
      h.includes("行きたいリストのほか2件を表示") &&
      h.includes('data-want-act="more"'),
  );
  ST.setWantSecMoreOpen(k, true);
  check("開くと8件すべてが出る", pinnedKeys(draw(k), "want").length === 8);

  // ♡ → 人 → 場所 の順。いくつかに当たる公演は、いちばん上に1枚だけ
  reset();
  const spotEntry = base.find((e) => S.spotsOfItem(e.rep).length);
  const artEntry = base.find((e) => A.performersOf(e.rep).size);
  if (spotEntry) {
    ST.setFavSpot(S.spotsOfItem(spotEntry.rep)[0].name, true);
    if (artEntry)
      ST.setFavArtist([...A.performersOf(artEntry.rep).values()][0], true);
    ST.toggleFav(spotEntry.rep);
    h = draw(k);
    check(
      "★の場所の催しに♡も付けたら、♡のセクションに1枚だけ出る",
      pinnedKeys(h, "want").includes(spotEntry.rep.key) &&
        keysIn(h).filter((x) => x === spotEntry.rep.key).length === 1,
    );
    const kinds = [...h.matchAll(/data-fav="(want|art|spot)"/g)].map((x) =>
      ["want", "art", "spot"].indexOf(x[1]),
    );
    check(
      "先頭は 行きたい → アーティスト → スポット の順",
      eq(
        kinds,
        kinds.slice().sort((a, b) => a - b),
      ),
      kinds.join(""),
    );
  }
}

console.log("\n--- まとめたカード ---");
reset();
{
  const k = TAB_ORDER.find((t) =>
    entriesOf(t).some((e) => e.members.length > 1),
  );
  if (!k) check("（まとめたカードがいまのデータに無いのでスキップ）", true);
  else {
    const e = entriesOf(k).find((x) => x.members.length > 1);
    // 代表ではない行に♡がある状態（別の並び順で付けた後に、代表が入れ替わったのと同じ）
    ST.toggleFav(e.members[1]);
    const h = draw(k);
    check(
      "代表ではない行の♡でも、カードは先頭に出る",
      eq(pinnedKeys(h, "want"), [e.rep.key]),
    );
    check(
      "そのカードの♡は登録済みに見える",
      /data-act="fav" aria-pressed="true"/.test(
        cardHtml(TABS[k], e.rep, ST.STATES[k], [], e.members),
      ),
    );
  }
}

console.log(
  failures.length
    ? `\n${failures.length}件 失敗:\n- ${failures.join("\n- ")}`
    : "\nすべて通りました",
);
process.exit(failures.length ? 1 : 0);
