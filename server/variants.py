"""New questions like these: AI-written quiz sets, checked by the app before anyone sees them.

After a fixed quiz, a learner can ask for a fresh set on the same ideas. Claude
writes one new question per original (same idea, same type, new data and
wording). Every question is then checked here by running SQL, never by trusting
the model:

  predict  the example tables and query run in DuckDB; exactly one option must
           match the real result, and that option becomes the answer
  spot     the buggy query and the fixed one both run on the real data and must
           give different results
  fix      the broken query must fail; the solution must run, and its rows
           become the answer key (and must not be any case's answer)
  choice   a small proof query must return the value the question claims

Questions that fail are sent back once with the reason; any that fail again are
dropped. Sets are stored per learner so pushing back on a question works the
same way as for hand-written ones.
"""
from __future__ import annotations

import json
import re
import secrets
import threading

from server import tutor

ROOT = tutor.ROOT
QUIZZES = {q["id"]: q for q in json.loads((ROOT / "cases" / "quizzes.json").read_text()) if not q.get("kind")}
MAX_LINES, MAX_OPTION_ROWS, MAX_RESULT_ROWS = 8, 8, 5000

SYSTEM = """You write SQL practice questions for Casework, a SQL practice app for operations professionals. The SQL engine is DuckDB.

You get a set of existing quiz questions. For EACH one, write one NEW question that tests the same idea and has the same type, but uses different data, a different scenario and different wording. A learner who just finished the original set should get new practice, not the same question reworded. Keep the same difficulty.

Return only a JSON array, one object per original, in the same order, with no other text. Each object has "for" (the number of the original, starting at 1), "type", "title" (3 to 6 words), "prompt", "explain" (2 or 3 sentences: why the answer is right, in plain English, with `inline code` for SQL), and the fields for its type:

- predict: "setup" (a WITH clause defining small invented tables, e.g. WITH t(status) AS (VALUES ('open'), ('closed'))), "code" (a short query on those tables; it may start with its own WITH), "options" (exactly 4 result tables, each {"columns": [...], "rows": [[...], ...]}, with exactly one correct and three tempting wrong ones, at most 6 rows each), "answer" (index 0 to 3 of the correct option). Add "ordered": true only if row order is the point.
- spot: "lines" (the query as a list of 3 to 7 lines, run against the real database below), "answer" (the 1-based line number with the bug), "fixed_line" (that line corrected). Both the buggy and the fixed query must run, and give different results.
- fix: "broken" (a query that fails to run because of the mistake being taught), "solution" (the corrected query, returning at most a few hundred rows), "returns" (the solution's column names).
- choice: "options" (exactly 4 short options), "answer" (index 0 to 3), "proof" ({"sql": a query returning one row, "expect": [[value, ...]]} that proves the correct option, for example by running a tiny VALUES example).

Rules: spot and fix questions use the real tables below. Predict questions use only their own small invented tables. Text values in single quotes, dates as DATE 'YYYY-MM-DD'. Don't use em dashes. Don't reuse the original's data, numbers or table names in predict questions."""


def _clean_text(s, n):
    s = str(s or "").replace("—", ", ").replace("–", "-").strip()
    return s[:n]


def _exec(sql, seconds=3.0):
    """Run one read-only statement. Returns (columns, rows) or raises ValueError."""
    sql = str(sql or "").strip().rstrip(";").strip()
    if not tutor._SQL_START.match(sql) or ";" in sql:
        raise ValueError("not a single SELECT or WITH query")
    timer = threading.Timer(seconds, tutor._con.interrupt)
    with tutor._con_lock:
        timer.start()
        try:
            cur = tutor._con.execute(sql)
            cols = [d[0] for d in cur.description]
            rows = cur.fetchmany(MAX_RESULT_ROWS + 1)
        except Exception as e:
            raise ValueError(f"the query failed: {str(e).splitlines()[0][:160]}")
        finally:
            timer.cancel()
    return cols, [[tutor._norm(v) for v in r] for r in rows]


def _key_rows(rows, ordered):
    fold = lambda v: v.lower() if isinstance(v, str) else v
    keyed = [json.dumps([fold(tutor._norm(v)) for v in r]) for r in rows]
    return keyed if ordered else sorted(keyed)


def _leaks_case(rows):
    bag = tutor._rows_bag(rows)
    return any(bag == want for want in tutor.EXPECTED.values())


