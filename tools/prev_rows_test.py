#!/usr/bin/env python3
"""`tools/prev_rows.py` の「打ち切られたときの後始末」を検証する（ネットワーク不要）。

    python3 tools/prev_rows_test.py

## なぜここを固定するのか

`--carry-rest` は、実行が予告なく打ち切られたときに**その週の収穫が丸ごと
巻き戻るのを防ぐ**ための後始末である（2026-08-26 の lives 収集はこれが無く、
書けていた94行と日割り217行を失った）。終了工程から自動で呼ばれ、モデルの
確認を経ずにCSVへ書き戻すので、間違える方向が2つある。

  - **書き戻しすぎる**: 終了した催しを復活させる／受付の締切を古いまま残す
  - **書き戻さなすぎる**: 消滅の説明が付かず、結局 `diff_data.py` が落ちる

どちらも無音で起きるので、判定と書き換えの規則をここで固定する。
`--worklist` の足切り（終了した行を調査対象に出さない）も同じ規則を使う。
"""

import contextlib
import csv
import io
import json
import os
import sys
import tempfile
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import prev_rows as pr                                        # noqa: E402
from validate_data import EXPECTED_HEADERS                    # noqa: E402

TODAY = date(2026, 8, 26)
HEADERS = EXPECTED_HEADERS["lives.csv"]


class Args:
    def __init__(self, **kw):
        self.today = TODAY
        self.apply = False
        self.force = False
        self.dataset = "lives"
        self.tier = None
        self.pref = None
        self.summary = False
        for k, v in kw.items():
            setattr(self, k, v)


def _write_csv(path, headers, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, quoting=csv.QUOTE_ALL)
        w.writerow(headers)
        for r in rows:
            w.writerow([r.get(h, "") for h in headers])


def _row(**kw):
    base = {"title": "公演", "venue": "会場", "pref": "tokyo",
            "start_date": "2026-09-01", "end_date": "2026-09-01"}
    return base | kw


class _FakeCompleted:
    def __init__(self, returncode=0):
        self.returncode = returncode


def _stub_subprocess_run(captured, returncode=0):
    """`append_rows.py` を実プロセスで起動しないようにする。

    `cmd_carry_rest`（--apply）と `cmd_dispose`（notfound）は、行の書き戻しを
    `subprocess.run([sys.executable, ".../append_rows.py", ...])` に任せている。
    このサブプロセスは新しいPythonプロセスなので、`pr.DATA` / `pr.PREV` への
    このテストの一時ディレクトリへの差し替えを一切見ない——`append_rows.py`
    自身の `DATA` 定数（実リポジトリの `data/`）をそのまま使ってしまう。

    実際に2026-08-29の実装時、この差し替え漏れに気づかないまま `--dispose`
    のテストを回し、**実リポジトリの `data/lives.csv` に21行のテストデータが
    書き込まれる事故が起きた**（`git checkout -- data/lives.csv` で復旧）。
    二度と起きないよう、`subprocess.run` 自体をここで差し替え、実プロセスを
    一切起動しない。送られた入力（JSONLペイロード）は `captured` に積むので、
    「何を書き戻そうとしたか」はここで検証できる——実際に書けたかどうかまでは
    検証しない（それは `append_rows_test.py` 相当の領分）。
    """
    def fake_run(cmd, input=None, text=None, cwd=None, env=None):
        captured.append(input)
        _STUB_ENVS.append(env)
        return _FakeCompleted(returncode)
    return fake_run


# 書き戻しの子プロセスに渡された環境変数。`WRITEBACK_ENV` が立っていないと、
# 本物の append_rows.py はその書き込みで pending を外してしまう。
_STUB_ENVS = []


def _carry_rest(prev, current, lineups=None, dispositions=None, today=TODAY):
    """一時ディレクトリで --carry-rest を回し、(書き戻すJSONL, 処分記録) を返す。"""
    tmp = tempfile.mkdtemp(prefix="prev_rows_test_")
    prev_dir = os.path.join(tmp, ".prev")
    os.makedirs(prev_dir, exist_ok=True)
    orig = (pr.DATA, pr.PREV)
    pr.DATA, pr.PREV = tmp, prev_dir
    orig_run = pr.subprocess.run
    pr.subprocess.run = _stub_subprocess_run([])
    try:
        _write_csv(os.path.join(prev_dir, "lives.csv"), HEADERS, prev)
        _write_csv(os.path.join(tmp, "lives.csv"), HEADERS, current)
        # `--init` を今日実行した体にする（していないと carry-rest は何もしない）
        with open(os.path.join(prev_dir, "lives.meta.json"), "w", encoding="utf-8") as f:
            json.dump({"taken_at": today.isoformat(), "rows": len(prev)}, f)
        if lineups is not None:
            _write_csv(os.path.join(tmp, "lineups.csv"),
                       EXPECTED_HEADERS["lineups.csv"], lineups)
        if dispositions:
            with open(os.path.join(prev_dir, "lives.dispositions.jsonl"),
                      "w", encoding="utf-8") as f:
                for d in dispositions:
                    f.write(json.dumps(d, ensure_ascii=False) + "\n")

        rows, _src = pr.load_prev("lives.csv")
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            pr.cmd_carry_rest("lives.csv", rows, Args(today=today))
        carried = [json.loads(l) for l in out.getvalue().splitlines() if l.strip()]

        disp_path = os.path.join(prev_dir, "lives.dispositions.jsonl")
        recorded = []
        if os.path.exists(disp_path):
            with open(disp_path, encoding="utf-8") as f:
                recorded = [json.loads(l) for l in f if l.strip()]
        return carried, recorded
    finally:
        pr.DATA, pr.PREV = orig
        pr.subprocess.run = orig_run


