#!/usr/bin/env python3
"""回ごとの結果を1つのファイルに残す（標準ライブラリだけ）。

    python3 tools/routine_result.py start  --run-id ID --attempt N --skill S [--test]
    python3 tools/routine_result.py finish --run-id ID --attempt N [--committed 0|1]
            [--reason R] [--outcome O] [--workflow W] [--skill S] [--test]
    python3 tools/routine_result.py usage  --run-id ID --attempt N --skill S
            --budget FILE [--cost USD] [--turns N]
    python3 tools/routine_result.py reason --reason R
    python3 tools/routine_result.py line   --workflow W --run-id ID --attempt N
            [--file PATH] [--slot D] [--job-lost]
    python3 tools/routine_result.py job-lost --run-id ID --attempt N   # runner を失った回なら 0
    python3 tools/routine_result.py payload --line L --url U           # 通知の本文（JSON）

`line` は、結果を1行にして標準出力へ出す（実行の注記と通知に使う）。出さない回は何も出さない。

置き場所は `.claude/logs/result/<run_id>-<attempt>.json`（git には入れない）。
`start` は収集を始める前に state=started で書き、`finish` はどの終わり方でも
state=finished で上書きする。後始末が間に合わずに強制終了された回は started のまま残る。

**この道具の失敗で収集を止めない。** 呼び出し側（`claude-routine.sh`）は終了コードを
見て警告を残すだけで、先へ進む。中でも、計算できなかった項目は null にして、
結果（outcome と reason）は必ず書く。

このリポジトリは公開なので、入れる値は数・日時・一覧にある語だけにする（文章を入れない）。
"""

import argparse
import contextlib
import csv
import json
import os
import re
import sys
import urllib.request
from datetime import date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TOOLS)

RESULT_DIR = os.path.join(ROOT, ".claude", "logs", "result")
PLANNED = os.path.join(ROOT, "data", ".run", "result-planned.json")
SCHEDULE_FILE = os.path.join(ROOT, ".claude", "skills", "weekly-routine", "SKILL.md")

REPO = "player-one"
JST = timezone(timedelta(hours=9))

DATASETS = {"kanto-event-collector": "events",
            "kanto-movie-collector": "movies",
            "kanto-live-collector": "lives"}

OUTCOMES = ("ok", "partial", "skipped", "failed", "noop", "paused")
REASONS = ("none", "quota_5h", "quota_7d", "auth", "git_unreachable", "env", "lock_busy",
           "timeout", "session_error", "no_research", "verify_failed", "push_failed",
           "interrupted", "runner_lost", "resume_exhausted", "unknown")

PARTIAL_RATIO_DEFAULT = 0.50

WORKFLOWS = ("weekly-collect", "routine-repair")

# 結果の1行の式。受け取る側の式のうち、リポジトリ名をこのリポジトリに絞ったもの。
# 項目の形を変えるときは、受け取る側も直す。
LINE_RE = re.compile(
    r"\[(player-one)\] v=1 workflow=([a-z0-9-]{1,32}) outcome=([a-z_]{1,16}) "
    r"reason=([a-z0-9_]{1,24}) dataset=([a-z0-9-]{1,16}|-) slot=(\d{4}-\d{2}-\d{2}) "
    r"missed=(\d{1,6}/\d{1,6}|-) carried=(\d{1,6}/\d{1,6}|-) run=(\d{1,20}) "
    r"attempt=(\d{1,4})", re.ASCII)


def _warn(what, e):
    print(f"[結果] {what}を計算できませんでした: {type(e).__name__}: {e}", file=sys.stderr)


def _now():
    return datetime.now(JST)


def _iso(epoch):
    if not isinstance(epoch, (int, float)):
        return None
    return datetime.fromtimestamp(epoch, JST).isoformat(timespec="seconds")


