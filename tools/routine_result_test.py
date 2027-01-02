#!/usr/bin/env python3
"""`tools/routine_result.py` の検証（ネットワーク不要）。

    python3 tools/routine_result_test.py

一時ディレクトリを相手にする（リポジトリの data/ と .claude/logs/ には触れない）。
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

import budget                     # noqa: E402
import prev_rows as pr            # noqa: E402
import routine_result as rr       # noqa: E402

CHECKS = []


def check(name):
    def deco(fn):
        CHECKS.append((name, fn))
        return fn
    return deco


COLUMNS = pr.EXPECTED_HEADERS["events.csv"]


def row(title, pref="東京", **kw):
    r = {c: "" for c in COLUMNS}
    r.update(title=title, pref=pref, venue=f"{title}の会場", start_date="2099-06-01",
             end_date="2099-06-30")
    r.update(kw)
    return r


class Box:
    """結果の置き場所・data/・利用率の記録を、一時ディレクトリへ差し替える。"""

    def __init__(self, rows):
        self.rows = rows

    def __enter__(self):
        tmp = tempfile.mkdtemp(prefix="routine_result_test_")
        self.data = os.path.join(tmp, "data")
        self.prev = os.path.join(self.data, ".prev")
        os.makedirs(self.prev)
        self.orig = (rr.ROOT, rr.RESULT_DIR, rr.PLANNED, pr.DATA, pr.PREV,
                     budget.STATE_DIR, budget.RATELIMIT, budget.RATELIMIT_RUN,
                     budget.RATELIMIT_HISTORY)
        rr.ROOT = tmp
        rr.RESULT_DIR = os.path.join(tmp, "result")
        rr.PLANNED = os.path.join(self.data, ".run", "result-planned.json")
        pr.DATA, pr.PREV = self.data, self.prev
        budget.STATE_DIR = os.path.join(self.data, ".run")
        budget.RATELIMIT = os.path.join(budget.STATE_DIR, "ratelimit.json")
        budget.RATELIMIT_RUN = os.path.join(budget.STATE_DIR, "ratelimit-run.json")
        budget.RATELIMIT_HISTORY = os.path.join(budget.STATE_DIR, "ratelimit-history.jsonl")
        self.write(self.rows)
        return self

    def __exit__(self, *exc):
        (rr.ROOT, rr.RESULT_DIR, rr.PLANNED, pr.DATA, pr.PREV, budget.STATE_DIR,
         budget.RATELIMIT, budget.RATELIMIT_RUN, budget.RATELIMIT_HISTORY) = self.orig
        return False

    def write(self, rows):
        with open(os.path.join(self.data, "events.csv"), "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS)
            w.writeheader()
            w.writerows(rows)

    def pending(self, rows):
        with open(pr.unverified_pending_path("events.csv"), "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps({"uid": uid(r), "title": r["title"]}, ensure_ascii=False) + "\n")

    def meter(self, h5, d7):
        os.makedirs(budget.STATE_DIR, exist_ok=True)
        budget.record_sample({"five_hour": {"u": h5, "reset": 4000000000},
                              "seven_day": {"u": d7, "reset": 4000000000}, "status": "allowed"},
                             "test")

    def run(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            rr.main(list(argv))
        return out.getvalue()

    def start(self, *extra):
        self.run("start", "--run-id", "9", "--attempt", "1", "--skill", "kanto-event-collector",
                 *extra)

    def finish(self, *extra):
        self.run("finish", "--run-id", "9", "--attempt", "1", *extra)

    def result(self):
        return rr.read_json(rr.result_path("9", 1))


def uid(r):
    return pr.row_uid("events.csv", r)


def urgent(title, **kw):
    """tier A になる行（出演者がいる）。"""
    return row(title, guests="出演者", **kw)


def expect(res, **want):
    bad = {k: res.get(k) for k, v in want.items() if res.get(k) != v}
    return True if not bad else f"値が違う: {bad}（期待 {want}）"


@check("start は started・failed・unknown で書き、tier A の行数を planned にする")
def _():
    with Box([urgent("甲"), row("乙"), urgent("終わった催し", start_date="2000-01-01",
                                              end_date="2000-01-02")]) as b:
        b.start()
        return expect(b.result(), state="started", outcome="failed", reason="unknown",
                      dataset="events", planned=1, workflow="weekly-collect", v=1, test=False)


@check("pending にだけある notfound の行が planned に入る（書き込みはしない）")
def _():
    a, b_ = urgent("甲"), row("乙")
    with Box([a, b_]) as b:
        b.pending([b_])
        with open(pr.disposition_path("events.csv"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"uid": uid(b_), "status": "notfound"}) + "\n")
        before = sorted(os.listdir(b.prev))
        b.start()
        if sorted(os.listdir(b.prev)) != before:
            return f".prev を書き換えた: {os.listdir(b.prev)}"
        return expect(b.result(), planned=2)


@check("コミットした回: carried は未確認の行、missed はそのうち予定の行、by_pref は県ごと")
def _():
    a, c, d = urgent("甲"), row("丙", pref="千葉"), row("丁", pref="")
    with Box([a, urgent("乙"), urgent("戊"), c, d]) as b:
        b.start()
        b.pending([a, c])
        b.finish("--committed", "1")
        res = b.result()
        got = expect(res, outcome="ok", reason="none", rows=5, carried=2, missed=1, planned=3)
        if got is not True:
            return got
        want = {"東京": {"rows": 3, "carried": 1}, "千葉": {"rows": 1, "carried": 1},
                "-": {"rows": 1, "carried": 0}}
        return res["by_pref"] == want or f"by_pref: {res['by_pref']}"


@check("予定の行の半分以上が残れば partial・none。割合は RESULT_PARTIAL_RATIO で変わる")
def _():
    a, c = urgent("甲"), urgent("乙")
    with Box([a, c]) as b:
        b.start()
        b.pending([a])
        b.finish("--committed", "1")
        got = expect(b.result(), outcome="partial", reason="none")
        if got is not True:
            return got
        os.environ["RESULT_PARTIAL_RATIO"] = "0.6"
        try:
            b.finish("--committed", "1")
        finally:
            del os.environ["RESULT_PARTIAL_RATIO"]
        return expect(b.result(), outcome="ok", reason="none")


@check("利用枠の線に達して予定の行が残れば partial・quota_5h / quota_7d")
def _():
    a = urgent("甲")
    with Box([a] + [urgent(f"他{i}") for i in range(5)]) as b:
        b.start()
        b.pending([a])
        b.meter(0.82, 0.10)
        b.finish("--committed", "1")
        got = expect(b.result(), outcome="partial", reason="quota_5h")
        if got is not True:
            return got
        if b.result()["usage"]["end"] != {"h5": 82, "d7": 10}:
            return f"usage.end: {b.result()['usage']}"
        b.meter(0.10, 0.96)
        b.finish("--committed", "1")
        return expect(b.result(), outcome="partial", reason="quota_7d")


@check("開始より前に測った利用率は使わない")
def _():
    with Box([urgent("甲")]) as b:
        b.meter(0.99, 0.99)
        budget._write_json(budget.RATELIMIT_RUN,
                           {"start": budget.meter(), "at": 1000.0, "skill": ""})
        budget._write_json(budget.RATELIMIT, dict(budget.meter(), at=1000.0))
        b.start()
        b.finish("--committed", "1")
        res = b.result()
        return res["usage"] == {"start": None, "end": None} or f"usage: {res['usage']}"


@check("コミットできなかった回は failed で、missed=planned・carried=rows")
def _():
    with Box([urgent("甲"), row("乙")]) as b:
        b.start()
        b.finish("--reason", "push_failed")
        res = b.result()
        got = expect(res, outcome="failed", reason="push_failed", planned=1, missed=1, rows=2,
                     carried=2, state="finished")
        return got if got is not True else \
            res["by_pref"] == {"東京": {"rows": 2, "carried": 2}} or f"{res['by_pref']}"


@check("変更の無い回は failed・unknown、一覧に無い理由は unknown")
def _():
    with Box([urgent("甲")]) as b:
        b.start()
        b.finish()
        got = expect(b.result(), outcome="failed", reason="unknown")
        if got is not True:
            return got
        b.finish("--reason", "こんにちは")
        return expect(b.result(), reason="unknown")


@check("session_error と no_research は、利用枠の線を越えていれば quota に置き換える")
def _():
    with Box([urgent("甲")]) as b:
        b.start()
        b.meter(0.81, 0.10)
        b.finish("--reason", "session_error")
        got = expect(b.result(), reason="quota_5h")
        if got is not True:
            return got
        if b.run("reason", "--reason", "no_research").strip() != "quota_5h":
            return "reason の置き換えが違う"
        b.meter(0.10, 0.10)
        b.finish("--reason", "no_research")
        if b.run("reason", "--reason", "verify_failed").strip() != "verify_failed":
            return "関係ない理由を置き換えた"
        return expect(b.result(), reason="no_research")


@check("--outcome paused はそのまま paused になる")
def _():
    with Box([urgent("甲")]) as b:
        b.start()
        b.finish("--outcome", "paused", "--reason", "timeout")
        return expect(b.result(), outcome="paused", reason="timeout", missed=1)


@check("push しない回は test が true")
def _():
    with Box([urgent("甲")]) as b:
        b.start("--test")
        b.finish("--committed", "1", "--test")
        return expect(b.result(), test=True, outcome="ok")


@check("ロック中で、データの種類が分からなければ書かない")
def _():
    with Box([]) as b:
        b.run("finish", "--run-id", "9", "--attempt", "1", "--reason", "lock_busy",
              "--skill", "nazo")
        return b.result() is None or "書いてしまった"


@check("start を呼んでいなくても finish は新しく書く")
def _():
    with Box([urgent("甲")]) as b:
        b.run("finish", "--run-id", "9", "--attempt", "1", "--workflow", "routine-repair",
              "--outcome", "noop", "--reason", "none")
        return expect(b.result(), workflow="routine-repair", outcome="noop", planned=None,
                      rows=None)


@check("曜日の対応表からデータの種類を引く（定期でない曜日は None）")
def _():
    got = [rr.schedule_dataset(d) for d in range(1, 8)]
    want = [None, None, "events", "movies", "lives", None, None]
    return got == want or f"{got}"


@check("usage.json は費用・ターン数・親子の内訳を数だけで持つ")
def _():
    with Box([urgent("甲")]) as b:
        b.start()
        dump = os.path.join(rr.ROOT, "budget.json")
        tokens = {"parent": {"output": 5, "note": "文章"}, "subagents": {"output": 7}, "count": 2,
                  "worst_subagent": {"turns": 60}, "capped": 1, "sub_turns": 63, "files": 3}
        rr.write_json(dump, {"totals": {"search": 4, "fetch": 9}, "tokens": tokens,
                             "ratelimit": {"status": "allowed"}})
        budget.note_fetch("https://a.example/")
        budget.note_fetch("https://a.example/")
        b.run("usage", "--run-id", "9", "--attempt", "1", "--skill", "kanto-event-collector",
              "--budget", dump, "--cost", "12.5", "--turns", "abc")
        got = rr.read_json(rr.result_path("9", 1)[:-5] + ".usage.json")
        want = {"v": 1, "run_id": "9", "attempt": 1, "dataset": "events",
                "cost_usd": 12.5, "turns": None, "capped": 1, "sub_turns": 63, "search": 4,
                "fetch": 9, "fetch_dup": 1,
                "tokens": {"parent": {"output": 5}, "subagents": {"output": 7}, "count": 2,
                           "worst_subagent": {"turns": 60}}}
        return expect(got, **want)


@check("計測できなかった回の usage.json は、取れない値が null")
def _():
    with Box([urgent("甲")]) as b:
        b.run("usage", "--run-id", "9", "--attempt", "1", "--skill", "kanto-live-collector",
              "--budget", os.path.join(rr.ROOT, "無い.json"))
        got = rr.read_json(rr.result_path("9", 1)[:-5] + ".usage.json")
        return expect(got, dataset="lives", cost_usd=None, tokens=None, search=None, fetch_dup=0)


@check("detail はモデルと effort。一覧に無いモデルは other、設定が無ければ unknown")
def _():
    with Box([urgent("甲")]) as b:
        orig = os.environ.get("CLAUDE_CONFIG_DIR")
        os.environ["CLAUDE_CONFIG_DIR"] = rr.ROOT
        try:
            b.start()
            args = ("--committed", "1", "--model", "claude-x", "--subagent-model", "inherit",
                    "--cost", "3.5", "--turns", "42")
            b.finish(*args)
            got = expect(b.result(), cost_usd=3.5, turns=42,
                         detail={"model": "other", "subagent_model": "inherit",
                                 "effort": "unknown"})
            if got is not True:
                return got
            rr.write_json(os.path.join(rr.ROOT, "settings.json"), {"effortLevel": "xhigh"})
            b.finish(*args)
            if b.result()["detail"]["effort"] != "xhigh":
                return f"effort: {b.result()['detail']}"
        finally:
            if orig is None:
                del os.environ["CLAUDE_CONFIG_DIR"]
            else:
                os.environ["CLAUDE_CONFIG_DIR"] = orig
        b.start()
        b.finish("--reason", "env")
        return expect(b.result(), detail={}, cost_usd=None)


def main():
    fails = 0
    for name, fn in CHECKS:
        try:
            got = fn()
        except Exception as e:                                # noqa: BLE001
            got = f"{type(e).__name__}: {e}"
        if got is True:
            print(f"✓ {name}")
        else:
            print(f"✗ {name}\n    {got}")
            fails += 1
    print(f"\n{len(CHECKS) - fails}/{len(CHECKS)} 件が期待どおり")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