def _uid(row):
    return pr.row_uid("lives.csv", row)


def _dispose(prev, stdin_lines, today=TODAY, dispositions=None, capture=None,
             paths_out=None, current=None):
    """一時ディレクトリで --dispose を回し、(returncode, stdout, stderr) を返す。

    `raise SystemExit(msg)` は argparse 由来の使用法エラーと区別せず、
    ここでは「メッセージを持つ SystemExit」として stderr 側に落とす。

    `capture`（リスト）を渡すと、`notfound` の書き戻しで `append_rows.py` へ
    送られるはずだったJSONLペイロードがここに積まれる（実プロセスは起動しない。
    `_stub_subprocess_run` 参照）。

    `paths_out`（dict）を渡すと、関数が戻る時点で `pr.DATA`/`pr.PREV` は元に
    戻ってしまうので、そのまま呼び出し元が使える一時ディレクトリのパスを
    `paths_out["prev_dir"]` に残す（`pr.load_unverified` 等、`pr.PREV` 経由の
    読み出しは関数を抜けた後には使えないため）。
    """
    tmp = tempfile.mkdtemp(prefix="prev_rows_test_")
    prev_dir = os.path.join(tmp, ".prev")
    os.makedirs(prev_dir, exist_ok=True)
    if paths_out is not None:
        paths_out["prev_dir"] = prev_dir
        paths_out["tmp"] = tmp
    orig = (pr.DATA, pr.PREV)
    pr.DATA, pr.PREV = tmp, prev_dir
    orig_run = pr.subprocess.run
    pr.subprocess.run = _stub_subprocess_run(capture if capture is not None else [])
    try:
        _write_csv(os.path.join(prev_dir, "lives.csv"), HEADERS, prev)
        if current is not None:
            _write_csv(os.path.join(tmp, "lives.csv"), HEADERS, current)
        if dispositions:
            with open(os.path.join(prev_dir, "lives.dispositions.jsonl"),
                      "w", encoding="utf-8") as f:
                for d in dispositions:
                    f.write(json.dumps(d, ensure_ascii=False) + "\n")
        rows, _src = pr.load_prev("lives.csv")
        stdin = "\n".join(json.dumps(o, ensure_ascii=False) for o in stdin_lines) + "\n"
        out, err = io.StringIO(), io.StringIO()
        orig_stdin = sys.stdin
        sys.stdin = io.StringIO(stdin)
        code = 0
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                try:
                    pr.cmd_dispose("lives.csv", rows, Args(today=today))
                except SystemExit as e:
                    code = 1
                    print(str(e.code if e.code is not None else ""), file=sys.stderr)
        finally:
            sys.stdin = orig_stdin
        return code, out.getvalue(), err.getvalue()
    finally:
        pr.DATA, pr.PREV = orig
        pr.subprocess.run = orig_run


CHECKS = []


def check(name):
    def deco(fn):
        CHECKS.append((name, fn))
        return fn
    return deco


@check("今回すでに書かれている行には手を出さない")
def _():
    r = _row(title="書き直した公演")
    carried, disp = _carry_rest(prev=[r], current=[r])
    return (carried, disp) == ([], []) or f"carried={carried} disp={disp}"


@check("今回に無く、まだ終わっていない行は書き戻す")
def _():
    r = _row(title="未確認のまま残った公演", start_date="2026-09-20", end_date="2026-09-20")
    carried, disp = _carry_rest(prev=[r], current=[])
    if len(carried) != 1:
        return f"書き戻しが1件でない: {carried}"
    if carried[0]["title"] != "未確認のまま残った公演":
        return f"別の行が出た: {carried[0]}"
    return disp == [] or f"処分まで記録している: {disp}"


@check("書き戻す行の受付（onsale_* / limited_sale）は空にする")
def _():
    r = _row(title="受付つき公演", start_date="2026-09-20", end_date="2026-09-20",
             onsale_label="先着受付中", onsale_start="2026-08-01",
             onsale_start_time="10:00", onsale_end="2026-09-10",
             onsale_end_time="23:59", limited_sale="機材開放席あり",
             price="7,700円", price_checked="2026-08-19")
    carried, _ = _carry_rest(prev=[r], current=[])
    leaked = [c for c in pr.CARRY_REST_CLEAR if carried[0].get(c)]
    if leaked:
        return f"受付の値が残っている: {leaked}"
    # 価格は残す（price_checked が「いつ確認した値か」を示すため）
    if carried[0].get("price") != "7,700円":
        return f"価格まで消している: {carried[0].get('price')!r}"
    return True


@check("書き戻す行の出演者（guests / guest_dates / guest_note）も空にする（確認していない行に残さない）")
def _():
    row = {"title": "トーク付き展", "venue": "会場", "pref": "tokyo",
           "start_date": "2026-10-01", "end_date": "2026-11-30", "price": "無料",
           "guests": "青山龍|白石凛", "guest_dates": "2026-10-25|2026-11-03",
           "guest_note": "10/25 トーク", "desc": "説明" * 20}
    obj = pr._build_carry_obj(row, lineups=set())
    leaked = [c for c in ("guests", "guest_dates", "guest_note") if c in obj]
    if leaked:
        return f"出演者が書き戻しに残っている: {leaked}"
    # 他の列は残す（出演者だけを空にする）
    return (obj.get("price") == "無料" and bool(obj.get("desc"))) or f"他の列まで消している: {obj}"


