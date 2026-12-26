// Casework workspace: learning path, brief, SQL editor, in-browser DuckDB and answer checking.
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm";
import {
  EditorView, EditorState, Compartment, Prec, keymap, placeholder, basicSetup,
  sql, PostgreSQL, HighlightStyle, syntaxHighlighting, tags, indentWithTab,
} from "../vendor/codemirror.js";
import { compareResults, normalizeValue, statusLabel } from "./checker.js";
import { splitStatements } from "./statements.js";
import { createTutor } from "./tutor.js";
import { createQuiz } from "./quiz.js";
import * as motion from "./motion.js";
import { createAccount } from "./account.js";
import { createLevels } from "./levels.js";
import { recordRun, recordQuestion } from "./misses.js";
import { runTour } from "./tour.js";
import { createProgressPage } from "./progress.js";

// Each subject has its own cases, tables and solved count. The SQL levels are shared:
// a level test passed in Support Operations opens that level in both. Drills, quizzes
// and tests exist only in Support Operations so far.
const SUPPORT = "support";
const SUBJECTS = {
  support: { name: "Support Operations", note: "Tickets, response times and plan syncs", dir: "",
    systems: [
      ["CRM", ["customers"]],
      ["Helpdesk", ["helpdesk_orgs", "tickets", "ticket_events", "agents", "sla_policies"]],
      ["Survey tool", ["csat_responses"]],
      ["Integration", ["integration_sync_log"]],
    ] },
  pe: { name: "Private Equity", note: "Investors, fund cash flows and valuations", dir: "private_equity/",
    systems: [
      ["Accounting", ["funds", "commitments", "transactions"]],
      ["Investor portal", ["investors", "call_notices"]],
      ["Portfolio tracker", ["holdings", "valuations"]],
      ["Rates feed", ["fx_rates"]],
    ],
    words: [
      ["Commitment", "the total an investor promises to a fund."],
      ["Capital call", "the fund asking for part of that promise."],
      ["Contribution", "the money the investor pays in."],
      ["Distribution", "money the fund pays back to the investor."],
      ["Holding", "one fund's stake in one company."],
      ["Fair value", "what a holding is worth on a given date."],
    ] },
};
const tablesOf = (s) => SUBJECTS[s].systems.flatMap(([, tables]) => tables);
const LEVELS = [["foundations", "Foundations"], ["bridge", "Bridge"], ["core", "Core"], ["advanced", "Advanced"]];
const MAX_ROWS_SHOWN = 500;
const STORE_KEY = "casework.progress.v1";
const $ = (id) => document.getElementById(id);

let ALL_CASES = [];   // every subject's cases
let CASES = [];       // the open subject's cases
let subject = SUPPORT;
let current = null;
let conn = null;
let view = null;
let schema = {};
let tableCounts = {};
let loadingDoc = false;
let tutor = null;
let QUIZZES = []; // practice quizzes
let TESTS = [];   // one test per level; passing it opens the next level
let POOLS = [];   // extra practice questions, used only by fresh practice
let DRILL_SETS = [];
const DRILLS = {}; // drill id -> drill (drills work like small cases)
let mode = "case"; // case | quiz | picker | checkpoint | locked | progress
let booted = false; // after the first load, switching items animates
let pickerLevel = null;
const findItem = (id) => ALL_CASES.find((c) => c.id === id) || DRILLS[id];
const subjectOf = (item) => item?.subject || SUPPORT; // drills belong to Support Operations
const isDrill = (item) => item?.kind === "drill";
let quiz = null; // quiz controller; quiz.active while a quiz or test is open
let levels = null; // level tests and locks (levels.js)
let progressPage = null; // the Your progress page (progress.js)
let tutorOn = false; // the server has a Claude key, so tests can get tutor-written versions
let pendingUnlock = []; // levels a test just opened, animated on the next case-list draw
const BASICS = "basics"; // SQL Basics 101: an optional warm-up set, outside the levels (never locked, never counted)
const levelName = (lv) => (lv === BASICS ? "SQL Basics 101" : LEVELS.find(([k]) => k === lv)?.[1] || lv);
const LOCK_SVG = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><rect x="2.5" y="5.5" width="7" height="5" rx="1.2" stroke="currentColor" stroke-width="1.3"/><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" stroke="currentColor" stroke-width="1.3"/></svg>';
const lastRun = {}; // case id -> short description of the latest run, for the tutor

/* ---------------- progress (this browser, plus the account when signed in) ---------------- */
function loadProgress() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || { cases: {}, last: null }; }
  catch { return { cases: {}, last: null }; }
}
function saveProgress() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); } catch { /* private mode: keep in memory */ }
  account?.queueSave();
}
let account = null;
const progress = loadProgress();
const settings = () => (progress.settings ||= { hideReturns: false, hideTables: false });
const caseState = (id) => (progress.cases[id] ||= { status: "new", hints: 0, query: null });

/* ---------------- subjects (the menu in the top bar; a switch in the path on phones) ---------------- */
const subjectCases = (s) => ALL_CASES.filter((c) => subjectOf(c) === s);
const solvedText = (s) => `${solvedIn(subjectCases(s))} of ${subjectCases(s).length}`;

