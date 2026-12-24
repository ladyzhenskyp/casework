"""Generate the synthetic private equity dataset for Casework.

Everything here is invented: funds, investors, companies, amounts and exchange
rates. The generator is seeded, so running it again produces exactly the same
data (and the same answer keys).

Output: data/out/private_equity/<table>.parquet for the 8 tables (used by
cases/build_pe.py and the tutor) and data/arrow/private_equity/<table>.arrow
(loaded by the browser app).
"""
import random
from datetime import date, datetime, timedelta
from pathlib import Path

import duckdb

try:
    import pyarrow as pa  # writes the files the browser loads
except ImportError:
    pa = None

SEED = 20261116
rng = random.Random(SEED)

TODAY = date(2026, 11, 16)  # "today" for every case
QUARTER_END = date(2026, 9, 30)  # the report being prepared
SIGN_CHANGE = date(2024, 1, 1)  # distributions were stored as negatives before this

OUT = Path(__file__).parent / "out" / "private_equity"
OUT.mkdir(parents=True, exist_ok=True)
ARROW = Path(__file__).parent / "arrow" / "private_equity"
ARROW.mkdir(parents=True, exist_ok=True)


def business_day(d):
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def quarter_ends(first, last):
    out = []
    for y in range(first.year, last.year + 1):
        for m, dd in ((3, 31), (6, 30), (9, 30), (12, 31)):
            q = date(y, m, dd)
            if first <= q <= last:
                out.append(q)
    return out


# ------------------------------------------------------------------- fx_rates
BASE_RATE = {"USD": 1.0, "EUR": 1.10, "GBP": 1.28}
fx_rates, RATE = [], {}
for q in quarter_ends(date(2019, 3, 31), QUARTER_END):
    for cur, base in BASE_RATE.items():
        r = 1.0 if cur == "USD" else round(base * rng.uniform(0.95, 1.06), 4)
        fx_rates.append({"currency": cur, "as_of_date": q, "usd_rate": r})
        RATE[cur, q] = r

# ---------------------------------------------------------------------- funds
FUND_SPECS = [
    ("Larkspur Growth Fund I", 2019, "growth"), ("Stonebridge Buyout Fund II", 2019, "buyout"),
    ("Marlow Healthcare Partners I", 2020, "buyout"), ("Pinecrest Growth Fund II", 2020, "growth"),
    ("Harrow Lane Buyout Fund III", 2021, "buyout"), ("Quillfeather Venture Fund I", 2021, "venture"),
    ("Saltmarsh Europe Fund I", 2021, "buyout"), ("Larkspur Growth Fund II", 2022, "growth"),
    ("Copperfield Industrials Fund I", 2022, "buyout"), ("Quillfeather Venture Fund II", 2023, "venture"),
    ("Marlow Healthcare Partners II", 2023, "buyout"), ("Pinecrest Growth Fund III", 2024, "growth"),
]
funds = [{"fund_id": f"F{i:02d}", "fund_name": n, "vintage_year": v, "strategy": s}
         for i, (n, v, s) in enumerate(FUND_SPECS, 1)]

# ------------------------------------------------------------------ investors
PLACES = ["Alder County", "Brightwater", "Calder Valley", "Dunmore", "Eastmere", "Fairhollow", "Glenrock", "Hartwell",
          "Inverlea", "Juniper Bay", "Kingsmoor", "Lakehurst", "Millbrook", "Northfell", "Oakhaven", "Penrose",
          "Quarry Hill", "Ravensworth", "Silverton", "Thornbury"]
TYPES = [("pension", "Employees Pension Plan"), ("endowment", "University Endowment"), ("foundation", "Foundation"),
         ("family office", "Family Office"), ("insurance", "Mutual Insurance"), ("fund of funds", "Capital Partners")]
combos = [(p, t) for p in PLACES for t in TYPES]
rng.shuffle(combos)
investors = [{"investor_id": f"INV-{i:03d}", "investor_name": f"{p} {suffix}", "investor_type": t,
              "country": rng.choice(["United States"] * 6 + ["Canada", "United Kingdom", "Germany", "Netherlands"])}
             for i, (p, (t, suffix)) in enumerate(combos[:60], 1)]