@check("書き戻す映画の行の上映フォーマット（formats）も空にする（IMAX は毎週明け渡される）")
def _():
    row = {"title": "大作", "theater": "TOHOシネマズ", "pref": "tokyo", "screening_type": "new",
           "release_date": "2026-10-01", "price": "一般2,000円", "formats": "imax|4dx",
           "desc": "説明" * 20}
    obj = pr._build_carry_obj(row, lineups=set())
    if "formats" in obj:
        return f"formats が書き戻しに残っている: {obj['formats']!r}"
    return (obj.get("price") == "一般2,000円") or f"他の列まで消している: {obj}"


def _tier(guests="", guest_dates="", today=date(2026, 10, 20), **kw):
    row = {"title": "展", "venue": "会場", "pref": "tokyo", "start_date": "2026-09-01",
           "end_date": "2026-12-31", "price": "無料", "guests": guests, "guest_dates": guest_dates}
    row.update(kw)
    return pr.tier_of("events.csv", row, today)


@check("出演者のいる行は tier A（出演予定）— 降板・日程変更は料金より損が大きい")
def _():
    tier, reasons = _tier(guests="青山龍", guest_dates="2026-10-25")
    return (tier == "A" and "出演予定" in reasons) or f"tier={tier} reasons={reasons}"


@check("出演日が不明（空）の出演者行も tier A（いつ出るか分からないので毎週確かめる）")
def _():
    tier, reasons = _tier(guests="青山龍")
    return (tier == "A" and "出演予定" in reasons) or f"tier={tier} reasons={reasons}"


@check("出演日が今日なら tier A、すべて過去なら出演予定の理由を付けない")
def _():
    today_tier, today_reasons = _tier(guests="A", guest_dates="2026-10-20")
    past_tier, past_reasons = _tier(guests="A", guest_dates="2026-10-10|2026-10-19")
    return ("出演予定" in today_reasons and "出演予定" not in past_reasons) \
        or f"today={today_tier,today_reasons} past={past_tier,past_reasons}"


@check("出演者のいない行は出演予定の理由を持たない（従来どおり）")
def _():
    tier, reasons = _tier()
    return "出演予定" not in reasons or f"tier={tier} reasons={reasons}"


@check("出演日の書式が壊れていても tier_of は落ちない（日付として読めない要素は無視）")
def _():
    tier, reasons = _tier(guests="A", guest_dates="10/25|2026-13-45")
    return (tier == "A" and "出演予定" in reasons) or f"tier={tier} reasons={reasons}"


@check("前回の note を持ち越しの目印で上書きしない")
def _():
    r = _row(title="注意書きつき公演", start_date="2026-09-20", end_date="2026-09-20",
             note="雨天決行・荒天中止")
    carried, _ = _carry_rest(prev=[r], current=[])
    # note はカードに「注意」バッジとして出る列。内部事情を書くと利用者に見える
    return carried[0].get("note") == "雨天決行・荒天中止" or f"上書きされた: {carried[0].get('note')!r}"


@check("今回に無く、終了日を過ぎた行は expired で処分し、書き戻さない")
def _():
    r = _row(title="終わった公演", start_date="2026-08-01", end_date="2026-08-20")
    carried, disp = _carry_rest(prev=[r], current=[])
    if carried:
        return f"終了した行を書き戻している: {carried}"
    if len(disp) != 1 or disp[0]["status"] != "expired":
        return f"expired の処分が記録されていない: {disp}"
    return disp[0]["uid"] == _uid(r) or f"uid が違う: {disp[0]}"


@check("すでに理由が記録されている行は二重に処分しない")
def _():
    r = _row(title="中止になった公演", start_date="2026-08-01", end_date="2026-08-20")
    prior = {"uid": _uid(r), "status": "cancelled", "title": "中止になった公演"}
    carried, disp = _carry_rest(prev=[r], current=[], dispositions=[prior])
    if carried:
        return f"処分済みの行を書き戻している: {carried}"
    if len(disp) != 1 or disp[0]["status"] != "cancelled":
        return f"既存の処分を上書き・追記している: {disp}"
    return True


@check("参照先を失った lineup_id は落として書き戻す")
def _():
    r = _row(title="フェス", start_date="2026-09-20", end_date="2026-09-21",
             lineup_id="somefes-2026")
    carried, _ = _carry_rest(prev=[r], current=[], lineups=[])
    if not carried:
        return "書き戻していない"
    if "lineup_id" in carried[0]:
        return f"lineup_id が残った: {carried[0]}"
    # 空にするだけでは append_rows.py の CARRY_ALWAYS が前回値で埋め直す
    if carried[0].get("_no_carry") != "lineup_id":
        return f"_no_carry で打ち消していない: {carried[0].get('_no_carry')!r}"
    return True


@check("日割りが残っている lineup_id は保つ")
def _():
    r = _row(title="フェス", start_date="2026-09-20", end_date="2026-09-21",
             lineup_id="somefes-2026")
    lineup = {"lineup_id": "somefes-2026", "date": "2026-09-20",
              "stage": "MAIN", "artist": "だれか"}
    carried, _ = _carry_rest(prev=[r], current=[], lineups=[lineup])
    if carried[0].get("lineup_id") != "somefes-2026":
        return f"落ちた: {carried[0]}"
    return "_no_carry" not in carried[0] or "不要な _no_carry が付いている"


@check("2回目は何もしない（書き戻した後に再実行しても増えない）")
def _():
    r = _row(title="持ち越した公演", start_date="2026-09-20", end_date="2026-09-20")
    carried, _ = _carry_rest(prev=[r], current=[])
    # 1回目の結果が今回のCSVに入った状態で、もう一度回す
    again, disp = _carry_rest(prev=[r], current=[r])
    if again:
        return f"同じ行を2回書き戻している: {again}"
    return disp == [] or f"処分が増えた: {disp}"