/** Make a subject the open one: its cases, path and tables. Doesn't open a case by itself. */
function useSubject(s) {
  if (s === subject && CASES.length) return;
  subject = s;
  CASES = subjectCases(s);
  for (const k of Object.keys(foldChoice)) delete foldChoice[k];
  lastHere = null;
  showTables(s);
}
/** Switch from the menu: back to the case you left in that subject, or its first one. */
function switchSubject(s) {
  if (s === subject) return;
  const place = progress.places?.[s];
  openCase(subjectOf(findItem(place)) === s && findItem(place) ? place : subjectCases(s)[0].id);
}
function renderSubjects() {
  $("subject-name").textContent = SUBJECTS[subject].name;
  $("subject-list").innerHTML = Object.entries(SUBJECTS).map(([k, s]) =>
    `<button type="button" class="subj" data-s="${k}" ${k === subject ? 'aria-current="true"' : ""}>
      <span class="tk" aria-hidden="true">${k === subject ? TICK : ""}</span><b>${s.name}</b><span class="ct">${solvedText(k)}<span class="sr"> solved</span></span><small>${s.note}</small></button>`).join("");
}
function setSubjectMenu(open) {
  $("subject-pop").hidden = !open;
  $("subject-btn").setAttribute("aria-expanded", String(open));
  if (open) { renderSubjects(); motion.rise([$("subject-pop")], { y: -6, dur: 220 }); }
}
function setupSubjects() {
  const box = $("subject"), btn = $("subject-btn"), pop = $("subject-pop");
  const shown = () => !pop.hidden;
  btn.addEventListener("click", () => setSubjectMenu(!shown()));
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-s]");
    if (!b) return;
    setSubjectMenu(false);
    btn.focus({ preventScroll: true });
    switchSubject(b.dataset.s);
  });
  document.addEventListener("pointerdown", (e) => { if (shown() && !box.contains(e.target)) setSubjectMenu(false); });
  box.addEventListener("focusout", (e) => { if (shown() && e.relatedTarget && !box.contains(e.relatedTarget)) setSubjectMenu(false); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && shown()) { setSubjectMenu(false); btn.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (!shown()) setSubjectMenu(true);
    const items = [...pop.querySelectorAll(".subj")], at = items.indexOf(document.activeElement);
    items[at < 0 ? 0 : (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  });
}

/* ---------------- learning path (side bar; a drawer on phones) ---------------- */
// Each level lists what to do in order: cases, drills, checkpoint quiz, level test.
// Finished levels fold to a summary, locked ones to a heading, so the level
// you're on gets the room. Clicking a heading folds or unfolds its level.
const CHECK = '<svg viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 5.2 4.2 7.4 8 3" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TICK = '<svg viewBox="0 0 16 16" fill="none"><path d="m3.5 8.4 3 3 6-6.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CARET = '<svg class="lvl-caret" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const foldChoice = {};      // level -> true (open) or false (folded), when the learner chose
let lastHere = null;        // the level of the open item, to notice when it changes
let checkpointLevel = null; // while a checkpoint page is open
let lockedLevel = null;     // while a locked level's card is open

/** The round (cases) or square (drills, quiz, test) mark at the start of a row. */
function mark(state, title, square = false) {
  const tick = state === "solved" || state === "hinted" ? CHECK : "";
  return `<span class="st ${state}${square ? " sq" : ""}" title="${esc(title)}">${tick}<span class="sr">${esc(title)}.</span></span>`;
}
function caseMark(id) {
  const s = caseState(id);
  if (s.status === "solved") return mark(s.hints || s.walkthrough ? "hinted" : "solved", s.walkthrough ? "Solved with help" : s.hints ? "Solved with hints" : "Solved");
  return s.status === "started" ? mark("started", "Started") : mark("", "Not started");
}
const countMark = (done, total, square) => (done >= total ? mark("solved", "Done", square) : done ? mark("started", "Started", square) : mark("", "Not started", square));

const levelCases = (lv) => CASES.filter((c) => c.level === lv);
const levelDrills = (lv) => (subject === SUPPORT ? DRILL_SETS.filter((d) => d.level === lv).flatMap((d) => d.drills) : []);
const solvedIn = (items) => items.filter((x) => caseState(x.id).status === "solved").length;
const hasCheckpoint = (lv) => subject === SUPPORT && practicePool(lv).length > 0;
const levelTest = (lv) => (subject === SUPPORT ? levels.testFor(lv) : null);

/** Every practice set taken in a level: its fixed quizzes, tutor-written sets and mixed practice. */
function checkpointState(lv) {
  if (!hasCheckpoint(lv)) return { best: null, going: false };
  const sets = QUIZZES.filter((q) => q.level === lv);
  const all = [...sets, ...sets.flatMap((q) => progress.generated?.[q.id] || [])].map((q) => ({ id: q.id, size: q.questions.length }));
  all.push({ id: `practice-${lv}`, size: 6 });
  const taken = all.map((x) => ({ ...x, best: progress.quizzes?.[x.id]?.best })).filter((x) => x.best != null);
  const best = taken.sort((x, y) => y.best / y.size - x.best / x.size)[0] || null;
  return { best, going: all.some((x) => progress.sessions?.[x.id]) };
}

/** Progress through a level, each case and each other step counting the same. Basics 101 is optional and never counts. */
function levelStats(lv) {
  const cases = levelCases(lv), drills = levelDrills(lv), test = levelTest(lv);
  const solved = solvedIn(cases), drilled = solvedIn(drills), cp = checkpointState(lv);
  const passed = Boolean(test) && levels.passed(lv);
  const steps = cases.length + (drills.length ? 1 : 0) + (hasCheckpoint(lv) ? 1 : 0) + (test ? 1 : 0);
  const done = solved + (drills.length ? drilled / drills.length : 0) + (hasCheckpoint(lv) && cp.best ? 1 : 0) + (passed ? 1 : 0);
  return { cases, drills, test, solved, drilled, cp, passed,
    pct: steps ? Math.round((100 * done) / steps) : 0,
    touched: done > 0 || cp.going || [...cases, ...drills].some((x) => caseState(x.id).status !== "new") || Boolean(test && levels.tries(test.id)),
    finished: test ? passed : cases.length > 0 && solved === cases.length };
}

/** The level that the open case, drill, quiz or test belongs to. */
function hereLevel() {
  const lv = mode === "case" ? current?.level : mode === "picker" ? pickerLevel : mode === "locked" ? null
    : quiz?.active ? (quiz.id.startsWith("practice-") ? quiz.id.slice(9) : [...QUIZZES, ...TESTS, ...genSets()].find((q) => q.id === quiz.id)?.level)
    : checkpointLevel;
  return lv === BASICS ? LEVELS[0][0] : lv || null;
}
/** Open by default: the level you're in, and the first one still to finish. */
function isOpen(lv) {
  if (lv in foldChoice) return foldChoice[lv];
  const next = LEVELS.find(([k]) => !levels.lockedBy(k) && !levelStats(k).finished)?.[0];
  return lv === lastHere || lv === next;
}

function renderNav() {
  const nav = $("cases-nav");
  const focused = nav.contains(document.activeElement) ? document.activeElement.dataset.k : null; // the list is redrawn, so put focus back after
  const here = hereLevel();
  if (here !== lastHere) { delete foldChoice[here]; lastHere = here; }
  const testOpen = quiz?.active && quiz.id.startsWith("test-");
  const row = (k, { icon, label, meta = "", on = false, cls = "", title = "" }) =>
    `<button class="case-btn ${cls}" type="button" data-k="${k}" ${on ? 'aria-current="true"' : ""}>${icon}<span class="t"${title ? ` title="${esc(title)}"` : ""}>${label}</span><span class="meta">${meta}</span></button>`;
  const drillsOpen = (lv) => (mode === "picker" && pickerLevel === lv) || (mode === "case" && isDrill(current) && current.level === lv);
  const testRow = (lv, st) => {
    const t = st.test, tries = levels.tries(t.id);
    const s = levels.testState(t.id);
    const gated = LEVELS.filter(([k]) => levels.lockedBy(k) === t).map(([, n]) => n);
    const meta = st.passed ? (s.passScore ? `${s.passScore}/${t.size}` : "Passed") : gated.length ? `opens ${gated[0]}` : tries ? `${tries} ${tries === 1 ? "try" : "tries"}` : "";
    return row(`test:${t.id}`, { icon: st.passed ? mark("solved", "Passed", true) : tries ? mark("started", "Not passed yet", true) : mark("", "Not taken", true),
      label: "Level test", meta: `<span class="tstate">${meta}</span>`, title: t.title, on: testOpen && quiz.id === t.id, cls: `test-btn${st.passed ? " passed" : gated.length ? " required" : ""}` });
  };
  const subjects = `<div class="subj-seg" role="group" aria-label="Subject">${Object.entries(SUBJECTS).map(([k, s]) =>
    `<button type="button" data-k="subject:${k}" aria-pressed="${k === subject}">${s.name}<small>${solvedText(k)}<span class="sr"> solved</span></small></button>`).join("")}</div>`;
  const solved = solvedIn(CASES);
  const yours = `<button type="button" class="path-prog" data-k="progress:open"><b>Your progress</b><span>${solved} of ${CASES.length} solved →</span><span class="lvl-bar" aria-hidden="true"><i style="width:${(100 * solved) / CASES.length}%"></i></span></button>`;
  nav.innerHTML = subjects + yours + LEVELS.map(([lv, name], i) => {
    const lock = levels.lockedBy(lv);
    const st = levelStats(lv);
    const open = !lock && isOpen(lv);
    const [chip, cls] = lock ? [`0 of ${st.cases.length}`, ""] : st.passed ? ["Passed", "pass"] : st.finished ? ["Done", "pass"] : st.touched ? ["In progress", "now"] : [`0 of ${st.cases.length}`, ""];
    const head = `<h2><button type="button" class="lvl-head" data-k="level:${lv}" ${lock ? (lockedLevel === lv ? 'aria-current="true"' : "") : `aria-expanded="${open}"`} ${lock ? `title="Pass the ${esc(lock.title)} to open ${name}"` : ""}>
        ${name}${lock ? `<span class="lvl-lock">${LOCK_SVG}<span class="sr">(locked)</span></span>` : CARET}<span class="lvl-st ${cls}">${chip}</span></button></h2>
      <div class="lvl-bar${st.finished ? " ok" : ""}" role="progressbar" aria-label="${name} progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${st.pct}"><i style="width:${st.pct}%"></i></div>`;
    let rows = "";
    if (open) {
      const basics = i === 0 ? levelDrills(BASICS) : [];
      if (basics.length) {
        const n = solvedIn(basics);
        rows += row(`drills:${BASICS}`, { icon: countMark(n, basics.length, true), label: "SQL Basics 101", meta: n ? `${n}/${basics.length}` : "optional", on: drillsOpen(BASICS) });
      }
      rows += st.cases.map((c) => row(`case:${c.id}`, { icon: caseMark(c.id), label: `<span class="n">${c.id}</span> ${esc(c.title)}`, title: c.title, on: mode === "case" && current?.id === c.id })).join("");
      if (st.drills.length) rows += row(`drills:${lv}`, { icon: countMark(st.drilled, st.drills.length, true), label: "Drills", meta: `${st.drilled}/${st.drills.length}`, on: drillsOpen(lv) });
      if (hasCheckpoint(lv)) {
        const { best, going } = st.cp;
        rows += row(`checkpoint:${lv}`, { icon: best ? mark("solved", "Taken", true) : going ? mark("started", "Started", true) : mark("", "Not taken", true),
          label: "Checkpoint quiz", meta: best ? `best ${best.best}/${best.size}` : "", on: here === lv && !testOpen && (mode === "quiz" || mode === "checkpoint") });
      }
      if (st.test) rows += testRow(lv, st);
    } else if (!lock && st.finished) {
      rows = row(`unfold:${lv}`, { icon: countMark(st.solved, st.cases.length), label: `${st.cases.length} cases`, meta: `${st.solved}/${st.cases.length}` }) + (st.test ? testRow(lv, st) : "");
    }
    return `<div class="lvl${lock ? " is-locked" : open ? " is-open" : ""}" data-level="${lv}">${head}${rows ? `<div class="lvl-items">${rows}</div>` : ""}</div>`;
  }).join("");
  if (focused) nav.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });

  renderSubjects();
  $("progress-text").textContent = `${solved} of ${CASES.length} solved`;
  $("progress-bar").style.width = `${(100 * solved) / CASES.length}%`;
  $("progress-btn").toggleAttribute("aria-current", mode === "progress");
  motion.glide(nav, nav.querySelector('.case-btn[aria-current="true"]'), "nav", "nav-ind");
  if (pendingUnlock.length) {
    const opened = pendingUnlock; pendingUnlock = [];
    requestAnimationFrame(() => opened.forEach((lv, i) => motion.unlock(nav.querySelector(`.lvl[data-level="${lv}"]`), i * 160)));
    const t = nav.querySelector(".test-btn.passed[aria-current]") || nav.querySelector(".test-btn.passed");
    if (t) motion.pop(t.querySelector(".tstate"));
  }
}

function setFold(lv, open) {
  foldChoice[lv] = open;
  renderNav();
  if (open) motion.rise($("cases-nav").querySelectorAll(`.lvl[data-level="${lv}"] .case-btn`), { y: -4, dur: 320, stagger: 25 });
}
/** On phones the path is a drawer under the top bar. */
function setPath(open) {
  const btn = $("path-btn");
  if (open === (btn.getAttribute("aria-expanded") === "true")) return;
  btn.setAttribute("aria-expanded", String(open));
  document.body.classList.toggle("path-open", open);
  $("work").inert = open; document.querySelector(".side").inert = open; $("progress-page").inert = open; // keep focus and taps in the drawer
  if (!open) return;
  renderNav(); // places the highlight, now that the list is on screen
  const nav = $("cases-nav");
  motion.rise([nav], { y: -8, dur: 260 });
  const at = nav.querySelector('[aria-current="true"]') || nav.querySelector("button");
  at?.focus({ preventScroll: true });
  at?.scrollIntoView({ block: "nearest" });
}
function setupPath() {
  const nav = $("cases-nav"), btn = $("path-btn");
  nav.addEventListener("click", (e) => {
    const b = e.target.closest("[data-k]");
    if (!b) return;
    const [kind, id] = b.dataset.k.split(":");
    if (kind === "unfold") {
      setFold(id, true);
      nav.querySelector(`[data-k="level:${id}"]`).focus({ preventScroll: true });
      return;
    }
    if (kind === "level" && !levels.lockedBy(id)) { setFold(id, b.getAttribute("aria-expanded") !== "true"); return; }
    if (kind === "subject") { switchSubject(id); return; } // the drawer stays open, now showing that subject's path
    setPath(false);
    ({ level: showLocked, case: openCase, drills: openDrills, checkpoint: openCheckpoint, test: openTest, progress: openProgress })[kind](id);
  });
  btn.addEventListener("click", () => setPath(btn.getAttribute("aria-expanded") !== "true"));
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#cases-nav, #path-btn")) setPath(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("path-open")) { setPath(false); btn.focus(); } });
  matchMedia("(max-width: 820px)").addEventListener("change", () => { setPath(false); renderNav(); });
}