def check(q, original):
    """Verify one generated question. Returns a cleaned question or raises ValueError with the reason."""
    t = q.get("type")
    if t != original["type"]:
        raise ValueError(f"it should be a {original['type']} question")
    out = {"type": t, "concept": original["concept"], "review": original["review"],
           "title": _clean_text(q.get("title"), 70), "prompt": _clean_text(q.get("prompt"), 500),
           "explain": _clean_text(q.get("explain"), 700)}
    if not out["title"] or not out["prompt"] or not out["explain"]:
        raise ValueError("title, prompt and explain are all required")
    if t == "predict":
        setup, code = str(q.get("setup") or ""), str(q.get("code") or "")
        if not setup.strip().upper().startswith("WITH") or len(setup) > 800 or len(code) > 600:
            raise ValueError("setup must be a short WITH clause of small tables")
        sql = setup + (",\n" + code.strip()[4:] if code.strip().upper().startswith("WITH") else "\n" + code)
        cols, rows = _exec(sql)
        opts = q.get("options")
        if not isinstance(opts, list) or len(opts) != 4:
            raise ValueError("predict needs exactly 4 options")
        ordered = bool(q.get("ordered"))
        want = _key_rows(rows, ordered)
        clean, hits = [], []
        for i, o in enumerate(opts):
            if not isinstance(o, dict) or not isinstance(o.get("rows"), list) or len(o["rows"]) > MAX_OPTION_ROWS:
                raise ValueError("each option needs columns and at most 8 rows")
            orows = [r for r in o["rows"] if isinstance(r, list)]
            if any(len(r) != len(cols) for r in orows):
                raise ValueError(f"every option row needs {len(cols)} values, like the query's result")
            if _key_rows(orows, ordered) == want:
                hits.append(i)
            clean.append({"columns": cols, "rows": [[tutor._norm(v) for v in r] for r in orows]})
        if len(hits) != 1:
            raise ValueError(f"exactly one option must match the real result {rows[:6]}; {len(hits)} did")
        if q.get("answer") != hits[0]:
            # The explanation was written for the model's answer, so a mismatch means the question is wrong.
            raise ValueError(f"you marked option {q.get('answer')} as right, but the real result {rows[:6]} matches option {hits[0]}")
        tables = []
        for name in re.findall(r"(\w+)\s*\([^)]*\)\s+AS\s*\(\s*VALUES", setup, re.I)[:4]:
            tcols, trows = _exec(setup + f"\nSELECT * FROM {name}")
            tables.append({"name": name, "columns": tcols, "rows": trows[:12]})
        out.update({"code": code.strip(), "options": clean, "answer": hits[0], "tables": tables})
        if ordered:
            out["ordered"] = True
    elif t == "spot":
        lines = [str(l)[:180] for l in (q.get("lines") or []) if isinstance(l, str)]
        try:
            n = int(q.get("answer"))
        except (TypeError, ValueError):
            raise ValueError("answer must be a line number")
        if not 2 <= len(lines) <= MAX_LINES or not 1 <= n <= len(lines):
            raise ValueError("spot needs 2 to 8 lines and a valid line number")
        fixed = str(q.get("fixed_line") or "")
        if not fixed.strip() or fixed.strip() == lines[n - 1].strip():
            raise ValueError("fixed_line must change the buggy line")
        _, bug_rows = _exec("\n".join(lines))
        _, fix_rows = _exec("\n".join(fixed if i == n else l for i, l in enumerate(lines, 1)))
        if tutor._rows_bag(bug_rows) == tutor._rows_bag(fix_rows):
            raise ValueError("the buggy and fixed queries give the same result")
        if _leaks_case(fix_rows):
            raise ValueError("the fixed query gives a case's answer")
        out.update({"lines": lines, "answer": n, "fixed": "\n".join(fixed if i == n else l for i, l in enumerate(lines, 1))})
    elif t == "fix":
        broken, solution = str(q.get("broken") or ""), str(q.get("solution") or "")
        try:
            _exec(broken)
            raise ValueError("the broken query runs; it has to fail")
        except ValueError as e:
            if "has to fail" in str(e):
                raise
        cols, rows = _exec(solution)
        if not rows or len(rows) > MAX_RESULT_ROWS:
            raise ValueError("the solution must return some rows (and not thousands)")
        if _leaks_case(rows):
            raise ValueError("the solution gives a case's answer")
        out.update({"broken": broken.strip().rstrip(";") + ";", "returns": cols, "fixed": solution.strip().rstrip(";"),
                    "expected": {"columns": cols, "rows": sorted(rows, key=lambda r: json.dumps(r))}})
    elif t == "choice":
        opts = [str(o)[:300] for o in (q.get("options") or []) if isinstance(o, str)]
        try:
            ans = int(q.get("answer"))
        except (TypeError, ValueError):
            raise ValueError("answer must be an option index")
        if len(opts) != 4 or not 0 <= ans < 4:
            raise ValueError("choice needs exactly 4 options and an answer from 0 to 3")
        proof = q.get("proof") or {}
        _, rows = _exec(proof.get("sql"))
        if _key_rows(rows, True) != _key_rows(proof.get("expect") or [], True):
            raise ValueError(f"the proof query returned {rows[:3]}, not {proof.get('expect')}")
        out.update({"options": [_clean_text(o, 300) for o in opts], "answer": ans})
    else:
        raise ValueError("unknown type")
    return out