@check("今回 --init していないデータセットには触らない")
def _():
    r = _row(title="別の日のデータセット", start_date="2026-09-20", end_date="2026-09-20")
    tmp = tempfile.mkdtemp(prefix="prev_rows_test_")
    prev_dir = os.path.join(tmp, ".prev")
    os.makedirs(prev_dir, exist_ok=True)
    orig = (pr.DATA, pr.PREV)
    pr.DATA, pr.PREV = tmp, prev_dir
    try:
        _write_csv(os.path.join(prev_dir, "lives.csv"), HEADERS, [r])
        _write_csv(os.path.join(tmp, "lives.csv"), HEADERS, [])
        with open(os.path.join(prev_dir, "lives.meta.json"), "w", encoding="utf-8") as f:
            json.dump({"taken_at": "2026-08-19", "rows": 1}, f)   # 1週間前＝別の回
        rows, _src = pr.load_prev("lives.csv")
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            pr.cmd_carry_rest("lives.csv", rows, Args())
        if out.getvalue().strip():
            return f"触っている: {out.getvalue()[:120]}"
        # --force なら動く
        out2 = io.StringIO()
        args = Args()
        args.force = True
        with contextlib.redirect_stdout(out2), contextlib.redirect_stderr(io.StringIO()):
            pr.cmd_carry_rest("lives.csv", rows, args)
        return bool(out2.getvalue().strip()) or "--force でも動かない"
    finally:
        pr.DATA, pr.PREV = orig


# ---------------------------------------------------------- 未確認の持ち越し記録
#
# 2つのファイル（pending＝今回が書く／unverified＝今回の棚卸しが読む）を、
# 週をまたいだ実際の順序（carry-rest → 書き直し → 翌週の --init → 棚卸し）で
# 通して確かめる。1つのファイルで読み書きしていたころ、2026-09-27 の events は
# 「最初に全行を書き戻す」工程順のせいで棚卸しが A=337/B=0 になった。


class _Weeks:
    """`pr.DATA` / `pr.PREV` を一時ディレクトリへ差し替えて、週をまたぐ手順を回す。

    書き戻しの子プロセスは起動しない（`_stub_subprocess_run`）。「書き戻した結果の
    CSV」が要る場面では、`write_current()` でその内容を直接置く。
    """

    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix="prev_rows_test_")
        self.prev_dir = os.path.join(self.tmp, ".prev")
        os.makedirs(self.prev_dir, exist_ok=True)
        self.csv = os.path.join(self.tmp, "lives.csv")

    def __enter__(self):
        self.orig = (pr.DATA, pr.PREV, pr.subprocess.run)
        pr.DATA, pr.PREV = self.tmp, self.prev_dir
        self.payloads = []
        pr.subprocess.run = _stub_subprocess_run(self.payloads)
        return self

    def __exit__(self, *exc):
        pr.DATA, pr.PREV, pr.subprocess.run = self.orig
        return False

    def init(self, today, rows_now=None):
        """`--init` 相当: いまのCSVを退避してからヘッダーだけにする。"""
        if rows_now is not None:
            self.write_current(rows_now)
        kept = pr.take_snapshot("lives.csv", today=today)
        _write_csv(self.csv, HEADERS, [])
        with open(os.path.join(self.prev_dir, "lives.meta.json"), "w", encoding="utf-8") as f:
            json.dump({"taken_at": today.isoformat(), "rows": kept}, f)
        return kept

    def write_current(self, rows):
        _write_csv(self.csv, HEADERS, rows)

    def carry_rest(self, today, apply=False):
        rows, _src = pr.load_prev("lives.csv")
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            pr.cmd_carry_rest("lives.csv", rows, Args(today=today, apply=apply))
        return [json.loads(l) for l in out.getvalue().splitlines() if l.strip()]

    def worklist(self, today):
        """`{title: (tier, 行全体)}` と内訳の行を返す。"""
        rows, _src = pr.load_prev("lives.csv")
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            pr.cmd_worklist("lives.csv", rows, Args(today=today))
        got, total = {}, ""
        for line in out.getvalue().splitlines():
            cols = line.split("\t")
            if len(cols) >= 4 and cols[1] in ("A", "B", "C"):
                got[cols[3]] = (cols[1], line)
            if line.startswith("# 内訳:"):
                total = line
        return got, total

    def pending(self):
        return pr._read_uid_jsonl(pr.unverified_pending_path("lives.csv"))

    def unverified(self):
        return pr._read_uid_jsonl(pr.unverified_path("lives.csv"))


WEEK1 = date(2026, 8, 26)
WEEK2 = date(2026, 9, 3)


def _near_deadline_row(title="締切が近い公演"):
    """受付欄があるうちは tier A（締切が21日以内）、空にすると tier B になる行。"""
    return _row(title=title, start_date="2026-10-20", end_date="2026-10-20",
                onsale_label="先着受付中", onsale_start="2026-08-01",
                onsale_end="2026-09-10", price="7,700円", price_checked="2026-08-19")


def _plain_row(title="何も急がない公演"):
    """受付欄の有無にかかわらず tier B の行。"""
    return _row(title=title, start_date="2026-11-20", end_date="2026-11-20")


@check("rotated_unverified は、読む側に入る記録を返すだけで何も書き換えない")
def _():
    today = date(2026, 10, 1)
    r = _plain_row("確認できなかった公演")
    with _Weeks() as w:
        w.write_current([r])
        with open(pr.unverified_pending_path("lives.csv"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"uid": _uid(r), "title": r["title"]}, ensure_ascii=False) + "\n")
        before = {n: open(os.path.join(w.prev_dir, n), encoding="utf-8").read()
                  for n in os.listdir(w.prev_dir)}
        got = pr.rotated_unverified("lives.csv", [r], today)
        after = {n: open(os.path.join(w.prev_dir, n), encoding="utf-8").read()
                 for n in os.listdir(w.prev_dir)}
    if [o["uid"] for o in got] != [_uid(r)]:
        return f"記録が返らない: {got}"
    return before == after or f"書き換えている: {sorted(before)} → {sorted(after)}"


