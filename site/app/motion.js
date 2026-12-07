// Light motion for the workspace: a first-load entrance, content that glides in
// when you switch cases, and highlights that slide between items and tabs.
// Small and calm (about 0.4 to 0.6 s, set with Patricia on Oct 24); side tabs stay quicker.
// Everything is skipped when the visitor prefers reduced motion.

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const EASE = "cubic-bezier(.2,.75,.2,1)";
const still = () => reduced.matches;

/** Fade elements in while they rise (or slide) a few pixels, one after another. */
export function rise(els, { y = 8, x = 0, dur = 420, stagger = 60, delay = 0, max = 14 } = {}) {
  if (still()) return;
  [...els].filter(Boolean).forEach((el, i) => {
    if (el.hidden || !el.getClientRects().length) return;
    el.animate(
      [{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: "none" }],
      { duration: dur, delay: delay + Math.min(i, max) * stagger, easing: EASE, fill: "backwards" },
    );
  });
}

/** The first time the workspace appears. */
export function entrance() {
  if (still()) return;
  rise(document.querySelectorAll(".topbar > :not(.logo)"), { y: -4, dur: 420, stagger: 50 });
  rise(document.querySelectorAll("#cases-nav h2, #cases-nav .case-btn"), { x: -10, y: 0, dur: 520, stagger: 40, delay: 120, max: 18 });
  rise(document.querySelectorAll(".work > section"), { y: 14, dur: 620, stagger: 120, delay: 180 });
  rise([document.querySelector(".side")], { x: 12, y: 0, dur: 620, delay: 320 });
}

/** Content of the main column when switching between cases, drills and quizzes. */
export function switchIn() {
  rise(document.querySelectorAll(".work > section"), { y: 10, dur: 460, stagger: 80 });
}

/** A short fade for freshly drawn results. */
export function settle(el) {
  if (still() || !el || el.hidden) return;
  el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 340, easing: EASE });
}

/**
 * A highlight that glides to the selected item inside a positioned container.
 * `key` remembers where it was last time, since the list is redrawn on every change.
 */
const lastSpot = {};
export function glide(container, target, key, cls) {
  if (!container) return;
  let ind = container.querySelector(`:scope > .${cls}`);
  if (!target || !target.getClientRects().length) { if (ind) ind.hidden = true; return; }
  if (!ind) {
    ind = document.createElement("span");
    ind.className = cls;
    ind.setAttribute("aria-hidden", "true");
    container.prepend(ind);
  }
  ind.hidden = false;
  const spot = { top: target.offsetTop, left: target.offsetLeft, width: target.offsetWidth, height: target.offsetHeight };
  Object.assign(ind.style, { top: `${spot.top}px`, left: `${spot.left}px`, width: `${spot.width}px`, height: `${spot.height}px` });
  const from = lastSpot[key];
  lastSpot[key] = spot;
  if (!from || still()) return;
  const dx = from.left - spot.left, dy = from.top - spot.top;
  if (!dx && !dy && from.width === spot.width) return;
  ind.animate(
    [{ transform: `translate(${dx}px, ${dy}px)`, width: `${from.width}px`, height: `${from.height}px` },
     { transform: "none", width: `${spot.width}px`, height: `${spot.height}px` }],
    { duration: 420, easing: EASE },
  );
}

/** Panels inside the side bar when switching tabs. */
export function tabIn(panel, direction) {
  rise([panel], { x: 10 * direction, y: 0, dur: 220 });
}

/** The Quizzes menu: drops in from its button, items following just behind. */
export function menuIn(menu) {
  if (still()) return;
  menu.animate([{ opacity: 0, transform: "translateY(-8px) scale(.97)" }, { opacity: 1, transform: "none" }],
    { duration: 280, easing: EASE });
  rise(menu.querySelectorAll(".qm-group"), { y: 6, dur: 340, stagger: 45, delay: 40 });
}
export function menuOut(menu) {
  if (still()) return Promise.resolve();
  return menu.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-6px) scale(.98)" }],
    { duration: 170, easing: "cubic-bezier(.4,0,1,1)" }).finished.catch(() => {});
}

/** A level that just opened: its lock lifts and its rows warm up one by one. */
export function unlock(group, delay = 0) {
  if (!group || still()) return;
  const head = group.querySelector(".lvl-head");
  if (head) {
    head.animate([{ backgroundColor: "rgba(229,154,166,.45)" }, { backgroundColor: "rgba(229,154,166,0)" }],
      { duration: 1400, delay, easing: "ease-out" });
  }
  rise(group.querySelectorAll(".case-btn"), { x: -8, y: 0, dur: 560, stagger: 55, delay: delay + 120, max: 12 });
}

/** A small celebratory pop, with an optional ring that spreads and fades. */
export function pop(el, { ring = false } = {}) {
  if (!el || still()) return;
  el.animate([{ transform: "scale(.6)", opacity: 0 }, { transform: "scale(1.12)", opacity: 1, offset: 0.6 }, { transform: "scale(1)" }],
    { duration: 620, easing: EASE });
  if (ring) {
    el.animate([{ boxShadow: "0 0 0 0 rgba(51,107,72,.45)" }, { boxShadow: "0 0 0 18px rgba(51,107,72,0)" }],
      { duration: 1100, delay: 300, easing: "ease-out" });
  }
}
