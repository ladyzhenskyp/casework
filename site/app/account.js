// Beta accounts in the workspace: sign in / create an account (invite code),
// progress saved to the server and merged with this browser's, and a feedback
// button for testers. The session lives in an HttpOnly cookie the page can't read.
import { mergeTests } from "./levels.js";
import { mergeMisses } from "./misses.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const RANK = { new: 0, started: 1, solved: 2 };

async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method, credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Something went wrong (HTTP ${res.status}).`), { status: res.status });
  return data;
}

/** Combine this browser's progress with the account's, keeping the furthest state of everything. */
export function mergeProgress(local, server) {
  if (!server) return structuredClone(local);
  const out = structuredClone(server);
  out.cases ||= {};
  for (const [id, l] of Object.entries(local.cases || {})) {
    const s = out.cases[id];
    if (!s) { out.cases[id] = l; continue; }
    const pick = (RANK[l.status] || 0) > (RANK[s.status] || 0) ? { ...l } : { ...s };
    pick.hints = Math.max(l.hints || 0, s.hints || 0);
    pick.level = Math.max(l.level || 0, s.level || 0);
    pick.runs = Math.max(l.runs || 0, s.runs || 0);
    pick.walkthrough = Boolean(l.walkthrough || s.walkthrough);
    if ((l.thread || []).length > (s.thread || []).length) pick.thread = l.thread;
    pick.query = pick.query ?? l.query ?? s.query ?? null;
    out.cases[id] = pick;
  }
  out.quizzes ||= {};
  for (const [id, l] of Object.entries(local.quizzes || {})) {
    const s = out.quizzes[id];
    const best = l.best == null && s?.best == null ? null : Math.max(l.best ?? 0, s?.best ?? 0); // never taken stays blank, not 0
    out.quizzes[id] = !s ? l : { ...s, best, attempts: Math.max(l.attempts || 0, s.attempts || 0) };
    if (s && (l.tries || s.tries)) {
      const tries = new Map([...(s.tries || []), ...(l.tries || [])].map((t) => [t.at, t]));
      out.quizzes[id].tries = [...tries.values()].sort((a, b) => (a.at < b.at ? -1 : 1)).slice(-5);
    }
  }
  if (local.misses || server.misses) out.misses = mergeMisses(local.misses, server.misses);
  const since = [local.missesSince, server.missesSince].filter(Boolean).sort()[0];
  if (since) out.missesSince = since;
  out.tests = mergeTests(local.tests, server.tests);
  // Unfinished quizzes: the most recently touched copy wins. Practice "seen" counts: the larger one.
  out.sessions = { ...(server.sessions || {}) };
  for (const [id, l] of Object.entries(local.sessions || {})) if (!out.sessions[id] || (l.at || "") > (out.sessions[id].at || "")) out.sessions[id] = l;
  // Tutor-written quiz sets: keep every set from either copy, newest first, three per quiz.
  out.generated = structuredClone(server.generated || {});
  for (const [base, sets] of Object.entries(local.generated || {})) {
    const all = [...(out.generated[base] || []), ...sets.filter((g) => !(out.generated[base] || []).some((x) => x.id === g.id))];
    out.generated[base] = all.sort((a, b) => (b.at || "").localeCompare(a.at || "")).slice(0, 3);
  }
  out.practiceSeen = structuredClone(server.practiceSeen || {});
  for (const [lv, seen] of Object.entries(local.practiceSeen || {})) {
    const o = (out.practiceSeen[lv] ||= {});
    for (const [k, n] of Object.entries(seen)) o[k] = Math.max(o[k] || 0, n);
  }
  out.checkins = { ...(local.checkins || {}), ...(server.checkins || {}) };
  out.settings = { ...(local.settings || {}), ...(server.settings || {}) };
  out.last = local.last || server.last || null;
  out.places = { ...(server.places || {}), ...(local.places || {}) }; // the last case open in each subject
  return out;
}

export function createAccount({ getProgress, setProgress, clearLocal, getPlace, onChange, sync = false, onSynced }) {
  let user = null;
  let saveTimer = null;
  // Sync: this computer's copy talks to your Casework site (server/sync.py) so progress matches everywhere.
  let syncing = null, lastSync = null, syncError = null;

  function renderButton() {
    const box = $("acct");
    if (!user) {
      box.innerHTML = '<button type="button" class="acct-btn" id="acct-signin">Sign in</button>';
      $("acct-signin").addEventListener("click", () => openAuth("signin"));
      return;
    }
    const initial = (user.name || user.email).trim().charAt(0).toUpperCase();
    box.innerHTML = `
      <button type="button" class="acct-fb" id="acct-feedback">Feedback</button>
      <div class="acct-menu">
        <button type="button" class="acct-me" id="acct-me" aria-haspopup="true" aria-expanded="false" aria-label="Account: ${esc(user.name)}">
          <span class="avatar" aria-hidden="true">${esc(initial)}</span><span class="nm">${esc(user.name)}</span></button>
        <div class="acct-pop" id="acct-pop" hidden>
          <p class="who">${esc(user.email)}</p>
          <p class="saved">Progress is saved to your account.</p>
          ${sync ? '<p class="sync-note" id="sync-note"></p>' : ""}
          ${sync || location.protocol !== "https:" ? "" : '<button type="button" class="pop-link" id="acct-connect">Connect a computer</button>'}
          <button type="button" class="pop-link" id="acct-help">How Casework works</button>
          <button type="button" class="pop-link" id="acct-fb2">Send feedback</button>
          ${user.admin ? '<a href="/admin" class="pop-link">Beta admin page</a>' : ""}
          <button type="button" class="pop-link" id="acct-out">Sign out</button>
        </div>
      </div>`;
    $("acct-feedback").addEventListener("click", openFeedback);
    const me = $("acct-me"), pop = $("acct-pop");
    me.addEventListener("click", (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; me.setAttribute("aria-expanded", String(!pop.hidden)); });
    document.addEventListener("click", (e) => { if (!pop.hidden && !pop.contains(e.target)) { pop.hidden = true; me.setAttribute("aria-expanded", "false"); } });
    $("acct-out").addEventListener("click", signOut);
    $("acct-help").addEventListener("click", () => { pop.hidden = true; dispatchEvent(new Event("casework:welcome")); });
    $("acct-connect")?.addEventListener("click", () => { pop.hidden = true; connectComputer(); });
    renderSyncNote();
    $("acct-fb2").addEventListener("click", () => { pop.hidden = true; openFeedback(); });
  }

  /* ---------- sign in / create account ---------- */
  function openAuth(which = "signin") {
    const dlg = $("auth-dialog");
    setAuthMode(which);
    $("auth-error").textContent = "";
    dlg.showModal();
    (which === "signup" ? $("auth-name") : $("auth-email")).focus();
  }
  function setAuthMode(which) {
    const up = which === "signup";
    $("auth-dialog").dataset.mode = which;
    $("auth-title").textContent = up ? "Create your account" : "Sign in";
    $("auth-sub").textContent = up
      ? "Casework is in beta. You'll need the invite code Patricia gave you."
      : "Sign in to use hints and the tutor, and to keep your progress on any device.";
    for (const id of ["auth-name-row", "auth-invite-row", "auth-privacy"]) $(id).hidden = !up;
    $("auth-invite").required = up;
    $("auth-password").autocomplete = up ? "new-password" : "current-password";
    $("auth-submit").textContent = up ? "Create account" : "Sign in";
    $("auth-switch").innerHTML = up
      ? 'Already have an account? <button type="button" data-to="signin">Sign in</button>'
      : 'New here with an invite code? <button type="button" data-to="signup">Create an account</button>';
    $("auth-switch").querySelector("button").addEventListener("click", (e) => { setAuthMode(e.target.dataset.to); $("auth-error").textContent = ""; });
  }

  async function submitAuth(e) {
    e.preventDefault();
    const up = $("auth-dialog").dataset.mode === "signup";
    const btn = $("auth-submit");
    btn.disabled = true; $("auth-error").textContent = "";
    try {
      const body = { email: $("auth-email").value, password: $("auth-password").value };
      if (up) Object.assign(body, { name: $("auth-name").value, invite: $("auth-invite").value });
      const data = await api(up ? "/api/signup" : "/api/login", "POST", body);
      user = data.user;
      const merged = mergeProgress(getProgress(), data.progress);
      await api("/api/progress", "PUT", { progress: merged });
      setProgress(merged);
      location.reload(); // simplest way to redraw everything with the merged progress
    } catch (err) {
      $("auth-error").textContent = err.message;
      btn.disabled = false;
    }
  }

  async function signOut() {
    try { await flush(); await api("/api/logout", "POST", {}); } catch { /* signing out locally anyway */ }
    clearLocal(); // this browser forgets the account's progress
    location.reload();
  }

  /* ---------- feedback ---------- */
  function openFeedback() {
    $("fb-place").textContent = getPlace();
    $("fb-text").value = "";
    $("fb-status").textContent = "";
    $("fb-dialog").showModal();
    $("fb-text").focus();
  }
  async function submitFeedback(e) {
    e.preventDefault();
    const text = $("fb-text").value.trim();
    if (!text) return;
    $("fb-send").disabled = true;
    try {
      await api("/api/feedback", "POST", { place: getPlace(), text });
      $("fb-status").textContent = "Sent. Thank you!";
      $("fb-status").classList.remove("error");
      setTimeout(() => $("fb-dialog").close(), 900);
    } catch (err) {
      $("fb-status").textContent = err.message;
      $("fb-status").classList.add("error");
    } finally {
      $("fb-send").disabled = false;
    }
  }

  /* ---------- saving progress ---------- */
  async function flush() {
    clearTimeout(saveTimer); saveTimer = null;
    if (user) await api("/api/progress", "PUT", { progress: getProgress() });
    syncNow();
  }

  /* ---------- syncing with your Casework site ---------- */
  /** Pull the site's copy, merge (furthest state of everything wins), keep it here, and send the result back. */
  function syncNow() {
    if (!sync || !user) return Promise.resolve();
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        const { progress: remote } = await api("/api/sync/pull");
        const before = JSON.stringify(getProgress());
        const merged = mergeProgress(getProgress(), remote);
        setProgress(merged);
        if (!remote || JSON.stringify(merged) !== JSON.stringify(remote)) await api("/api/sync/push", "PUT", { progress: merged });
        if (JSON.stringify(merged) !== before) { await api("/api/progress", "PUT", { progress: merged }); onSynced?.(); }
        lastSync = new Date(); syncError = null;
      } catch (e) {
        syncError = e.message;
      } finally {
        syncing = null;
        renderSyncNote();
      }
    })();
    return syncing;
  }
  function renderSyncNote() {
    const n = $("sync-note");
    if (!n) return;
    n.classList.toggle("error", Boolean(syncError));
    n.textContent = syncError ? `Sync paused: ${syncError}`
      : lastSync ? `Synced with your Casework site at ${lastSync.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
      : "Syncing with your Casework site...";
  }
  setInterval(() => { if (document.visibilityState === "visible") syncNow(); }, 60000); // pick up the other computer's work
  addEventListener("focus", () => syncNow());

  /** On the site: make a sync key for one computer and show it once, with the two .env lines. */
  async function connectComputer() {
    let dlg = $("sync-dialog");
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.className = "dlg"; dlg.id = "sync-dialog";
      document.body.append(dlg);
    }
    dlg.innerHTML = '<div class="dlg-body"><button type="button" class="dlg-x" aria-label="Close">×</button><h2>Connect a computer</h2><p class="dlg-sub">Making a key...</p></div>';
    dlg.querySelector(".dlg-x").addEventListener("click", () => dlg.close());
    dlg.showModal();
    try {
      const { key, url } = await api("/api/sync/key", "POST", { label: "computer" });
      const lines = `CASEWORK_SYNC_URL=${url}\nCASEWORK_SYNC_KEY=${key}`;
      dlg.querySelector(".dlg-body").innerHTML = `<button type="button" class="dlg-x" aria-label="Close">×</button>
        <h2>Connect a computer</h2>
        <p class="dlg-sub">Add these two lines to the <code>.env</code> file in that computer's casework folder, then restart Casework there. Its progress will merge with this account and stay in step from then on.</p>
        <pre class="sync-lines">${esc(lines)}</pre>
        <button type="button" class="next-btn dlg-go" id="sync-copy">Copy</button>
        <p class="dlg-privacy">This key is shown only once. Treat it like a password: it lets that computer read and save your progress.</p>`;
      dlg.querySelector(".dlg-x").addEventListener("click", () => dlg.close());
      $("sync-copy").addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(lines); $("sync-copy").textContent = "Copied"; } catch { $("sync-copy").textContent = "Select and copy the lines above"; }
      });
    } catch (e) {
      dlg.querySelector(".dlg-sub").textContent = e.message;
    }
  }
  function queueSave() {
    if (!user) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { flush().catch(() => { /* next save will retry */ }); }, 1200);
  }
  addEventListener("pagehide", () => {
    if (user && saveTimer) navigator.sendBeacon?.("/api/progress-beacon", new Blob([JSON.stringify({ progress: getProgress() })], { type: "application/json" }));
  });

  /** On load: find out who's signed in and merge the account's progress into this browser. */
  async function start() {
    $("auth-form").addEventListener("submit", submitAuth);
    $("fb-form").addEventListener("submit", submitFeedback);
    for (const id of ["auth-close", "fb-close"]) $(id).addEventListener("click", (e) => e.target.closest("dialog").close());
    try {
      const data = await api("/api/me");
      user = data.user;
      if (user) {
        const merged = mergeProgress(getProgress(), data.progress);
        setProgress(merged);
        if (JSON.stringify(merged) !== JSON.stringify(data.progress)) queueSave();
        // Bring in the other computer's work before drawing, but never hold the page up for long.
        if (sync) await Promise.race([syncNow(), new Promise((r) => setTimeout(r, 4000))]);
      }
    } catch { /* offline or server without accounts: work as a guest */ }
    renderButton();
    onChange?.();
  }

  return {
    start,
    queueSave,
    openAuth,
    get user() { return user; },
  };
}