@check("持ち越した行は、翌週の棚卸しで受付欄を空にする前の tier（A）に戻る")
def _():
    # 受付欄を空にすると tier の根拠ごと消える。それを打ち消せているかを見る
    # （打ち消せていないと、確認できなかった行が「確認しなくてよい行」に見える）。
    # 実際の順序（carry-rest → 翌週の --init → 棚卸し）で通す。
    r = _near_deadline_row("持ち越した公演")
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        carried = w.carry_rest(WEEK1)
        if not carried:
            return "持ち越していない"
        if carried[0].get("onsale_end"):
            return f"受付欄が空になっていない: {carried[0]}"
        w.init(WEEK2, rows_now=carried)          # 今週の最終CSV＝書き戻した行
        got, _t = w.worklist(WEEK2)
    if "持ち越した公演" not in got:
        return f"棚卸しに出ていない: {got}"
    tier, line = got["持ち越した公演"]
    if tier != "A":
        return f"tier={tier}（受付欄を空にした副作用で優先度が落ちている）: {line}"
    if "前回は未確認のまま持ち越し" not in line:
        return f"理由が書かれていない: {line}"
    return "締切2026-09-10" in line or f"空にする前の根拠が出ていない: {line}"


@check("最初に全行を書き戻しても、棚卸しが全行 tier A にならない（2026-09-27 の再発防止）")
def _():
    # carry-rest を工程の最初に打つと、調べる前の全行が pending に入る。
    # 同じ実行の棚卸しがそれを読んではいけないし、翌週も「空にする前の tier」
    # 以上には上げない。無条件に A にしていたころは A=337/B=0 になった。
    rows = [_near_deadline_row()] + [_plain_row(f"急がない公演{i}") for i in range(4)]
    with _Weeks() as w:
        w.init(WEEK1, rows_now=rows)
        carried = w.carry_rest(WEEK1, apply=False)
        w.write_current(carried)                  # ステップ0で全行が書き戻された状態
        same_week, total_same = w.worklist(WEEK1)
        w.init(WEEK2, rows_now=carried)
        next_week, total_next = w.worklist(WEEK2)
    a_same = sum(1 for t, _l in same_week.values() if t == "A")
    if a_same != 1:
        return f"同じ実行の棚卸しが step0 の記録を読んでいる: A={a_same} {total_same}"
    a_next = sum(1 for t, _l in next_week.values() if t == "A")
    b_next = sum(1 for t, _l in next_week.values() if t == "B")
    if (a_next, b_next) != (1, 4):
        return f"翌週の tier が膨らんでいる: A={a_next} B={b_next} {total_next}"
    return next_week["締切が近い公演"][0] == "A" or f"締切の近い行が A でない: {next_week}"


@check("同じ実行の中で書き直した行は、未確認の記録から外れる")
def _():
    import append_rows as ar
    near, plain = _near_deadline_row(), _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[near, plain])
        carried = w.carry_rest(WEEK1)
        w.write_current(carried)
        if set(w.pending()) != {_uid(near), _uid(plain)}:
            return f"step0 の記録が全行になっていない: {sorted(w.pending())}"
        # 波が「締切が近い公演」を確認して書き直した（本物の write_rows を通す）
        os.environ.pop(pr.WRITEBACK_ENV, None)
        ar.write_rows(w.csv, HEADERS, [dict(near, onsale_end="2026-09-12")])
        left = set(w.pending())
        if left != {_uid(plain)}:
            return f"書き直した行が外れていない: {sorted(left)}"
        w.init(WEEK2, rows_now=[dict(near, onsale_end="2026-09-12"),
                                [c for c in carried if c["title"] == plain["title"]][0]])
        unv = w.unverified()
    return set(unv) == {_uid(plain)} or f"翌週の記録が合わない: {sorted(unv)}"


@check("書き戻しの印が立っている書き込みは、未確認の記録から外さない")
def _():
    import append_rows as ar
    r = _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        carried = w.carry_rest(WEEK1)
        before = set(w.pending())
        os.environ[pr.WRITEBACK_ENV] = "1"
        try:
            ar.write_rows(w.csv, HEADERS, carried)
        finally:
            os.environ.pop(pr.WRITEBACK_ENV, None)
        after = set(w.pending())
    return (before == after == {_uid(r)}) or f"before={before} after={after}"


@check("carry-rest --apply と notfound の書き戻しは、子プロセスに書き戻しの印を渡す")
def _():
    r = _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        del _STUB_ENVS[:]
        w.carry_rest(WEEK1, apply=True)
    if not _STUB_ENVS or not (_STUB_ENVS[-1] or {}).get(pr.WRITEBACK_ENV):
        return f"carry-rest が印を渡していない: {_STUB_ENVS}"
    del _STUB_ENVS[:]
    code, _o, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "notfound", "note": "確認できず"}], today=WEEK1)
    if code != 0:
        return f"notfound が通らない: {err}"
    return bool(_STUB_ENVS and (_STUB_ENVS[-1] or {}).get(pr.WRITEBACK_ENV)) \
        or f"notfound が印を渡していない: {_STUB_ENVS}"