ACTIVE = investors[:55]  # the last five are prospects with no commitment yet

# ---------------------------------------------------------------- commitments
commitments, by_fund = [], {f["fund_id"]: [] for f in funds}
pending = [i["investor_id"] for i in ACTIVE]  # everyone active gets at least one
rng.shuffle(pending)
for f in funds:
    size = rng.randint(11, 16)
    chosen = [pending.pop() for _ in range(min(len(pending), 6))]
    others = [i["investor_id"] for i in ACTIVE if i["investor_id"] not in chosen]
    chosen += rng.sample(others, size - len(chosen))
    for inv in sorted(chosen):
        c = {"commitment_id": f"COM-{len(commitments) + 1:03d}", "fund_id": f["fund_id"], "investor_id": inv,
             "amount": rng.choice([2, 3, 5, 5, 7.5, 10, 10, 12.5, 15, 20, 25, 40]) * 1_000_000,
             "signed_date": business_day(date(f["vintage_year"], 1, 5) + timedelta(days=rng.randint(0, 70)))}
        commitments.append(c)
        by_fund[f["fund_id"]].append(c)
assert not pending

# --------------------------------------------- call_notices and contributions
notices, txns = [], []


def add_txn(fund, inv, notice, kind, amount, posted, reverses=None):
    t = {"fund_id": fund, "investor_id": inv, "notice_id": notice, "type": kind, "amount": amount,
         "posted_date": posted, "_reverses": reverses}
    txns.append(t)
    return t


def add_call(fund, due, pct, status="sent"):
    made = []
    for c in by_fund[fund]:
        n = {"notice_id": f"N-{len(notices) + 1:04d}", "fund_id": fund, "investor_id": c["investor_id"],
             "amount_due": round(c["amount"] * pct), "due_date": due, "status": status}
        notices.append(n)
        made.append(n)
    return made


RECENT = {"F05": date(2026, 10, 14), "F07": date(2026, 10, 28), "F09": date(2026, 9, 22), "F11": date(2026, 11, 6),
          "F12": date(2026, 10, 7)}
