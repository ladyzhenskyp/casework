"""Plain names for the mistakes planted in the cases and drills.

SPOILERS: this file says what the trap is in every case. Solve a case before reading its line.

When a learner's wrong result equals a case's planted wrong answer, the app saves the idea
behind it (site/app/misses.js). Several cases can share an idea, so repeats add up.
"""

IDEAS = {
    "missed_value": "Left out one of the values the rules ask for",
    "raw_text": "Used text before it was fully cleaned up",
    "blank_text": "Checked for NULL and missed blank text",
    "missing_match": "Checked for an empty ID instead of a missing match",
    "last_day": "Left out the last day of a date range",
    "skipped_filter": "Skipped a filter the rules ask for",
    "wrong_period": "Used all the data instead of the dates asked for",
    "boundary": "Mixed up < and <= at the edge of a group",
    "date_part": "Grouped dates by the wrong part",
    "wrong_events": "Counted events that shouldn't count",
    "counted_twice": "Counted the same record more than once",
    "wrong_thing": "Counted the wrong thing",
    "wrong_latest": "Picked the wrong row as the latest one",
    "sign": "Added amounts with the wrong sign",
    "raw_figures": "Used the raw figures without the fixes",
    "lost_rows": "Lost the rows that had no match in a join",
    "and_or": "Mixed AND and OR without parentheses",
    "not_or": "Used OR to rule out two values, which rules out nothing",
    "date_order": "Put the dates in date_diff in the wrong order",
    "join_condition": "Joined tables on the wrong condition, or on none",
    "weekday_numbers": "Used the wrong numbers for days of the week",
    "count_case": "Used COUNT where SUM was needed",
    "week_start": "Filtered by each date instead of the start of its week",
    "wrong_average": "Compared with the wrong average",
    "sort_direction": "Sorted in the wrong direction",
}

TRAPS = {
    "01": "missed_value", "02": "missed_value", "03": "raw_text", "04": "missing_match",
    "B1": "last_day", "B2": "skipped_filter", "B3": "boundary", "B4": "date_part", 
    "05": "date_part", "06": "wrong_events", "09": "skipped_filter", "10": "counted_twice",
    "11": "wrong_thing", "12": "wrong_latest", "13": "skipped_filter", "14": "counted_twice",
    "P1": "skipped_filter", "P2": "raw_text", "P3": "counted_twice", "P4": "sign", "P5": "counted_twice",
    "P6": "lost_rows", "P8": "wrong_latest", "P9": "skipped_filter", "P10": "raw_figures",
    "basics4": "sort_direction",
    "andor1": "and_or", "andor2": "and_or", "andor3": "and_or", "andor4": "not_or",
    "dates2": "skipped_filter", "dates3": "date_order", "dates4": "last_day",
    "text2": "raw_text", "text3": "raw_text", "text4": "blank_text",
    "joins1": "join_condition", "joins2": "skipped_filter", "joins3": "join_condition",
    "groups1": "wrong_thing", "groups2": "wrong_thing", "groups3": "skipped_filter",
    "having1": "wrong_period", "having2": "and_or",
    "case1": "missed_value", "case2": "weekday_numbers", "case3": "count_case",
    "time1": "week_start", "time2": "skipped_filter", "time3": "date_part",
    "cte1": "wrong_thing", "cte2": "wrong_period", "cte3": "wrong_average",
}

# No name, so a match is saved as plain wrong rows. "empty": the planted answer has no rows, and many
# different mistakes give no rows. "contrived": the planted query proves the answer key but isn't a
# mistake a person would make. "columns": a different number of columns looks the same as exploring.
UNNAMED = {
    "P7": "empty", "text1": "empty", "B5": "empty", "basics3": "empty", "dates1": "empty", "joins4": "empty", "having3": "empty",
    "07": "contrived", "08": "contrived", "15": "contrived",
    "basics1": "columns", "basics2": "columns",
}
