// The Your progress page: how far you are, how each skill is going, the mistakes you make
// most and a short game. Everything here is counted from the learner's own saved progress
// with fixed rules (no AI), and nobody else sees it. The skill lists, the words for each
// mistake and the game's queries come from cases/skills.py, checked by cases/build.py.

const DAY = 864e5;
const RECENT = 60 * DAY;       // mistakes shown are from the last 60 days
const FIXED_AFTER = 21 * DAY;  // gone for three weeks: fixed
const ENOUGH = 4;              // finished items before a skill is ranked
const COLORS = ["#FFA9BC", "#FFC79B", "#FBE08F", "#BFE3BE"];
const CARD_COLORS = ["#FBD0D8", "#FFDDC2", "#FBEBB8"];
const CARET = '<svg class="yp-car" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FIXED = '<svg viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="13" fill="#5FA872"/><path d="M7.5 13.4l3.7 3.8 7.2-7.6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shuffle = (list) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

export function createProgressPage({ el, data, levels, levelList, getProgress, findItem, genSets, subjects, drillSets, quizzes, openCase, openTest }) {
  const q = (s) => el.querySelector(s), qa = (s) => [...el.querySelectorAll(s)];
  const levelName = (lv) => levelList.find(([k]) => k === lv)?.[1] || lv;
  const skillOf = (id) => data.skills.find((s) => s.id === id);
  const state = (id) => getProgress().cases?.[id] || {};
  const solved = (id) => state(id).status === "solved";
  const helped = (id) => Boolean(state(id).hints || state(id).walkthrough);
  const isCase = (item) => item.kind !== "drill";
  const where = (item) => (isCase(item) ? `case ${item.id}` : `the drill "${item.title}"`);
  let celebrated = false;  // confetti for the total only the first time the page opens
  let counting = null;
  let played = new Set();  // game questions already used since the app was loaded

  /* ---------------- counting ---------------- */
  /** Every answered question once, with its latest answer: { concept, correct, at }. */
  function answered() {
    const p = getProgress(), out = new Map();
    const byId = Object.fromEntries([...quizzes, ...genSets()].map((x) => [x.id, x]));
    const put = (key, concept, answer, at) => {
      if (!answer || !concept) return;
      const old = out.get(key);
      if (!old || at >= old.at) out.set(key, { concept, correct: Boolean(answer.correct), at });
    };
    for (const [id, saved] of Object.entries(p.quizzes || {})) {
      for (const t of saved?.tries || []) (t.answers || []).forEach((a, i) => {
        const key = t.keys ? t.keys[i] : `${id}:${i}`;
        const at = String(key).lastIndexOf(":");
        put(key, byId[key.slice(0, at)]?.questions[key.slice(at + 1)]?.concept, a, t.at || "");
      });
    }
    for (const [id, saved] of Object.entries(p.tests || {})) {
      for (const t of saved?.attempts || []) (t.answers || []).forEach((a, i) => {
        const index = t.qids?.[i];
        // A tutor-written question is a new one each time, on the idea of the question it came from.
        put(t.gen ? `${t.gen}:${i}` : `${id}:${index}`, byId[id]?.questions[index]?.concept, a, t.at || "");
      });
    }
    return [...out.values()];
  }

  /** Each skill: how many finished cases, drills and questions went without trouble. */
  function skillStats(questions) {
    const stats = Object.fromEntries(data.skills.map((s) => [s.id, { ...s, cases: [0, 0], drills: [0, 0], questions: [0, 0] }]));
    const wrong = {};
    for (const m of getProgress().misses || []) if (m.kind !== "question") wrong[m.item] = (wrong[m.item] || 0) + 1;
    for (const [id, skill] of Object.entries(data.items)) {
      const item = findItem(id);
      if (!item || !solved(id)) continue;
      const pair = stats[skill][isCase(item) ? "cases" : "drills"];
      pair[1] += 1;
      if (!helped(id) && (wrong[id] || 0) <= 3) pair[0] += 1;
    }
    for (const x of questions) {
      const skill = data.questions[x.concept]?.skill;
      if (!skill) continue;
      stats[skill].questions[1] += 1;
      if (x.correct) stats[skill].questions[0] += 1;
    }
    return Object.values(stats).map((s) => {
      const good = s.cases[0] + s.drills[0] + s.questions[0], total = s.cases[1] + s.drills[1] + s.questions[1];
      return { ...s, good, total, share: total ? good / total : 0, ranked: total >= ENOUGH };
    });
  }

  /**
   * Mistakes grouped by idea. The trap of a case that isn't solved yet is never named:
   * it only says which case, so the page can't give the case away.
   */
  function mistakeStats(questions, now = Date.now()) {
    const groups = new Map();
    for (const m of getProgress().misses || []) {
      let key = m.key, item = null;
      if (m.kind === "question") key = data.questions[m.key]?.mistake;
      else if (m.kind === "trap" && !solved(m.item)) { item = findItem(m.item); key = item && `in ${m.item}`; }
      const words = item || data.mistakes[key] || data.vague[key];
      if (!words || key === "other") continue;
      const g = groups.get(key) || { key, item, vague: !item && !data.mistakes[key], times: [], ...(item ? {} : words) };
      g.times.push(Date.parse(m.at));
      groups.set(key, g);
    }
    const finished = [...Object.values(getProgress().cases || {}).map((c) => c.solvedAt), ...questions.map((x) => x.at)].map((t) => Date.parse(t));
    const top = [], fixed = [];
    for (const g of groups.values()) {
      const last = Math.max(...g.times);
      // Three weeks without it only means something if there was practice since.
      if (!g.item && !g.vague && g.times.length > 1 && now - last > FIXED_AFTER && finished.filter((t) => t > last).length >= 3) {
        fixed.push({ ...g, n: g.times.length });
        continue;
      }
      const n = g.times.filter((t) => now - t < RECENT).length;
      if (n > 1) top.push({ ...g, n, last });
    }
    top.sort((a, b) => a.vague - b.vague || b.n - a.n || b.last - a.last);
    fixed.sort((a, b) => b.n - a.n);
    return { top: top.slice(0, 3).sort((a, b) => b.n - a.n || a.vague - b.vague || b.last - a.last), fixed,
      named: [...groups.values()].filter((g) => !g.item).map((g) => g.key) };
  }

  /** The level you're working on in a subject: the first with an open case left to solve (all solved: the last one). */
  function levelAt(subject) {
    const at = levelList.findIndex(([lv]) => !levels.lockedBy(lv) && subject.cases.some((c) => c.level === lv && !solved(c.id)));
    return at < 0 ? levelList.length : at;
  }

  /**
   * Where to practice a skill: a new drill, then a new case at your level or below, then a
   * drill to repeat, then a solved case. Cases are in path order, the subject shown first.
   */
  function practiceFor(id, subject = subjects[0]) {
    const open = (x) => x && !levels.lockedBy(x.level);
    const depth = (x) => levelList.findIndex(([lv]) => lv === x.level);
    const pick = (list) => list.find((x) => !solved(x.id)) || list.find((x) => helped(x.id)) || list[0];
    const drill = pick(skillOf(id).drills.flatMap((s) => drillSets.find((d) => d.id === s)?.drills || []).filter(open));
    if (drill && !solved(drill.id)) return drill;
    const cases = [subject, ...subjects.filter((s) => s !== subject)].flatMap((s) =>
      s.cases.filter((c) => data.items[c.id] === id && open(c) && (solved(c.id) || depth(c) <= levelAt(s))));
    return cases.find((x) => !solved(x.id)) || drill || pick(cases) || null;
  }

  /** The case to go on with in a subject: the one you left, or the first unsolved one that's open. */
  function nextCase(subject) {
    const open = subject.cases.filter((c) => !levels.lockedBy(c.level) && !solved(c.id));
    return open.find((c) => c.id === getProgress().places?.[subject.id]) || open[0] || null;
  }

  /** Up to three things to do next, the most useful first. */
  function suggestions(skills, mistakes, subject) {
    const out = [];
    const add = (s) => { if (s && !out.some((x) => x.id === s.id || x.title === s.title)) out.push(s); };
    const forSkill = (id, why) => {
      const item = id && practiceFor(id, subject);
      return item && { id: item.id, title: skillOf(id).say, why, label: isCase(item) ? `Open case ${item.id}` : `${solved(item.id) ? "Repeat" : "Start"} a drill`, go: () => openCase(item.id) };
    };
    const weakest = skills.filter((s) => s.ranked && s.share < 0.8).sort((a, b) => a.share - b.share)[0];
    if (weakest) add(forSkill(weakest.id, "It's the skill that gives you the most trouble right now."));
    const top = mistakes.top.find((m) => m.skill);
    if (top) add(forSkill(top.skill, `It's behind a mistake you keep making: ${top.title[0].toLowerCase()}${top.title.slice(1)}.`));
    const c = nextCase(subject);
    if (c) {
      const trap = mistakes.top.some((m) => m.item?.id === c.id);
      add({ id: c.id, title: `case ${c.id}`, label: `Open case ${c.id}`, go: () => openCase(c.id),
        why: trap ? "Finish it and we'll tell you what tripped you up." : state(c.id).status === "started" ? "It's where you left off."
          : c === subject.cases[0] ? "It's the first one on your path." : "It's the next one on your path." });
    }
    const test = levelList.map(([lv]) => levels.testFor(lv)).find((t) => t && !levels.passed(t.level) && !levels.lockedBy(t.level));
    if (test && !c) add({ id: test.id, title: `the ${test.title}`, why: "Every open case is solved, so see how much stuck.", label: "Go to the level test", go: () => openTest(test.id) });
    if (out.length < 2) {
      const next = skills.filter((s) => s.total && s.share < 1).sort((a, b) => a.share - b.share)[0];
      if (next) add(forSkill(next.id, `${next.good} of ${next.total} without trouble so far.`));
    }
    return out.slice(0, 3);
  }

  /* ---------------- drawing ---------------- */
  /** A one-time pop of color, removed when it ends. */
  function burst(from, n = 30) {
    if (reduced.matches) return;
    const F = el.getBoundingClientRect(), R = from.getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      const e = document.createElement("i");
      e.className = "yp-cf";
      e.style.cssText = `left:${R.left + R.width / 2 - F.left}px;top:${R.top + R.height / 2 - F.top}px;background:${[...COLORS, "#FFF3EE", "#F58CA3"][i % 6]};border-radius:${i % 2 ? "50%" : "3px"}`;
      el.append(e);
      const a = Math.random() * 6.28, d = 70 + Math.random() * 130, x = Math.cos(a) * d, y = Math.sin(a) * d - 50;
      e.animate([{ transform: "scale(0)" }, { transform: `translate(${x}px,${y}px) rotate(${x * 2}deg) scale(1.1)`, opacity: 1, offset: .45, easing: "ease-in" },
        { transform: `translate(${x * 1.25}px,${y + 150}px) rotate(${x * 5}deg) scale(.7)`, opacity: 0 }], { duration: 1100 + Math.random() * 600, easing: "cubic-bezier(.1,.8,.3,1)" });
      setTimeout(() => e.remove(), 1800);
    }
  }

  function drawSubject(subject) {
    const rows = levelList.map(([lv, name]) => {
      const cases = subject.cases.filter((c) => c.level === lv);
      return { lv, name, cases, done: cases.filter((c) => solved(c.id)).length, lock: levels.lockedBy(lv) };
    });
    const here = nextCase(subject)?.level;
    const under = (r) => (r.done === r.cases.length ? (levels.passed(r.lv) ? "Test passed" : "All solved")
      : r.lv === here ? "You're here" : r.lock ? "Locked" : r.done ? "In progress" : "Not started");
    q(".yp-rings").innerHTML = rows.map((r, i) => `<button type="button" class="yp-rg${r.done === r.cases.length ? " on" : ""}${r.lv === here ? " now" : ""}" style="--c:${COLORS[i]}">
      <span class="yp-c"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="yp-tr" cx="60" cy="60" r="51"/>${r.done ? `<circle class="yp-fi" cx="60" cy="60" r="51" pathLength="1" style="--v:${r.done / r.cases.length};--d:${i * 260}ms"/>` : ""}</svg>
      <span class="yp-in"><span>${r.done}<small>of ${r.cases.length}</small></span></span></span><b>${r.name}</b><span class="yp-u">${under(r)}</span></button>`).join("");
    const show = (i) => {
      qa(".yp-rg").forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
      q(".yp-chips").innerHTML = rows[i].cases.map((c, k) => `<button type="button" data-id="${c.id}" class="${solved(c.id) ? "d" : ""}" style="--c:${COLORS[i]};--d:${k * 60}ms"><b>${c.id}</b> ${esc(c.title)}${
        solved(c.id) ? `<i>, ${helped(c.id) ? "with a hint" : "solved"}</i>` : ""}</button>`).join("");
      qa(".yp-chips button").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.id)));
    };
    qa(".yp-rg").forEach((b, i) => b.addEventListener("click", () => show(i)));
    const at = rows.findIndex((r) => r.lv === here);
    show(at >= 0 ? at : rows.findLastIndex((r) => r.done) >= 0 ? rows.findLastIndex((r) => r.done) : 0);
  }

  function skillsHtml(skills) {
    let k = 0;
    const row = (s) => `<div class="yp-sw"><button type="button" class="yp-sk" aria-expanded="false"><span>${s.name}</span><span class="yp-b"><i style="--w:${s.share * 100}%;--d:${k++ * 90}ms"></i></span><span class="yp-v">${s.good} of ${s.total}</span>${CARET}</button>
      <div class="yp-fold"><div><div class="yp-trio">${[["Cases", s.cases], ["Drills", s.drills], ["Questions", s.questions]].map(([n, [a, b]]) => `<div><b>${b ? `${a} of ${b}` : "None yet"}</b>${n}</div>`).join("")}</div></div></div></div>`;
    const plain = (s, note) => `<div class="yp-sk"><span>${s.name}</span><em>${note}</em></div>`;
    const first = (s) => levelName(levelList.map(([lv]) => lv).find((lv) => Object.entries(data.items).some(([id, x]) => x === s.id && findItem(id)?.level === lv)));
    const ranked = skills.filter((s) => s.ranked).sort((a, b) => b.share - a.share || b.total - a.total);
    const groups = [
      ["Strong", "#A8D8AE", ranked.filter((s) => s.share >= .8).map(row)],
      ["Getting there", "#FFC38A", ranked.filter((s) => s.share >= .5 && s.share < .8).map(row)],
      ["Needs practice", "#F58CA3", ranked.filter((s) => s.share < .5).map(row)],
      ["Not enough yet", "#E6C9BF", skills.filter((s) => s.total && !s.ranked).map((s) => plain(s, `${s.total} done, ${ENOUGH - s.total} more to go`))],
      ["Not started", "#DCCBC4", skills.filter((s) => !s.total).map((s) => plain(s, `Comes up in ${first(s)}`))],
    ];
    return groups.filter(([, , rows]) => rows.length).map(([name, color, rows]) => `<div class="yp-grp" style="--c:${color}"><h3>${name}</h3>${rows.join("")}</div>`).join("");
  }

  function mistakesHtml({ top, fixed }) {
    const card = (m, i) => {
      const pair = !m.item && data.game.find((g) => g.mistake === m.key);
      const to = m.item || (m.skill && practiceFor(m.skill));
      const label = m.item ? (isCase(m.item) ? `Go back to case ${m.item.id}` : "Go back to the drill") : m.skill && `Practice ${skillOf(m.skill).say}`;
      const title = m.item ? `Falling for the trap in ${where(m.item)}` : m.title;
      const why = m.item ? `We'll tell you what it was once you solve ${isCase(m.item) ? "the case" : "it"}.` : m.why;
      return `<article class="yp-mi" style="--z:${Math.min(92, 50 + m.n * 8)}px;--d:${i * 140}ms;--bg:${CARD_COLORS[i]}"><div class="yp-o"><span>${m.n}</span><small>times</small></div>
        <div><h3>${esc(title)}</h3><p>${esc(why)}</p><div class="yp-a">${pair ? '<button type="button" class="yp-lnk yp-ex" aria-expanded="false">See an example</button>' : ""}${to ? `<button type="button" class="yp-lnk" data-open="${to.id}">${esc(label)} →</button>` : ""}</div></div>
        ${pair ? `<div class="yp-fold"><div><div class="yp-eg"><div class="no"><b>Goes wrong</b><code>${esc(pair.bad)}</code></div><div class="ye"><b>Works</b><code>${esc(pair.good)}</code></div></div></div></div>` : ""}</article>`;
    };
    const since = getProgress().missesSince;
    const day = since && new Date(since).toLocaleDateString("en-US", { month: "long", day: "numeric" });
    const cards = top.map(card).join("") || `<div class="yp-empty"><h3>Nothing to show yet</h3><p>${day ? `Casework started keeping track on ${day}. ` : ""}When you make the same mistake twice, it shows up here with a way to practice it.</p></div>`;
    const won = fixed[0];
    return cards + (won ? `<button type="button" class="yp-win">${FIXED}<span><b>You fixed ${["one", "two", "three", "four", "five"][fixed.length - 1] || fixed.length}.</b> ${esc(won.title)}: ${plural(won.n, "time")} before, and not once in the last three weeks.</span></button>` : "");
  }

  /* ---------------- the game ---------------- */
  function game(named) {
    const pool = data.game.filter((g) => !levels.lockedBy(g.level));
    const deal = () => {
      const mine = shuffle(pool.filter((g) => named.includes(g.mistake))), rest = shuffle(pool.filter((g) => !named.includes(g.mistake)));
      if (pool.filter((g) => !played.has(g.mistake)).length < 3) played = new Set();
      const fresh = (l) => l.filter((g) => !played.has(g.mistake));
      const hand = [...fresh(mine), ...fresh(rest)].slice(0, 3);
      const n = hand.filter((g) => mine.includes(g)).length;
      q(".yp-game .yp-sub").textContent = n === 3 ? "Three quick ones, made from mistakes you've made before."
        : n ? "Three quick ones, starting with mistakes you've made before." : "Three quick ones to warm up.";
      qa(".yp-pips i").forEach((x) => { x.className = ""; });
      return hand;
    };
    let hand = deal(), at = 0, hits = 0;
    const box = q(".yp-gm");
    const finish = () => {
      box.innerHTML = `<p class="yp-ask" tabindex="-1">${hits} of 3 right. ${hits === 3 ? "You know these now." : "Another round will help."}</p><div class="yp-res"><span></span><button type="button" class="yp-go">Play again</button></div>`;
      if (hits === 3) burst(q(".yp-pips"), 44);
      q(".yp-game .yp-go").addEventListener("click", () => { hand = deal(); at = hits = 0; ask(true); });
      q(".yp-ask").focus({ preventScroll: true });
    };
    const ask = (focus) => {
      const g = hand[at];
      played.add(g.mistake);
      const options = shuffle([{ sql: g.good, ok: true }, { sql: g.bad, ok: false }]);
      box.innerHTML = `<p class="yp-ask" tabindex="-1">${esc(g.ask)}</p><div class="yp-opts">${options.map((o) => `<button type="button" class="yp-opt">${esc(o.sql)}</button>`).join("")}</div><div class="yp-res" role="status"></div>`;
      if (focus) q(".yp-ask").focus({ preventScroll: true });
      const buttons = qa(".yp-opt");
      buttons.forEach((b, i) => b.addEventListener("click", () => {
        const { ok } = options[i];
        hits += ok;
        buttons.forEach((x, k) => { x.disabled = true; if (options[k].ok) x.classList.add("right"); });
        if (ok) burst(b); else b.classList.add("wrong");
        q(".yp-pips").children[at].className = ok ? "y" : "x";
        q(".yp-res").innerHTML = `<span><b>${ok ? "Yes!" : "Not this one."}</b> ${esc(g.why)}</span><button type="button" class="yp-go">${at < 2 ? "Next one" : "See how you did"}</button>`;
        const go = q(".yp-game .yp-go");
        go.addEventListener("click", () => { at += 1; if (at < 3) ask(true); else finish(); });
        go.focus({ preventScroll: true });
      }));
    };
    ask(false);
  }

  /* ---------------- opening the page ---------------- */
  function open({ subject, back }) {
    clearInterval(counting);
    const questions = answered(), skills = skillStats(questions), mistakes = mistakeStats(questions);
    const per = subjects.map((s) => ({ name: s.name, n: s.cases.filter((c) => solved(c.id)).length })).filter((s) => s.n);
    const total = per.reduce((n, s) => n + s.n, 0);
    const alone = subjects.flatMap((s) => s.cases).filter((c) => solved(c.id) && !helped(c.id)).length;
    const line = total ? `${per.length > 1 ? per.map((s) => `${s.n} in ${s.name}`).join(" and ") : `All in ${per[0].name}`}, ${alone === total ? (total === 1 ? "without a hint" : "all without a hint") : alone ? `${alone} of them without a hint` : "with some help from hints"}`
      : "Solve your first one and this page starts to fill up.";
    el.innerHTML = `
      <section class="yp-hero"><button type="button" class="yp-back">← ${esc(back.label)}</button>
        <div class="yp-hrow"><div class="yp-big"><button type="button" class="yp-n" aria-label="${plural(total, "case")} solved. Celebrate" ${total ? "" : "disabled"}>${total}</button><div><h1><span class="sr">Your progress: ${total} </span>${total === 1 ? "case" : "cases"} solved</h1><p>${line}</p></div></div>
        <div class="yp-subs" role="group" aria-label="Subject">${subjects.map((s) => `<button type="button" aria-pressed="${s.id === subject}">${s.name}</button>`).join("")}</div></div>
        <div class="yp-rings"></div><div class="yp-chips"></div></section>
      <section class="yp-next" aria-label="Practice next"><div class="yp-tx" aria-live="polite"></div><div class="yp-bt"><button type="button" class="yp-alt">Something else</button><button type="button" class="yp-go"></button></div></section>
      <div class="yp-body"><section class="yp-sks"><h2>Your skills</h2><p class="yp-sub">How many you solved or answered without trouble.</p>${skillsHtml(skills)}<p class="yp-foot">Without trouble means no hints and three mistakes or fewer.</p></section>
        <section class="yp-mis"><h2>Mistakes you make most</h2><p class="yp-sub">From the last 60 days.</p><div class="yp-ms">${mistakesHtml(mistakes)}</div></section></div>
      <section class="yp-game"><div class="yp-gh"><h2>Spot the right one</h2><div class="yp-pips" aria-hidden="true"><i></i><i></i><i></i></div></div><p class="yp-sub"></p><div class="yp-gm"></div></section>`;

    q(".yp-back").addEventListener("click", back.go);
    let shown = subjects.find((s) => s.id === subject);
    let list = [], at = 0;
    const drawNext = () => {
      const s = list[at % list.length];
      q(".yp-next").hidden = !s;
      if (!s) return;
      const old = q(".yp-tx"), box = old.cloneNode(); // a new element, so its slide-in plays again
      box.innerHTML = `<h2>Practice next: ${esc(s.title)}</h2><p>${esc(s.why)}</p>`;
      old.replaceWith(box);
      q(".yp-next .yp-go").textContent = s.label;
      q(".yp-alt").hidden = list.length < 2;
    };
    const showSubject = (s) => {
      shown = s;
      qa(".yp-subs button").forEach((b, i) => b.setAttribute("aria-pressed", String(subjects[i] === s)));
      drawSubject(s);
      list = suggestions(skills, mistakes, s); at = 0;
      drawNext();
    };
    showSubject(shown);
    qa(".yp-subs button").forEach((b, i) => b.addEventListener("click", () => { if (subjects[i] !== shown) showSubject(subjects[i]); }));
    q(".yp-alt").addEventListener("click", () => { at += 1; drawNext(); });
    q(".yp-next .yp-go").addEventListener("click", () => list[at % list.length].go());
    qa("button.yp-sk").forEach((b) => b.addEventListener("click", () => b.setAttribute("aria-expanded", String(b.parentNode.classList.toggle("op")))));
    qa(".yp-ex").forEach((b) => b.addEventListener("click", () => {
      const on = b.closest(".yp-mi").classList.toggle("op");
      b.setAttribute("aria-expanded", String(on));
      b.textContent = on ? "Hide example" : "See an example";
    }));
    qa("[data-open]").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.open)));
    q(".yp-win")?.addEventListener("click", (e) => burst(e.currentTarget.querySelector("svg"), 24));
    q(".yp-n").addEventListener("click", (e) => burst(e.currentTarget));
    game(mistakes.named);

    // Bars and circles fill when they come into view; the total counts up once.
    const seen = new IntersectionObserver((list) => list.forEach((x) => { if (x.isIntersecting) { x.target.classList.add("go"); seen.unobserve(x.target); } }), { threshold: .15 });
    qa(".yp-sks,.yp-mis").forEach((x) => seen.observe(x));
    if (!reduced.matches && total) {
      const n = q(".yp-n"), step = Math.max(1, total / 13);
      let k = 0;
      n.textContent = 0;
      counting = setInterval(() => {
        k = Math.min(total, k + step);
        n.textContent = Math.floor(k);
        if (k < total) return;
        clearInterval(counting);
        if (!celebrated && n.isConnected && !el.hidden) burst(n);
        celebrated = true;
      }, 60);
    }
  }

  return { open, answered, skillStats, mistakeStats };
}
