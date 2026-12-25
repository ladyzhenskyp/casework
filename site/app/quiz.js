// Quizzes: one question at a time, instant feedback, a results card with links
// back to the cases that teach each idea. Fix-it questions use the real editor
// and checker; the rest are answered on the card. The tutor is off in quizzes.

import { renderMarkdown } from "./tutor.js";
import * as motion from "./motion.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const md = (s) => renderMarkdown(s).replace(/^<p>([\s\S]*)<\/p>$/, "$1");
const LETTERS = "ABCD";
const TYPE_LABEL = { spot: "Spot the bug", choice: "Why", predict: "Predict the output", fix: "Fix it" };

function miniTable({ columns, rows }) {
  const cell = (v) => v === null ? '<td class="null">NULL</td>'
    : typeof v === "number" ? `<td class="num">${v}</td>`
    : /^\s+$/.test(v) ? `<td><span class="blank">${v.length} space${v.length === 1 ? "" : "s"}</span></td>`
    : v === "" ? '<td><span class="blank">empty</span></td>' : `<td>${esc(v)}</td>`;
  return `<table class="grid"><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")}</tbody></table>`;
}

/** The small example tables a predict question runs on, so the data is never hidden. */
function dataTables(x) {
  if (!x.tables?.length) return "";
  return `<div class="q-data">${x.tables.map((t) => `<div class="q-data-t"><span class="q-data-name">Table <code>${esc(t.name)}</code></span>${miniTable(t)}</div>`).join("")}</div>`;
}