/* ---------------- checkpoint quiz page ---------------- */
/** What to do next in a level: an unsolved case, then the test, then the next level. */
function upNext(level) {
  const c = levelCases(level).find((x) => caseState(x.id).status !== "solved");
  const t = levels.testFor(level);
  const needTest = t && !levels.passed(level);
  const gated = needTest ? LEVELS.filter(([k]) => levels.lockedBy(k) === t).map(([, n]) => n) : [];
  const opens = gated.length ? ` Pass ${t.pass_mark} of ${t.size} to open ${gated.join(" and ")}.` : "";
  if (c) return { text: `Finish case ${c.id}, ${c.title}${needTest ? `, then take the level test.${opens}` : "."}`, label: `Open case ${c.id}`, go: () => openCase(c.id) };
  if (needTest) return { text: `Every case here is solved. Take the level test.${opens}`, label: "Go to the level test", go: () => openTest(t.id) };
  const after = LEVELS[LEVELS.findIndex(([k]) => k === level) + 1];
  const first = after && levelCases(after[0]).find((x) => caseState(x.id).status !== "solved");
  return first ? { text: `${levelName(level)} is finished. ${after[1]} picks up from here.`, label: `Open case ${first.id}`, go: () => openCase(first.id) } : null;
}
function openCheckpoint(level) {
  if (!practicePool(level).length) return;
  useSubject(SUPPORT);
  if (levels.lockedBy(level)) { showLocked(level); return; }
  setMode("checkpoint");
  checkpointLevel = level;
  history.replaceState(null, "", `#checkpoint-${level}`);
  const name = levelName(level);
  const pool = practicePool(level);
  const seen = pool.filter((x) => progress.practiceSeen?.[level]?.[x.key]).length;
  const saved = progress.sessions?.[`practice-${level}`];
  const going = saved?.keys?.every((k) => pool.some((x) => x.key === k)) ? saved : null;
  const last = progress.quizzes?.[`practice-${level}`];
  const next = upNext(level);
  const setRow = (q, n, title, note = "") => {
    const best = progress.quizzes?.[q.id]?.best;
    const tag = progress.sessions?.[q.id] ? '<span class="ds-st">In progress</span>' : best != null ? `<span class="ds-st done">Best ${best}/${q.questions.length}</span>` : "";
    return `<li><button type="button" class="ds-row" data-quiz="${esc(q.id)}"><span class="n">${n}</span><span class="t">${esc(title)}${note ? ` <small>${esc(note)}</small>` : ""}</span>${tag}<span class="go" aria-hidden="true">Open →</span></button></li>`;
  };
  const card = $("quiz-card");
  card.innerHTML = `
    <div class="tags"><span class="tag case">Checkpoint quiz</span><span class="tag lvl-${level}">${name}</span></div>
    <h1>Check your ${name} skills</h1>
    <p class="prompt">Six quick questions on this level's ideas. Each start draws ones you haven't seen yet. It's practice, so take it as often as you like: only the level test opens the next level.</p>
    <div class="q-actions"><button type="button" class="next-btn" id="cp-start">${going ? `Continue at question ${going.qi + 1} of ${going.keys.length}` : "Start 6 questions"}</button></div>
    <p class="q-best">You've seen ${seen} of ${pool.length} questions${last?.last != null ? `. Last score: ${last.last} of 6, best: ${last.best} of 6` : ""}.</p>
    <div class="cp-grid">
      <section class="drill-set"><div class="ds-head"><h2>Quiz sets</h2></div>
        <p class="ds-intro">The same six questions each time. Finish one, and the tutor can write new questions like it.</p>
        <ol class="ds-list">${QUIZZES.filter((q) => q.level === level).map((q, i) => setRow(q, i + 1, q.title)
          + (progress.generated?.[q.id] || []).map((g) => setRow(g, "↳", "Tutor-written set", new Date(g.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }))).join("")).join("")}</ol></section>
      ${next ? `<section class="drill-set cp-next"><div class="ds-head"><h2>Up next</h2></div><p class="ds-intro">${esc(next.text)}</p>
        <div class="q-actions"><button type="button" class="ghost" id="cp-next">${esc(next.label)}</button></div></section>` : ""}
    </div>`;
  $("cp-start").addEventListener("click", () => openPractice(level, { go: true }));
  $("cp-next")?.addEventListener("click", () => next.go());
  card.querySelectorAll("[data-quiz]").forEach((b) => b.addEventListener("click", () => openQuiz(b.dataset.quiz)));
  renderNav();
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/* ---------------- your progress ---------------- */
/** What's open right now, in words. */
function placeName() {
  return mode === "quiz" ? ([...QUIZZES, ...TESTS, ...genSets()].find((q) => q.id === quiz.id)?.title || (quiz.id?.startsWith("practice-") ? `${levelName(quiz.id.slice(9))} practice` : "A quiz"))
    : mode === "checkpoint" ? `${levelName(checkpointLevel)} checkpoint quiz`
    : mode === "locked" ? "A locked level"
    : mode === "picker" ? (pickerLevel === BASICS ? levelName(BASICS) : `${levelName(pickerLevel)} drills`)
    : mode === "progress" ? "Your progress"
    : current ? `${isDrill(current) ? "Drill" : `Case ${current.id}`}: ${current.title}` : "The workspace";
}
function openProgress() {
  if (mode === "progress") { window.scrollTo(0, 0); return; }
  const from = location.hash, id = current?.id;
  const back = mode === "case" || mode === "locked" || !from
    ? { label: isDrill(current) ? "Back to your drill" : `Back to case ${id}`, go: () => openCase(id) }
    : { label: `Back to ${placeName()}`, go: () => { if (!route(from)) openCase(id); } };
  setMode("progress");
  history.replaceState(null, "", "#progress");
  renderNav();
  progressPage.open({ subject, back });
  window.scrollTo(0, 0);
}
/** Open whatever page an address like #checkpoint-bridge names. False when it isn't one of these. */
function route(hash) {
  const [, kind, id] = hash.match(/^#(test|practice|checkpoint|quiz|drills|progress)-?([a-z0-9-]*)$/) || [];
  if (!kind) return false;
  ({ test: () => openTest(`test-${id}`), practice: () => openPractice(id), checkpoint: () => openCheckpoint(id),
    quiz: () => openQuiz(id), drills: () => openDrills(id), progress: openProgress })[kind]();
  return true;
}

/* ---------------- brief ---------------- */
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
// A quoted value like 'open' becomes code; an apostrophe inside a word (team's, didn't) doesn't count as a quote.
function codeify(s) { return esc(s).replace(/(^|[^\w])'([^']+)'(?!\w)/g, "$1<code>'$2'</code>").replace(/\b([a-z]+_[a-z_]+)\b/g, "<code>$1</code>"); }

/** Rules, returned columns and tables. Columns and tables can be hidden for a harder practice. */
function renderScaffolding() {
  if (!current) return;
  const { hideReturns, hideTables } = settings();
  // Column names never count in checking, so naming rules are hidden along with the columns.
  const rules = hideReturns ? current.rules.filter((r) => !/^Name the /i.test(r)) : current.rules;
  $("case-rules").innerHTML = rules.map((r) => `<li>${codeify(r)}</li>`).join("");
  $("case-returns").innerHTML = hideReturns
    ? '<span class="col-chip hidden-chip">Hidden. Work out what the answer needs.</span>'
    : current.returns.map((r) => `<span class="col-chip">${esc(r)}</span>`).join("");
  $("case-tables").innerHTML = hideTables
    ? '<span class="col-chip hidden-chip">Hidden. Explore the Tables tab.</span>'
    : current.tables.map((t) => `<button type="button" class="col-chip table" data-t="${t}">${esc(t)}</button>`).join("");
  $("case-tables").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => showTable(b.dataset.t)));
  $("toggle-returns").textContent = hideReturns ? "Show" : "Hide";
  $("toggle-returns").setAttribute("aria-label", `${hideReturns ? "Show" : "Hide"} the columns to return`);
  $("toggle-tables").textContent = hideTables ? "Show" : "Hide";
  $("toggle-tables").setAttribute("aria-label", `${hideTables ? "Show" : "Hide"} the tables you'll need`);
  if (!hideTables) markUsedTables(); else document.querySelectorAll("details.tbl").forEach((d) => d.classList.remove("used"));
}

function starterQuery(c) {
  if (isDrill(c)) return `-- Drill: ${c.title}\nSELECT *\nFROM ${c.tables[0]}\nLIMIT 10;\n`;
  return `-- Case ${c.id}: ${c.title}\n-- Look around first, then write your answer.\nSELECT *\nFROM ${c.tables[0]}\nLIMIT 10;\n`;
}

function setMode(m) {
  mode = m;
  const card = m !== "case";
  if (m !== "quiz") quiz?.stop();
  if (m !== "picker") pickerLevel = null;
  checkpointLevel = null; lockedLevel = null;
  document.body.classList.toggle("on-progress", m === "progress");
  $("progress-page").hidden = m !== "progress";
  $("quiz-card").hidden = !card;
  $("brief").hidden = card;
  const offText = m === "quiz" || m === "checkpoint"
    ? "Hints and the tutor are off during quizzes and tests, so the score shows what you know. Afterward, each question links to the case that teaches it, where they're back on."
    : m === "locked" ? "Hints and the tutor open along with the level."
    : "Pick a drill to start. Hints and the tutor can help inside every drill.";
  document.querySelectorAll(".off-note").forEach((n) => { n.hidden = !card; n.textContent = offText; });
  document.querySelectorAll(".help-body").forEach((b) => { b.hidden = card; });
  $("editor-panel").hidden = card;
  $("results").hidden = card;
}

