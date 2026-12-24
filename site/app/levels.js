// Level tests and locks. Each level can end with a test; passing it opens the
// next level. A try draws a fresh set of questions from the test's pool, so a
// retry is never the same version. Practice quizzes never lock or unlock anything.
//
// Grandfathering: a level you'd already started before tests existed stays open.
// The server can switch locks off (CASEWORK_LEVEL_LOCKS=0); the tests stay as
// optional checkpoints then.

export function createLevels({ levels, getProgress, getCases, getDrills, getTests }) {
  let locksOn = true;

  const testState = (id) => ((getProgress().tests ||= {})[id] ||= { passed: false, attempts: [], seen: {} });
  const testFor = (lv) => getTests().find((t) => t.level === lv) || null;
  const passed = (lv) => Boolean(testFor(lv) && testState(testFor(lv).id).passed);

  /** Any case or drill in this level already started or solved. */
  function started(lv) {
    const cases = getProgress().cases || {};
    const ids = [...getCases().filter((c) => c.level === lv).map((c) => c.id), ...getDrills().filter((d) => d.level === lv).map((d) => d.id)];
    return ids.some((id) => cases[id] && cases[id].status && cases[id].status !== "new");
  }

  /** The test that keeps this level closed, or null when it's open. */
  function lockedBy(lv) {
    if (!locksOn) return null;
    const i = levels.findIndex(([k]) => k === lv);
    if (i <= 0 || started(lv)) return null;
    const [prev] = levels[i - 1];
    const earlier = lockedBy(prev);
    if (earlier) return earlier;
    const t = testFor(prev);
    return t && !testState(t.id).passed ? t : null;
  }

  /** Pick this try's questions: the least-seen ones first, shuffled among equals, kept in pool order. */
  function pickVersion(test) {
    const s = testState(test.id);
    const order = test.questions.map((_, i) => ({ i, seen: s.seen[i] || 0, r: Math.random() }))
      .sort((a, b) => a.seen - b.seen || a.r - b.r)
      .slice(0, test.size)
      .map((x) => x.i)
      .sort((a, b) => a - b);
    return order;
  }

  /** Called when a try starts: the version is spent from this moment. */
  function begin(test, qids, gen = null) {
    const s = testState(test.id);
    for (const i of qids) s.seen[i] = (s.seen[i] || 0) + 1;
    // gen: the id of the tutor-written set this try used (its questions live on the server)
    s.attempts.push({ qids, score: null, at: new Date().toISOString(), ...(gen ? { gen } : {}) });
  }

  /** Called when a try ends. Returns the levels this pass opened. */
  function finish(test, score) {
    const before = levels.filter(([k]) => lockedBy(k)).map(([k]) => k);
    const s = testState(test.id);
    const last = s.attempts[s.attempts.length - 1];
    if (last && last.score === null) last.score = score;
    if (score >= test.pass_mark && !s.passed) { s.passed = true; s.passedAt = new Date().toISOString(); s.passScore = score; }
    return before.filter((k) => !lockedBy(k));
  }

  /** Save one answer into the current try, as soon as it's given, so a review works even after leaving partway. */
  function record(test, qi, answer) {
    const s = testState(test.id);
    const last = s.attempts[s.attempts.length - 1];
    if (last) (last.answers ||= [])[qi] = answer;
  }

  return {
    record,
    setLocks(on) { locksOn = on !== false; },
    get locksOn() { return locksOn; },
    testFor, testState, passed, started, lockedBy, pickVersion, begin, finish,
    tries: (id) => testState(id).attempts.length,
  };
}

/** Merge two copies of test progress: a pass anywhere counts, and spent versions stay spent. */
export function mergeTests(local = {}, server = {}) {
  const out = structuredClone(server);
  for (const [id, l] of Object.entries(local)) {
    const s = out[id];
    if (!s) { out[id] = l; continue; }
    const seen = { ...s.seen };
    for (const [k, v] of Object.entries(l.seen || {})) seen[k] = Math.max(seen[k] || 0, v);
    // Merge try by try, so a finished score or a saved answer on either copy is never lost.
    const la = l.attempts || [], sa = s.attempts || [];
    const attempts = Array.from({ length: Math.max(la.length, sa.length) }, (_, i) => {
      const a = la[i], b = sa[i];
      if (!a || !b) return a || b;
      const answers = Array.from({ length: Math.max(a.answers?.length || 0, b.answers?.length || 0) }, (_, k) => a.answers?.[k] || b.answers?.[k] || null);
      return { ...b, ...a, score: a.score ?? b.score ?? null, ...(answers.length ? { answers } : {}) };
    });
    out[id] = { ...s, ...l, attempts, seen, passed: Boolean(l.passed || s.passed),
      passedAt: s.passedAt || l.passedAt, passScore: Math.max(l.passScore || 0, s.passScore || 0) || undefined };
  }
  return out;
}