@check("notfound は翌週、受付欄の有無にかかわらず tier A になる")
def _():
    r = _plain_row("確認できなかった公演")
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        rows, _src = pr.load_prev("lives.csv")
        sys_stdin = sys.stdin
        sys.stdin = io.StringIO(json.dumps(
            {"uid": _uid(r), "status": "notfound", "note": "確認できず"},
            ensure_ascii=False) + "\n")
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                pr.cmd_dispose("lives.csv", rows, Args(today=WEEK1))
        finally:
            sys.stdin = sys_stdin
        if _uid(r) not in w.pending():
            return f"pending に記録されていない: {w.pending()}"
        w.init(WEEK2, rows_now=[r])
        got, _t = w.worklist(WEEK2)
    tier, line = got.get("確認できなかった公演", ("-", ""))
    return tier == "A" or f"notfound が tier A になっていない: tier={tier} {line}"


@check("もうCSVに無い行の記録は、翌週の --init で捨てられる（溜まり続けない）")
def _():
    gone, alive = _plain_row("消えた公演"), _plain_row("残った公演")
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[gone, alive])
        w.carry_rest(WEEK1)
        w.init(WEEK2, rows_now=[alive])          # 「消えた公演」はその週のうちに処分された
        unv = w.unverified()
        pend_exists = os.path.exists(pr.unverified_pending_path("lives.csv"))
    if pend_exists:
        return "入れ替えのあとも pending が残っている"
    return set(unv) == {_uid(alive)} or f"消えた行が残っている: {sorted(unv)}"


@check("旧形式の記録（tier なし）は1度だけ移行され、無条件に A にしない")
def _():
    near, plain, gone = _near_deadline_row(), _plain_row(), _plain_row("消えた公演")
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[near, plain])
        carried = w.carry_rest(WEEK1)
        # 旧実装の状態を作る: pending は無く、読む側に tier の無い記録が溜まっている
        os.remove(pr.unverified_pending_path("lives.csv"))
        with open(pr.unverified_path("lives.csv"), "w", encoding="utf-8") as f:
            for r in (near, plain, gone):
                f.write(json.dumps({"uid": _uid(r), "title": r["title"]}, ensure_ascii=False) + "\n")
        w.init(WEEK2, rows_now=carried)
        unv = w.unverified()
        got, _t = w.worklist(WEEK2)
    if set(unv) != {_uid(near), _uid(plain)}:
        return f"移行後の記録が合わない: {sorted(unv)}"
    if any("tier" not in o for o in unv.values()):
        return f"新形式になっていない: {unv}"
    if got["締切が近い公演"][0] != "A" or got["何も急がない公演"][0] != "B":
        return f"移行後の tier が合わない: {got}"
    return "前回は未確認のまま持ち越し" in got["何も急がない公演"][1] or "理由が出ていない"


@check("pending が無く読む側が新形式なら、翌週の記録は空になる")
def _():
    r = _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        with open(pr.unverified_path("lives.csv"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"uid": _uid(r), "title": "x", "tier": "A", "reasons": []},
                               ensure_ascii=False) + "\n")
        w.init(WEEK2, rows_now=[r])              # この週は何も持ち越さなかった
        exists = os.path.exists(pr.unverified_path("lives.csv"))
    return not exists or "先週の記録が残っている"


@check("--init をCSVが空のまま打ち直しても、pending は入れ替わらない")
def _():
    r = _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        w.carry_rest(WEEK1)
        kept = pr.take_snapshot("lives.csv", today=WEEK1)   # CSVは空（--init の直後）
        still = set(w.pending())
    if kept != -1:
        return f"空のCSVを退避している: {kept}"
    return still == {_uid(r)} or f"pending が失われた: {still}"


@check("処分記録が壊れていても、退避そのものは止めない")
def _():
    r = _plain_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        w.carry_rest(WEEK1)
        with open(pr.disposition_path("lives.csv"), "a", encoding="utf-8") as f:
            f.write("{壊れた行\n")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            kept = w.init(WEEK2, rows_now=[r])
        snap = open(pr.snapshot_path("lives.csv"), encoding="utf-8").read()
    if kept != 1:
        return f"退避が止まった: kept={kept}"
    if "何も急がない公演" not in snap:
        return "スナップショットが更新されていない"
    return "入れ替えられませんでした" in err.getvalue() or f"警告が出ていない: {err.getvalue()!r}"


@check("記録された tier は tier を上げるだけで、下げない")
def _():
    r = _near_deadline_row()
    with _Weeks() as w:
        w.init(WEEK1, rows_now=[r])
        with open(pr.unverified_path("lives.csv"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"uid": _uid(r), "title": "x", "tier": "C", "reasons": ["古い"]},
                               ensure_ascii=False) + "\n")
        got, _t = w.worklist(WEEK1)
    return got["締切が近い公演"][0] == "A" or f"記録が tier を下げた: {got}"


@check("append_rows の書き込みは、pending が無いときにファイルを作らない")
def _():
    import append_rows as ar
    with _Weeks() as w:
        w.write_current([])
        os.environ.pop(pr.WRITEBACK_ENV, None)
        ar.write_rows(w.csv, HEADERS, [_plain_row()])
        exists = os.path.exists(pr.unverified_pending_path("lives.csv"))
    return not exists or "pending を新しく作ってしまった"


@check("--worklist は終了日を過ぎた行を出さない")
def _():
    ended = _row(title="終わった公演", start_date="2026-08-01", end_date="2026-08-20")
    alive = _row(title="これからの公演", start_date="2026-09-20", end_date="2026-09-20")
    tmp = tempfile.mkdtemp(prefix="prev_rows_test_")
    prev_dir = os.path.join(tmp, ".prev")
    os.makedirs(prev_dir, exist_ok=True)
    orig = (pr.DATA, pr.PREV)
    pr.DATA, pr.PREV = tmp, prev_dir
    try:
        _write_csv(os.path.join(prev_dir, "lives.csv"), HEADERS, [ended, alive])
        rows, _src = pr.load_prev("lives.csv")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            pr.cmd_worklist("lives.csv", rows, Args())
        text = out.getvalue()
    finally:
        pr.DATA, pr.PREV = orig
    if "終わった公演" in text:
        return "終了した行が棚卸しに出ている"
    if "これからの公演" not in text:
        return "続いている行まで落ちている"
    return "終了日を過ぎた1件は一覧から除いてあります" in text or "除外の告知が無い"