function openDrills(level) {
  const sets = DRILL_SETS.filter((d) => d.level === level);
  if (!sets.length) return;
  useSubject(SUPPORT);
  if (levels.lockedBy(level)) { showLocked(level); return; }
  setMode("picker");
  pickerLevel = level;
  history.replaceState(null, "", `#drills-${level}`);
  const name = levelName(level);
  const basics = level === BASICS;
  const card = $("quiz-card");
  card.innerHTML = `
    <div class="tags"><span class="tag case">${basics ? "Optional warm-up" : "Drills"}</span><span class="tag lvl-${level}">${basics ? "Before case 01" : name}</span></div>
    <h1>${basics ? name : `${name} drills`}</h1>
    <p class="prompt">${basics
      ? "Rusty on SQL? Four tiny exercises on the basics every case uses. Each takes a minute or two and is checked right away. Skip it any time; it doesn't count toward your progress."
      : "Short exercises, one skill at a time. Click a drill to open it in the editor; each takes a few minutes and is checked right away. Do them in any order, and come back to repeat any of them."}</p>
    <div class="drill-sets">${sets.map((set) => {
      const done = set.drills.filter((d) => caseState(d.id).status === "solved").length;
      return `<section class="drill-set">
        <div class="ds-head"><h2>${esc(set.title)}</h2><span class="ds-count">${done} of ${set.drills.length}</span></div>
        <p class="ds-intro">${esc(set.intro)}</p>
        <ol class="ds-list">${set.drills.map((d, i) => {
          const st = caseState(d.id).status;
          const tag = st === "solved" ? '<span class="ds-st done">Solved</span>' : st === "started" ? '<span class="ds-st">Started</span>' : "";
          return `<li><button type="button" class="ds-row" data-drill="${d.id}">
          <span class="n">${i + 1}</span><span class="t">${esc(d.title)}</span>${tag}<span class="go" aria-hidden="true">Open →</span></button></li>`;
        }).join("")}</ol>
        <button type="button" class="review-link" data-case="${set.review}">${basics ? "Ready? Start case" : "Review case"} ${set.review}</button>
      </section>`;
    }).join("")}</div>`;
  card.querySelectorAll("[data-drill]").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.drill)));
  card.querySelectorAll(".review-link").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.case)));
  renderNav();
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/* ---------- welcome and guided tour, shown once per account ---------- */
// Brand-new learners pick where to start; a spotlight tour then walks them
// through the workspace. On the SQL Basics path the tour stops after the
// workspace and shows the rest (levels, tests, quizzes, tutor) the first time
// they open anything outside the basics.
const WORK_STEPS = (drill) => [
  { target: "#brief", title: drill ? "Every drill starts with a brief" : "Every case starts with a brief",
    body: "It says what the team needs. The <b>Rules</b> spell out the details that decide the answer, like what counts as \"still open\"." },
  { target: "#brief .brief-grid > div:last-child", title: "What to return, and where to look",
    body: "The columns your result needs and the tables that hold the data. Once you're comfortable, press <b>Hide</b> for a harder challenge." },
  { target: "#editor-panel", title: "Write your SQL here",
    body: "Type your query in the editor. Your work is saved for each problem, so you can leave and come back." },
  { target: "#run-btn", title: "Run it",
    body: "Press <b>Run</b>, or Ctrl+Enter (Cmd+Enter on a Mac). Highlight part of your query to run just that part." },
  { target: "#results", title: "Checked right away",
    body: "Every run is compared with the answer key. If it doesn't match, you'll see what's off, like missing rows or wrong values, without the answer being given away." },
  { target: ".side", before: () => selectTab("tables"), title: "See the data",
    body: "The <b>Tables</b> tab lists every table and column. Click a column name to add it to your query." },
  { target: ".side", before: () => selectTab("hints"), title: "Stuck? Take a hint",
    body: "Hints unlock one level at a time: a <b>Nudge</b>, then the <b>Structure</b>, then a <b>Skeleton</b> with blanks. None of them write your finished query." },
];
const BIG_STEPS = [
  { target: ["#cases-nav", "#path-btn"], before: () => setFold("foundations", true), title: "Your learning path",
    body: "Four levels: <b>Foundations</b>, <b>Bridge</b>, <b>Core</b> and <b>Advanced</b>. Each lists what to do in order, and its bar fills as you go. Click a level's name to fold or unfold it." },
  { target: "#subject-btn", title: "Two subjects",
    body: "Switch between <b>Support Operations</b> and <b>Private Equity</b> here. Each has its own cases and solved count, and a level you pass opens in both." },
  { target: '#cases-nav [data-k="drills:foundations"]', title: "Drills for repetition",
    body: "Short exercises on one skill at a time. Come back to them whenever an idea needs more practice." },
  { target: '#cases-nav [data-k="checkpoint:foundations"]', title: "Checkpoint quizzes",
    body: "Six quick questions on the level's ideas, new ones each time. The tutor can write you more, and the app checks every answer before you see it." },
  { target: "#cases-nav .test-btn", title: "Level tests open the next level",
    body: "Each level ends with a 6-question test. Get 5 right to open the next level. Locked levels show a lock until then." },
  { target: ".side", before: () => selectTab("tutor"), title: "Your AI tutor",
    body: "Ask about the case, an error or any SQL idea. The tutor sees your query and answers one step at a time. Ask it to \"show me\" for a small picture." },
  { target: ".topbar .progress", title: "Track your progress",
    body: "Solved cases fill this bar. Click it to see your skills, the mistakes you make most and what to practice next. Progress is saved to your account, so you can pick up on any computer." },
  { target: "#acct", title: "Feedback and help",
    body: "Send feedback any time from the top bar. To take this tour again, open your account menu and choose <b>How Casework works</b>." },
];
function startTour(steps) {
  if (quiz?.active) return;
  runTour(steps, { label: "Casework tour", onDone: () => { selectTab("hints"); saveProgress(); } });
}
function tourFromCase() {
  const first = subjectCases(SUPPORT)[0].id;
  if (mode !== "case" || current?.id !== first) openCase(first);
  settings().tourNext = null;
  setTimeout(() => startTour([...WORK_STEPS(false), ...BIG_STEPS,
    { target: null, title: "You're ready", body: "Start with <b>Today's urgent queue</b>. Read the brief, write a query and press Run. Good luck!", next: "Let's go" }]), 450);
}
function tourFromBasics() {
  const first = DRILL_SETS.find((d) => d.level === BASICS)?.drills[0];
  if (!first) { tourFromCase(); return; }
  openCase(first.id);
  settings().tourNext = "big"; saveProgress();
  setTimeout(() => startTour([...WORK_STEPS(true),
    { target: null, title: "Your first drill", body: `Try <b>${esc(first.title)}</b> now. When you finish the basics, we'll show you the rest of Casework: levels, tests, quizzes and the tutor.`, next: "Let's go" }]), 450);
}
/** After the basics: the rest of the tour, the first time they open something outside them. */
function maybeTourNext() {
  if (settings().tourNext !== "big" || !current || current.level === BASICS || quiz?.active) return;
  settings().tourNext = null; saveProgress();
  setTimeout(() => startTour([
    { target: null, title: "Nice work on the basics", body: "Here's the rest of Casework, in a few quick stops." },
    ...BIG_STEPS,
    { target: null, title: "You're ready", body: "Read the brief, write a query and press Run. Good luck!", next: "Let's go" }]), 600);
}

function showWelcome() {
  let dlg = $("welcome-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.className = "dlg welcome"; dlg.id = "welcome-dialog";
    dlg.setAttribute("aria-labelledby", "welcome-title");
    document.body.append(dlg);
  }
  dlg.innerHTML = `<div class="dlg-body">
    <button type="button" class="dlg-x" aria-label="Close">×</button>
    <h2 id="welcome-title">Welcome to Casework</h2>
    <p class="dlg-sub">Real support operations problems, solved with SQL. A short tour will show you around. Where would you like to start?</p>
    <div class="welcome-paths">
      <button type="button" class="welcome-path" id="welcome-basics">
        <span class="wp-ic" aria-hidden="true">101</span>
        <span class="wp-t">Start with SQL Basics 101<small>Four tiny warm-up drills. Good if your SQL is rusty.</small></span>
        <span class="wp-go" aria-hidden="true">→</span></button>
      <button type="button" class="welcome-path" id="welcome-start" autofocus>
        <span class="wp-ic" aria-hidden="true">01</span>
        <span class="wp-t">Jump into case 01<small>Your first real support problem.</small></span>
        <span class="wp-go" aria-hidden="true">→</span></button>
    </div>
    <button type="button" class="welcome-skip" id="welcome-skip">Skip the tour</button>
  </div>`;
  const done = () => { if (!settings().welcomed) { settings().welcomed = true; saveProgress(); } };
  dlg.addEventListener("close", done, { once: true });
  dlg.querySelector(".dlg-x").addEventListener("click", () => dlg.close());
  $("welcome-skip").addEventListener("click", () => { settings().tourNext = null; dlg.close(); });
  $("welcome-basics").addEventListener("click", () => { dlg.close(); tourFromBasics(); });
  $("welcome-start").addEventListener("click", () => { dlg.close(); tourFromCase(); });
  dlg.showModal();
  motion.pop?.(dlg.querySelector(".dlg-body"));
}
/** Brand-new learners only: nothing started yet and the welcome not seen. */
function maybeWelcome() {
  if (settings().welcomed) return;
  const touched = Object.values(progress.cases || {}).some((c) => c && c.status && c.status !== "new");
  const tested = Object.values(progress.tests || {}).some((t) => t?.passed || t?.attempts?.length);
  if (touched || tested) { settings().welcomed = true; return; }
  showWelcome();
}
addEventListener("casework:welcome", () => showWelcome());

/** What the "next" button after a match leads to. */
function nextStep() {
  if (isDrill(current)) {
    const set = DRILL_SETS.find((d) => d.id === current.set);
    const i = set.drills.findIndex((d) => d.id === current.id);
    return i < set.drills.length - 1
      ? { label: "Next drill", go: () => openCase(set.drills[i + 1].id) }
      : current.level === BASICS ? { label: "Start case 01", go: () => openCase(CASES[0].id) }
      : { label: "Back to drills", go: () => openDrills(current.level) };
  }
  const i = CASES.indexOf(current);
  return i < CASES.length - 1 ? { label: "Next case", go: () => openCase(CASES[i + 1].id) } : null;
}