def _ask(base, items, notes=None):
    payload = [{"for": i + 1, **{k: v for k, v in q.items() if k not in ("review", "fixed", "expected")}} for i, q in items]
    user = ("<schema>\n" + "\n".join(f"- {t}({', '.join(c)})" for t, c in tutor.SCHEMA.items()) + "\n</schema>\n\n"
            f"<originals quiz=\"{base['title']}\">\n{json.dumps(payload, indent=1)}\n</originals>")
    if notes:
        user += "\n\n<fix_these>\nYour earlier versions of these failed the app's checks. Write each again:\n" + "\n".join(notes) + "\n</fix_these>"
    text = tutor._call_claude(SYSTEM, user, max_tokens=8000)
    m = re.search(r"\[.*\]", text, re.S)
    try:
        data = json.loads(m.group(0)) if m else []
    except ValueError:
        data = []
    return [d for d in data if isinstance(d, dict)]


TESTS = {q["id"]: q for q in json.loads((ROOT / "cases" / "quizzes.json").read_text()) if q.get("kind") == "test"}


def test_version(test_id, qids):
    """A fresh version of a level test: one new, checked question per chosen pool question.
    Any that fail the checks are replaced by the pool question itself, so a test always has its full count.
    Returns the set, with "sources" saying which questions are new and which came from the pool."""
    test = TESTS.get(str(test_id))
    if not test:
        raise tutor.TutorError("Unknown test.", 400)
    try:
        qids = [int(i) for i in qids][: test["size"]]
    except (TypeError, ValueError):
        raise tutor.TutorError("Unknown questions.", 400)
    if len(qids) != test["size"] or any(not 0 <= i < len(test["questions"]) for i in qids):
        raise tutor.TutorError("Unknown questions.", 400)
    originals = [test["questions"][i] for i in qids]
    try:
        done = _write_and_check({"title": test["title"]}, originals)
    except tutor.TutorError:
        done = {}
    questions, sources = [], []
    for k, qid in enumerate(qids):
        if k in done:
            q = dict(done[k]); q.pop("_setup", None)
            questions.append(q); sources.append({"new": True})
        else:
            questions.append(test["questions"][qid]); sources.append({"pool": qid})
    return {"id": "gen-" + secrets.token_hex(5), "kind": "generated-test", "base": test["id"], "level": test["level"],
            "title": test["title"], "questions": questions, "sources": sources, "new": len(done)}


def _write_and_check(base, original_list):
    """Ask for one new question per original, check each, send failures back once. Returns {index: question}."""
    originals = list(enumerate(original_list))
    done, notes, todo = {}, [], originals
    for attempt in range(2):
        got = _ask(base, todo, notes if attempt else None)
        by_for = {}
        for d in got:
            try:
                by_for[int(d.get("for")) - 1] = d
            except (TypeError, ValueError):
                pass
        notes = []
        for i, orig in todo:
            d = by_for.get(i)
            try:
                if d is None:
                    raise ValueError("it was missing")
                done[i] = check(d, orig)
            except ValueError as e:
                notes.append(f"Question {i + 1} ({orig['concept']}): {e}.")
        todo = [(i, q) for i, q in originals if i not in done]
        if not todo:
            break
    return done


def generate(quiz_id):
    """Returns a verified set (dict) or raises tutor.TutorError."""
    base = QUIZZES.get(str(quiz_id))
    if not base:
        raise tutor.TutorError("Unknown quiz.", 400)
    originals = list(enumerate(base["questions"]))
    done, notes, todo = {}, [], originals
    for attempt in range(2):
        got = _ask(base, todo, notes if attempt else None)
        by_for = {}
        for d in got:
            try:
                by_for[int(d.get("for")) - 1] = d
            except (TypeError, ValueError):
                pass
        notes = []
        for i, orig in todo:
            d = by_for.get(i)
            try:
                if d is None:
                    raise ValueError("it was missing")
                done[i] = check(d, orig)
            except ValueError as e:
                notes.append(f"Question {i + 1} ({orig['concept']}): {e}.")
        todo = [(i, q) for i, q in originals if i not in done]
        if not todo:
            break
    if len(done) < 3:
        raise tutor.TutorError("The tutor couldn't write enough questions that passed the checks. Try again in a moment.", 502)
    questions = [done[i] for i in sorted(done)]
    for q in questions:
        q.pop("_setup", None)
    return {"id": "gen-" + secrets.token_hex(5), "kind": "generated", "base": base["id"], "level": base["level"],
            "title": f"{base['title']}: new set", "questions": questions,
            "intro": f"{len(questions)} new questions on the same ideas as {base['title']}, written by the tutor and checked by running each answer against the data."}
