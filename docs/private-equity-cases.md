# Private equity cases: briefs for review

Ten cases on made-up data. Learners see the text below. Answers are left out on purpose, so you can still solve them.
This page is written by `cases/build_pe.py`. Change the wording in `cases/pe_cases.py`.

## P1. Calls due soon

*Foundations. Skills: SELECT, WHERE, dates, ORDER BY.*

The investor relations team is about to send reminders. List every capital call due in the next 14 days, so nobody is surprised by a request for money.

**Rules**

- Today is 2026-11-16. Include due dates from 2026-11-16 through 2026-11-30, both days included.
- Leave out notices with the status 'cancelled'.
- Sort by due_date, then by notice_id.

**Return these columns:** `notice_id`, `fund_id`, `investor_id`, `amount_due`, `due_date`

**Tables you'll need:** `call_notices`

## P2. One company, many spellings

*Foundations. Skills: lower, trim, replace, GROUP BY, LIMIT.*

Several funds can own a stake in the same company, but each team types the name its own way. Find the five companies that appear most often across our funds.

**Rules**

- Clean a name by making it lowercase, removing periods and commas, removing ' inc', and trimming spaces.
- Count every holding, including ones that have been sold.
- Most holdings first.

**Return these columns:** `company`, `holdings`

**Tables you'll need:** `holdings`

## P3. Who are our investors?

*Bridge. Skills: JOIN, COUNT DISTINCT, SUM, GROUP BY.*

A partner wants a quick picture of who invests with us: for each type of investor, how many there are and how much they have promised in total.

**Rules**

- Only count investors with at least one commitment.
- One investor can commit to several funds. Count that investor once, but add up all of their commitments.

**Return these columns:** `investor_type`, `investors`, `total_committed`

**Tables you'll need:** `investors`, `commitments`

## P4. Money in, money out

*Bridge. Skills: CASE WHEN, SUM, abs, year.*

Show how much money investors paid in and how much we paid back to them, year by year.

**Rules**

- Money in is the type 'contribution'. Money out is the type 'distribution'.
- Before 2024, the old accounting system stored distributions as negative numbers. Show money_out as a positive number in every year.
- This is a first look at what was posted, so leave out reversal rows. Later cases deal with corrections.
- Show the year of posted_date as a number, like 2024. A year with no distributions shows 0.

**Return these columns:** `year`, `money_in`, `money_out`

**Tables you'll need:** `transactions`

## P5. Left to call

*Core. Skills: CTE, SUM before JOIN, NOT IN.*

Before planning new investments, each fund needs to know how much of its investors' promised money hasn't come in yet.

**Rules**

- committed is the total of a fund's commitments. paid_in is the total of its contributions.
- left_to_call is committed minus paid_in.
- A reversal row cancels the transaction named in its reverses_id. Don't count the cancelled transaction. reverses_id is empty on every other row.

**Return these columns:** `fund_name`, `committed`, `paid_in`, `left_to_call`

**Tables you'll need:** `funds`, `commitments`, `transactions`

## P6. Called but not paid

*Core. Skills: LEFT JOIN, COALESCE, CTE, reconciling.*

Some investors haven't fully paid a capital call that is already past its due date. Find who still owes money, and how much.

**Rules**

- A call is past due if its due_date is before 2026-11-16. Leave out cancelled notices.
- amount_paid is the total of the contributions for that notice_id. An investor can pay one notice in several parts, or not at all (show 0).
- A reversal row cancels the transaction named in its reverses_id. Don't count the cancelled transaction. reverses_id is empty on every other row.
- Only show notices where amount_owed is more than 0.

**Return these columns:** `notice_id`, `investor_name`, `amount_due`, `amount_paid`, `amount_owed`

**Tables you'll need:** `call_notices`, `investors`, `transactions`

## P7. The missing values

*Core. Skills: LEFT JOIN, conditions in ON, MAX, IS NULL.*

The September quarter-end report needs a value for every company we still own. Find the holdings that don't have a final one yet, so someone can chase them.

**Rules**

- We still own a holding if its exit_date is empty.
- A holding is missing if it has no valuation with an as_of_date of 2026-09-30 and the status 'final'. A draft doesn't count.
- last_valued is the most recent as_of_date the holding does have a final valuation for.

**Return these columns:** `holding_id`, `fund_id`, `last_valued`

**Tables you'll need:** `holdings`, `valuations`

## P8. Which value counts?

*Advanced. Skills: ROW_NUMBER, PARTITION BY, latest record.*

Teams can send a value for the same holding more than once: a draft, a final, then a correction. For the September quarter-end, find the one value to use for each holding.

**Rules**

- Only valuations with an as_of_date of 2026-09-30 and the status 'final'.
- If a holding has more than one, use the one with the latest submitted_at.
- Holdings with no final value for that date are left out.

**Return these columns:** `holding_id`, `fair_value`, `submitted_at`

**Tables you'll need:** `valuations`

## P9. Paid twice

*Advanced. Skills: LAG, PARTITION BY, date_diff, NOT IN.*

An investor called to say the same payment landed in their account twice. Find every distribution that looks like a repeat and hasn't been corrected yet.