/** A locked level: what's inside, and the test that opens it. */
function showLocked(level) {
  const lock = levels.lockedBy(level);
  if (!lock) return;
  setMode("locked");
  lockedLevel = level;
  const names = LEVELS.filter(([k]) => levels.lockedBy(k) === lock).map(([, n]) => n);
  const opens = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  const inside = CASES.filter((c) => c.level === level);
  const card = $("quiz-card");
  card.innerHTML = `
    <div class="tags"><span class="tag case">${LOCK_SVG.replace("<svg", '<svg class="tag-ic"')}Locked</span><span class="tag lvl-${level}">${levelName(level)}</span></div>
    <h1>${levelName(level)} opens after the ${esc(lock.title)}</h1>
    <p class="prompt">Pass the ${esc(lock.title)} (${lock.pass_mark} of ${lock.size} right) to open ${opens}. ${subject === SUPPORT ? `The ${esc(levelName(lock.level))} cases, drills and quizzes stay open while you practice.` : `The test is in ${SUBJECTS.support.name}, and passing it opens the level in both subjects.`}</p>
    <ul class="lock-list">${inside.map((c) => `<li><span class="n">${c.id}</span>${esc(c.title)}</li>`).join("")}</ul>
    <div class="q-actions"><button type="button" class="next-btn" id="lk-test">Take the ${esc(lock.title)}</button>
      ${practicePool(lock.level).length ? '<button type="button" class="ghost" id="lk-quiz">Practice first</button>' : ""}</div>`;
  $("lk-test").addEventListener("click", () => openTest(lock.id));
  $("lk-quiz")?.addEventListener("click", () => openCheckpoint(lock.level));
  renderNav();
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/** Start a test: a fresh version drawn from its pool. */
/** The questions of a tutor-written test version, fetched from the server, with where each came from. */
async function writtenSet(test, gen) {
  try {
    const res = await fetch(`/api/generated/${encodeURIComponent(gen)}`, { credentials: "same-origin" });
    if (!res.ok) return null;
    const { set } = await res.json();
    return { questions: set.questions, gen: set.id,
      origins: set.sources.map((src, k) => (src.pool != null ? { quizId: test.id, index: src.pool } : { quizId: set.id, index: k })) };
  } catch { return null; }
}

async function openTest(id) {
  const t = TESTS.find((x) => x.id === id);
  if (!t) return;
  useSubject(SUPPORT);
  if (levels.lockedBy(t.level)) { showLocked(t.level); return; }
  // A try left partway (a refresh, a new deploy) picks up where it was, with the same questions.
  const saved = progress.sessions?.[t.id];
  const last = levels.testState(t.id).attempts.at(-1);
  let resume = saved && last && last.score === null && JSON.stringify(saved.qids) === JSON.stringify(last.qids) ? saved : null;
  const written = resume && last.gen ? await writtenSet(t, last.gen) : null;
  if (resume && last.gen && !written) resume = null; // couldn't fetch it: offer a new version instead
  const qids = resume ? resume.qids : levels.pickVersion(t);
  setMode("quiz");
  quiz.start({ ...t, qids, questions: qids.map((i) => t.questions[i]), ...(written || {}) }, { resume });
  history.replaceState(null, "", `#${t.id}`);
  renderNav();
  if (booted) motion.switchIn();
}

/** Look back at a past try: every question with your answer, the right one, and why. */
async function openTestReview(id, idx) {
  const t = TESTS.find((x) => x.id === id);
  const attempt = levels.testState(id).attempts[idx];
  if (!t || !attempt) return;
  useSubject(SUPPORT);
  const written = attempt.gen ? await writtenSet(t, attempt.gen) : null;
  setMode("quiz");
  quiz.review(t, idx, written);
  history.replaceState(null, "", `#${t.id}`);
  renderNav();
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/* ---------------- fresh practice: a new set of questions each time ---------------- */
/** Every practice question for a level: its quizzes plus the extra pool, each with where it came from. */
function practicePool(level) {
  return [...QUIZZES, ...POOLS].filter((q) => q.level === level)
    .flatMap((qz) => qz.questions.map((question, index) => ({ question, key: `${qz.id}:${index}`, origin: { quizId: qz.id, index } })));
}
function openPractice(level, { fresh = false, go = false } = {}) {
  const pool = practicePool(level);
  if (!pool.length) return;
  useSubject(SUPPORT);
  if (levels.lockedBy(level)) { showLocked(level); return; }
  const id = `practice-${level}`;
  const saved = fresh ? null : progress.sessions?.[id];
  let picked;
  const resuming = Boolean(saved?.keys?.every((k) => pool.some((x) => x.key === k)));
  if (resuming) picked = saved.keys.map((k) => pool.find((x) => x.key === k));
  else {
    const seen = progress.practiceSeen?.[level] || {};
    picked = pool.map((x) => ({ x, n: seen[x.key] || 0, r: Math.random() })).sort((a, b) => a.n - b.n || a.r - b.r).slice(0, 6).map((y) => y.x);
  }
  const name = levelName(level);
  setMode("quiz");
  quiz.start({ id, kind: "practice", level, title: `${name} practice`,
    intro: `Six questions drawn from all ${pool.length} ${name} practice questions, starting with ones you haven't seen. Each start is a new set.`,
    questions: picked.map((x) => x.question), keys: picked.map((x) => x.key), origins: picked.map((x) => x.origin) },
  { resume: resuming ? saved : null, go });
  history.replaceState(null, "", `#practice-${level}`);
  renderNav();
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/* ---------------- new questions like these (written by the tutor, checked by the server) ---------------- */
const genSets = () => Object.values(progress.generated || {}).flat();
let making = false;
async function makeVariants(base) {
  const src = QUIZZES.find((q) => q.id === base);
  if (!src || making) return;
  if (!account.user) { account.openAuth("signin"); return; }
  making = true;
  setMode("quiz"); quiz.stop(); checkpointLevel = src.level; renderNav();
  const card = $("quiz-card");
  card.innerHTML = `
    <div class="tags"><span class="tag case">New set</span><span class="tag lvl-${src.level}">${esc(src.title)}</span></div>
    <h1>Writing new questions like ${esc(src.title)}</h1>
    <p class="prompt">Same ideas, new examples. Each answer gets checked by running it against the data before you see it. This usually takes 20 to 40 seconds.</p>
    <ol class="gen-steps" aria-live="polite">
      <li class="now"><span></span>Writing ${src.questions.length} new questions</li>
      <li><span></span>Running every answer to check it</li>
      <li><span></span>Sending back any that fail, once</li>
    </ol>`;
  motion.switchIn();
  const steps = [...card.querySelectorAll(".gen-steps li")];
  const advance = (i) => steps.forEach((li, k) => { li.className = k < i ? "done" : k === i ? "now" : ""; });
  const timers = [setTimeout(() => advance(1), 9000), setTimeout(() => advance(2), 18000)];
  try {
    const res = await fetch("/api/variants", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ quiz_id: base }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Couldn't make a new set (HTTP ${res.status}).`);
    const list = ((progress.generated ||= {})[base] ||= []);
    list.unshift({ ...data.set, at: new Date().toISOString() });
    for (const old of list.splice(3)) { delete progress.quizzes?.[old.id]; delete progress.sessions?.[old.id]; }
    saveProgress();
    advance(3);
    timers.forEach(clearTimeout);
    making = false;
    setTimeout(() => openQuiz(data.set.id), 350);
  } catch (err) {
    timers.forEach(clearTimeout);
    making = false;
    card.insertAdjacentHTML("beforeend", `<p class="dsp-err" role="alert">${esc(err.message === "Failed to fetch" ? "Couldn't reach the server. Check your connection and try again." : err.message)}</p>
      <div class="q-actions"><button type="button" class="next-btn" id="gen-again">Try again</button><button type="button" class="ghost" id="gen-back">Back to ${esc(src.title)}</button></div>`);
    $("gen-again").addEventListener("click", () => makeVariants(base));
    $("gen-back").addEventListener("click", () => openQuiz(base));
  }
}

function openQuiz(id) {
  const qz = QUIZZES.find((q) => q.id === id) || genSets().find((q) => q.id === id);
  if (!qz) return;
  useSubject(SUPPORT);
  if (levels.lockedBy(qz.level)) { showLocked(qz.level); return; }
  setMode("quiz");
  quiz.start(qz, { resume: progress.sessions?.[qz.id] || null });
  history.replaceState(null, "", `#quiz-${qz.id}`);
  renderNav();
  if (booted) motion.switchIn();
}

let fixShown = null;
/** Show or hide the editor during a quiz; load the broken query when a new fix question appears. */
function quizEditor(show, question, done) {
  $("editor-panel").hidden = !show;
  $("results").hidden = !show;
  if (!show) { fixShown = null; return; }
  if (fixShown !== question) {
    fixShown = question;
    setEditor(question.broken);
    resetResults(dbReady() ? "Ready" : "Loading database", "Fix the query and run it. Your run is checked right away.");
  }
}

function target() {
  const fix = quiz?.active ? quiz.currentFix() : null;
  if (fix) return { expected: fix.expected, ordered: false, quiz: true };
  if (quiz?.active) return null;
  return { expected: current.expected, ordered: current.ordered, quiz: false };
}

function openCase(id) {
  const item = findItem(id) || CASES[0];
  useSubject(subjectOf(item));
  if (levels.lockedBy(item.level)) { showLocked(item.level); return; }
  setMode("case");
  current = item;
  progress.last = current.id;
  if (!isDrill(current)) (progress.places ||= {})[subject] = current.id; // where to come back to when switching subjects
  saveProgress();
  history.replaceState(null, "", isDrill(current) ? `#drill-${current.id}` : `#case-${current.id}`);
  const lvl = levelName(current.level);
  const set = isDrill(current) ? DRILL_SETS.find((d) => d.id === current.set) : null;
  $("case-tags").innerHTML = (set
    ? `<span class="tag case">Drill</span><span class="tag lvl-${current.level}">${esc(set.title)}</span>`
    : `<span class="tag case">Case ${current.id}</span><span class="tag lvl-${current.level}">${lvl}</span>`) +
    current.skills.map((s) => `<span class="tag">${esc(s)}</span>`).join("");
  $("case-title").textContent = current.title;
  $("case-prompt").innerHTML = esc(current.prompt);
  renderScaffolding();
  if (booted) maybeTourNext();
  const st = caseState(current.id);
  setEditor(st.query ?? starterQuery(current));
  renderNav();
  markUsedTables();
  tutor?.render();
  resetResults(dbReady() ? "Ready" : "Loading database",
    dbReady() ? "Run your query to see results. Each run is checked against the answer key." : "Getting the database ready in your browser. The first visit takes a few seconds; after that it's quicker. You can read the case and start writing meanwhile.");
  document.querySelector(".work").scrollTo?.(0, 0);
  window.scrollTo(0, 0);
  if (booted) motion.switchIn();
}

/* ---------------- editor ---------------- */
const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "#F49AAA" },
  { tag: [tags.string, tags.special(tags.string)], color: "#E8C4A4" },
  { tag: [tags.number, tags.bool, tags.null], color: "#F0B79F" },
  { tag: tags.comment, color: "#BC958E", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.standard(tags.name)], color: "#F7D5CC" },
  { tag: tags.operator, color: "#E59AA6" },
  { tag: tags.typeName, color: "#F0B79F" },
]);
const sqlConf = new Compartment();
function sqlExtension() {
  const sch = {};
  for (const [t, cols] of Object.entries(schema)) if (tablesOf(subject).includes(t)) sch[t] = cols.map((c) => c.name);
  return sql({ dialect: PostgreSQL, schema: sch, upperCaseKeywords: true });
}
function buildEditor() {
  view = new EditorView({
    parent: $("editor"),
    state: EditorState.create({
      doc: "",
      extensions: [
        basicSetup,
        sqlConf.of(sqlExtension()),
        syntaxHighlighting(highlight),
        EditorView.lineWrapping,
        placeholder("Write your SQL here"),
        Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => { runQuery(); return true; } }])),
        keymap.of([indentWithTab]),
        EditorView.updateListener.of((u) => {
          if (u.selectionSet || u.docChanged) updateRunLabel();
          if (u.docChanged && current && !loadingDoc && !quiz?.active) {
            const st = caseState(current.id);
            st.query = u.state.doc.toString();
            if (st.status === "new") { st.status = "started"; renderNav(); }
            saveProgress();
          }
        }),
        EditorView.contentAttributes.of({ "aria-label": "SQL editor" }),
      ],
    }),
  });
}
function setEditor(text) {
  loadingDoc = true;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  loadingDoc = false;
}
function insertAtCursor(text) {
  const { from, to } = view.state.selection.main;
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
  view.focus();
}

