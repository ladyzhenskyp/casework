"""Run every case's reference solution, verify its trap, and write the answer keys.

Writes:
  cases/cases.json      public: prompts, rules and expected result rows (sent to the browser)
  cases/solutions.json  private: reference SQL (stays on the tutor server)
"""
import glob
import hashlib
import json
import math
import re
import os
from collections import Counter
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import duckdb

from cases import CASES
from traps import IDEAS, TRAPS, UNNAMED

ROOT = Path(__file__).resolve().parent.parent
HERE = Path(__file__).resolve().parent


def connect():
    con = duckdb.connect()
    for f in sorted(glob.glob(str(ROOT / "data" / "out" / "*.parquet"))):
        con.execute(f"CREATE TABLE {os.path.basename(f)[:-8]} AS SELECT * FROM '{f}'")
    return con


def norm(v):
    """The same normalization the browser checker uses."""
    if v is None:
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, datetime):
        s = v.strftime("%Y-%m-%d %H:%M:%S")
        return s[:10] if s.endswith(" 00:00:00") else s
    if isinstance(v, date):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, (float, Decimal)):
        f = round(float(v), 2)
        return int(f) if f == int(f) else f
    return v


def run(con, sql):
    cur = con.execute(sql)
    cols = [d[0] for d in cur.description]
    return cols, [[norm(v) for v in row] for row in cur.fetchall()]


def fold(row):
    """Text compares without regard to capital letters ('Fast Lane' matches 'fast lane'),
    the same as the browser checker. Spaces still count."""
    return [v.lower() if isinstance(v, str) else v for v in row]


def same(a_rows, b_rows, ordered):
    a_rows, b_rows = [fold(r) for r in a_rows], [fold(r) for r in b_rows]
    if ordered:
        return a_rows == b_rows
    key = lambda r: json.dumps(r, sort_keys=True)
    return Counter(map(key, a_rows)) == Counter(map(key, b_rows))


def precision(rows, i):
    """Decimal places in one expected column; 2 when it holds no numbers. Same as misses.js."""
    d = None
    for r in rows:
        v = r[i]
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            s = str(int(v) if v == int(v) else v)
            d = max(d or 0, len(s.split(".")[1]) if "." in s else 0)
    return 2 if d is None else d


def fingerprint(rows, expected, in_order=False):
    """A short code for a set of rows. site/app/misses.js makes the same one from a learner's result."""
    prec = [precision(expected, i) for i in range(len(expected[0]))]

    def cell(v, d):
        if v is None:
            return "~"
        if isinstance(v, bool):
            return f"b{int(v)}"
        if isinstance(v, (int, float)):
            return f"n{math.floor(v * 10 ** d + 0.5)}"
        return "s" + str(v).lower()
    lines = ["\x1f".join(cell(v, d) for v, d in zip(r, prec)) for r in rows]
    if not in_order:
        lines.sort()
    return hashlib.sha256("\x1e".join(lines).encode()).hexdigest()[:16]


def trap_mark(cid, expected, naive, ordered):
    """What the browser needs to recognize a case's planted mistake, or {} when it has no name."""
    assert (cid in TRAPS) != (cid in UNNAMED), f"{cid}: put it in TRAPS or UNNAMED (cases/traps.py)"
    if cid in UNNAMED:
        why = UNNAMED[cid]
        assert why != "empty" or not naive, f"{cid}: its trap has rows now, so give it a name"
        assert why != "columns" or len(naive[0]) != len(expected[0]), cid
        return {}
    assert TRAPS[cid] in IDEAS, f"{cid}: unknown idea {TRAPS[cid]}"
    assert naive and len(naive[0]) == len(expected[0]), f"{cid}: this trap can't be recognized"
    # When the trap is only about sorting, the rows are right and their order is the mistake.
    order_only = ordered and same(expected, naive, False)
    return {"trap": {"idea": TRAPS[cid], "rows": len(naive), "mark": fingerprint(naive, expected, order_only)}
            | ({"order": True} if order_only else {})}


