"""Quizzes for Casework.

Each level can have a short quiz. Questions come from real sticking points
while solving that level's cases (Patricia's testing of Foundations, Oct 2026),
so they test understanding rather than repeating a case.

Question types:
  spot     a query with numbered lines; pick the line with the bug
  choice   multiple choice with text options
  predict  multiple choice where each option is a small result table
  fix      a broken query to fix in the editor; graded by the normal checker

build.py checks every answer it can: spot and fix questions run against the
real data (the bug must change the result, the fix must be valid), predict
questions run on their small example tables, and choice questions that make a
factual claim about SQL run a query that proves it.
"""

QUIZZES = [
  {
    "id": "foundations",
    "level": "foundations",
    "title": "Foundations quiz",
    "intro": "Six questions on the ideas behind cases 01 to 04. You'll see right away whether each answer is right and why. No tutor, no time limit.",
    "questions": [
      {
        "type": "spot",
        "concept": "AND before OR",
        "review": "01",
        "title": "Too many urgent tickets",
        "prompt": "This query should list urgent tickets that are open or pending. It returns far too many rows. Which line has the bug?",
        "lines": [
          "SELECT ticket_id, priority, status",
          "FROM tickets",
          "WHERE priority = 'urgent'",
          "  AND status = 'open' OR status = 'pending'",
        ],
        "answer": 4,
        "fixed_line": "  AND status IN ('open', 'pending')",
        "explain": "SQL handles AND before OR, so line 4 reads as \"(urgent and open) or pending\". Every pending ticket gets in, urgent or not. Use `status IN ('open', 'pending')`, or wrap the OR in parentheses.",
      },
      {
        "type": "choice",
        "concept": "Writing a date",
        "review": "02",
        "title": "The date that became a number",
        "prompt": "`date_diff('day', created_at, 2026-10-01)` fails with an error saying it got an INTEGER. Why?",
        "options": [
          "Without quotes, SQL reads 2026-10-01 as subtraction: 2026 minus 10 minus 1.",
          "date_diff only works on timestamps, not dates.",
          "Dates have to be written as 10/01/2026.",
          "created_at has to come last in date_diff.",
        ],
        "answer": 0,
        "proof": {"sql": "SELECT 2026-10-01", "expect": [[2015]]},
        "explain": "Unquoted, `2026-10-01` is math and equals 2015. Write `DATE '2026-10-01'`: the quotes make it text, and `DATE` tells SQL to read the text as a date.",
      },
      {
        "type": "fix",
        "concept": "Nesting functions",
        "review": "03",
        "title": "Clean the categories",
        "prompt": "This query should list each distinct category after cleaning: lowercase, with '-issue' removed, and spaces trimmed. It doesn't run. Fix it in the editor and press Run.",
        "broken": "SELECT DISTINCT replace(category, '-issue', '') AND lower(category) AND trim(category) AS clean\nFROM tickets;",
        "solution": "SELECT DISTINCT trim(lower(replace(category, '-issue', ''))) AS clean\nFROM tickets",
        "returns": ["clean"],
        "explain": "AND combines true/false conditions; it can't chain text functions. To apply several functions to one value, put each inside the next: `trim(lower(replace(category, '-issue', '')))`. The innermost one runs first.",
      },
      {
        "type": "predict",
        "concept": "Blank text vs NULL",
        "review": "03",
        "title": "What survives the filter?",
        "prompt": "A category column holds three values: 'Billing', a single space ' ', and NULL. Which rows does this keep?",
        "code": "SELECT category\nFROM t\nWHERE trim(category) <> ''",
        "setup": "WITH t(category) AS (VALUES ('Billing'), (' '), (NULL))",
        "options": [
          {"columns": ["category"], "rows": [["Billing"]]},
          {"columns": ["category"], "rows": [["Billing"], [None]]},
          {"columns": ["category"], "rows": [["Billing"], [" "]]},
          {"columns": ["category"], "rows": [["Billing"], [" "], [None]]},
        ],
        "answer": 0,
        "explain": "`trim(' ')` becomes empty text, which equals '', so the space is dropped. NULL is dropped too: comparing NULL to anything gives \"unknown\", and WHERE only keeps rows that are true.",
      },
      {
        "type": "predict",
        "concept": "What LEFT JOIN returns",
        "review": "04",
        "title": "Three orgs, one customer",
        "prompt": "The orgs table has org 1 (crm_customer_id C-101), org 2 (C-999) and org 3 (blank). The customers table has only C-101. What does this return?",
        "code": "SELECT o.org_id, c.customer_id\nFROM orgs o\nLEFT JOIN customers c\n  ON c.customer_id = o.crm_customer_id",
        "setup": "WITH orgs(org_id, crm_customer_id) AS (VALUES (1, 'C-101'), (2, 'C-999'), (3, NULL)), customers(customer_id) AS (VALUES ('C-101'))",
        "options": [
          {"columns": ["org_id", "customer_id"], "rows": [[1, "C-101"]]},
          {"columns": ["org_id", "customer_id"], "rows": [[1, "C-101"], [2, None], [3, None]]},
          {"columns": ["org_id", "customer_id"], "rows": [[2, None], [3, None]]},
          {"columns": ["org_id", "customer_id"], "rows": [[1, "C-101"], [2, "C-101"], [3, None]]},
        ],
        "answer": 1,
        "explain": "A LEFT JOIN keeps every org. Org 1 finds its customer. Orgs 2 and 3 find no partner, so the customer side comes back NULL. Filtering for that NULL is how you find the unmatched ones.",
      },
      {
        "type": "spot",
        "concept": "= in ON, NULL in WHERE",
        "review": "04",
        "title": "The orgs that hid",
        "prompt": "This query should find helpdesk orgs with no matching CRM customer. It finds the orgs with a blank ID but misses the ones with a mistyped ID. Which line has the bug?",
        "lines": [
          "SELECT o.org_id, o.org_name",
          "FROM helpdesk_orgs o",
          "LEFT JOIN customers c",
          "  ON c.customer_id != o.crm_customer_id",
          "WHERE c.customer_id IS NULL",
        ],
        "answer": 4,
        "fixed_line": "  ON c.customer_id = o.crm_customer_id",
        "explain": "ON describes which rows belong together, so it needs `=`. With `!=`, an org with a mistyped ID \"matches\" every customer, so its customer side is never NULL and WHERE skips it. Find non-matches afterward, with `IS NULL`.",
      },
    ],
  },
  {
    "id": "bridge",
    "level": "bridge",
    "title": "Bridge quiz",
    "intro": "Six questions on the ideas behind cases B1 to B5: grouping, HAVING, CASE, grouping by time and CTEs. You'll see right away whether each answer is right and why. No tutor, no time limit.",
    "questions": [
      {
        "type": "spot",
        "concept": "What GROUP BY makes one row of",
        "review": "B1",
        "title": "Every count is 1",
        "prompt": "This query should count tickets per channel. It returns thousands of rows, and every count is 1. Which line has the bug?",
        "lines": [
          "SELECT channel, COUNT(*) AS tickets",
          "FROM tickets",
          "GROUP BY channel, ticket_id",
        ],
        "answer": 3,
        "fixed_line": "GROUP BY channel",
        "explain": "GROUP BY makes one group for each different combination of its columns. Every ticket has its own ticket_id, so each group holds one ticket and `COUNT(*)` is always 1. Group by only the thing you want one row per: `GROUP BY channel`.",
      },
      {
        "type": "choice",
        "concept": "Grouped or aggregated",
        "review": "B1",
        "title": "The latest ticket per channel",
        "prompt": "You want each channel with the time of its latest ticket. `SELECT channel, created_at FROM tickets GROUP BY channel` fails because created_at isn't grouped. What's the fix?",
        "options": [
          "Write `MAX(created_at)` so each channel's many times collapse into the latest one.",
          "Add `ORDER BY created_at DESC` so the latest time comes first.",
          "Add created_at to the GROUP BY.",
          "Remove the GROUP BY and use DISTINCT channel.",
        ],
        "answer": 0,
        "explain": "After `GROUP BY channel`, each row stands for many tickets, so every other column must be wrapped in a function that turns many values into one. `MAX` gives the latest time. `ORDER BY` only sorts finished rows, and adding created_at to the GROUP BY would give one row per timestamp.",
      },
      {
        "type": "fix",
        "concept": "WHERE filters rows, HAVING filters groups",
        "review": "B2",
        "title": "Orgs with many urgent tickets",
        "prompt": "This query should list each org with more than 4 urgent tickets, with the count as urgent_tickets. It doesn't run. Fix it in the editor and press Run.",
        "broken": "SELECT org_id, COUNT(*) AS urgent_tickets\nFROM tickets\nWHERE priority = 'urgent'\n  AND COUNT(*) > 4\nGROUP BY org_id;",
        "solution": "SELECT org_id, COUNT(*) AS urgent_tickets\nFROM tickets\nWHERE priority = 'urgent'\nGROUP BY org_id\nHAVING COUNT(*) > 4",
        "returns": ["org_id", "urgent_tickets"],
        "explain": "WHERE checks one ticket at a time, before any groups exist, so it can't use `COUNT(*)`. Keep the priority test in WHERE, and move the count test to `HAVING COUNT(*) > 4` after the GROUP BY. The 4 is a plain number you type in, not a column.",
      },
      {
        "type": "predict",
        "concept": "CASE stops at the first true WHEN",
        "review": "B3",
        "title": "Sorting into buckets",
        "prompt": "A table holds ages of 1, 2, 5 and 9 days. What does this return?",
        "code": "SELECT days,\n  CASE\n    WHEN days <= 7 THEN '3-7 days'\n    WHEN days <= 2 THEN '0-2 days'\n    ELSE '8+ days'\n  END AS bucket\nFROM t",
        "setup": "WITH t(days) AS (VALUES (1), (2), (5), (9))",
        "options": [
          {"columns": ["days", "bucket"], "rows": [[1, "0-2 days"], [2, "0-2 days"], [5, "3-7 days"], [9, "8+ days"]]},
          {"columns": ["days", "bucket"], "rows": [[1, "3-7 days"], [2, "3-7 days"], [5, "3-7 days"], [9, "8+ days"]]},
          {"columns": ["days", "bucket"], "rows": [[1, "0-2 days"], [2, "3-7 days"], [5, "3-7 days"], [9, "8+ days"]]},
          {"columns": ["days", "bucket"], "rows": [[1, "3-7 days"], [2, "3-7 days"], [5, "3-7 days"], [9, "3-7 days"]]},
        ],
        "answer": 1,
        "explain": "CASE reads its WHEN lines top to bottom and stops at the first one that's true. 1 and 2 are both `<= 7`, so they land in '3-7 days' before the `<= 2` line is ever checked. Put the smallest bucket first. Each WHEN also needs a real yes-or-no test, like `days <= 2`; the label after THEN is only text.",
      },
      {
        "type": "spot",
        "concept": "Filter weeks by their start",
        "review": "B4",
        "title": "A week from August sneaks in",
        "prompt": "This query should count tickets for each week (Monday to Sunday) that starts in September 2026. It also returns a week starting Monday, August 31, with only part of that week's tickets. Which line has the bug?",
        "lines": [
          "SELECT date_trunc('week', created_at) AS week, COUNT(*) AS tickets",
          "FROM tickets",
          "WHERE created_at >= DATE '2026-09-01'",
          "GROUP BY week",
        ],
        "answer": 3,
        "fixed_line": "WHERE date_trunc('week', created_at) >= DATE '2026-09-01'",
        "explain": "Line 3 tests each ticket's own date, so a ticket from Tuesday, September 1 gets in, and its week starts on August 31. To decide which weeks to keep, test the week's start: `date_trunc('week', created_at) >= DATE '2026-09-01'`. That drops the August 31 week entirely.",
      },
      {
        "type": "choice",
        "concept": "An average needs its own step",
        "review": "B5",
        "title": "More than twice the average",
        "prompt": "A CTE `org_totals` has one row per org with its ticket count in `tickets`. Why does `SELECT org_id FROM org_totals WHERE tickets > 2 * AVG(tickets)` fail?",
        "options": [
          "WHERE looks at one row at a time, so it can't use AVG. Work out the average in its own step, like `(SELECT AVG(tickets) FROM org_totals)`, and compare with that.",
          "A CTE can't be used in a WHERE clause.",
          "AVG only works on decimal columns, and tickets is a whole number.",
          "The 2 has to come after AVG: `AVG(tickets) * 2`.",
        ],
        "answer": 0,
        "proof": {"sql": "WITH t(x) AS (VALUES (1), (2), (9)) SELECT COUNT(*) FROM t WHERE x > 2 * (SELECT AVG(x) FROM t)", "expect": [[1]]},
        "explain": "AVG needs all the rows at once, and WHERE only sees one. A small query in parentheses, `(SELECT AVG(tickets) FROM org_totals)`, works out the average first, and every row is compared with it. Copying the number in by hand gives the right answer today, but it won't update when the data changes.",
      },
    ],
  },
]