/* ---------------- DuckDB ---------------- */
async function initDb() {
  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  await db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
  return db.connect();
}

const tableLoads = {};          // subject -> promise, so each subject's tables load once, when first opened
const tablesIn = new Set();     // subjects whose tables are ready to query
let engine = null;              // promise for the database engine
const dbReady = () => Boolean(conn) && tablesIn.has(subject);
async function fetchTables(s) {
  const names = tablesOf(s);
  const buffers = Promise.all(names.map(async (t) => {
    const res = await fetch(`/data/${SUBJECTS[s].dir}${t}.arrow`);
    if (!res.ok) throw new Error(`Couldn't load the ${t} table (HTTP ${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }));
  const [c, data] = await Promise.all([engine, buffers]);
  for (let i = 0; i < names.length; i++) {
    await c.query(`DROP TABLE IF EXISTS ${names[i]}`); // a retry after a failed load starts clean
    await c.insertArrowFromIPCStream(data[i], { name: names[i] });
  }
  const cols = await c.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'main' ORDER BY table_name, ordinal_position`);
  for (const t of names) {
    tableCounts[t] = Number((await c.query(`SELECT count(*) AS n FROM ${t}`)).toArray()[0].n);
    schema[t] = cols.toArray().filter((r) => r.table_name === t).map((r) => ({ name: r.column_name, type: r.data_type }));
  }
  tablesIn.add(s);
}
function loadTables(s) {
  engine ||= initDb();
  return (tableLoads[s] ||= fetchTables(s).catch((e) => { delete tableLoads[s]; throw e; }));
}

/** Point the editor, the Tables tab and the Run button at a subject's tables, loading them if needed. */
async function showTables(s) {
  const point = () => {
    view.dispatch({ effects: sqlConf.reconfigure(sqlExtension()) });
    renderSchema();
    $("run-btn").disabled = !dbReady();
  };
  point();
  if (dbReady()) return;
  try {
    await loadTables(s);
    conn = await engine;
    if (s !== subject) return; // switched away meanwhile
    point();
    if (!quiz?.active) resetResults("Ready", "Run your query to see results. Each run is checked against the answer key.");
    else if (fixShown) resetResults("Ready", "Fix the query and run it. Your run is checked right away.");
  } catch (e) {
    if (s !== subject) return;
    const p = $("status-pill"); p.className = "pill error"; p.textContent = "Couldn't load";
    $("res-summary").textContent = "The database didn't load. Check your connection and refresh the page.";
    $("diff").hidden = false; $("diff").innerHTML = `<div class="err">${esc(cleanError(e))}</div>`;
  }
}

function columnKind(type) {
  const s = String(type);
  if (/^Timestamp/i.test(s)) return "timestamp";
  if (/^Date/i.test(s)) return "date";
  return "other";
}

function readTable(result) {
  const fields = result.schema.fields;
  const kinds = fields.map((f) => columnKind(f.type));
  const columns = fields.map((f) => f.name);
  const rows = [];
  const n = result.numRows;
  const vectors = fields.map((_, i) => result.getChildAt(i));
  for (let r = 0; r < n; r++) {
    rows.push(vectors.map((v, i) => {
      let val = v.get(r);
      if (val !== null && typeof val === "object" && !(val instanceof Date)) {
        val = typeof val.toJSON === "function" ? JSON.stringify(val.toJSON()) : String(val);
      }
      return normalizeValue(val, kinds[i]);
    }));
  }
  return { columns, rows };
}

/* ---------------- running and checking ---------------- */
// One run can hold several statements (separated by semicolons). Each gets a
// result tab; only the last one is checked against the answer key.
let runs = [];        // [{ columns, rows, ms, error }]
let checked = null;   // { actual, result } for the last statement, if it ran
let activeTab = 0;

function resetResults(pill, text) {
  const p = $("status-pill");
  p.className = "pill pending"; p.textContent = pill;
  $("res-summary").textContent = text;
  $("res-meta").textContent = "";
  runs = []; checked = null; activeTab = 0;
  $("res-tabs").hidden = true; $("res-tabs").innerHTML = "";
  $("tab-note").hidden = true;
  $("diff").hidden = true; $("diff").innerHTML = "";
  $("grid-title").hidden = true;
  $("grid-wrap").hidden = true; $("grid").innerHTML = "";
  $("next-wrap").hidden = true;
  $("checkin").hidden = true;
}

/** Show text values so blanks and stray spaces are visible. */
function cell(v) {
  if (v === null) return '<td class="null">NULL</td>';
  if (typeof v === "number") return `<td class="num">${esc(v)}</td>`;
  const s = String(v);
  if (s === "") return '<td><span class="blank" title="Empty text: zero characters">empty</span></td>';
  if (/^\s+$/.test(s)) {
    const k = s.length;
    return `<td><span class="blank" title="Only spaces">${k} space${k === 1 ? "" : "s"}</span></td>`;
  }
  const lead = s.match(/^\s*/)[0].length, trail = s.match(/\s*$/)[0].length;
  if (!lead && !trail) return `<td>${esc(s)}</td>`;
  const dot = (k) => `<span class="ws" title="${k} extra space${k === 1 ? "" : "s"}">${"·".repeat(k)}</span>`;
  return `<td>${lead ? dot(lead) : ""}${esc(s.slice(lead, s.length - trail))}${trail ? dot(trail) : ""}</td>`;
}

function renderGrid(el, columns, rows, limit = MAX_ROWS_SHOWN) {
  const numeric = columns.map((_, i) => rows.length > 0 && rows.slice(0, 20).every((r) => r[i] === null || typeof r[i] === "number"));
  // Columns fit their content; an empty last column takes the leftover width so
  // a two-column result doesn't spread across the whole panel.
  const head = `<thead><tr>${columns.map((c, i) => `<th${numeric[i] ? ' class="num"' : ""}>${esc(c)}</th>`).join("")}<th class="fill" aria-hidden="true"></th></tr></thead>`;
  const body = rows.slice(0, limit).map((r) => `<tr>${r.map(cell).join("")}<td class="fill" aria-hidden="true"></td></tr>`).join("");
  el.innerHTML = head + `<tbody>${body}</tbody>`;
}

function miniTable(title, columns, rows, total) {
  const t = document.createElement("table"); t.className = "grid";
  renderGrid(t, columns, rows);
  const note = total > rows.length ? `<p class="note">First ${rows.length} of ${total.toLocaleString()}, in your query's order.</p>` : "";
  return `<div><h3>${title}</h3><div class="mini">${t.outerHTML}</div>${note}</div>`;
}

function selectedText() {
  const { from, to } = view.state.selection.main;
  return from === to ? "" : view.state.sliceDoc(from, to);
}
function updateRunLabel() {
  $("run-label").textContent = selectedText().trim() ? "Run selection" : "Run";
}

let running = false;
async function runQuery() {
  if (!dbReady() || running || !(current || quiz?.active) || !target()) return;
  const selection = selectedText().trim();
  const statements = splitStatements(selection || view.state.doc.toString());
  if (!statements.length) return;
  const startedOn = current;
  running = true; $("run-btn").disabled = true;
  const p = $("status-pill");
  p.className = "pill pending"; p.textContent = "Running";
  const out = [];
  for (const stmt of statements) {
    const t0 = performance.now();
    try {
      const res = await conn.query(stmt);
      out.push({ ...readTable(res), ms: Math.round(performance.now() - t0) });
    } catch (e) {
      out.push({ error: cleanError(e) });
      break; // stop at the first error, like most SQL tools
    }
  }
  running = false; $("run-btn").disabled = !dbReady();
  if (startedOn !== current) return; // another case was opened while this ran
  const unsolved = !quiz?.active && caseState(current.id).status !== "solved"; // before this run can solve it
  showRuns(out, statements.length, Boolean(selection));
  if (quiz?.active) { if (checked) quiz.fixResult(checked.result); return; }
  lastRun[current.id] = describeRun(out, statements, Boolean(selection));
  tutor?.recordRun();
  // Remember what went wrong. A highlighted part doesn't count, and neither do earlier queries in the same run.
  if (unsolved && !selection && out.length === statements.length) {
    recordRun(progress, current, { query: statements[statements.length - 1], error: out[out.length - 1].error, checked,
      rawColumns: new Set(Object.values(schema).flat().map((c) => c.name.toLowerCase())) })
      .then((saved) => { if (saved) saveProgress(); }).catch(() => {});
  }
}

/** What the tutor is told about the latest run (computed facts only, never the answer key). */
function describeRun(out, statements, fromSelection) {
  const lines = [];
  if (fromSelection) lines.push("The learner ran only a highlighted selection.");
  if (statements.length > 1) lines.push(`The learner ran ${statements.length} queries; only the last is checked.`);
  const last = out[out.length - 1];
  if (last.error) {
    lines.push(`Query ${out.length} failed with this DuckDB error: ${last.error}`);
    if (statements.length > 1) lines.push(`The failing query was:\n${statements[out.length - 1]}`);
  } else if (checked) {
    const { actual, result } = checked;
    lines.push(`Checker: ${statusLabel(result)}. ${result.summary}`);
    lines.push(`Their result has ${actual.rows.length} rows with columns: ${actual.columns.join(", ")}.`);
    const d = result.details;
    if (d.extra?.length) lines.push(`Sample rows that shouldn't be there: ${JSON.stringify(d.extra.slice(0, 3))}`);
    if (d.repeated?.length) lines.push(`Sample repeated rows: ${JSON.stringify(d.repeated.slice(0, 3))}`);
  }
  return lines.join("\n");
}

function cleanError(e) {
  return String(e && e.message ? e.message : e).replace(/^Error:\s*/, "").trim();
}

function showRuns(out, total, fromSelection) {
  runs = out;
  const last = out[out.length - 1];
  const lastRan = out.length === total && !last.error;
  const tgt = target();
  checked = lastRan ? { actual: last, result: compareResults(last, tgt.expected, { ordered: tgt.ordered, hideColumns: !tgt.quiz && settings().hideReturns }) } : null;
  const p = $("status-pill");
  const ranWhat = fromSelection ? "Ran your selection. " : "";

  if (checked) {
    const { actual, result } = checked;
    p.className = `pill ${result.match ? "match" : "miss"}`;
    p.textContent = statusLabel(result);
    $("res-summary").textContent = ranWhat + result.summary;
    const n = actual.rows.length;
    $("res-meta").textContent = `${n.toLocaleString()} row${n === 1 ? "" : "s"} · ${actual.ms} ms`;
    const st = tgt.quiz ? {} : caseState(current.id);
    if (!tgt.quiz && result.match && st.status !== "solved") { st.status = "solved"; st.solvedAt = new Date().toISOString(); saveProgress(); renderNav(); }
  } else {
    p.className = "pill error"; p.textContent = "Error";
    const which = total > 1 ? `Query ${out.length} of ${total} didn't run, so nothing was checked. ` : "";
    $("res-summary").textContent = ranWhat + which + "DuckDB couldn't run it. Here's what it said:";
    $("res-meta").textContent = "";
  }

  const tabs = $("res-tabs");
  if (total > 1) {
    tabs.hidden = false;
    tabs.innerHTML = Array.from({ length: total }, (_, i) => {
      const r = out[i];
      const tag = i === total - 1 ? '<span class="chk">checked</span>' : "";
      const state = !r ? " skipped" : r.error ? " failed" : "";
      return `<button type="button" role="tab" class="res-tab${state}" data-i="${i}" ${r ? "" : "disabled"}>Result ${i + 1}${tag}</button>`;
    }).join("");
    tabs.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => showTab(Number(b.dataset.i))));
  } else {
    tabs.hidden = true; tabs.innerHTML = "";
  }
  showTab(out.length - 1);
  motion.settle($("results"));
}

function showTab(i) {
  activeTab = i;
  const total = $("res-tabs").children.length || 1;
  $("res-tabs").querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", String(Number(b.dataset.i) === i)));
  const r = runs[i];
  const isChecked = i === total - 1 && checked;
  const note = $("tab-note");
  note.hidden = isChecked || r.error || total === 1;
  note.textContent = "Not checked. Only the last query is checked against the answer key.";

  const diff = $("diff");
  const parts = [];
  if (r.error) {
    parts.push(`<div class="err">${esc(r.error)}</div>`);
  } else if (isChecked) {
    const { actual, result } = checked;
    const d = result.details;
    if (!result.match && result.status !== "columns") {
      const cols = d.columns || actual.columns;
      if (d.extraCount && d.extraCount < actual.rows.length) parts.push(miniTable("Rows in your result that shouldn't be there", cols, d.extra, d.extraCount));
      if (d.repeatedCount) parts.push(miniTable("Returned more times than expected", cols, d.repeated, d.repeatedCount));
    }
  }
  diff.hidden = !parts.length; diff.innerHTML = parts.join("");

  const nxt = quiz?.active ? null : nextStep();
  $("next-wrap").hidden = !(isChecked && checked.result.match && nxt);
  showCheckin(Boolean(isChecked && checked.result.match && !quiz?.active && !isDrill(current)));
  if (nxt) $("next-label").textContent = nxt.label;

  const hasRows = !r.error && r.rows.length > 0;
  $("grid-title").hidden = !hasRows;
  $("grid-title").textContent = total > 1 ? `Result ${i + 1}: ${r.rows?.length.toLocaleString() ?? 0} rows` : "Your full result";
  $("grid-wrap").hidden = !hasRows;
  if (hasRows) renderGrid($("grid"), r.columns, r.rows);
  else $("grid").innerHTML = "";
  if (!r.error && !r.rows.length) { note.hidden = false; note.textContent = isChecked ? "Your query returned no rows." : "This query returned no rows. It isn't checked."; }
}

/* ---------------- check-in after solving a case (beta feedback) ---------------- */
let ckDifficulty = null;
function showCheckin(solved) {
  const form = $("checkin");
  const done = (progress.checkins ||= {})[current?.id];
  if (!solved || done || !account?.user) { form.hidden = true; return; }
  if (form.hidden) {
    ckDifficulty = null;
    form.querySelectorAll("[data-d]").forEach((b) => b.setAttribute("aria-checked", "false"));
    $("ck-unclear").checked = false; $("ck-note").value = ""; $("ck-msg").textContent = "";
    $("ck-send").disabled = false;
  }
  form.hidden = false;
}
function setupCheckin() {
  const form = $("checkin");
  form.querySelectorAll("[data-d]").forEach((b) => b.addEventListener("click", () => {
    ckDifficulty = b.dataset.d;
    form.querySelectorAll("[data-d]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
  }));
  const finish = (how, message) => {
    progress.checkins[current.id] = how; saveProgress();
    $("ck-msg").textContent = message;
    setTimeout(() => { form.hidden = true; }, how === "sent" ? 1400 : 0);
  };
  $("ck-skip").addEventListener("click", () => finish("skipped", ""));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const note = $("ck-note").value.trim(), unclear = $("ck-unclear").checked;
    if (!ckDifficulty && !note && !unclear) { $("ck-msg").textContent = "Pick an answer first, or press Skip."; return; }
    $("ck-send").disabled = true;
    const st = caseState(current.id);
    try {
      const res = await fetch("/api/checkin", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ case_id: current.id, difficulty: ckDifficulty, unclear, note, hints: st.hints || 0, runs: st.runs || 0 }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't send that. Try again.");
      finish("sent", "Thanks! That helps a lot.");
    } catch (err) {
      $("ck-msg").textContent = err.message; $("ck-send").disabled = false;
    }
  });
}