def main():
    con = connect()
    public, private = [], {}
    # case 15's prompt quotes the dashboard and real percentages
    case15 = next(c for c in CASES if c["id"] == "15")
    pct = con.execute(case15["solution"].split("SELECT CASE")[0] + """
        SELECT round(100.0 * avg(dashboard_met::INT), 1), round(100.0 * avg(real_met::INT), 1) FROM judged""").fetchone()
    print(f"case 15: dashboard {pct[0]}%  real {pct[1]}%\n")
    for c in CASES:
        cols, rows = run(con, c["solution"])
        assert cols == c["returns"], (c["id"], cols)
        assert rows, f"case {c['id']} returned no rows"
        _, naive = run(con, c["naive"])
        trap_ok = not same(rows, naive, c["ordered"])
        print(f"{c['id']} {c['title'][:38]:38s} rows={len(rows):4d}  trap changes answer: {trap_ok}")
        assert trap_ok, f"case {c['id']}: naive query gives the same answer"
        if not c["ordered"]:
            rows = sorted(rows, key=lambda r: json.dumps(r, sort_keys=True))
        prompt = c["prompt"].format(dash_pct=pct[0], real_pct=pct[1])
        public.append({k: c[k] for k in ("id", "level", "title", "rules", "returns", "ordered", "tables", "skills")}
                      | {"prompt": prompt, "expected": {"columns": cols, "rows": rows}}
                      | trap_mark(c["id"], rows, naive, c["ordered"]))
        private[c["id"]] = c["solution"].strip()
    (HERE / "cases.json").write_text(json.dumps(public, indent=1))
    (HERE / "solutions.json").write_text(json.dumps(private, indent=1))
    print(f"\nwrote cases.json ({(HERE / 'cases.json').stat().st_size:,} bytes) and solutions.json")
    build_quizzes(con)
    build_drills(con)
    build_progress(con)


def build_drills(con):
    """Run every drill's solution, check its classic mistake changes the answer, write drills.json."""
    from drills import DRILL_SETS
    out = []
    for s in DRILL_SETS:
        drills = []
        for i, d in enumerate(s["drills"], 1):
            did = f"{s['id']}{i}"
            cols, rows = run(con, d["solution"])
            assert cols == d["returns"], (did, cols)
            assert rows, f"drill {did} returned no rows"
            _, naive = run(con, d["naive"])
            assert not same(rows, naive, d["ordered"]), f"drill {did}: the mistake gives the same answer"
            print(f"drill {did:7s} {d['title'][:34]:34s} rows={len(rows):4d}  mistake rows={len(naive)}")
            if not d["ordered"]:
                rows = sorted(rows, key=lambda r: json.dumps(r, sort_keys=True))
            drills.append({"id": did, "kind": "drill", "set": s["id"], "level": s["level"]}
                          | {k: d[k] for k in ("title", "prompt", "rules", "returns", "ordered", "tables", "skills")}
                          | {"expected": {"columns": cols, "rows": rows}} | trap_mark(did, rows, naive, d["ordered"]))
        out.append({k: s[k] for k in ("id", "level", "title", "review", "intro")} | {"drills": drills})
    (HERE / "drills.json").write_text(json.dumps(out, indent=1))
    print(f"wrote drills.json ({(HERE / 'drills.json').stat().st_size:,} bytes)")


TABLE_DEF = re.compile(r"(\w+)\s*\(([^)]*)\)\s+AS\s*\(\s*VALUES", re.I)


def example_tables(con, setup):
    """The small invented tables behind a predict question, as {name, columns, rows}."""
    out = []
    for name, _ in TABLE_DEF.findall(setup):
        cols, rows = run(con, setup + f"\nSELECT * FROM {name}")
        out.append({"name": name, "columns": cols, "rows": rows})
    return out


def build_quizzes(con):
    """Verify every quiz answer that can be checked by running SQL, then write quizzes.json."""
    from quizzes import QUIZZES, TESTS, POOLS
    out = []
    for quiz in QUIZZES + TESTS + POOLS:
        qs = []
        for i, q in enumerate(quiz["questions"], 1):
            q = dict(q)
            tag = f"quiz {quiz['id']} q{i}"
            if q["type"] == "spot":
                bug = "\n".join(q["lines"])
                fixed = "\n".join(q["fixed_line"] if n == q["answer"] else l for n, l in enumerate(q["lines"], 1))
                _, bug_rows = run(con, bug)
                _, fix_rows = run(con, fixed)
                assert not same(bug_rows, fix_rows, False), f"{tag}: the bug doesn't change the result"
                print(f"{tag} spot: bug {len(bug_rows)} rows, fixed {len(fix_rows)} rows")
                del q["fixed_line"]
            elif q["type"] == "predict":
                code = q["code"]
                # The example tables come from a WITH; a question whose code has its own WITH joins on with a comma.
                sql = q["setup"] + (",\n" + code.strip()[4:] if code.strip().upper().startswith("WITH") else "\n" + code)
                cols, rows = run(con, sql)
                right = q["options"][q["answer"]]
                assert same(rows, right["rows"], q.get("ordered", False)), f"{tag}: answer option doesn't match {rows}"
                for j, opt in enumerate(q["options"]):
                    assert j == q["answer"] or not same(rows, opt["rows"], q.get("ordered", False)), f"{tag}: option {j} is also right"
                print(f"{tag} predict: verified")
                q["tables"] = example_tables(con, q["setup"])  # shown with the question, so the data is never hidden
                del q["setup"]
            elif q["type"] == "choice" and "proof" in q:
                _, rows = run(con, q["proof"]["sql"])
                assert rows == q["proof"]["expect"], f"{tag}: proof gave {rows}"
                print(f"{tag} choice: claim verified")
                del q["proof"]
            elif q["type"] == "fix":
                cols, rows = run(con, q["solution"])
                assert cols == q["returns"], (tag, cols)
                try:
                    run(con, q["broken"])
                    raise AssertionError(f"{tag}: the broken query runs")
                except duckdb.Error:
                    pass
                q["expected"] = {"columns": cols, "rows": sorted(rows, key=lambda r: json.dumps(r))}
                print(f"{tag} fix: {len(rows)} expected rows")
                q["fixed"] = q.pop("solution")  # shown in answer reviews, after the question is done
            qs.append(q)
        extra = {k: quiz[k] for k in ("kind", "size", "pass_mark") if k in quiz}
        if extra.get("kind") == "test":
            assert extra["size"] <= len(qs) and extra["pass_mark"] <= extra["size"], quiz["id"]
        out.append({k: quiz[k] for k in ("id", "level", "title", "intro")} | extra | {"questions": qs})
    (HERE / "quizzes.json").write_text(json.dumps(out, indent=1))
    print(f"wrote quizzes.json ({(HERE / 'quizzes.json').stat().st_size:,} bytes)")


