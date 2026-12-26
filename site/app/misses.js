// Saves what went wrong, so a later page can show each learner what trips them up.
// Kept inside the learner's own progress (progress.misses). Holds the kind of mistake,
// the case or question and the time: never the query text.
//
// kind "trap":     the result equals the wrong answer planted in the case (key: the idea behind it)
// kind "error":    DuckDB couldn't run the query (key: the type of error)
// kind "rows":     any other wrong result (key: empty / short / extra / repeated / order / different)
// kind "question": a missed quiz or test question (key: its concept)

const KEEP = 500;

/** Sort a DuckDB error into a short list. null when it isn't about the query itself. */
export function errorKind(message, query) {
  const m = String(message);
  if (!/^(Parser|Binder|Catalog|Conversion|Invalid Input|Out of Range|Not implemented) Error/i.test(m)) return null;
  if (/must appear in the GROUP BY clause/i.test(m)) return "group_by";
  if (/(WHERE|GROUP BY|JOIN) clause cannot contain aggregates|aggregate function calls cannot be nested/i.test(m)) return "aggregate_place";
  if (/^Parser Error/i.test(m)) return "syntax";
  const name = (m.match(/Referenced column "([^"]+)" not found/i) || [])[1];
  if (name && query.includes(`"${name}"`)) return "double_quotes"; // "open" is read as a column name
  if (/Ambiguous reference/i.test(m)) return "ambiguous";
  if (/Cannot compare|Cannot mix|explicit (type )?cast|No function matches|^Conversion Error|Could not convert/i.test(m)) return "types";
  if (/not found|does not exist|does not have a column/i.test(m)) return "name";
  return "other";
}

const LOOKING = /^select \* from \w+( limit \d+)?$/;
/** The query without comments or extra spaces, to tell a new attempt from the same one again. */
function tidy(query) {
  return query.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").replace(/[ ;]+$/, "").trim().toLowerCase();
}
/** A short code for a query. It can't be turned back into the query. */
function code(text) {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 15;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** The same code cases/build.py makes (see fingerprint there). Keep the two in step. */
export async function fingerprint(rows, expectedRows, inOrder = false) {
  const prec = expectedRows[0].map((_, i) => {
    let d = null;
    for (const r of expectedRows) if (typeof r[i] === "number") d = Math.max(d ?? 0, (String(r[i]).split(".")[1] || "").length);
    return d ?? 2;
  });
  const cell = (v, d) => v === null ? "~" : typeof v === "boolean" ? `b${Number(v)}`
    : typeof v === "number" ? `n${Math.floor(v * 10 ** d + 0.5)}` : "s" + String(v).toLowerCase();
  const lines = rows.map((r) => r.map((v, i) => cell(v, prec[i])).join("\x1f"));
  if (!inOrder) lines.sort();
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\x1e")));
  return [...new Uint8Array(hash)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Is this wrong result the one planted in the case? Columns may be in the brief's order or matched by name. */
async function isTrap(item, actual) {
  const t = item.trap;
  if (!t || actual.rows.length !== t.rows || !globalThis.crypto?.subtle) return false;
  const orders = [null];
  const names = actual.columns.map((c) => String(c).toLowerCase());
  const byName = item.expected.columns.map((c) => names.indexOf(String(c).toLowerCase()));
  if (new Set(byName).size === byName.length && !byName.includes(-1) && byName.some((x, i) => x !== i)) orders.push(byName);
  for (const o of orders) {
    const rows = o ? actual.rows.map((r) => o.map((i) => r[i])) : actual.rows;
    if (await fingerprint(rows, item.expected.rows, Boolean(t.order)) === t.mark) return true;
  }
  return false;
}

/**
 * Was this wrong result a try at the answer, or a look around? Nobody can tell for sure, so
 * this only says yes when the columns look like the ones asked for, and skips when unclear.
 * At least one must match by name or by what's in it. The rest may be figures that came out
 * wrong, but not other columns straight from a table. rawColumns: every table column name.
 */
export function looksLikeTry(expected, actual, text, rawColumns) {
  const limit = Number((text.match(/ limit (\d+)$/) || [])[1]);
  if (limit && actual.rows.length === limit && expected.rows.length !== limit) return false; // a peek at the first few rows
  const fold = (v) => (typeof v === "string" ? v.toLowerCase() : v);
  const values = (t, i) => new Set(t.rows.map((r) => fold(r[i])).filter((v) => v !== null && v !== ""));
  const names = actual.columns.map((c) => String(c).toLowerCase());
  const have = names.map((_, i) => values(actual, i));
  const want = expected.columns.map((_, j) => values(expected, j));
  const number = (set) => [...set].every((v) => typeof v === "number");
  const alike = (a, b) => { // half of the shorter list is in both; a handful of numbers proves nothing
    const [few, many] = a.size < b.size ? [a, b] : [b, a];
    if (!few.size || (number(few) && few.size < 5)) return false;
    return [...few].filter((v) => many.has(v)).length * 2 >= few.size;
  };
  const left = new Set(names.keys());
  const claim = (fits) => (j) => {
    const i = [...left].find((k) => fits(k, j));
    return i === undefined ? true : !left.delete(i); // keeps the columns still without a match
  };
  const all = expected.columns.map((_, j) => j);
  const open = all.filter(claim((i, j) => names[i] === String(expected.columns[j]).toLowerCase())).filter(claim((i, j) => alike(have[i], want[j])));
  if (open.length === all.length) return false;
  return open.every((j) => number(want[j])) && [...left].every((i) => number(have[i]) && !rawColumns.has(names[i]));
}

function rowsKind({ status, details: d }) {
  if (status === "order") return "order";
  if (!d.actualRows) return "empty";
  if (status === "short") return "short";
  if (status === "extra") return d.extraCount ? "extra" : "repeated";
  return "different";
}

function add(progress, miss) {
  const list = (progress.misses ||= []);
  if (list.some((x) => x.id === miss.id)) return false;
  list.push(miss);
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  return true;
}

/**
 * One run of a case or drill that wasn't solved yet. Returns true when something was saved.
 * Looking around isn't a mistake: a different number of columns, a plain look at a table,
 * or columns that don't look like the answer's. The planted wrong answer always counts.
 */
export async function recordRun(progress, item, { query, error, checked, rawColumns = new Set() }) {
  progress.missesSince ||= new Date().toISOString();
  const text = tidy(query);
  const save = (kind, key) => add(progress, { id: `${item.id}:${code(text)}`, at: new Date().toISOString(), item: item.id, kind, key });
  if (error) {
    const key = errorKind(error, query);
    return key ? save("error", key) : false;
  }
  const { actual, result } = checked;
  if (result.match || result.status === "columns" || LOOKING.test(text)) return false;
  if (await isTrap(item, actual)) return save("trap", item.trap.idea);
  if (result.status !== "order" && !looksLikeTry(item.expected, actual, text, rawColumns)) return false;
  return save("rows", rowsKind(result));
}

/** A missed quiz or test question. Missing it again another day counts again. */
export function recordQuestion(progress, { quizId, index, concept, level }) {
  progress.missesSince ||= new Date().toISOString();
  const at = new Date().toISOString();
  return add(progress, { id: `${quizId}:${index}:${at}`, at, item: quizId, q: index, level, kind: "question", key: concept });
}

/** Combine two copies: every mistake once, oldest first, the latest 500. */
export function mergeMisses(local = [], server = []) {
  const all = new Map();
  for (const m of [...server, ...local]) if (!all.has(m.id) || m.at < all.get(m.id).at) all.set(m.id, m);
  return [...all.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-KEEP);
}