/* ---------------- tables panel ---------------- */
function renderSchema() {
  const counts = tableCounts;
  const { systems, words } = SUBJECTS[subject];
  const glossary = words ? `<details class="words"><summary>Words to know</summary><dl>${words.map(([w, m]) => `<div><dt>${w}</dt><dd>${m}</dd></div>`).join("")}</dl></details>` : "";
  $("schema").innerHTML = glossary + (!tablesIn.has(subject) ? '<p class="panel-intro">Loading the tables.</p>' : systems.map(([sys, tables]) =>
    `<div class="sys"><h3>${sys}</h3>` + tables.map((t) =>
      `<details class="tbl" data-t="${t}"><summary>${t}<small>${(counts[t] ?? 0).toLocaleString()} rows</small></summary><ul>` +
      (schema[t] || []).map((c) => `<li><button type="button" data-col="${c.name}">${c.name}<span>${c.type.toLowerCase()}</span></button></li>`).join("") +
      "</ul></details>").join("") + "</div>").join(""));
  $("schema").querySelectorAll("button[data-col]").forEach((b) => b.addEventListener("click", () => insertAtCursor(b.dataset.col)));
  markUsedTables();
}
function markUsedTables() {
  if (!current) return;
  document.querySelectorAll("details.tbl").forEach((d) => d.classList.toggle("used", current.tables.includes(d.dataset.t)));
}
const TABS = ["hints", "tables", "tutor"];
let currentTab = "hints";
function selectTab(which) {
  const dir = Math.sign(TABS.indexOf(which) - TABS.indexOf(currentTab)) || 1;
  const changed = which !== currentTab;
  currentTab = which;
  for (const t of TABS) {
    $(`tab-${t}`).setAttribute("aria-selected", String(t === which));
    $(`${t}-panel`).hidden = t !== which;
  }
  if (which === "tutor" && matchMedia("(min-width: 821px)").matches) requestAnimationFrame(() => $("ask-input").focus({ preventScroll: true }));
  motion.glide(document.querySelector(".side-tabs"), $(`tab-${which}`), "tabs", "tab-ind");
  if (changed) motion.tabIn($(`${which}-panel`), dir);
}
function showTable(t) {
  selectTab("tables");
  const d = document.querySelector(`details.tbl[data-t="${t}"]`);
  if (d) { d.open = true; d.scrollIntoView({ block: "nearest" }); }
}