NEXT_14 = {"F08": date(2026, 11, 20), "F10": date(2026, 11, 30)}
LATER = {"F06": date(2026, 12, 3), "F12": date(2026, 12, 15)}
settled, recent = [], []
for f in funds:
    fid, age = f["fund_id"], 2026 - f["vintage_year"]
    target = min(0.88, 0.30 + 0.10 * age)
    n_calls = min(9, 2 + age)
    start, end = date(f["vintage_year"], 4, 10), date(2026, 6, 15)
    for k in range(n_calls):
        due = business_day(start + (end - start) * k // n_calls + timedelta(days=rng.randint(0, 25)))
        settled += add_call(fid, due, round(target / n_calls, 3))
    if fid in ("F02", "F06", "F09"):  # a whole call withdrawn, never paid
        add_call(fid, business_day(date(2025, 5, 12) + timedelta(days=rng.randint(0, 200))), 0.05, "cancelled")
    if fid in RECENT:
        recent += add_call(fid, RECENT[fid], 0.06)
    if fid in NEXT_14:
        add_call(fid, NEXT_14[fid], 0.05)
    if fid in LATER:
        add_call(fid, LATER[fid], 0.05)
add_call("F04", date(2026, 11, 24), 0.04, "cancelled")  # withdrawn and moved to December
add_call("F04", date(2026, 12, 9), 0.04)
for n in [n for n in notices if n["fund_id"] == "F08" and n["due_date"] == NEXT_14["F08"]][2:4]:
    n["status"] = "cancelled"  # two investors excused from this call


def pay(n, amount=None, days=None):
    days = rng.randint(-3, 2) if days is None else days
    return add_txn(n["fund_id"], n["investor_id"], n["notice_id"], "contribution",
                   n["amount_due"] if amount is None else amount, business_day(n["due_date"] + timedelta(days=days)))


def reverse(t, days):
    return add_txn(t["fund_id"], t["investor_id"], t["notice_id"], "reversal", -t["amount"],
                   business_day(t["posted_date"] + timedelta(days=days)), t)


special = rng.sample(settled, 34)
twice, bounced, split = special[:12], special[12:17], special[17:]
for n in settled:
    if any(n is s for s in split):  # paid in two wires
        first = round(n["amount_due"] * rng.choice([0.4, 0.5, 0.6]))
        pay(n, first)
        pay(n, n["amount_due"] - first, rng.randint(4, 15))
        continue
    t = pay(n)
    if any(n is s for s in twice):  # entered twice by mistake, then corrected
        reverse(pay(n, days=3), rng.randint(2, 9))
    elif any(n is s for s in bounced):  # the wire bounced and was sent again
        reverse(t, 3)
        pay(n, days=12)

recent_pick = rng.sample(recent, 21)
unpaid, short, returned = recent_pick[:8], recent_pick[8:17], recent_pick[17:]
for n in recent:
    if any(n is s for s in unpaid):
        continue
    if any(n is s for s in short):
        pay(n, round(n["amount_due"] * rng.choice([0.5, 0.75, 0.8, 0.9])))
    elif any(n is s for s in returned):  # the wire bounced and has not been sent again
        reverse(pay(n, days=-2), 2)
    else:
        pay(n)

# ------------------------------------------------------------------- holdings
FIRST = ["Cedar", "Bluefin", "Orchard", "Tallgrass", "Ironbark", "Moonrise", "Halcyon", "Redwing", "Stillwater",
         "Amberley", "Fieldstone", "Northlight", "Quickstep", "Sunforge", "Westerly", "Birchwood", "Clearpath",
         "Driftline"]
SECOND = ["Labs", "Logistics", "Health", "Foods", "Robotics", "Software", "Dental Group", "Energy"]
SECTORS = {"Labs": "healthcare", "Logistics": "industrials", "Health": "healthcare", "Foods": "consumer",
           "Robotics": "industrials", "Software": "technology", "Dental Group": "healthcare", "Energy": "energy"}
names = [f"{a} {b}" for a in FIRST for b in SECOND]
rng.shuffle(names)
popular = dict(zip(names[:5], (8, 7, 6, 5, 4)))  # clear winners, so the top five has no ties
rest = names[5:]

slots = {f["fund_id"]: [] for f in funds}
for name, k in popular.items():
    for fid in rng.sample(list(slots), k):
        slots[fid].append(name)
pairs = rest[:12]  # twelve companies held by two funds
for name in pairs:
    for fid in sorted(rng.sample(list(slots), 2)):
        slots[fid].append(name)
singles = iter(rest[12:])
total = sum(len(v) for v in slots.values())
while total < 92:
    fid = min(slots, key=lambda x: (len(slots[x]), x))
    slots[fid].append(next(singles))
    total += 1


def as_typed(name):
    """The same company, the way different people type it."""
    return rng.choice([name, f"{name} Inc.", f"{name}, Inc.", f"{name.lower()}, inc", f"{name.upper()} INC", f"{name} "])


def paid_in(fid):
    dead = {id(t["_reverses"]) for t in txns if t["_reverses"]}
    return sum(t["amount"] for t in txns if t["fund_id"] == fid and t["type"] == "contribution" and id(t) not in dead)


holdings = []
for f in funds:
    fid = f["fund_id"]
    weights = [rng.uniform(0.6, 1.6) for _ in slots[fid]]
    budget = paid_in(fid) * 0.9
    first, last = date(f["vintage_year"], 6, 1), date(min(f["vintage_year"] + 3, 2025), 6, 30)
    for name, w in zip(slots[fid], weights):
        cur = rng.choice(["EUR", "EUR", "GBP"]) if fid == "F07" else rng.choice(["USD"] * 9 + ["EUR", "GBP"])
        invested = business_day(first + timedelta(days=rng.randint(0, (last - first).days)))
        cost = round(budget * w / sum(weights) / BASE_RATE[cur], -4)
        exit_date = None
        if f["vintage_year"] <= 2022 and rng.random() < 0.36:
            lo = invested + timedelta(days=700)
            hi = date(2026, 7, 31)
            if lo < hi:
                exit_date = business_day(lo + timedelta(days=rng.randint(0, (hi - lo).days)))
        holdings.append({"holding_id": f"H-{len(holdings) + 1:03d}", "fund_id": fid, "company_name": as_typed(name),
                         "sector": SECTORS[name.split(" ", 1)[1]], "currency": cur, "cost": cost,
                         "invested_date": invested, "exit_date": exit_date,
                         "_growth": rng.choice([0.82, 0.95, 1.05, 1.1, 1.14, 1.2, 1.3])})

# -------------------------------------------- distributions (exits and income)


def pay_out(fid, total_usd, day):
    whole = sum(c["amount"] for c in by_fund[fid])
    for c in by_fund[fid]:
        amt = round(total_usd * c["amount"] / whole)
        add_txn(fid, c["investor_id"], None, "distribution", -amt if day < SIGN_CHANGE else amt, day)


def multiple(h, on):
    years = (on - h["invested_date"]).days / 365.25
    return h["_growth"] ** years


for h in holdings:
    if h["exit_date"]:
        usd = h["cost"] * BASE_RATE[h["currency"]] * min(multiple(h, h["exit_date"]), 3.2)
        pay_out(h["fund_id"], usd, business_day(h["exit_date"] + timedelta(days=rng.randint(20, 50))))
for fid, total_usd in (("F02", 900_000), ("F03", 750_000), ("F09", 480_000)):  # the same income payment every quarter
    for q in quarter_ends(date(2024, 12, 31), date(2026, 6, 30)):
        pay_out(fid, total_usd, business_day(q + timedelta(days=25)))

new_style = [t for t in txns if t["type"] == "distribution" and t["posted_date"] >= SIGN_CHANGE
             and t["posted_date"] < date(2026, 10, 20)]
for i, t in enumerate(rng.sample(new_style, 22)):
    gap = rng.choice([g for g in (1, 2, 3, 4, 5) if (t["posted_date"] + timedelta(days=g)).weekday() < 5])
    copy = add_txn(t["fund_id"], t["investor_id"], None, "distribution", t["amount"], t["posted_date"] + timedelta(days=gap))
    if i < 7:  # accounting already caught these
        reverse(copy, rng.randint(3, 12))

order = {"contribution": 0, "distribution": 0, "reversal": 1}
txns.sort(key=lambda t: (t["posted_date"], order[t["type"]], t["fund_id"], t["investor_id"]))
for i, t in enumerate(txns, 1):
    t["transaction_id"] = f"T-{i:05d}"
for t in txns:
    t["reverses_id"] = t["_reverses"]["transaction_id"] if t["_reverses"] else None

# ----------------------------------------------------------------- valuations
active = [h for h in holdings if not h["exit_date"]]
pick = rng.sample(active, 41)
missing = {h["holding_id"] for h in pick[:7]}  # nothing sent for September
draft_only = {h["holding_id"] for h in pick[7:11]}  # a draft, never finalized
corrected = {h["holding_id"] for h in pick[11:20]}  # final, then a corrected final
newer_draft = {h["holding_id"] for h in pick[20:28]}  # final, then someone saved a newer draft
draft_first = {h["holding_id"] for h in pick[28:]}  # the normal path: draft, then final
valuations = []


def add_value(h, q, value, status, days):
    at = datetime(q.year, q.month, q.day) + timedelta(days=days, hours=rng.randint(9, 17), minutes=rng.randint(0, 59))
    valuations.append({"holding_id": h["holding_id"], "as_of_date": q, "fair_value": round(value, -3),
                       "status": status, "submitted_at": at})


for h in holdings:
    last = min(h["exit_date"] - timedelta(days=1), QUARTER_END) if h["exit_date"] else QUARTER_END
    for q in quarter_ends(h["invested_date"], last):
        v = h["cost"] * min(multiple(h, q), 3.2) * rng.uniform(0.97, 1.03)
        hid = h["holding_id"]
        if q == QUARTER_END:
            if hid in missing:
                continue
            if hid in draft_only:
                add_value(h, q, v, "draft", rng.randint(20, 44))
            elif hid in corrected:
                add_value(h, q, v * rng.choice([0.85, 0.9, 1.12, 1.2]), "final", rng.randint(12, 25))
                add_value(h, q, v, "final", rng.randint(28, 45))
            elif hid in newer_draft:
                add_value(h, q, v, "final", rng.randint(12, 25))
                add_value(h, q, v * rng.choice([0.88, 1.08, 1.15]), "draft", rng.randint(28, 45))
            else:
                if hid in draft_first:
                    add_value(h, q, v * rng.choice([0.93, 1.06]), "draft", rng.randint(8, 18))
                add_value(h, q, v, "final", rng.randint(20, 44))
        else:
            if rng.random() < 0.12:
                add_value(h, q, v * rng.choice([0.93, 1.06]), "draft", rng.randint(8, 18))
            add_value(h, q, v, "final", rng.randint(20, 44))
valuations.sort(key=lambda v: (v["submitted_at"], v["holding_id"]))
for i, v in enumerate(valuations, 1):
    v["valuation_id"] = f"V-{i:05d}"

# ---------------------------------------------------------------------- write
SCHEMAS = {
    "funds": "fund_id VARCHAR, fund_name VARCHAR, vintage_year INTEGER, strategy VARCHAR",
    "investors": "investor_id VARCHAR, investor_name VARCHAR, investor_type VARCHAR, country VARCHAR",
    "commitments": "commitment_id VARCHAR, fund_id VARCHAR, investor_id VARCHAR, amount DOUBLE, signed_date DATE",
    "call_notices": "notice_id VARCHAR, fund_id VARCHAR, investor_id VARCHAR, amount_due DOUBLE, due_date DATE, status VARCHAR",
    "transactions": "transaction_id VARCHAR, fund_id VARCHAR, investor_id VARCHAR, notice_id VARCHAR, type VARCHAR, amount DOUBLE, posted_date DATE, reverses_id VARCHAR",
    "holdings": "holding_id VARCHAR, fund_id VARCHAR, company_name VARCHAR, sector VARCHAR, currency VARCHAR, cost DOUBLE, invested_date DATE, exit_date DATE",
    "valuations": "valuation_id VARCHAR, holding_id VARCHAR, as_of_date DATE, fair_value DOUBLE, status VARCHAR, submitted_at TIMESTAMP",
    "fx_rates": "currency VARCHAR, as_of_date DATE, usd_rate DOUBLE",
}
DATA = {"funds": funds, "investors": investors, "commitments": commitments, "call_notices": notices,
        "transactions": txns, "holdings": holdings, "valuations": valuations, "fx_rates": fx_rates}

con = duckdb.connect()
for name, schema in SCHEMAS.items():
    cols = [c.split()[0] for c in schema.split(", ")]
    con.execute(f"CREATE TABLE {name} ({schema})")
    con.executemany(f"INSERT INTO {name} VALUES ({', '.join('?' for _ in cols)})", [[r[c] for c in cols] for r in DATA[name]])
    con.execute(f"COPY {name} TO '{OUT / (name + '.parquet')}' (FORMAT PARQUET, COMPRESSION ZSTD)")
    if pa:
        tbl = con.execute(f"SELECT * FROM {name}").arrow()
        if hasattr(tbl, "read_all"):
            tbl = tbl.read_all()
        with pa.OSFile(str(ARROW / f"{name}.arrow"), "wb") as sink:
            with pa.ipc.new_stream(sink, tbl.schema) as writer:
                writer.write_table(tbl)
    print(f"{name:14s} {len(DATA[name]):>6,} rows")
if not pa:
    print("\nThe browser files in data/arrow/private_equity were NOT updated: that needs pyarrow (pip install pyarrow).")
