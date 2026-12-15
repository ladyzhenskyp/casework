// Guided tour: a spotlight that glides from one part of the page to the next,
// with a short card explaining each part. Plain DOM and CSS transitions, no
// library. Skipped steps: a target that isn't on screen (the case list on a
// phone, say) is passed over, or replaced by its first visible alternative.
//
// A step: { target: "selector" | ["selector", ...] | null, title, body,
//           before?: () => void }   (target null = a centered card)

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const visible = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
};
const pick = (target) => {
  if (!target) return null;
  for (const s of [].concat(target)) {
    const el = document.querySelector(s);
    if (visible(el)) return el;
  }
  return null;
};

export function runTour(steps, { onDone, label = "Tour" } = {}) {
  document.querySelector(".tour")?.remove();
  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `
    <div class="tour-block"></div>
    <div class="tour-spot" aria-hidden="true"></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-label="${label}">
      <div class="tour-top"><span class="tour-count"></span><button type="button" class="tour-skip">Skip tour</button></div>
      <h2 class="tour-title"></h2>
      <p class="tour-body"></p>
      <div class="tour-foot">
        <div class="tour-dots" aria-hidden="true"></div>
        <button type="button" class="tour-back">Back</button>
        <button type="button" class="tour-next">Next</button>
      </div>
    </div>`;
  document.body.append(root);
  const spot = root.querySelector(".tour-spot");
  const card = root.querySelector(".tour-card");
  const prevFocus = document.activeElement;
  let i = -1, el = null, frame = 0;

  const dots = root.querySelector(".tour-dots");
  dots.innerHTML = steps.map(() => "<span></span>").join("");

  function place() {
    const pad = 8, gap = 14, vw = innerWidth, vh = innerHeight;
    if (el && visible(el)) {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top - pad, 4), left = Math.max(r.left - pad, 4);
      const w = Math.min(r.width + pad * 2, vw - left - 4), h = Math.min(r.height + pad * 2, vh - top - 4);
      root.classList.remove("centered");
      Object.assign(spot.style, { top: `${top}px`, left: `${left}px`, width: `${w}px`, height: `${h}px` });
      const cw = card.offsetWidth, ch = card.offsetHeight;
      if (vw < 600) { card.style.left = ""; card.style.top = ""; root.classList.add("docked"); return; }
      root.classList.remove("docked");
      // below, above, right, left: the first side with room
      const spots = [
        [top + h + gap, left + w / 2 - cw / 2, top + h + gap + ch < vh],
        [top - gap - ch, left + w / 2 - cw / 2, top - gap - ch > 0],
        [top + h / 2 - ch / 2, left + w + gap, left + w + gap + cw < vw],
        [top + h / 2 - ch / 2, left - gap - cw, left - gap - cw > 0],
      ];
      const [y, x] = spots.find((s) => s[2]) || [vh - ch - 16, vw - cw - 16];
      card.style.top = `${Math.min(Math.max(y, 12), vh - ch - 12)}px`;
      card.style.left = `${Math.min(Math.max(x, 12), vw - cw - 12)}px`;
    } else {
      root.classList.add("centered");
      root.classList.remove("docked");
      Object.assign(spot.style, { top: `${vh / 2}px`, left: `${vw / 2}px`, width: "0px", height: "0px" });
      card.style.top = `${vh / 2 - card.offsetHeight / 2}px`;
      card.style.left = `${vw / 2 - card.offsetWidth / 2}px`;
    }
  }
  const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };

  function show(n, dir = 1) {
    // pass over steps whose target isn't on screen
    while (n >= 0 && n < steps.length) {
      steps[n].before?.();
      if (!steps[n].target || pick(steps[n].target)) break;
      n += dir;
    }
    if (n < 0) n = Math.max(i, 0);
    if (n >= steps.length) { finish(); return; }
    i = n;
    const s = steps[i];
    el = pick(s.target);
    if (el) el.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
    root.querySelector(".tour-count").textContent = `${i + 1} of ${steps.length}`;
    root.querySelector(".tour-title").textContent = s.title;
    root.querySelector(".tour-body").innerHTML = s.body;
    root.querySelector(".tour-back").hidden = i === 0;
    root.querySelector(".tour-next").textContent = s.next || (i === steps.length - 1 ? "Got it" : "Next");
    dots.querySelectorAll("span").forEach((d, k) => d.classList.toggle("on", k <= i));
    card.classList.remove("in"); void card.offsetWidth; card.classList.add("in");
    place();
    setTimeout(follow, 350); // after a smooth scroll settles
    root.querySelector(".tour-next").focus({ preventScroll: true });
  }

  function finish(skipped = false) {
    removeEventListener("resize", follow);
    removeEventListener("scroll", follow, true);
    removeEventListener("keydown", keys, true);
    root.classList.add("out");
    setTimeout(() => root.remove(), reduced() ? 0 : 260);
    prevFocus?.focus?.({ preventScroll: true });
    onDone?.({ skipped });
  }
  function keys(e) {
    if (e.key === "Escape") { e.preventDefault(); finish(true); }
    else if (e.key === "ArrowRight") { e.preventDefault(); show(i + 1); }
    else if (e.key === "ArrowLeft" && i > 0) { e.preventDefault(); show(i - 1, -1); }
    else if (e.key === "Tab") { // keep focus inside the card
      const f = [...card.querySelectorAll("button:not([hidden])")];
      const at = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  }
  root.querySelector(".tour-next").addEventListener("click", () => show(i + 1));
  root.querySelector(".tour-back").addEventListener("click", () => show(i - 1, -1));
  root.querySelector(".tour-skip").addEventListener("click", () => finish(true));
  addEventListener("resize", follow);
  addEventListener("scroll", follow, true);
  addEventListener("keydown", keys, true);
  requestAnimationFrame(() => { root.classList.add("on"); show(0); });
  return { stop: () => finish(true) };
}
