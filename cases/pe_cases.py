"""The ten private equity cases for Casework.

Same shape as cases.py: the learner-facing prompt, the reference solution (kept
on the server, never sent to the browser), and a "naive" query that falls into
the case's trap. build_pe.py runs and checks all of them.
"""

# Transactions that were later cancelled out by a reversal row
REVERSED = "(SELECT reverses_id FROM transactions WHERE reverses_id IS NOT NULL)"
CLEAN_COMPANY = "trim(replace(replace(replace(lower(company_name), '.', ''), ',', ''), ' inc', ''))"
REVERSAL_RULE = ("A reversal row cancels the transaction named in its reverses_id. Don't count the cancelled transaction. "
                 "reverses_id is empty on every other row.")

CASES = [
  {
    "id": "P1", "level": "foundations", "title": "Calls due soon",
    "prompt": "The investor relations team is about to send reminders. List every capital call due in the next 14 days, so nobody is surprised by a request for money.",
    "rules": ["Today is 2026-11-16. Include due dates from 2026-11-16 through 2026-11-30, both days included.",
              "Leave out notices with the status 'cancelled'.", "Sort by due_date, then by notice_id."],
    "returns": ["notice_id", "fund_id", "investor_id", "amount_due", "due_date"], "ordered": True,
    "tables": ["call_notices"], "skills": ["SELECT", "WHERE", "dates", "ORDER BY"],
    "solution": """
SELECT notice_id, fund_id, investor_id, amount_due, due_date
FROM call_notices
WHERE status <> 'cancelled'
  AND due_date BETWEEN DATE '2026-11-16' AND DATE '2026-11-30'
ORDER BY due_date, notice_id""",
    "naive": """
SELECT notice_id, fund_id, investor_id, amount_due, due_date FROM call_notices
WHERE due_date BETWEEN DATE '2026-11-16' AND DATE '2026-11-30' ORDER BY due_date, notice_id""",
  },
  {
    "id": "P2", "level": "foundations", "title": "One company, many spellings",
    "prompt": "Several funds can own a stake in the same company, but each team types the name its own way. Find the five companies that appear most often across our funds.",
    "rules": ["Clean a name by making it lowercase, removing periods and commas, removing ' inc', and trimming spaces.",
              "Count every holding, including ones that have been sold.", "Most holdings first."],
    "returns": ["company", "holdings"], "ordered": True,
    "tables": ["holdings"], "skills": ["lower", "trim", "replace", "GROUP BY", "LIMIT"],
    "solution": f"""
SELECT {CLEAN_COMPANY} AS company, count(*) AS holdings
FROM holdings
GROUP BY company
ORDER BY holdings DESC
LIMIT 5""",
    "naive": """
SELECT company_name AS company, count(*) AS holdings FROM holdings
GROUP BY company_name ORDER BY holdings DESC, company LIMIT 5""",
  },
  {
    "id": "P3", "level": "bridge", "title": "Who are our investors?",
    "prompt": "A partner wants a quick picture of who invests with us: for each type of investor, how many there are and how much they have promised in total.",
    "rules": ["Only count investors with at least one commitment.",
              "One investor can commit to several funds. Count that investor once, but add up all of their commitments."],
    "returns": ["investor_type", "investors", "total_committed"], "ordered": False,
    "tables": ["investors", "commitments"], "skills": ["JOIN", "COUNT DISTINCT", "SUM", "GROUP BY"],
    "solution": """
SELECT i.investor_type, count(DISTINCT i.investor_id) AS investors, sum(c.amount) AS total_committed
FROM investors i
JOIN commitments c ON c.investor_id = i.investor_id
GROUP BY i.investor_type""",
    "naive": """
SELECT i.investor_type, count(*), sum(c.amount) FROM investors i
JOIN commitments c ON c.investor_id = i.investor_id GROUP BY 1""",
  },
  {
    "id": "P4", "level": "bridge", "title": "Money in, money out",
    "prompt": "Show how much money investors paid in and how much we paid back to them, year by year.",
    "rules": ["Money in is the type 'contribution'. Money out is the type 'distribution'.",
              "Before 2024, the old accounting system stored distributions as negative numbers. Show money_out as a positive number in every year.",
              "This is a first look at what was posted, so leave out reversal rows. Later cases deal with corrections.",
              "Show the year of posted_date as a number, like 2024. A year with no distributions shows 0."],
    "returns": ["year", "money_in", "money_out"], "ordered": False,
    "tables": ["transactions"], "skills": ["CASE WHEN", "SUM", "abs", "year"],
    "solution": """
SELECT year(posted_date) AS year,
       sum(CASE WHEN type = 'contribution' THEN amount ELSE 0 END) AS money_in,
       sum(CASE WHEN type = 'distribution' THEN abs(amount) ELSE 0 END) AS money_out
FROM transactions
GROUP BY year(posted_date)""",
    "naive": """
SELECT year(posted_date), sum(CASE WHEN type = 'contribution' THEN amount ELSE 0 END),
       sum(CASE WHEN type = 'distribution' THEN amount ELSE 0 END)
FROM transactions GROUP BY 1""",
  },
  {
    "id": "P5", "level": "core", "title": "Left to call",
    "prompt": "Before planning new investments, each fund needs to know how much of its investors' promised money hasn't come in yet.",
    "rules": ["committed is the total of a fund's commitments. paid_in is the total of its contributions.",
              "left_to_call is committed minus paid_in.", REVERSAL_RULE],
    "returns": ["fund_name", "committed", "paid_in", "left_to_call"], "ordered": False,
    "tables": ["funds", "commitments", "transactions"], "skills": ["CTE", "SUM before JOIN", "NOT IN"],
    "solution": f"""
WITH promised AS (
  SELECT fund_id, sum(amount) AS committed FROM commitments GROUP BY fund_id
),
received AS (
  SELECT fund_id, sum(amount) AS paid_in
  FROM transactions
  WHERE type = 'contribution' AND transaction_id NOT IN {REVERSED}
  GROUP BY fund_id
)
SELECT f.fund_name, p.committed, r.paid_in, p.committed - r.paid_in AS left_to_call
FROM funds f
JOIN promised p ON p.fund_id = f.fund_id
JOIN received r ON r.fund_id = f.fund_id""",
    "naive": f"""
SELECT f.fund_name, sum(c.amount), sum(t.amount), sum(c.amount) - sum(t.amount)
FROM funds f JOIN commitments c ON c.fund_id = f.fund_id
JOIN transactions t ON t.fund_id = f.fund_id AND t.investor_id = c.investor_id
WHERE t.type = 'contribution' AND t.transaction_id NOT IN {REVERSED} GROUP BY 1""",
  },
  {
    "id": "P6", "level": "core", "title": "Called but not paid",
    "prompt": "Some investors haven't fully paid a capital call that is already past its due date. Find who still owes money, and how much.",
    "rules": ["A call is past due if its due_date is before 2026-11-16. Leave out cancelled notices.",
              "amount_paid is the total of the contributions for that notice_id. An investor can pay one notice in several parts, or not at all (show 0).",
              REVERSAL_RULE, "Only show notices where amount_owed is more than 0."],
    "returns": ["notice_id", "investor_name", "amount_due", "amount_paid", "amount_owed"], "ordered": False,
    "tables": ["call_notices", "investors", "transactions"], "skills": ["LEFT JOIN", "COALESCE", "CTE", "reconciling"],
    "solution": f"""
WITH paid AS (
  SELECT notice_id, sum(amount) AS amount_paid
  FROM transactions
  WHERE type = 'contribution' AND transaction_id NOT IN {REVERSED}
  GROUP BY notice_id
)
SELECT n.notice_id, i.investor_name, n.amount_due,
       coalesce(p.amount_paid, 0) AS amount_paid,
       n.amount_due - coalesce(p.amount_paid, 0) AS amount_owed
FROM call_notices n
JOIN investors i ON i.investor_id = n.investor_id
LEFT JOIN paid p ON p.notice_id = n.notice_id
WHERE n.status <> 'cancelled'
  AND n.due_date < DATE '2026-11-16'
  AND n.amount_due > coalesce(p.amount_paid, 0)""",
    "naive": f"""
WITH paid AS (SELECT notice_id, sum(amount) AS amount_paid FROM transactions
  WHERE type = 'contribution' AND transaction_id NOT IN {REVERSED} GROUP BY 1)
SELECT n.notice_id, i.investor_name, n.amount_due, p.amount_paid, n.amount_due - p.amount_paid
FROM call_notices n JOIN investors i ON i.investor_id = n.investor_id JOIN paid p ON p.notice_id = n.notice_id
WHERE n.status <> 'cancelled' AND n.due_date < DATE '2026-11-16' AND n.amount_due > p.amount_paid""",
  },
  {
    "id": "P7", "level": "core", "title": "The missing values",
    "prompt": "The September quarter-end report needs a value for every company we still own. Find the holdings that don't have a final one yet, so someone can chase them.",
    "rules": ["We still own a holding if its exit_date is empty.",
              "A holding is missing if it has no valuation with an as_of_date of 2026-09-30 and the status 'final'. A draft doesn't count.",
              "last_valued is the most recent as_of_date the holding does have a final valuation for."],
    "returns": ["holding_id", "fund_id", "last_valued"], "ordered": False,
    "tables": ["holdings", "valuations"], "skills": ["LEFT JOIN", "conditions in ON", "MAX", "IS NULL"],
    "solution": """
WITH last_final AS (
  SELECT holding_id, max(as_of_date) AS last_valued
  FROM valuations
  WHERE status = 'final'
  GROUP BY holding_id
)
SELECT h.holding_id, h.fund_id, l.last_valued
FROM holdings h
LEFT JOIN valuations v
  ON v.holding_id = h.holding_id AND v.as_of_date = DATE '2026-09-30' AND v.status = 'final'
LEFT JOIN last_final l ON l.holding_id = h.holding_id
WHERE h.exit_date IS NULL
  AND v.valuation_id IS NULL""",
    "naive": """
WITH last_final AS (SELECT holding_id, max(as_of_date) AS last_valued FROM valuations WHERE status = 'final' GROUP BY 1)
SELECT h.holding_id, h.fund_id, l.last_valued FROM holdings h
LEFT JOIN valuations v ON v.holding_id = h.holding_id LEFT JOIN last_final l ON l.holding_id = h.holding_id
WHERE h.exit_date IS NULL AND v.as_of_date = DATE '2026-09-30' AND v.status = 'final' AND v.valuation_id IS NULL""",
  },
  {
    "id": "P8", "level": "advanced", "title": "Which value counts?",
    "prompt": "Teams can send a value for the same holding more than once: a draft, a final, then a correction. For the September quarter-end, find the one value to use for each holding.",
    "rules": ["Only valuations with an as_of_date of 2026-09-30 and the status 'final'.",
              "If a holding has more than one, use the one with the latest submitted_at.",
              "Holdings with no final value for that date are left out."],
    "returns": ["holding_id", "fair_value", "submitted_at"], "ordered": False,
    "tables": ["valuations"], "skills": ["ROW_NUMBER", "PARTITION BY", "latest record"],
    "solution": """
WITH ranked AS (
  SELECT holding_id, fair_value, submitted_at,
         row_number() OVER (PARTITION BY holding_id ORDER BY submitted_at DESC) AS rn
  FROM valuations
  WHERE as_of_date = DATE '2026-09-30' AND status = 'final'
)
SELECT holding_id, fair_value, submitted_at
FROM ranked
WHERE rn = 1""",
    "naive": """
WITH ranked AS (SELECT *, row_number() OVER (PARTITION BY holding_id ORDER BY submitted_at DESC) AS rn
  FROM valuations WHERE as_of_date = DATE '2026-09-30')
SELECT holding_id, fair_value, submitted_at FROM ranked WHERE rn = 1 AND status = 'final'""",
  },
  {
    "id": "P9", "level": "advanced", "title": "Paid twice",
    "prompt": "An investor called to say the same payment landed in their account twice. Find every distribution that looks like a repeat and hasn't been corrected yet.",
    "rules": ["A repeat has the same fund, investor and amount as an earlier distribution posted 5 days before or less.",
              "Some funds pay the same amount every quarter. Those are real payments, not repeats.",
              REVERSAL_RULE, "transaction_id is the later payment. first_transaction_id is the one it repeats."],
    "returns": ["transaction_id", "first_transaction_id", "investor_id", "amount", "days_apart"], "ordered": False,
    "tables": ["transactions"], "skills": ["LAG", "PARTITION BY", "date_diff", "NOT IN"],
    "solution": f"""
WITH paired AS (
  SELECT transaction_id, investor_id, amount, posted_date,
         lag(transaction_id) OVER same_payment AS first_transaction_id,
         lag(posted_date) OVER same_payment AS first_posted
  FROM transactions
  WHERE type = 'distribution' AND transaction_id NOT IN {REVERSED}
  WINDOW same_payment AS (PARTITION BY fund_id, investor_id, amount ORDER BY posted_date)
)
SELECT transaction_id, first_transaction_id, investor_id, amount,
       date_diff('day', first_posted, posted_date) AS days_apart
FROM paired
WHERE date_diff('day', first_posted, posted_date) <= 5""",
    "naive": """
WITH paired AS (SELECT *, lag(transaction_id) OVER w AS first_id, lag(posted_date) OVER w AS first_posted
  FROM transactions WHERE type = 'distribution'
  WINDOW w AS (PARTITION BY fund_id, investor_id, amount ORDER BY posted_date))
SELECT transaction_id, first_id, investor_id, amount, date_diff('day', first_posted, posted_date)
FROM paired WHERE date_diff('day', first_posted, posted_date) <= 5""",
  },
  {
    "id": "P10", "level": "advanced", "title": "The real fund report",
    "prompt": "The draft September report says our funds together are worth {draft_tvpi} times what investors paid in. Done correctly, it is {real_tvpi}. Rebuild the report fund by fund, with every fix from the earlier cases.",
    "rules": [
      "paid_in is the total of contributions. paid_out is the total of distributions, as a positive number (they were stored as negatives before 2024).",
      REVERSAL_RULE,
      "Leave out repeated distributions: the same fund, investor and amount posted 5 days or less after an earlier one.",
      "value_held covers holdings with an empty exit_date. Use each one's latest final valuation: the most recent as_of_date, then the latest submitted_at.",
      "Valuations are in the holding's own currency. Convert them to US dollars with the 2026-09-30 rate (multiply by usd_rate).",
      "dpi is paid_out divided by paid_in. tvpi is paid_out plus value_held, divided by paid_in. Round both to 2 decimals, and value_held to the nearest dollar.",
      "Fund fees and cash are left out to keep the math simple."],
    "returns": ["fund_name", "paid_in", "paid_out", "value_held", "dpi", "tvpi"], "ordered": False,
    "tables": ["funds", "transactions", "holdings", "valuations", "fx_rates"], "skills": ["several CTEs", "window functions", "combining every fix"],
    "solution": f"""
WITH good AS (
  SELECT * FROM transactions
  WHERE type <> 'reversal' AND transaction_id NOT IN {REVERSED}
),
contributions AS (
  SELECT fund_id, sum(amount) AS paid_in FROM good WHERE type = 'contribution' GROUP BY fund_id
),
payouts AS (
  SELECT fund_id, abs(amount) AS amount,
         date_diff('day', lag(posted_date) OVER (PARTITION BY fund_id, investor_id, amount ORDER BY posted_date), posted_date) AS gap
  FROM good WHERE type = 'distribution'
),
distributions AS (
  SELECT fund_id, sum(amount) AS paid_out FROM payouts WHERE gap IS NULL OR gap > 5 GROUP BY fund_id
),
latest AS (
  SELECT holding_id, fair_value,
         row_number() OVER (PARTITION BY holding_id ORDER BY as_of_date DESC, submitted_at DESC) AS rn
  FROM valuations WHERE status = 'final'
),
held AS (
  SELECT h.fund_id, sum(l.fair_value * x.usd_rate) AS value_held
  FROM holdings h
  JOIN latest l ON l.holding_id = h.holding_id AND l.rn = 1
  JOIN fx_rates x ON x.currency = h.currency AND x.as_of_date = DATE '2026-09-30'
  WHERE h.exit_date IS NULL
  GROUP BY h.fund_id
)
SELECT f.fund_name, c.paid_in, coalesce(d.paid_out, 0) AS paid_out, round(v.value_held) AS value_held,
       round(coalesce(d.paid_out, 0) / c.paid_in, 2) AS dpi,
       round((coalesce(d.paid_out, 0) + v.value_held) / c.paid_in, 2) AS tvpi
FROM funds f
JOIN contributions c ON c.fund_id = f.fund_id
JOIN held v ON v.fund_id = f.fund_id
LEFT JOIN distributions d ON d.fund_id = f.fund_id""",
    # The draft report: every row as posted, every September value added up, no conversion
    "naive": """
WITH money AS (
  SELECT fund_id, sum(amount) FILTER (type = 'contribution') AS paid_in,
         coalesce(sum(amount) FILTER (type = 'distribution'), 0) AS paid_out
  FROM transactions GROUP BY fund_id
),
held AS (
  SELECT h.fund_id, sum(v.fair_value) AS value_held FROM holdings h JOIN valuations v ON v.holding_id = h.holding_id
  WHERE v.as_of_date = DATE '2026-09-30' GROUP BY h.fund_id
)
SELECT f.fund_name, m.paid_in, m.paid_out, v.value_held,
       round(m.paid_out / m.paid_in, 2) AS dpi, round((m.paid_out + v.value_held) / m.paid_in, 2) AS tvpi
FROM funds f JOIN money m ON m.fund_id = f.fund_id JOIN held v ON v.fund_id = f.fund_id""",
  },
]