@check("会期がまだ残っている行を ended で処分できない")
def _():
    r = _row(title="開催中のフェス", start_date="2026-08-28", end_date="2026-08-30")
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "ended", "note": "終了確認"},
    ], today=date(2026, 8, 29))
    if code == 0:
        return f"通ってしまった: {out}"
    return "end_date" in err or f"期待したエラーが出ていない: {err}"


@check("終了日を過ぎた行は ended で処分できる")
def _():
    r = _row(title="終わった公演", start_date="2026-08-01", end_date="2026-08-20")
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "ended", "note": "終了確認"},
    ], today=date(2026, 8, 29))
    return code == 0 or f"正当な ended まで拒否した: {err}"


@check("本日が予備日の行は、終了日を過ぎていても ended にできない")
def _():
    # 元の終了日は過ぎているが、本日(8/29)が予備日として登録されている
    # ＝雨天順延等でまだ今日開催されうる。is_ended() と同じくここでも「未終了」扱いにする
    r = _row(title="順延ありの公演", start_date="2026-08-25", end_date="2026-08-25",
             backup_date="2026-08-29")
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "ended", "note": "終了確認"},
    ], today=date(2026, 8, 29))
    if code == 0:
        return f"予備日当日なのに ended が通ってしまった: {out}"
    return "backup_date" in err or f"期待したエラーが出ていない: {err}"


@check("日付を持たない行の ended は機械的に判定できないので拒否しない")
def _():
    r = _row(title="自由記述の公演", start_date="", end_date="", date="2026年秋ごろ")
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "ended", "note": "終了確認"},
    ], today=date(2026, 8, 29))
    return code == 0 or f"判定不能な行まで拒否した: {err}"


@check("ended の一括処分には上限がある")
def _():
    rows = [_row(title=f"公演{i}", start_date="2026-08-01", end_date="2026-08-20")
            for i in range(pr.DISPOSE_BATCH_LIMIT + 1)]
    lines = [{"uid": _uid(r), "status": "ended", "note": f"公演{i}終了確認"}
             for i, r in enumerate(rows)]
    code, out, err = _dispose(prev=rows, stdin_lines=lines, today=date(2026, 8, 29))
    if code == 0:
        return f"上限を超えても通ってしまった: {out}"
    return "ended" in err or f"上限に触れた案内が無い: {err}"


@check("上限以内なら ended をまとめて処分できる")
def _():
    rows = [_row(title=f"公演{i}", start_date="2026-08-01", end_date="2026-08-20")
            for i in range(pr.DISPOSE_BATCH_LIMIT)]
    lines = [{"uid": _uid(r), "status": "ended", "note": f"公演{i}終了確認"}
             for i, r in enumerate(rows)]
    code, out, err = _dispose(prev=rows, stdin_lines=lines, today=date(2026, 8, 29))
    return code == 0 or f"上限以内なのに拒否された: {err}"


@check("cancelled/renamed 等は上限の対象外")
def _():
    rows = [_row(title=f"公演{i}", start_date="2026-08-01", end_date="2026-08-20")
            for i in range(pr.DISPOSE_BATCH_LIMIT + 2)]
    lines = [{"uid": _uid(r), "status": "cancelled", "note": f"公演{i}は台風のため中止"}
             for i, r in enumerate(rows)]
    code, out, err = _dispose(prev=rows, stdin_lines=lines, today=date(2026, 8, 29))
    return code == 0 or f"cancelled まで上限に引っかかった: {err}"


@check("notfound は件数の上限に引っかからない（削除ではなくなったため）")
def _():
    rows = [_row(title=f"公演{i}", start_date="2026-10-01", end_date="2026-10-20")
            for i in range(pr.DISPOSE_BATCH_LIMIT + 5)]
    lines = [{"uid": _uid(r), "status": "notfound", "note": f"公演{i}確認できず"}
             for i, r in enumerate(rows)]
    capture = []
    code, out, err = _dispose(prev=rows, stdin_lines=lines, today=date(2026, 8, 29),
                               capture=capture)
    return code == 0 or f"上限に引っかかった: {err}"


@check("notfound は行を削除せず、前回値のまま書き戻す")
def _():
    r = _row(title="確認できなかった公演", start_date="2026-10-01", end_date="2026-10-20",
             onsale_label="先着受付中", onsale_end="2026-09-10")
    capture = []
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "notfound", "note": "会場ページに記載なし"},
    ], today=date(2026, 8, 29), capture=capture)
    if code != 0:
        return f"通らなかった: {err}"
    if not capture or not capture[0]:
        return "append_rows.py へ書き戻しが送られていない"
    written = [json.loads(l) for l in capture[0].splitlines() if l.strip()]
    if not any(w.get("title") == "確認できなかった公演" for w in written):
        return f"書き戻し内容に該当行が無い: {written}"
    row = next(w for w in written if w.get("title") == "確認できなかった公演")
    if row.get("onsale_label") or row.get("onsale_end"):
        return f"受付欄が空になっていない: {row}"
    return True