def build_progress(con):
    """Check the Your progress page's lists and run its query pairs, then write progress.json."""
    from skills import CASE_SKILLS, GAME, MISTAKES, QUESTIONS, SKILLS, VAGUE
    skills = {s["id"] for s in SKILLS}
    quizzes = {q["id"]: q for q in json.loads((HERE / "quizzes.json").read_text())}
    sets = json.loads((HERE / "drills.json").read_text())
    cases = json.loads((HERE / "cases.json").read_text())
    pe = json.loads((HERE / "pe_cases.json").read_text())
    assert set(CASE_SKILLS) == {c["id"] for c in cases + pe}, "every case needs a skill"
    items = dict(CASE_SKILLS)
    for skill in SKILLS:
        for sid in skill["drills"]:
            items |= {d["id"]: skill["id"] for s in sets if s["id"] == sid for d in s["drills"]}
    left = {d["id"] for s in sets for d in s["drills"] if s["id"] != "basics"} - set(items)
    assert not left, f"drills with no skill: {left}"
    assert set(items.values()) <= skills
    assert set(QUESTIONS) == set(quizzes), "every quiz needs a line in QUESTIONS"
    questions = {}
    for qid, line in QUESTIONS.items():
        tags = [t.split(":") for t in line.split()]
        assert len(tags) == len(quizzes[qid]["questions"]), f"{qid}: one tag per question"
        assert all(t[0] in skills and (len(t) == 1 or t[1] in MISTAKES) for t in tags), qid
        for q, t in zip(quizzes[qid]["questions"], tags):  # the page looks questions up by concept
            tag = {"skill": t[0], "mistake": t[1] if len(t) > 1 else None}
            assert questions.setdefault(q["concept"], tag) == tag, f"{qid}: {q['concept']} is tagged two ways"
    assert set(IDEAS) <= set(MISTAKES), f"ideas with no words: {set(IDEAS) - set(MISTAKES)}"
    keys = [c["expected"]["rows"] for c in cases] + [d["expected"]["rows"] for s in sets for d in s["drills"]]
    for g in GAME:
        tag = f"game {g['mistake']}"
        assert g["mistake"] in MISTAKES and g["level"] in ("foundations", "bridge"), tag
        _, good = run(con, g["good"])
        assert good, f"{tag}: the right query returns nothing"
        try:
            _, bad = run(con, g["bad"])
        except duckdb.Error:
            bad = None
        assert (bad is None) == (g["bad_is"] == "error"), f"{tag}: bad_is is wrong"
        assert bad is None or not same(bad, good, True), f"{tag}: both queries give the same result"
        assert not any(len(k) and len(k[0]) == len(good[0]) and same(k, good, False) for k in keys), f"{tag}: gives away an answer"
    assert len({g["mistake"] for g in GAME}) == len(GAME)
    words = lambda d: {k: dict(zip(("title", "why", "skill"), v)) for k, v in d.items()}
    assert not set(MISTAKES) & set(VAGUE)
    (HERE / "progress.json").write_text(json.dumps({
        "skills": SKILLS, "items": items, "questions": questions, "mistakes": words(MISTAKES), "vague": words(VAGUE),
        "game": [{k: v for k, v in g.items() if k != "bad_is"} for g in GAME]}, indent=1))
    print(f"wrote progress.json: {len(GAME)} query pairs checked, {len(MISTAKES)} mistakes, {len(items)} items")


if __name__ == "__main__":
    main()