**Rules**

- A repeat has the same fund, investor and amount as an earlier distribution posted 5 days before or less.
- Some funds pay the same amount every quarter. Those are real payments, not repeats.
- A reversal row cancels the transaction named in its reverses_id. Don't count the cancelled transaction. reverses_id is empty on every other row.
- transaction_id is the later payment. first_transaction_id is the one it repeats.

**Return these columns:** `transaction_id`, `first_transaction_id`, `investor_id`, `amount`, `days_apart`

**Tables you'll need:** `transactions`

## P10. The real fund report

*Advanced. Skills: several CTEs, window functions, combining every fix.*

The draft September report says our funds together are worth 1.5 times what investors paid in. Done correctly, it is 1.32. Rebuild the report fund by fund, with every fix from the earlier cases.

**Rules**

- paid_in is the total of contributions. paid_out is the total of distributions, as a positive number (they were stored as negatives before 2024).
- A reversal row cancels the transaction named in its reverses_id. Don't count the cancelled transaction. reverses_id is empty on every other row.
- Leave out repeated distributions: the same fund, investor and amount posted 5 days or less after an earlier one.
- value_held covers holdings with an empty exit_date. Use each one's latest final valuation: the most recent as_of_date, then the latest submitted_at.
- Valuations are in the holding's own currency. Convert them to US dollars with the 2026-09-30 rate (multiply by usd_rate).
- dpi is paid_out divided by paid_in. tvpi is paid_out plus value_held, divided by paid_in. Round both to 2 decimals, and value_held to the nearest dollar.
- Fund fees and cash are left out to keep the math simple.

**Return these columns:** `fund_name`, `paid_in`, `paid_out`, `value_held`, `dpi`, `tvpi`

**Tables you'll need:** `funds`, `transactions`, `holdings`, `valuations`, `fx_rates`

# A peek at the tables

The first three rows of each.

## call_notices (1,270 rows)

| notice_id | fund_id | investor_id | amount_due | due_date | status |
| --- | --- | --- | --- | --- | --- |
| N-0001 | F01 | INV-014 | 490,000 | 2019-05-06 | sent |
| N-0002 | F01 | INV-017 | 735,000 | 2019-05-06 | sent |
| N-0003 | F01 | INV-018 | 3,920,000 | 2019-05-06 | sent |

## commitments (161 rows)

| commitment_id | fund_id | investor_id | amount | signed_date |
| --- | --- | --- | --- | --- |
| COM-001 | F01 | INV-014 | 5,000,000 | 2019-01-25 |
| COM-002 | F01 | INV-017 | 7,500,000 | 2019-03-08 |
| COM-003 | F01 | INV-018 | 40,000,000 | 2019-03-07 |

## funds (12 rows)

| fund_id | fund_name | vintage_year | strategy |
| --- | --- | --- | --- |
| F01 | Larkspur Growth Fund I | 2019 | growth |
| F02 | Stonebridge Buyout Fund II | 2019 | buyout |
| F03 | Marlow Healthcare Partners I | 2020 | buyout |

## fx_rates (93 rows)

| currency | as_of_date | usd_rate |
| --- | --- | --- |
| USD | 2019-03-31 | 1 |
| EUR | 2019-03-31 | 1.07 |
| GBP | 2019-03-31 | 1.25 |

## holdings (92 rows)

| holding_id | fund_id | company_name | sector | currency | cost | invested_date | exit_date |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H-001 | F01 | Redwing Robotics, Inc. | industrials | USD | 18,210,000 | 2019-07-04 | 2023-12-21 |
| H-002 | F01 | Cedar Robotics | industrials | USD | 20,200,000 | 2021-06-07 | (empty) |
| H-003 | F01 | driftline software, inc | technology | USD | 16,820,000 | 2019-09-23 | (empty) |

## investors (60 rows)

| investor_id | investor_name | investor_type | country |
| --- | --- | --- | --- |
| INV-001 | Eastmere University Endowment | endowment | United States |
| INV-002 | Millbrook Employees Pension Plan | pension | United States |
| INV-003 | Dunmore Employees Pension Plan | pension | United States |

## transactions (1,890 rows)

| transaction_id | fund_id | investor_id | notice_id | type | amount | posted_date | reverses_id |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T-00001 | F02 | INV-039 | N-0136 | contribution | 196,000 | 2019-04-12 | (empty) |
| T-00002 | F02 | INV-044 | N-0137 | contribution | 980,000 | 2019-04-12 | (empty) |
| T-00003 | F02 | INV-001 | N-0127 | contribution | 2,450,000 | 2019-04-15 | (empty) |

## valuations (1,503 rows)

| valuation_id | holding_id | as_of_date | fair_value | status | submitted_at |
| --- | --- | --- | --- | --- | --- |
| V-00001 | H-007 | 2019-09-30 | 15,571,000 | draft | 2019-10-11 14:05:00 |
| V-00002 | H-003 | 2019-09-30 | 16,424,000 | final | 2019-10-21 13:45:00 |
| V-00003 | H-007 | 2019-09-30 | 16,743,000 | final | 2019-11-08 16:40:00 |
