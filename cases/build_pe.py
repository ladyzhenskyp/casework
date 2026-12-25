"""Run every private equity case's solution, verify its trap, and write the answer keys.

Writes:
  cases/pe_cases.json      public: prompts, rules and expected result rows
  cases/pe_solutions.json  private: reference SQL (gitignored, like solutions.json)
  docs/private-equity-cases.md  the briefs and a peek at each table, for review (no answers)

Run data/generate_pe.py first.
"""
import json
from pathlib import Path

import duckdb

from build import ROOT, norm, run, same, trap_mark
from pe_cases import CASES

HERE = Path(__file__).resolve().parent


def connect():
    con = duckdb.connect()
    for f in sorted((ROOT / "data" / "out" / "private_equity").glob("*.parquet")):
        con.execute(f"CREATE TABLE {f.stem} AS SELECT * FROM '{f}'")
    return con


def overall_tvpi(con, sql):
    return con.execute(f"SELECT round((sum(paid_out) + sum(value_held)) / sum(paid_in), 2) FROM ({sql})").fetchone()[0]


def check_limit_ties(con, case):
    """An ordered top-N answer must not depend on how a tie falls."""
    if "LIMIT" not in case["solution"]:
        return
    body, n = case["solution"].rsplit("LIMIT", 1)
    counts = [r[-1] for r in run(con, f"{body} LIMIT {int(n) + 1}")[1]]
    assert len(set(counts)) == len(counts), f"case {case['id']}: tie in the top rows {counts}"


# Each fix in P10, and the solution text without it. Leaving any one out must change the answer.
P10_FIXES = {
    "reversed entries": (" AND transaction_id NOT IN (SELECT reverses_id FROM transactions WHERE reverses_id IS NOT NULL)", ""),
    "old negative payouts": ("abs(amount) AS amount", "amount AS amount"),
    "repeated payouts": ("WHERE gap IS NULL OR gap > 5 ", ""),
    "missing September values": ("FROM valuations WHERE status = 'final'", "FROM valuations WHERE status = 'final' AND as_of_date = DATE '2026-09-30'"),
    "drafts": ("FROM valuations WHERE status = 'final'", "FROM valuations"),
    "corrected values": ("submitted_at DESC", "submitted_at ASC"),
    "currencies": ("l.fair_value * x.usd_rate", "l.fair_value"),
}


def check_every_fix_matters(con, case):
    _, right = run(con, case["solution"])
    for name, (old, new) in P10_FIXES.items():
        assert old in case["solution"], f"P10 fix not found: {name}"
        _, wrong = run(con, case["solution"].replace(old, new))
        assert not same(right, wrong, False), f"P10 comes out right without fixing {name}"
        print(f"     without fixing {name}: {sum(r not in right for r in wrong)} of {len(right)} funds wrong")


def cell(v):
    v = norm(v)
    return "(empty)" if v is None else f"{v:,}" if isinstance(v, (int, float)) and abs(v) >= 10000 else str(v)


def write_review(con, public):
    lines = ["# Private equity cases: briefs for review", "",
             "Ten cases on made-up data. Learners see the text below. Answers are left out on purpose, so you can still solve them.",
             "This page is written by `cases/build_pe.py`. Change the wording in `cases/pe_cases.py`.", ""]
    for c in public:
        lines += [f"## {c['id']}. {c['title']}", "", f"*{c['level'].capitalize()}. Skills: {', '.join(c['skills'])}.*", "", c["prompt"], "", "**Rules**", ""]
        lines += [f"- {r}" for r in c["rules"]]
        lines += ["", f"**Return these columns:** {', '.join(f'`{x}`' for x in c['returns'])}", "",
                  f"**Tables you'll need:** {', '.join(f'`{x}`' for x in c['tables'])}", ""]
    lines += ["# A peek at the tables", "", "The first three rows of each.", ""]
    for (t,) in con.execute("SELECT table_name FROM information_schema.tables ORDER BY 1").fetchall():
        cur = con.execute(f"SELECT * FROM {t} LIMIT 3")
        cols = [d[0] for d in cur.description]
        count_cur = con.cursor()
        rows = cur.fetchall()
        n = count_cur.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
        lines += [f"## {t} ({n:,} rows)", "", "| " + " | ".join(cols) + " |", "|" + " --- |" * len(cols)]
        lines += ["| " + " | ".join(cell(v) for v in r) + " |" for r in rows] + [""]
    (ROOT / "docs" / "private-equity-cases.md").write_text("\n".join(lines))


def main():
    con = connect()
    last = next(c for c in CASES if c["id"] == "P10")
    figures = {"draft_tvpi": overall_tvpi(con, last["naive"]), "real_tvpi": overall_tvpi(con, last["solution"])}
    print(f"P10: draft {figures['draft_tvpi']}  real {figures['real_tvpi']}\n")
    public, private = [], {}
    for c in CASES:
        cols, rows = run(con, c["solution"])
        assert cols == c["returns"], (c["id"], cols)
        assert rows, f"case {c['id']} returned no rows"
        check_limit_ties(con, c)
        _, naive = run(con, c["naive"])
        assert not same(rows, naive, c["ordered"]), f"case {c['id']}: naive query gives the same answer"
        print(f"{c['id']:4s}{c['title']:32s} rows={len(rows):3d}  trap gives {len(naive):3d} rows, and a wrong answer")
        if not c["ordered"]:
            rows = sorted(rows, key=lambda r: json.dumps(r, sort_keys=True))
        public.append({k: c[k] for k in ("id", "level", "title", "rules", "returns", "ordered", "tables", "skills")}
                      | {"prompt": c["prompt"].format(**figures), "expected": {"columns": cols, "rows": rows}}
                      | trap_mark(c["id"], rows, naive, c["ordered"]))
        private[c["id"]] = c["solution"].strip()
    check_every_fix_matters(con, last)
    write_review(con, public)
    (HERE / "pe_cases.json").write_text(json.dumps(public, indent=1))
    (HERE / "pe_solutions.json").write_text(json.dumps(private, indent=1))
    print("\nwrote pe_cases.json, pe_solutions.json and docs/private-equity-cases.md")


if __name__ == "__main__":
    main()