/* ---------------- start ---------------- */
async function main() {
  $("run-kbd").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ Enter" : "Ctrl Enter";
  for (const t of TABS) $(`tab-${t}`).addEventListener("click", () => selectTab(t));
  $("run-btn").addEventListener("click", runQuery);
  $("reset-btn").addEventListener("click", () => {
    const fix = quiz?.active && quiz.currentFix();
    if (fix) { setEditor(fix.broken); view.focus(); return; }
    if (current) { setEditor(starterQuery(current)); caseState(current.id).query = null; saveProgress(); view.focus(); } });
  $("next-btn").addEventListener("click", () => nextStep()?.go());
  for (const [btn, key] of [["toggle-returns", "hideReturns"], ["toggle-tables", "hideTables"]]) {
    $(btn).addEventListener("click", () => { settings()[key] = !settings()[key]; saveProgress(); renderScaffolding(); });
  }
  buildEditor();
  setupCheckin();
  setupPath();
  setupSubjects();
  $("progress-btn").addEventListener("click", openProgress);
  // The database engine is the biggest wait, so start it first, with the tables this visit most likely needs.
  const likely = (location.hash.match(/#(?:case|drill)-(\w+)/) || [])[1] || (location.hash ? "" : progress.last) || "";
  loadTables(/^P\d+$/.test(likely) ? "pe" : SUPPORT).catch(() => {});
  let supportCases, peCases, allQuizzes, config, skillData;
  [supportCases, peCases, allQuizzes, DRILL_SETS, config, skillData] = await Promise.all([
    fetch("/cases.json").then((r) => r.json()),
    fetch("/pe_cases.json").then((r) => r.json()),
    fetch("/quizzes.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
    fetch("/drills.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
    fetch("/api/config").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    fetch("/progress.json").then((r) => r.json()),
  ]);
  ALL_CASES = [...supportCases, ...peCases.map((c) => ({ ...c, subject: "pe" }))];
  CASES = supportCases;
  QUIZZES = allQuizzes.filter((q) => !q.kind);
  TESTS = allQuizzes.filter((q) => q.kind === "test");
  POOLS = allQuizzes.filter((q) => q.kind === "pool");
  for (const set of DRILL_SETS) for (const d of set.drills) DRILLS[d.id] = d;
  levels = createLevels({ levels: LEVELS, getProgress: () => progress, getCases: () => ALL_CASES, getDrills: () => Object.values(DRILLS), getTests: () => TESTS });
  levels.setLocks(config.levelLocks);
  tutorOn = Boolean(config.tutor);
  account = createAccount({
    getProgress: () => progress,
    setProgress: (p) => {
      for (const k of Object.keys(progress)) delete progress[k];
      Object.assign(progress, p);
      progress.cases ||= {};
      try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); } catch { /* keep in memory */ }
    },
    clearLocal: () => { try { localStorage.removeItem(STORE_KEY); } catch { /* nothing saved */ } },
    sync: Boolean(config.sync),
    onSynced: () => { renderNav(); tutor?.render(); },
    getPlace: placeName,
  });
  await account.start();
  quiz = createQuiz({
    getProgress: () => progress,
    save: () => { saveProgress(); renderNav(); },
    onLeave: () => openCase(progress.last || CASES[0].id),
    openCase: (id) => openCase(id),
    showEditor: quizEditor,
    onChange: () => {},
    getQuery: () => view.state.doc.toString(),
    recordMiss: (m) => recordQuestion(progress, m),
    discuss: { user: () => account.user, signIn: () => account.openAuth("signin") },
    session: {
      save: (snap) => { (progress.sessions ||= {})[snap.id] = snap; saveProgress(); },
      clear: (id) => { if (progress.sessions?.[id]) { delete progress.sessions[id]; saveProgress(); } },
    },
    variants: { make: (base) => makeVariants(base) },
    practice: {
      begin: (qz) => { const seen = ((progress.practiceSeen ||= {})[qz.level] ||= {}); for (const k of qz.keys) seen[k] = (seen[k] || 0) + 1; },
      again: (qz) => { if (progress.sessions?.[qz.id]) { delete progress.sessions[qz.id]; saveProgress(); } openPractice(qz.level, { fresh: true }); },
      seenText: (qz) => {
        const pool = practicePool(qz.level);
        const seen = Object.keys(progress.practiceSeen?.[qz.level] || {}).filter((k) => pool.some((x) => x.key === k)).length;
        const unseen = qz.keys.filter((k) => !progress.practiceSeen?.[qz.level]?.[k]).length;
        return `${unseen} of these ${qz.keys.length} are new to you. You've seen ${seen} of ${pool.length} ${levelName(qz.level)} practice questions so far.`;
      },
    },
    test: {
      info: (qz) => {
        const s = levels.testState(qz.id);
        const when = s.passedAt ? new Date(s.passedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
        const fmt = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        return { levelName: levelName(qz.level), passed: s.passed, tries: s.attempts.length, fresh: tutorOn && Boolean(account.user),
          passedText: `on ${when}${s.passScore ? ` with ${s.passScore} of ${qz.size}` : ""}`,
          attempts: s.attempts.map((a, i) => ({ n: i + 1, when: fmt(a.at), score: a.score, size: a.qids.length, left: a.score === null,
            passed: a.score !== null && a.score >= qz.pass_mark, hasAnswers: Boolean(a.answers?.some(Boolean)) })) };
      },
      record: (qz, qi, a) => levels.record(qz, qi, a),
      openReview: (id, idx) => openTestReview(id, idx),
      lastTry: (id) => levels.testState(id).attempts.length - 1,
      attempt: (id, idx) => ({ def: TESTS.find((t) => t.id === id), attempt: levels.testState(id).attempts[idx], n: idx + 1 }),
      // Each new try asks the tutor for fresh questions on the drawn ideas; the server checks every answer
      // and swaps in the built-in question for any that fail. No tutor: the built-in questions are used.
      begin: async (qz) => {
        let out = null, note = null;
        if (tutorOn && account.user) {
          try {
            const res = await fetch("/api/test-version", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
              body: JSON.stringify({ test_id: qz.id, qids: qz.qids }) });
            const data = await res.json().catch(() => ({}));
            note = data.note || (res.ok ? null : "The tutor couldn't write a new version just now, so this try uses the built-in questions.");
            if (res.ok && data.set) {
              out = { questions: data.set.questions, gen: data.set.id,
                origins: data.set.sources.map((src, k) => (src.pool != null ? { quizId: qz.id, index: src.pool } : { quizId: data.set.id, index: k })) };
            }
          } catch { note = "Couldn't reach the tutor, so this try uses the built-in questions."; }
        }
        levels.begin(qz, qz.qids, out?.gen);
        return { ...(out || {}), note };
      },
      finish: (qz, score) => {
        const opened = levels.finish(qz, score);
        pendingUnlock = opened;
        const i = LEVELS.findIndex(([k]) => k === qz.level);
        const nxt = LEVELS[i + 1];
        const first = nxt && CASES.find((c) => c.level === nxt[0]);
        return { opened: opened.map(levelName),
          next: score >= qz.pass_mark && first && !levels.lockedBy(nxt[0]) ? { name: nxt[1], go: () => openCase(first.id) } : null };
      },
      restart: (qz) => openTest(qz.id),
      celebrate: (el) => motion.pop(el, { ring: true }),
    },
  });
  tutor = createTutor({
    getCase: () => current,
    getState: () => caseState(current.id),
    save: saveProgress,
    getQuery: () => view.state.doc.toString(),
    getLastRun: () => lastRun[current.id] || "",
    getHidden: () => ({ columns: settings().hideReturns, tables: settings().hideTables }),
    onHelpUsed: () => renderNav(),
    getUser: () => account.user,
    onSignIn: () => account.openAuth("signin"),
  });
  progressPage = createProgressPage({
    el: $("progress-page"), data: skillData, levels, levelList: LEVELS, getProgress: () => progress, findItem, genSets,
    subjects: Object.entries(SUBJECTS).map(([k, x]) => ({ id: k, name: x.name, cases: subjectCases(k) })),
    drillSets: DRILL_SETS, quizzes: [...QUIZZES, ...TESTS, ...POOLS], openCase, openTest,
  });
  const fromHash = (location.hash.match(/case-([A-Z]?\d+)/) || [])[1];
  const drillHash = (location.hash.match(/#drill-([a-z]+\d+)/) || [])[1];
  const opened = location.hash;
  CASES = []; // so the first case opened also sets up its subject
  openCase(findItem(drillHash || fromHash)?.id || (findItem(progress.last) ? progress.last : supportCases[0].id));
  route(opened);
  selectTab("hints");
  document.body.classList.remove("booting"); // reveal, then play the entrance in the same frame
  motion.entrance();
  booted = true;
  if (account.user) setTimeout(() => { maybeWelcome(); maybeTourNext(); }, 700); // after the entrance settles
  window.__casework = { get conn() { return conn; }, CASES: ALL_CASES, loadTables, readTable, compareResults, setQuery: (q) => setEditor(q) }; // for automated tests
}
addEventListener("hashchange", () => {
  const id = (location.hash.match(/case-([A-Z]?\d+)/) || [])[1];
  const qid = (location.hash.match(/quiz-([a-z0-9-]+)/) || [])[1];
  const did = (location.hash.match(/#drill-([a-z]+\d+)/) || [])[1];
  const dlv = (location.hash.match(/#drills-([a-z]+)/) || [])[1];
  const tid = (location.hash.match(/#(test-[a-z]+)/) || [])[1];
  const plv = (location.hash.match(/#practice-([a-z]+)/) || [])[1];
  const clv = (location.hash.match(/#checkpoint-([a-z]+)/) || [])[1];
  if (clv) { if (mode !== "checkpoint" || checkpointLevel !== clv) openCheckpoint(clv); }
  else if (plv) { if (!(quiz?.active && quiz.id === `practice-${plv}`)) openPractice(plv); }
  else if (tid) { if (!(quiz?.active && quiz.id === tid)) openTest(tid); }
  else if (did) { if (current?.id !== did || mode !== "case") openCase(did); }
  else if (dlv) { if (mode !== "picker" || pickerLevel !== dlv) openDrills(dlv); }
  else if (qid && !(quiz?.active && quiz.id === qid)) openQuiz(qid);
  else if (id && (mode !== "case" || !current || id !== current.id)) openCase(id);
});
main().catch((e) => { document.body.classList.remove("booting"); throw e; });