def result_path(run_id, attempt):
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", str(run_id))
    return os.path.join(RESULT_DIR, f"{safe}-{int(attempt)}.json")


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            obj = json.load(f)
    except (OSError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def write_json(path, obj):
    """一時ファイルに書いてから置き換える（途中で止まっても壊れたファイルを残さない）。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, path)


def _blank(run_id, attempt, workflow="weekly-collect"):
    return {
        "v": 1, "repo": REPO, "run_id": str(run_id), "attempt": int(attempt),
        "workflow": workflow, "dataset": None, "slot": _now().date().isoformat(),
        "state": "started", "outcome": "failed", "reason": "unknown",
        "planned": None, "missed": None, "rows": None, "carried": None,
        "detail": {}, "by_pref": None,
        "usage": {"start": None, "end": None},
        "preflight": {"verdict": "run", "why": "none"},
        "cost_usd": None, "turns": None, "started_at": None, "finished_at": None,
        "test": False,
    }


def schedule_dataset(weekday):
    """曜日番号（1〜7）の定期の回が集めるデータの種類。定期の曜日でなければ None。"""
    try:
        with open(SCHEDULE_FILE, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return None
    inside = False
    for line in text.splitlines():
        t = line.strip()
        if t == "```schedule":
            inside = True
        elif inside and t.startswith("```"):
            break
        elif inside:
            cols = t.split()
            if len(cols) >= 2 and cols[0] == str(weekday):
                return DATASETS.get(cols[1])
    return None


def read_rows(dataset):
    with open(os.path.join(ROOT, "data", f"{dataset}.csv"), newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


# ---------------------------------------------------------------- start

def planned_uids(dataset, today):
    """開始時点で最優先（tier A）の行の uid。終了日を過ぎた行は除く。

    前回の未確認行は、この時点ではまだ「書く側」の記録（pending）にある。読む側へ移るのは
    今回の `append_rows.py --init` のときなので、同じ計算を書き込まずに行い、
    `--worklist` と同じ「上げるだけ」の引き上げをする。
    """
    import prev_rows as pr
    name = f"{dataset}.csv"
    rows = read_rows(dataset)
    kept = {}
    try:
        kept = {o["uid"]: o for o in pr.rotated_unverified(name, rows, today)}
    except (OSError, ValueError, KeyError) as e:
        _warn("前回の未確認行の引き上げ", e)
    uids = []
    for r in rows:
        if pr.is_ended(name, r, today):
            continue
        u = pr.row_uid(name, r)
        tier, _ = pr.tier_of(name, r, today)
        k = (kept.get(u) or {}).get("tier")
        if k in ("A", "B", "C") and k < tier:
            tier = k
        if tier == "A":
            uids.append(u)
    return sorted(set(uids))


def start(args):
    res = _blank(args.run_id, args.attempt, args.workflow)
    res["dataset"] = DATASETS.get(args.skill)
    res["started_at"] = _now().isoformat(timespec="seconds")
    res["test"] = bool(args.test)
    path = result_path(args.run_id, args.attempt)
    write_json(path, res)
    # ここから先が失敗しても、started のファイルは残っている
    with contextlib.suppress(OSError):
        os.remove(PLANNED)
    if res["dataset"]:
        try:
            uids = planned_uids(res["dataset"], date.fromisoformat(res["slot"]))
            write_json(PLANNED, {"run_id": res["run_id"], "attempt": res["attempt"], "uids": uids})
            res["planned"] = len(uids)
            write_json(path, res)
        except Exception as e:                               # noqa: BLE001
            _warn("予定の行数", e)
    return 0


# ---------------------------------------------------------------- usage

MODELS = ("haiku", "sonnet", "opus", "inherit")
EFFORTS = ("low", "medium", "high", "xhigh", "max")


def _number(v, cast=float):
    """数として読めなければ None（公開の記録に文章が混ざらないようにする）。"""
    try:
        n = cast(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return n if n == n and n not in (float("inf"), float("-inf")) else None


def _numbers(obj):
    """入れ子の辞書から、数の値だけを残す。"""
    if isinstance(obj, dict):
        out = {k: _numbers(v) for k, v in obj.items()}
        return {k: v for k, v in out.items() if v is not None}
    return obj if isinstance(obj, (int, float)) else None


def effort_level():
    """runner のユーザー設定の effortLevel。読めなければ unknown。"""
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    v = (read_json(os.path.join(base, "settings.json")) or {}).get("effortLevel")
    return v if v in EFFORTS else "unknown"


def detail(args):
    """実行時の設定。モデルが決まる前に終わった回は空。"""
    if not args.model:
        return {}
    known = lambda v: v if v in MODELS else "other"          # noqa: E731
    return {"model": known(args.model), "subagent_model": known(args.subagent_model),
            "effort": args.effort if args.effort in EFFORTS else effort_level()}


def usage(args):
    """費用・ターン数・親と子の内訳を `<run_id>-<attempt>.usage.json` に書く（数だけ）。"""
    import budget
    base = read_json(result_path(args.run_id, args.attempt)) or {}
    st = read_json(args.budget) or {}
    tk = st.get("tokens") if isinstance(st.get("tokens"), dict) else {}
    totals = st.get("totals") if isinstance(st.get("totals"), dict) else {}
    tokens = {k: tk.get(k) for k in ("parent", "subagents", "count", "worst_subagent")}
    out = {
        "v": 1, "run_id": str(args.run_id), "attempt": int(args.attempt),
        "dataset": base.get("dataset") or DATASETS.get(args.skill),
        "slot": base.get("slot") or _now().date().isoformat(),
        "cost_usd": _number(args.cost), "turns": _number(args.turns, int),
        "tokens": _numbers(tokens) if tk else None,
        "capped": _number(tk.get("capped"), int), "sub_turns": _number(tk.get("sub_turns"), int),
        "search": _number(totals.get("search"), int), "fetch": _number(totals.get("fetch"), int),
        "fetch_dup": budget.fetch_dup(),
    }
    write_json(result_path(args.run_id, args.attempt)[:-len(".json")] + ".usage.json", out)
    return 0


# ---------------------------------------------------------------- finish

def _window_u(sample, name):
    w = (sample or {}).get(name)
    if isinstance(w, dict) and isinstance(w.get("u"), (int, float)):
        return w["u"]
    return None


def _usage(sample, resets):
    if not isinstance(sample, dict):
        return None
    out = {}
    for short, name in (("h5", "five_hour"), ("d7", "seven_day")):
        u = _window_u(sample, name)
        out[short] = None if u is None else int(round(u * 100))
    if resets:
        for short, name in (("reset5", "five_hour"), ("reset7", "seven_day")):
            out[short] = _iso((sample.get(name) or {}).get("reset"))
    return out


def _fresh(sample, since):
    """この回の開始より後に測った標本だけを返す（前の回の値が残るため）。"""
    if isinstance(sample, dict) and isinstance(sample.get("at"), (int, float)) \
            and since is not None and sample["at"] >= since:
        return sample
    return None


def _samples(since):
    """(開始時の標本, 終了時の標本)。"""
    import budget
    run = read_json(budget.RATELIMIT_RUN) or {}
    first = run.get("start") if _fresh({"at": run.get("at")}, since) else None
    return first, _fresh(budget.meter(max_age=600), since)


def quota_reason(sample):
    """利用率が線以上なら quota_5h か quota_7d。どちらでもなければ None。"""
    if not sample:
        return None
    import budget
    five = _window_u(sample, "five_hour")
    if five is not None and five >= budget.FIVE_HOUR_NO_NEW_WAVE:
        return "quota_5h"
    seven = _window_u(sample, "seven_day")
    if seven is not None and seven >= budget.seven_day_line(sample)[0]:
        return "quota_7d"
    return None


def partial_ratio():
    try:
        v = float(os.environ.get("RESULT_PARTIAL_RATIO", ""))
    except ValueError:
        return PARTIAL_RATIO_DEFAULT
    return v if v > 0 else PARTIAL_RATIO_DEFAULT


def _by_pref(rows, uid_of, carried):
    out = {}
    for r in rows:
        slot = out.setdefault((r.get("pref") or "").strip() or "-", {"rows": 0, "carried": 0})
        slot["rows"] += 1
        if uid_of(r) in carried:
            slot["carried"] += 1
    return out


def _count(res, committed):
    """rows・carried・missed・by_pref を埋める。"""
    import prev_rows as pr
    name = f"{res['dataset']}.csv"
    rows = read_rows(res["dataset"])
    res["rows"] = len(rows)
    if not committed:
        # コミットできなかった回は、予定していた行がすべて前回のまま残る
        res["missed"] = res["planned"]
        res["carried"] = len(rows)
        res["by_pref"] = _by_pref(rows, lambda r: True, {True})
        return
    pending = pr.load_unverified_pending(name)
    here = {pr.row_uid(name, r) for r in rows}
    carried = here & pending
    res["carried"] = len(carried)
    res["by_pref"] = _by_pref(rows, lambda r: pr.row_uid(name, r), carried)
    planned = read_json(PLANNED) or {}
    if planned.get("run_id") == res["run_id"] and planned.get("attempt") == res["attempt"]:
        res["missed"] = len(carried & set(planned.get("uids") or []))


def finish_repair(args):
    """修復の回。start が無いので、この1回で新しいファイルを書く。

    データの種類・回の日付・test は、直した対象の収集の結果ファイルから写す。
    """
    res = _blank(args.run_id, args.attempt, "routine-repair")
    outcome = args.outcome if args.outcome in OUTCOMES else "failed"
    reason = args.reason if args.reason in REASONS else "unknown"
    src = None
    source = args.from_run if args.from_run.isdigit() else ""
    attempt = _number(args.from_attempt, int) or 1
    if source:
        src = read_json(result_path(source, attempt))
    if src:
        res["test"] = src.get("test") is True
        if outcome != "noop":
            if src.get("dataset") in DATASETS.values():
                res["dataset"] = src["dataset"]
            res["slot"] = _date(src.get("slot")) or res["slot"]
    if source and outcome != "noop":
        res["from_run"], res["from_attempt"] = source, attempt
    if args.test:
        res["test"] = True
    res.update(state="finished", outcome=outcome, reason=reason,
               finished_at=_now().isoformat(timespec="seconds"))
    write_json(result_path(args.run_id, args.attempt), res)
    print(f"run={res['run_id']} attempt={res['attempt']} outcome={outcome} reason={reason}")
    return 0


def finish(args):
    if args.workflow == "routine-repair":
        return finish_repair(args)
    path = result_path(args.run_id, args.attempt)
    res = read_json(path)
    fresh_file = res is None
    if fresh_file:
        res = _blank(args.run_id, args.attempt, args.workflow)
        res["dataset"] = DATASETS.get(args.skill)
        if args.reason == "lock_busy" and res["dataset"] is None and not args.skill:
            res["dataset"] = schedule_dataset(_now().isoweekday())
        # ロック中で実行しなかった回に、データの種類が分からなければ書かない
        if args.reason == "lock_busy" and res["dataset"] is None:
            return 0
    res["workflow"] = args.workflow
    for key, value in (("cost_usd", _number(args.cost)), ("turns", _number(args.turns, int))):
        if value is not None:
            res[key] = value
    try:
        res["detail"] = detail(args) or res.get("detail") or {}
    except Exception as e:                                   # noqa: BLE001
        _warn("実行時の設定", e)
    if args.test:
        res["test"] = True

    committed = args.committed == 1
    reason = args.reason or ("none" if committed else "unknown")
    if reason not in REASONS:
        reason = "unknown"

    since = None
    with contextlib.suppress(TypeError, ValueError):
        since = datetime.fromisoformat(res["started_at"]).timestamp()
    first = last = None
    try:
        first, last = _samples(since)
        res["usage"] = {"start": _usage(first, True), "end": _usage(last, False)}
    except Exception as e:                                   # noqa: BLE001
        _warn("利用率", e)

    if reason in ("session_error", "no_research"):
        try:
            reason = quota_reason(last) or reason
        except Exception as e:                               # noqa: BLE001
            _warn("利用枠の理由", e)

    if reason == "lock_busy":
        outcome = "skipped"
    elif args.outcome:
        outcome = args.outcome if args.outcome in OUTCOMES else "failed"
    else:
        outcome = "ok" if committed else "failed"

    if reason == "lock_busy" or outcome == "noop":
        for k in ("planned", "missed", "rows", "carried", "by_pref", "started_at"):
            res[k] = None
        res["usage"] = {"start": None, "end": None}
    elif res["dataset"] and not fresh_file:
        try:
            _count(res, committed and outcome == "ok")
        except Exception as e:                               # noqa: BLE001
            _warn("行数", e)

    if outcome == "ok" and committed:
        # 一部だけ: (a) 利用枠の線に達して、予定の行が残った (b) 予定の行の多くが残った
        try:
            quota = quota_reason(last)
        except Exception as e:                               # noqa: BLE001
            quota = None
            _warn("利用枠の線", e)
        missed, planned = res["missed"], res["planned"]
        if quota and missed:
            outcome, reason = "partial", quota
        elif planned and missed is not None and missed / planned >= partial_ratio():
            outcome, reason = "partial", "none"

    res.update(state="finished", outcome=outcome, reason=reason,
               finished_at=_now().isoformat(timespec="seconds"))
    write_json(path, res)
    print(f"run={res['run_id']} attempt={res['attempt']} outcome={outcome} reason={reason}")
    return 0


# ---------------------------------------------------------------- line

def _date(v):
    if isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v, re.ASCII):
        with contextlib.suppress(ValueError):
            date.fromisoformat(v)
            return v
    return None


def _fraction(n, m):
    if all(type(x) is int and 0 <= x <= 999999 for x in (n, m)):
        return f"{n}/{m}"
    return "-"


def build_line(res, workflow, run_id, attempt, slot=None, job_lost=False):
    """結果の1行。出さない回（動作確認・Actions の外で動かした回）は空文字列。"""
    res = res if isinstance(res, dict) else None
    if res and res.get("test") is True:
        return ""
    state = res.get("state") if res else None
    day = _date(res.get("slot") if res else None) or _date(slot) or _now().date().isoformat()
    missed = carried = "-"
    if state == "finished":
        outcome = res.get("outcome") if res.get("outcome") in OUTCOMES else "unknown"
        reason = res.get("reason") if res.get("reason") in REASONS else "unknown"
        dataset = res.get("dataset") if res.get("dataset") in DATASETS.values() else "-"
        missed = _fraction(res.get("missed"), res.get("planned"))
        carried = _fraction(res.get("carried"), res.get("rows"))
    else:
        # 後始末が間に合わなかった回と、結果ファイルの無い回
        outcome = "unknown"
        reason = "runner_lost" if job_lost else \
            "interrupted" if state == "started" else "unknown"
        dataset = schedule_dataset(date.fromisoformat(day).isoweekday()) or "-"
    text = (f"[{REPO}] v=1 workflow={workflow} outcome={outcome} reason={reason} "
            f"dataset={dataset} slot={day} missed={missed} carried={carried} "
            f"run={run_id} attempt={attempt}")
    return text if LINE_RE.fullmatch(text) else ""


def line(args):
    res = read_json(args.file or result_path(args.run_id, args.attempt))
    text = build_line(res, args.workflow, args.run_id, args.attempt, args.slot, args.job_lost)
    if text:
        print(text)
    return 0


# ---------------------------------------------------------------- job-lost

def _github(path):
    """GitHub の REST API を読む（gh の無い機械でも動くように urllib で呼ぶ）。"""
    base = os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
               "User-Agent": "player-one-routine-result"}
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    url = f"{base}/repos/{os.environ['GITHUB_REPOSITORY']}/{path}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=20) as res:
        return json.load(res)


def jobs_lost(jobs, annotations):
    """runner を失って後始末ができなかったジョブがあれば True。

    `annotations(job_id)` は注記の一覧を返す。読めないときは steps だけで決める。
    """
    for job in jobs:
        if job.get("conclusion") == "skipped":
            continue
        # runner が割り当てられないまま取り消された回は、runner を失ったのではない
        if not job.get("steps") and not (job.get("conclusion") == "cancelled"
                                         and not job.get("runner_name")):
            return True
        try:
            notes = annotations(job.get("id"))
            if any("lost communication" in str(n.get("message", "")) for n in notes):
                return True
        except Exception as e:                               # noqa: BLE001
            _warn("注記", e)
    return False


def job_lost(args):
    """終了コード 0 は「runner を失った」。分からないときは 1。"""
    try:
        run = int(args.run_id)
        jobs = _github(f"actions/runs/{run}/attempts/{args.attempt}/jobs?per_page=100")["jobs"]
        lost = jobs_lost(jobs, lambda i: _github(f"check-runs/{int(i)}/annotations"))
    except Exception as e:                                   # noqa: BLE001
        _warn("ジョブの状態", e)
        return 1
    return 0 if lost else 1


# ---------------------------------------------------------------- payload

OUTCOME_WORDS = {"ok": "成功", "partial": "一部だけ", "skipped": "見送り", "failed": "失敗",
                 "noop": "修復なし", "paused": "途中で停止・続きを自動で実行"}
DATASET_WORDS = {"events": "イベント", "movies": "映画", "lives": "ライブ"}


def build_payload(text, url):
    """Slack の Incoming Webhook に送る本文。text は1行そのまま。"""
    m = LINE_RE.fullmatch(text)
    if not m:
        raise SystemExit("ERROR: 1行の形が違うため、本文を作りません")
    _, workflow, outcome, _, dataset, slot = m.groups()[:6]
    title = "自動修復" if workflow == "routine-repair" else "週次収集"
    words = (f"{title}の結果: {OUTCOME_WORDS.get(outcome, '不明')}\n"
             f"データ: {DATASET_WORDS.get(dataset, '不明')}\n回の日付: {slot}\n")
    elements = [{"type": "text", "text": words}]
    if url.startswith("https://github.com/"):
        elements.append({"type": "link", "url": url, "text": "実行を開く"})
    return {"text": text, "blocks": [{"type": "rich_text", "elements": [
        {"type": "rich_text_section", "elements": elements}]}]}


def payload(args):
    json.dump(build_payload(args.line, args.url), sys.stdout, ensure_ascii=False)
    print()
    return 0


def replaced_reason(args):
    """session_error・no_research を、利用枠が原因と分かれば置き換えて出す。"""
    reason = args.reason
    if reason in ("session_error", "no_research"):
        try:
            import budget
            reason = quota_reason(budget.meter(max_age=600)) or reason
        except Exception as e:                               # noqa: BLE001
            _warn("利用枠の理由", e)
    print(reason)
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(description="回の結果ファイルを書く")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("start", "finish", "usage"):
        q = sub.add_parser(name)
        q.add_argument("--run-id", required=True)
        q.add_argument("--attempt", required=True, type=int)
        q.add_argument("--workflow", default="weekly-collect")
        q.add_argument("--skill", default="")
        q.add_argument("--test", action="store_true", help="動作確認の回（push しない）")
        if name in ("finish", "usage"):
            q.add_argument("--cost", default="")
            q.add_argument("--turns", default="")
        if name == "usage":
            q.add_argument("--budget", required=True, help="budget.py --json の出力")
        if name == "finish":
            q.add_argument("--model", default="")
            q.add_argument("--subagent-model", default="")
            q.add_argument("--effort", default="")
            q.add_argument("--from-run", default="", help="修復の対象の収集の run_id")
            q.add_argument("--from-attempt", default="")
            q.add_argument("--committed", type=int, choices=(0, 1), default=0)
            q.add_argument("--reason", default="")
            q.add_argument("--outcome", default="")
    q = sub.add_parser("line")
    q.add_argument("--workflow", required=True, choices=WORKFLOWS)
    q.add_argument("--run-id", required=True)
    q.add_argument("--attempt", required=True, type=int)
    q.add_argument("--file", default="")
    q.add_argument("--slot", default="")
    q.add_argument("--job-lost", action="store_true")
    q = sub.add_parser("job-lost")
    q.add_argument("--run-id", required=True)
    q.add_argument("--attempt", required=True, type=int)
    q = sub.add_parser("payload")
    q.add_argument("--line", required=True)
    q.add_argument("--url", default="")
    q = sub.add_parser("reason")
    q.add_argument("--reason", required=True)
    args = p.parse_args(argv)
    return {"start": start, "finish": finish, "usage": usage,
            "line": line, "job-lost": job_lost, "payload": payload,
            "reason": replaced_reason}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