export function createQuiz({ getProgress, save, onLeave, openCase, showEditor, onChange, getQuery, recordMiss, test: tests, discuss, session, practice, variants }) {
  let quiz = null;
  let qi = -1;          // -1 intro, questions.length = results
  let answers = [];     // per question: { picked, correct, revealed }
  let picked = null;
  let outcome = null;   // after a test: { score, passed, opened: [levels] }
  let onlyMissed = false; // review filter
  const talks = new Map(); // pushback conversations, by quiz and question

  /* ---------- pushing back: argue an answer with the tutor ---------- */
  // Scores never change here. If the tutor agrees a question is unclear, the
  // server flags it for Patricia on the admin page.
  function talkHTML(key, a) {
    const t = talks.get(key) || { open: false, msgs: [] };
    const wrong = a && !a.correct;
    if (!t.open) {
      return `<div class="dsp" data-key="${esc(key)}"><button type="button" class="dsp-open">${wrong ? "I think I was right" : "Ask why"}</button>
        <span class="dsp-hint">${wrong ? "Make your case to the tutor. Your score won't change, but an unclear question gets flagged for fixing." : "Talk this question through with the tutor."}</span></div>`;
    }
    const msgs = t.msgs.map((m) => m.role === "learner"
      ? `<div class="msg learner"><p>${esc(m.text)}</p></div>`
      : `<div class="msg tutor"><div class="msg-tag">Tutor</div>${renderMarkdown(m.text)}</div>`).join("");
    return `<div class="dsp open" data-key="${esc(key)}">
      <div class="dsp-thread">${msgs}${t.busy ? '<div class="msg tutor thinking"><span></span><span></span><span></span><span class="sr">The tutor is thinking</span></div>' : ""}</div>
      ${t.flagged ? '<p class="dsp-flag">Flagged. Patricia will see this question on her review list. Your score stays as it is.</p>' : ""}
      ${t.msgs.some((m) => m.role === "tutor") && !t.flagged ? (t.sent
        ? '<p class="dsp-sent">Sent as feedback. Thanks, this goes straight to Patricia.</p>'
        : '<button type="button" class="dsp-send">Send this chat as feedback</button>') : ""}
      ${t.error ? `<p class="dsp-err" role="alert">${esc(t.error)}</p>` : ""}
      <form class="dsp-form"><label class="sr" for="dsp-in-${esc(key)}">Your reasoning</label>
        <textarea id="dsp-in-${esc(key)}" rows="2" maxlength="1500" placeholder="${t.msgs.length ? "Reply to the tutor" : wrong ? "Why do you think your answer is right?" : "What would you like to understand?"}" ${t.busy ? "disabled" : ""}></textarea>
        <button type="submit" class="ask-btn" ${t.busy ? "disabled" : ""}>Send</button></form>
    </div>`;
  }

  function mountTalks(root, ctxFor) {
    root.querySelectorAll(".dsp").forEach((el) => {
      const key = el.dataset.key;
      const ctx = ctxFor(key);
      const redraw = (focus) => {
        // Find the box by key each time: it may have been redrawn since this handler was attached.
        const live = document.querySelector(`.dsp[data-key="${CSS.escape(key)}"]`);
        if (!live) return null;
        const fresh = document.createElement("div");
        fresh.innerHTML = talkHTML(key, ctx.answer);
        const next = fresh.firstElementChild;
        live.replaceWith(next);
        mountTalks(next.parentElement, ctxFor);
        const box = next.parentElement.querySelector(`.dsp[data-key="${CSS.escape(key)}"]`);
        if (focus) box?.querySelector("textarea")?.focus({ preventScroll: true });
        return box;
      };
      el.querySelector(".dsp-open")?.addEventListener("click", () => {
        if (discuss && !discuss.user()) { discuss.signIn(); return; }
        talks.set(key, { ...(talks.get(key) || { msgs: [] }), open: true });
        const box = redraw(true);
        motion.rise([box], { y: 6, dur: 360 });
      });
      el.querySelector(".dsp-send")?.addEventListener("click", async (e) => {
        const t = talks.get(key);
        e.target.disabled = true;
        const transcript = t.msgs.map((m) => `${m.role === "learner" ? "Learner" : "Tutor"}: ${m.text}`).join("\n\n");
        try {
          const res = await fetch("/api/feedback", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
            body: JSON.stringify({ place: `Push-back: ${ctx.title || ctx.quizId}`, text: `${ctx.summary || ""}\n\n${transcript}`.trim() }) });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "Couldn't send that. Try again.");
          t.sent = true; t.error = "";
        } catch (err) { t.error = err.message; }
        const box = redraw(false);
        if (box) motion.rise([box.querySelector(".dsp-sent")], { y: 4, dur: 320 });
      });
      const form = el.querySelector(".dsp-form");
      const input = form?.querySelector("textarea");
      input?.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
      form?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        const t = talks.get(key);
        const history = t.msgs.slice();
        t.msgs.push({ role: "learner", text }); t.busy = true; t.error = "";
        let box = redraw(false);
        if (box) motion.rise([box.querySelector(".dsp-thread").lastElementChild?.previousElementSibling], { y: 6, dur: 300 });
        try {
          const res = await fetch("/api/dispute", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
            body: JSON.stringify({ quiz_id: ctx.quizId, index: ctx.index, picked: ctx.answer?.picked ?? null, revealed: Boolean(ctx.answer?.revealed),
              correct: Boolean(ctx.answer?.correct), message: text, history }) });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `The tutor couldn't answer (HTTP ${res.status}).`);
          t.msgs.push({ role: "tutor", text: data.reply });
          if (data.flagged) t.flagged = true;
        } catch (err) {
          t.msgs.pop(); t.error = err.message === "Failed to fetch" ? "Couldn't reach the tutor. Check your connection and try again." : err.message;
          setTimeout(() => { const i = document.querySelector(`.dsp[data-key="${CSS.escape(key)}"] textarea`); if (i) i.value = text; });
        }
        t.busy = false;
        box = redraw(true);
        if (box) motion.rise([box.querySelector(".dsp-thread").lastElementChild, box.querySelector(".dsp-flag")], { y: 6, dur: 380, stagger: 120 });
      });
    });
  }

  const isTest = () => quiz?.kind === "test";
  const state = () => ((getProgress().quizzes ||= {})[quiz.id] ||= { best: null, attempts: 0 });
  const q = () => quiz.questions[qi];

  let resumed = false;  // this run was picked back up after a refresh
  let finished = false; // the score is recorded as soon as the last question is answered
  /** Start a quiz, or pick one back up where it was left (after a refresh or a new deploy). */
  function start(qz, { resume = null, go = false } = {}) {
    quiz = qz; qi = -1; answers = []; picked = null; outcome = null; resumed = false; finished = false;
    if (resume && resume.qi >= 0 && resume.qi < qz.questions.length) {
      qi = resume.qi; answers = (resume.answers || []).slice(0, qz.questions.length); resumed = true;
      if (qz.questions.every((_, i) => answers[i])) finishOnce(); // all answered before the refresh: record it now
    }
    if (go && qi === -1 && isPractice()) { practice.begin(quiz); qi = 0; persist(); save(); } // straight to question 1
    render();
  }

  /** Save where this run is, so a refresh doesn't start it over. Cleared when it finishes. */
  function persist() {
    if (!quiz || quiz.review || qi < 0 || qi >= quiz.questions.length) return;
    session?.save({ id: quiz.id, kind: quiz.kind || "quiz", level: quiz.level, qi, answers,
      ...(quiz.qids ? { qids: quiz.qids } : {}), ...(quiz.keys ? { keys: quiz.keys } : {}), ...(quiz.gen ? { gen: quiz.gen } : {}), at: new Date().toISOString() });
  }
  const isPractice = () => quiz?.kind === "practice";
  /** Fixed quizzes (and sets written from them) can ask the tutor for a new set on the same ideas. */
  const canVary = () => Boolean(variants) && (!quiz?.kind || quiz.kind === "generated");

  function dots() {
    return `<div class="q-dots" aria-hidden="true">${quiz.questions.map((_, i) => {
      const a = answers[i];
      const cls = a ? (a.correct ? "right" : "wrong") : i === qi ? "now" : "";
      return `<span class="${cls}"></span>`;
    }).join("")}</div>`;
  }

  function render() {
    const card = $("quiz-card");
    if (qi < 0 || qi >= quiz.questions.length) showEditor(false);
    if (qi === -2) {
      renderReview(card);
    } else if (qi === -1 && isTest()) {
      renderTestIntro(card);
    } else if (qi === -1) {
      const s = state();
      card.innerHTML = `
        <div class="tags"><span class="tag case">${isPractice() ? "Fresh practice" : "Quiz"}</span><span class="tag lvl-${quiz.level}">${esc(quiz.title.replace(" quiz", "").replace(" practice", ""))}</span><span class="tag">${quiz.questions.length} questions</span></div>
        <h1>${esc(quiz.title)}</h1>
        <p class="prompt">${esc(quiz.intro)}</p>
        <ul class="q-topics">${quiz.questions.map((x) => `<li><span>${TYPE_LABEL[x.type]}</span>${esc(x.concept)}</li>`).join("")}</ul>
        ${s.best !== null ? `<p class="q-best">Your best score: ${s.best} of ${quiz.questions.length}</p>` : ""}
        ${isPractice() ? `<p class="q-best">${esc(practice.seenText(quiz))}</p>` : ""}
        ${quiz.kind === "generated" ? '<p class="q-gen">Written by the tutor for you. Every answer was checked by running it against the data. If one seems off, use "I think I was right" and it gets flagged.</p>' : ""}
        <div class="q-actions"><button type="button" class="next-btn" id="q-start">Start${isPractice() ? "" : " quiz"}</button>
          ${isPractice() ? '<button type="button" class="ghost" id="q-redraw">Draw a different set</button>' : ""}
          ${canVary() && s.best !== null ? '<button type="button" class="ghost" id="q-vary">New questions like these</button>' : ""}</div>`;
      $("q-vary")?.addEventListener("click", () => variants.make(quiz.base || quiz.id));
      $("q-start").addEventListener("click", () => { if (isPractice()) practice.begin(quiz); qi = 0; persist(); save(); render(); });
      $("q-redraw")?.addEventListener("click", () => practice.again(quiz));
    } else if (qi >= quiz.questions.length) {
      if (isTest()) renderTestResults(card); else renderResults(card);
    } else {
      renderQuestion(card);
    }
    onChange?.();
    card.scrollIntoView?.({ block: "start" });
    window.scrollTo(0, 0);
  }

  function renderQuestion(card) {
    const x = q();
    const a = answers[qi];
    let body = "";
    if (x.type === "spot") {
      body = `<ol class="q-lines" role="listbox" aria-label="Query lines">${x.lines.map((l, i) => {
        const n = i + 1;
        const cls = [picked === n ? "picked" : "", a && n === x.answer ? "answer" : "", a && picked === n && !a.correct ? "missed" : ""].join(" ");
        return `<li><button type="button" class="${cls}" data-pick="${n}" ${a ? "disabled" : ""} aria-pressed="${picked === n}"><span class="ln">${n}</span><code>${esc(l)}</code></button></li>`;
      }).join("")}</ol>`;
    } else if (x.type === "choice") {
      body = `<div class="q-options">${x.options.map((o, i) => {
        const cls = [picked === i ? "picked" : "", a && i === x.answer ? "answer" : "", a && picked === i && !a.correct ? "missed" : ""].join(" ");
        return `<button type="button" class="q-opt ${cls}" data-pick="${i}" ${a ? "disabled" : ""} aria-pressed="${picked === i}"><span class="letter">${LETTERS[i]}</span><span>${md(o)}</span></button>`;
      }).join("")}</div>`;
    } else if (x.type === "predict") {
      body = `${dataTables(x)}<pre class="q-code"><code>${esc(x.code)}</code></pre>
        <div class="q-options tables">${x.options.map((o, i) => {
          const cls = [picked === i ? "picked" : "", a && i === x.answer ? "answer" : "", a && picked === i && !a.correct ? "missed" : ""].join(" ");
          return `<button type="button" class="q-opt ${cls}" data-pick="${i}" ${a ? "disabled" : ""} aria-pressed="${picked === i}"><span class="letter">${LETTERS[i]}</span><div class="mini">${miniTable(o)}</div></button>`;
        }).join("")}</div>`;
    } else if (x.type === "fix") {
      body = `<p class="q-fixnote">Return this column: <span class="col-chip">${x.returns.map(esc).join("</span> <span class=\"col-chip\">")}</span>. The checker below grades your fix the same way it grades cases.</p>`;
    }

    let foot;
    if (a) {
      const last = qi === quiz.questions.length - 1;
      foot = `<div class="q-feedback ${a.correct ? "right" : "wrong"}" role="status">
          <strong>${a.correct ? "Correct." : a.revealed ? "Here's the fix." : "Not quite."}</strong> ${md(x.explain)}
        </div>
        ${talkHTML(talkKey(qi), a)}
        <div class="q-actions"><button type="button" class="next-btn" id="q-next">${last ? "See your results" : "Next question"}</button></div>`;
    } else if (x.type === "fix") {
      foot = `<div class="q-actions"><button type="button" class="ghost" id="q-reveal">Show me the fix</button></div>`;
    } else {
      foot = `<div class="q-actions"><button type="button" class="next-btn" id="q-check" ${picked === null ? "disabled" : ""}>Check answer</button></div>`;
    }

    card.innerHTML = `
      <div class="q-head">
        <div class="tags"><span class="tag case">${esc(quiz.title)}</span><span class="tag">Question ${qi + 1} of ${quiz.questions.length}</span><span class="tag">${TYPE_LABEL[x.type]}</span></div>
        ${dots()}
      </div>
      ${resumed ? `<p class="q-resumed">Picked up where you left off. <button type="button" class="review-link" id="q-restart">${isTest() ? "Start a new version instead" : "Start over"}</button></p>` : ""}
      ${quiz.note && qi === 0 && !a ? `<p class="q-resumed">${esc(quiz.note)}</p>` : ""}
      <h1>${esc(x.title)}</h1>
      <p class="prompt">${md(x.prompt)}</p>
      ${body}
      ${foot}`;
    $("q-restart")?.addEventListener("click", () => {
      session?.clear(quiz.id);
      if (isTest()) tests.restart(quiz); else if (isPractice()) practice.again(quiz); else start(quiz);
    });

    card.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
      picked = Number(b.dataset.pick); render();
    }));
    $("q-check")?.addEventListener("click", check);
    mountTalks(card, () => ({ quizId: origin(qi).quizId, index: origin(qi).index, answer: answers[qi],
      title: `${quiz.title}, question ${qi + 1}: ${q().title}`, summary: answerSummary(q(), answers[qi]) }));
    $("q-next")?.addEventListener("click", () => { qi += 1; picked = null; resumed = false; if (qi >= quiz.questions.length) finishOnce(); else persist(); render(); });
    $("q-reveal")?.addEventListener("click", () => { answers[qi] = { correct: false, revealed: true }; afterAnswer(); render(); });
    showEditor(x.type === "fix", x, Boolean(a));
  }

  function check() {
    const x = q();
    if (picked === null) return;
    answers[qi] = { picked, correct: picked === x.answer };
    afterAnswer();
    render();
  }

  /** Called by the workspace after a run during a fix question. */
  function fixResult(result) {
    if (!quiz || qi < 0 || qi >= quiz.questions.length || q().type !== "fix" || answers[qi]) return;
    if (result.match) { answers[qi] = { correct: true }; afterAnswer(); render(); }
  }

  /** Every answer is kept (and the query behind a fix), so a try can be reviewed later. Tests save it
   * into the try right away; practice quizzes save theirs with the score. */
  function recordAnswer() {
    if (quiz.review) return;
    const a = answers[qi];
    if (q().type === "fix" && a.correct) a.query = String(getQuery?.() || "").slice(0, 2000);
    if (!a.correct) recordMiss?.({ ...origin(qi), concept: q().concept, level: quiz.level });
    if (isTest()) tests.record(quiz, qi, { ...a });
    save();
  }

  /** Record the score once, the moment every question has an answer, so skipping the
   * results screen (or leaving right after the last answer) never loses it. */
  function finishOnce() {
    if (finished || !quiz || quiz.review) return;
    finished = true;
    finish();
  }
  function afterAnswer() {
    recordAnswer();
    if (quiz.questions.every((_, i) => answers[i])) finishOnce(); else persist();
  }

  function finish() {
    const score = answers.filter((a) => a?.correct).length;
    session?.clear(quiz.id);
    if (isTest()) {
      outcome = { score, passed: score >= quiz.pass_mark, ...tests.finish(quiz, score) };
      save();
      return;
    }
    const s = state();
    s.attempts += 1;
    s.last = score;
    s.best = Math.max(s.best ?? 0, score);
    s.at = new Date().toISOString();
    // The last five finished tries, with which questions they had (practice draws from several quizzes).
    s.tries = [...(s.tries || []), { at: s.at, score, answers: answers.map((a) => ({ ...a })), ...(quiz.keys ? { keys: quiz.keys } : {}) }].slice(-5);
    save();
  }

  function renderResults(card) {
    const score = answers.filter((a) => a?.correct).length;
    const n = quiz.questions.length;
    const msg = score === n ? "Every one right. These ideas are solid."
      : score >= n - 1 ? "Nearly all right. Have a look at the one you missed."
      : "Worth a second look at the ones you missed. Each links to the case that teaches it.";
    card.innerHTML = `
      <div class="q-head"><div class="tags"><span class="tag case">${esc(quiz.title)}</span><span class="tag">Results</span></div>${dots()}</div>
      <h1>${score} of ${n} right</h1>
      <p class="prompt">${msg}</p>
      <ul class="q-review">${quiz.questions.map((x, i) => {
        const ok = answers[i]?.correct;
        return `<li class="${ok ? "right" : "wrong"}"><span class="mark" aria-label="${ok ? "Right" : "Missed"}">${ok ? "✓" : "✗"}</span>
          <span class="what"><b>${esc(x.concept)}</b><span>${TYPE_LABEL[x.type]}: ${esc(x.title)}</span></span>
          <button type="button" class="review-link" data-case="${x.review}">Review case ${x.review}</button></li>`;
      }).join("")}</ul>
      <div class="q-actions">
        ${canVary() ? '<button type="button" class="next-btn" id="q-vary">New questions like these</button>' : ""}
        <button type="button" class="${canVary() ? "ghost" : "next-btn"}" id="q-retake">${isPractice() ? "New set of questions" : quiz.kind === "generated" ? "Retake this set" : "Retake quiz"}</button>
        <button type="button" class="ghost" id="q-back">Back to the cases</button>
      </div>`;
    card.querySelectorAll(".review-link").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.case)));
    $("q-retake").addEventListener("click", () => (isPractice() ? practice.again(quiz) : start(quiz)));
    $("q-vary")?.addEventListener("click", () => variants.make(quiz.base || quiz.id));
    $("q-back").addEventListener("click", () => onLeave());
  }

  function renderTestIntro(card) {
    const info = tests.info(quiz);
    const n = quiz.questions.length;
    card.innerHTML = `
      <div class="tags"><span class="tag case test">Test</span><span class="tag lvl-${quiz.level}">${esc(info.levelName)}</span><span class="tag">${n} questions</span><span class="tag">Pass: ${quiz.pass_mark} of ${n}</span></div>
      <h1>${esc(quiz.title)}</h1>
      <p class="prompt">${esc(quiz.intro)}</p>
      ${info.passed ? `<p class="t-banner ok"><b>Passed</b> ${esc(info.passedText)}. Taking it again is extra practice; it can't undo your pass.</p>` : ""}
      <ul class="t-rules">
        <li><span>1</span>Hints and the tutor are off. You'll see whether each answer is right as you go.</li>
        <li><span>2</span>Once you start, this set of questions counts as a try, even if you leave partway.</li>
        <li><span>3</span>${info.fresh ? "Every try gets new questions, written by the tutor and checked by running each answer against the data." : info.tries ? `This is try ${info.tries + 1}. You'll get questions you haven't seen yet where possible.` : "At the end you'll see what you missed, with links to the cases that teach it."}</li>
      </ul>
      <div class="q-actions"><button type="button" class="next-btn" id="q-start">${info.tries ? "Start a new version" : "Start test"}</button>
        <button type="button" class="ghost" id="q-back">Not yet</button></div>
      ${info.attempts.length ? `<h2 class="t-tries-h">Your tries</h2><ol class="t-tries">${info.attempts.map((t) => `
        <li><span class="tn">Try ${t.n}</span><span class="tw">${esc(t.when)}</span>
          <span class="tr ${t.left ? "left" : t.passed ? "pass" : "fail"}">${t.left ? "Left partway" : `${t.score} of ${t.size}${t.passed ? " · Passed" : ""}`}</span>
          ${t.hasAnswers ? `<button type="button" class="review-link" data-try="${t.n - 1}">Review answers →</button>` : '<span class="tna">Answers not saved</span>'}</li>`).reverse().join("")}</ol>` : ""}`;
    card.querySelectorAll("[data-try]").forEach((b) => b.addEventListener("click", () => tests.openReview(quiz.id, Number(b.dataset.try))));
    $("q-start").addEventListener("click", async () => {
      $("q-start").disabled = true;
      if (info.fresh) {
        card.innerHTML = `
          <div class="tags"><span class="tag case test">Test</span><span class="tag lvl-${quiz.level}">${esc(info.levelName)}</span></div>
          <h1>Writing a new version of the ${esc(quiz.title)}</h1>
          <p class="prompt">New questions on the same ideas. Each answer gets checked by running it against the data before you see it. This usually takes 20 to 40 seconds.</p>
          <ol class="gen-steps" aria-live="polite"><li class="now"><span></span>Writing ${n} new questions</li><li><span></span>Running every answer to check it</li><li><span></span>Swapping in a built-in question for any that fail</li></ol>`;
        motion.rise(card.children, { y: 8, dur: 380, stagger: 60 });
      }
      const steps = [...card.querySelectorAll(".gen-steps li")];
      const advance = (i) => steps.forEach((li, k) => { li.className = k < i ? "done" : k === i ? "now" : ""; });
      const timers = info.fresh ? [setTimeout(() => advance(1), 9000), setTimeout(() => advance(2), 18000)] : [];
      const res = await tests.begin(quiz);
      timers.forEach(clearTimeout);
      if (res?.questions) Object.assign(quiz, { questions: res.questions, origins: res.origins, gen: res.gen });
      quiz.note = res?.note || null;
      qi = 0; persist(); save(); render();
    });
    $("q-back").addEventListener("click", () => onLeave());
  }

  function renderTestResults(card) {
    const { score, passed, opened = [], next } = outcome || { score: 0 };
    const n = quiz.questions.length;
    const missed = quiz.questions.filter((_, i) => !answers[i]?.correct);
    card.innerHTML = `
      <div class="q-head"><div class="tags"><span class="tag case test">${esc(quiz.title)}</span><span class="tag">Results</span></div>${dots()}</div>
      <div class="t-result ${passed ? "pass" : "fail"}">
        <span class="t-seal" aria-hidden="true">${passed ? "✓" : score}</span>
        <div><h1>${passed ? `Passed: ${score} of ${n}` : `${score} of ${n}. Not passed yet`}</h1>
        <p class="prompt">${passed
          ? opened.length ? `${esc(opened.join(" and "))} ${opened.length > 1 ? "are" : "is"} now open.` : "Nicely done."
          : `You need ${quiz.pass_mark} of ${n}. Review the ${missed.length === 1 ? "one" : missed.length} you missed, then try a new version: it will use different questions.`}</p></div>
      </div>
      <ul class="q-review">${quiz.questions.map((x, i) => {
        const ok = answers[i]?.correct;
        return `<li class="${ok ? "right" : "wrong"}"><span class="mark" aria-label="${ok ? "Right" : "Missed"}">${ok ? "✓" : "✗"}</span>
          <span class="what"><b>${esc(x.concept)}</b><span>${TYPE_LABEL[x.type]}: ${esc(x.title)}</span></span>
          <button type="button" class="review-link" data-case="${x.review}">Review case ${x.review}</button></li>`;
      }).join("")}</ul>
      <div class="q-actions">
        ${passed && next ? `<button type="button" class="next-btn" id="t-next">Go to ${esc(next.name)}</button>` : ""}
        ${passed ? "" : '<button type="button" class="next-btn" id="t-again">Try a new version</button>'}
        <button type="button" class="ghost" id="t-review">Review my answers</button>
        <button type="button" class="ghost" id="q-back">Back to the cases</button>
      </div>`;
    card.querySelectorAll(".review-link").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.case)));
    $("t-next")?.addEventListener("click", () => next.go());
    $("t-again")?.addEventListener("click", () => tests.restart(quiz));
    $("t-review").addEventListener("click", () => tests.openReview(quiz.id, tests.lastTry(quiz.id)));
    $("q-back").addEventListener("click", () => onLeave());
    if (passed) tests.celebrate?.(card.querySelector(".t-seal"));
  }

  /* ---------- reviewing a past try ---------- */
  function review(def, idx, written = null) {
    // written: the questions and origins of a try whose questions the tutor wrote
    quiz = { ...def, review: { idx, ...(written || {}) } }; qi = -2; answers = []; picked = null; outcome = null; onlyMissed = false;
    render();
  }

  const LINE = (x, n) => `line ${n}`;
  /** One line for feedback: what was picked and what the key says. */
  function answerSummary(x, a) {
    if (!a) return "Not answered yet.";
    if (x.type === "fix") return a.correct ? "Fixed it correctly." : "Asked to see the fix.";
    const name = (i) => (x.type === "spot" ? `line ${i}` : `option ${LETTERS[i]}`);
    return `Picked ${name(a.picked)}; the answer key says ${name(x.answer)}.`;
  }
  /** A question's place in its quiz file: tests draw from a pool, so use the pool index. */
  /** Where a question lives in quizzes.json: tests use pool indexes, fresh practice mixes several quizzes. */
  const origin = (i) => (quiz.origins ? quiz.origins[i] : { quizId: quiz.id, index: quiz.qids ? quiz.qids[i] : i });
  const talkKey = (i) => `${origin(i).quizId}:${origin(i).index}`;
  function verdict(x, a) {
    if (!a) return "You didn't answer this one before the try ended.";
    if (x.type === "fix") return a.correct ? "You fixed it: your query matched the answer key." : "You asked to see the fix instead of finishing it.";
    const name = (i) => (x.type === "spot" ? LINE(x, i) : `option ${LETTERS[i]}`);
    return a.correct ? `You picked ${name(a.picked)}, which is right.` : `You picked ${name(a.picked)}. The answer is ${name(x.answer)}.`;
  }

  function reviewBody(x, a) {
    const mark = (isAns, isPick) => [isAns ? "answer" : "", isPick && !isAns ? "picked missed" : ""].join(" ");
    const chip = (isAns, isPick) => (isAns && isPick ? '<span class="rv-chip ok">Your answer</span>'
      : isAns ? '<span class="rv-chip ok">Right answer</span>' : isPick ? '<span class="rv-chip no">Your answer</span>' : "");
    const p = a && !a.revealed ? a.picked : null;
    if (x.type === "spot") {
      return `<ol class="q-lines rv">${x.lines.map((l, i) => {
        const n = i + 1;
        return `<li><div class="rv-line ${mark(n === x.answer, p === n)}"><span class="ln">${n}</span><code>${esc(l)}</code>${chip(n === x.answer, p === n)}</div></li>`;
      }).join("")}</ol>`;
    }
    if (x.type === "choice") {
      return `<div class="q-options">${x.options.map((o, i) => `<div class="q-opt rv ${mark(i === x.answer, p === i)}"><span class="letter">${LETTERS[i]}</span><span>${md(o)}</span>${chip(i === x.answer, p === i)}</div>`).join("")}</div>`;
    }
    if (x.type === "predict") {
      return `${dataTables(x)}<pre class="q-code"><code>${esc(x.code)}</code></pre><div class="q-options tables">${x.options.map((o, i) =>
        `<div class="q-opt rv ${mark(i === x.answer, p === i)}"><span class="letter">${LETTERS[i]}</span><div class="mini">${miniTable(o)}</div>${chip(i === x.answer, p === i)}</div>`).join("")}</div>`;
    }
    return `<p class="rv-label">The broken query</p><pre class="q-code"><code>${esc(x.broken)}</code></pre>
      ${a?.query ? `<p class="rv-label">Your fix</p><pre class="q-code mine"><code>${esc(a.query)}</code></pre>` : ""}
      ${x.fixed ? `<p class="rv-label">${a?.correct ? "Another way to write it" : "A fix that works"}</p><pre class="q-code good"><code>${esc(x.fixed)}</code></pre>` : ""}`;
  }

  function renderReview(card) {
    const { def, attempt, n } = tests.attempt(quiz.id, quiz.review.idx);
    const qs = quiz.review.questions || attempt.qids.map((i) => def.questions[i]);
    const origins = quiz.review.origins || attempt.qids.map((i) => ({ quizId: def.id, index: i }));
    const keys = origins.map((o) => `${o.quizId}:${o.index}`);
    const ans = attempt.answers || [];
    const missed = qs.filter((_, i) => !ans[i]?.correct).length;
    const when = new Date(attempt.at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const score = attempt.score ?? ans.filter((a) => a?.correct).length;
    card.innerHTML = `
      <div class="tags"><span class="tag case test">Review</span><span class="tag lvl-${def.level}">${esc(def.title)}</span><span class="tag">Try ${n} · ${esc(when)}</span></div>
      <h1>${attempt.score === null ? `Try ${n}: left partway (${score} right so far)` : `Try ${n}: ${score} of ${qs.length}${score >= def.pass_mark ? ", passed" : ""}`}</h1>
      <p class="prompt">Each question shows your answer, the right one, and why. Open any question to read it in full.</p>
      <div class="rv-filter" role="radiogroup" aria-label="Which questions to show">
        <button type="button" role="radio" aria-checked="${!onlyMissed}" data-f="all">All ${qs.length}</button>
        <button type="button" role="radio" aria-checked="${onlyMissed}" data-f="missed" ${missed ? "" : "disabled"}>Missed ${missed}</button>
      </div>
      <div class="rv-list">${qs.map((x, i) => {
        const a = ans[i];
        const ok = a?.correct;
        if (onlyMissed && ok) return "";
        const state = ok ? "right" : a ? "wrong" : "skipped";
        return `<details class="rv-q ${state}" ${ok ? "" : "open"}>
          <summary><span class="mark" aria-label="${ok ? "Right" : a ? "Missed" : "Not answered"}">${ok ? "✓" : a ? "✗" : "–"}</span>
            <span class="what"><b>${i + 1}. ${esc(x.title)}</b><span>${TYPE_LABEL[x.type]} · ${esc(x.concept)}</span></span>
            <span class="rv-caret" aria-hidden="true"></span></summary>
          <div class="rv-body">
            <p class="prompt">${md(x.prompt)}</p>
            ${reviewBody(x, a)}
            <p class="rv-verdict ${state}">${esc(verdict(x, a))}</p>
            <div class="q-feedback ${ok ? "right" : "wrong"}"><strong>Why.</strong> ${md(x.explain)}</div>
            ${talkHTML(keys[i], a)}
            <button type="button" class="review-link" data-case="${x.review}">Practice this in case ${x.review} →</button>
          </div>
        </details>`;
      }).join("")}</div>
      <div class="q-actions"><button type="button" class="next-btn" id="rv-test">Back to the ${esc(def.title)}</button>
        <button type="button" class="ghost" id="q-back">Back to the cases</button></div>`;
    card.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => {
      const want = b.dataset.f === "missed";
      if (want === onlyMissed) return;
      onlyMissed = want; render();
      motion.rise(card.querySelectorAll(".rv-q"), { y: 8, dur: 380, stagger: 50 });
    }));
    card.querySelectorAll("details.rv-q").forEach((d) => d.addEventListener("toggle", () => {
      if (d.open) motion.rise([d.querySelector(".rv-body")], { y: -4, dur: 320 });
    }));
    card.querySelectorAll(".review-link[data-case]").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.case)));
    mountTalks(card, (key) => {
      const at = keys.indexOf(key);
      return { quizId: origins[at].quizId, index: origins[at].index, answer: ans[at], title: `${def.title}, question ${at + 1}: ${qs[at].title}`,
        summary: answerSummary(qs[at], ans[at]) };
    });
    $("rv-test").addEventListener("click", () => tests.restart(quiz));
    $("q-back").addEventListener("click", () => onLeave());
  }

  return {
    review,
    start,
    fixResult,
    get active() { return quiz !== null; },
    get id() { return quiz?.id; },
    currentFix() { return quiz && qi >= 0 && qi < quiz.questions.length && q().type === "fix" ? q() : null; },
    stop() { quiz = null; },
  };
}