@check("notfound は pending に記録される（読む側は翌週の --init まで触らない）")
def _():
    r = _row(title="要再確認の公演", start_date="2026-10-01", end_date="2026-10-20")
    paths = {}
    code, out, err = _dispose(prev=[r], stdin_lines=[
        {"uid": _uid(r), "status": "notfound", "note": "確認できず"},
    ], today=date(2026, 8, 29), paths_out=paths)
    if code != 0:
        return f"通らなかった: {err}"
    pend = os.path.join(paths["prev_dir"], "lives.unverified.pending.jsonl")
    if not os.path.exists(pend):
        return "unverified.pending.jsonl が作られていない"
    if os.path.exists(os.path.join(paths["prev_dir"], "lives.unverified.jsonl")):
        return "同じ実行の棚卸しが読む側に書き込んでいる"
    with open(pend, encoding="utf-8") as f:
        unv = {json.loads(l)["uid"] for l in f if l.strip()}
    return _uid(r) in unv or f"pending に記録されていない: {unv}"


@check("似た定型文が並ぶと警告が出る（ブロックはしない）")
def _():
    rows = [_row(title=f"公演{i}", start_date="2026-10-01", end_date="2026-10-20")
            for i in range(4)]
    lines = [{"uid": _uid(r), "status": "notfound", "note": "詳細確認できず"}
             for r in rows]
    code, out, err = _dispose(prev=rows, stdin_lines=lines, today=date(2026, 8, 29))
    if code != 0:
        return f"警告のはずがブロックされた: {err}"
    return "WARNING" in err or f"似た理由文への警告が出ていない: {err}"


@check("消滅の処分は、いまのCSVからその行を取り除く")
def _():
    # 収集手順が「先に前回行を書き戻してから調査を上積みする」順序になると、
    # 処分を記録するだけでは中止になった催しが公開され続ける。
    row = _row(title="中止になった公演", venue="会場A", start_date="2026-12-01",
               end_date="2026-12-01")
    keep = _row(title="続いている公演", venue="会場B", start_date="2026-12-02",
                end_date="2026-12-02")
    tmp = {}
    code, out, err = _dispose([row, keep],
                              [{"uid": pr.row_uid("lives.csv", row),
                                "status": "cancelled", "note": "中止を確認した"}],
                              paths_out=tmp, current=[row, keep])
    if code != 0:
        return f"落ちた: {err[:120]}"
    with open(os.path.join(tmp["tmp"], "lives.csv"), newline="", encoding="utf-8") as f:
        now = list(csv.DictReader(f))
    titles = [r["title"] for r in now]
    return titles == ["続いている公演"] or f"残った行が違う: {titles}"


@check("notfound の処分では、いまのCSVから行を取り除かない")
def _():
    row = _row(title="確認できなかった公演", venue="会場A", start_date="2026-12-01",
               end_date="2026-12-01")
    tmp = {}
    code, out, err = _dispose([row],
                              [{"uid": pr.row_uid("lives.csv", row),
                                "status": "notfound", "note": "情報源に辿り着けなかった"}],
                              paths_out=tmp, current=[row])
    if code != 0:
        return f"落ちた: {err[:120]}"
    with open(os.path.join(tmp["tmp"], "lives.csv"), newline="", encoding="utf-8") as f:
        now = list(csv.DictReader(f))
    return len(now) == 1 or f"notfound の行が消えた: {len(now)}行"


@check("いまのCSVにその行が無くても落ちない（従来の順序）")
def _():
    row = _row(title="中止になった公演", venue="会場A", start_date="2026-12-01",
               end_date="2026-12-01")
    code, out, err = _dispose([row],
                              [{"uid": pr.row_uid("lives.csv", row),
                                "status": "cancelled", "note": "中止を確認した"}])
    return code == 0 or f"落ちた: {err[:150]}"


@check("削除が失敗したら、処分の記録はまだ書かれていない（再実行で安全に復旧できる）")
def _():
    row = _row(title="中止になった公演", venue="会場A", start_date="2026-12-01",
               end_date="2026-12-01")
    tmp = {}
    orig = pr._drop_rows_from_current
    def boom(name, uids):
        raise OSError("模擬的なディスク書き込み失敗")
    pr._drop_rows_from_current = boom
    try:
        code, out, err = _dispose([row],
                                  [{"uid": pr.row_uid("lives.csv", row),
                                    "status": "cancelled", "note": "中止を確認した"}],
                                  paths_out=tmp, current=[row])
    finally:
        pr._drop_rows_from_current = orig
    if code == 0:
        return "削除の失敗を検知できていない（exit=0で終わった）"
    disp_path = os.path.join(tmp["prev_dir"], "lives.dispositions.jsonl")
    if os.path.exists(disp_path) and open(disp_path, encoding="utf-8").read().strip():
        return "削除が失敗したのに処分が記録されてしまった（不整合が残る）"
    return True


@check("削除成功後は、処分が正しく記録される（順序を変えても壊れていない）")
def _():
    row = _row(title="中止になった公演", venue="会場A", start_date="2026-12-01",
               end_date="2026-12-01")
    tmp = {}
    code, out, err = _dispose([row],
                              [{"uid": pr.row_uid("lives.csv", row),
                                "status": "cancelled", "note": "中止を確認した"}],
                              paths_out=tmp, current=[row])
    if code != 0:
        return f"落ちた: {err[:120]}"
    disp_path = os.path.join(tmp["prev_dir"], "lives.dispositions.jsonl")
    content = open(disp_path, encoding="utf-8").read() if os.path.exists(disp_path) else ""
    return "cancelled" in content or f"処分が記録されていない: {content!r}"


def main():
    fails = 0
    for name, fn in CHECKS:
        try:
            got = fn()
        except Exception as e:                                # noqa: BLE001
            got = f"{type(e).__name__}: {e}"
        if got is not True:
            print(f"✗ {name}\n    {got}")
            fails += 1
    print(f"\n{len(CHECKS) - fails}/{len(CHECKS)} 件が期待どおり")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
