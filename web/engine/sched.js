/* Spaced review for the browser version: Anki's classic (SM-2) scheduler with Anki's default
   deck options. Cards keep Anki's own fields (type/queue/due/ivl/factor/left), so imported
   review history carries on and exported decks open in Anki with their schedule intact.

   card.type:  0 new, 1 learning, 2 review, 3 relearning
   card.queue: 0 new, 1 learning (due = epoch seconds), 2 review (due = day number),
               3 learning across days (due = day number), -1 suspended, -2/-3 buried
   Day numbers count days since col.meta.crt, with Anki's 4am rollover. */
"use strict";

const Sched = (() => {
  const CONF = {
    learnSteps: [1, 10],     // minutes
    relearnSteps: [10],
    graduatingIvl: 1, easyIvl: 4,
    initialFactor: 2500, minFactor: 1300,
    easyBonus: 1.3, hardFactor: 1.2, ivlModifier: 1, maxIvl: 36500,
    newPerDay: 20, revPerDay: 200,
    learnAhead: 20 * 60,     // seconds: learning cards due this soon can be shown early
    rollover: 4,             // hour of the day a new study day starts
  };

  const nowSecs = () => Math.floor(Date.now() / 1000);

  /** Epoch seconds of the most recent rollover (4am local) at or before `date`. */
  function rolloverBefore(date) {
    const d = new Date(date);
    d.setHours(CONF.rollover, 0, 0, 0);
    if (d > date) d.setDate(d.getDate() - 1);
    return Math.floor(d.getTime() / 1000);
  }

  function today(crt) { return Math.floor((nowSecs() - crt) / 86400); }
  /** Seconds until the next day starts. */
  function dayCutoff(crt) { return crt + (today(crt) + 1) * 86400; }

  /** Local date (YYYY-MM-DD) of a moment, using the 4am rollover. */
  function dayKey(ms) {
    const d = new Date(ms - CONF.rollover * 3600 * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  const stepsLeft = c => (c.left || 0) % 1000;

  function learnDelay(steps, left, rating) {
    // seconds to wait after Again/Hard/Good on a learning card with `left` steps remaining
    const idx = Math.max(0, steps.length - left);
    if (rating === 1) return steps[0] * 60;
    if (rating === 2) {
      if (idx === 0) return (steps.length > 1 ? (steps[0] + steps[1]) / 2 : steps[0] * 1.5) * 60;
      return steps[Math.min(idx, steps.length - 1)] * 60;
    }
    return steps[Math.min(idx + 1, steps.length - 1)] * 60;
  }

  const clampIvl = i => Math.max(1, Math.min(CONF.maxIvl, Math.round(i * CONF.ivlModifier)));

  function reviewIvls(c, t) {
    const daysLate = Math.max(0, t - c.due);
    const fac = c.factor / 1000;
    const hard = Math.max(c.ivl + 1, clampIvl(c.ivl * CONF.hardFactor));
    const good = Math.max(hard + 1, clampIvl((c.ivl + daysLate / 2) * fac));
    const easy = Math.max(good + 1, clampIvl((c.ivl + daysLate) * fac * CONF.easyBonus));
    return { hard, good, easy };
  }

  /**
   * What answering `c` with `rating` (1 Again, 2 Hard, 3 Good, 4 Easy) does.
   * Returns { card: new fields, delaySecs | ivlDays (for the button label), revType }.
   */
  function next(c, rating, crt) {
    const now = nowSecs(), t = today(crt);
    const n = { ...c };
    let label;
    const learning = c.type === 0 || c.type === 1;
    const relearning = c.type === 3;

    const graduate = ivl => {
      n.type = 2; n.queue = 2; n.ivl = ivl; n.due = t + ivl; n.left = 0;
      if (!n.factor) n.factor = CONF.initialFactor;
      label = { days: ivl };
    };
    const toStep = (secs, steps, left) => {
      n.left = left;
      n.due = now + Math.round(secs);
      n.queue = 1;
      // a step that ends after today's rollover becomes a day-learning card
      if (n.due >= dayCutoff(crt)) { n.queue = 3; n.due = t + Math.max(1, Math.round(secs / 86400)); }
      label = { secs };
    };

    if (learning || relearning) {
      const steps = relearning ? CONF.relearnSteps : CONF.learnSteps;
      if (c.type === 0) { n.type = 1; n.left = steps.length; n.factor = CONF.initialFactor; }
      const left = c.type === 0 ? steps.length : stepsLeft(c) || steps.length;
      if (rating === 1) toStep(learnDelay(steps, left, 1), steps, steps.length);
      else if (rating === 2) toStep(learnDelay(steps, left, 2), steps, left);
      else if (rating === 3) {
        if (left > 1) toStep(learnDelay(steps, left, 3), steps, left - 1);
        else graduate(relearning ? Math.max(1, c.ivl) : CONF.graduatingIvl);
      } else graduate(relearning ? Math.max(1, c.ivl) + 1 : CONF.easyIvl);
      if (relearning) n.type = n.queue === 2 ? 2 : 3;
      else if (n.queue !== 2) n.type = 1;
    } else {
      // review card
      if (rating === 1) {
        n.lapses = (c.lapses || 0) + 1;
        n.factor = Math.max(CONF.minFactor, c.factor - 200);
        n.ivl = 1; // "new interval" 0% of the old one, minimum 1 day
        if (CONF.relearnSteps.length) { n.type = 3; toStep(CONF.relearnSteps[0] * 60, CONF.relearnSteps, CONF.relearnSteps.length); }
        else graduate(1);
      } else {
        const iv = reviewIvls(c, t);
        if (rating === 2) { n.factor = Math.max(CONF.minFactor, c.factor - 150); graduate(iv.hard); }
        else if (rating === 3) graduate(iv.good);
        else { n.factor = c.factor + 150; graduate(iv.easy); }
      }
    }
    n.reps = (c.reps || 0) + 1;
    return { card: n, label, revType: c.type === 0 || c.type === 1 ? 0 : c.type === 3 ? 2 : 1 };
  }

  function fmt(label) {
    if (label.days != null) {
      const d = label.days;
      if (d < 30) return `${d}d`;
      if (d < 365) return `${(d / 30).toFixed(1).replace(/\.0$/, "")}mo`;
      return `${(d / 365).toFixed(1).replace(/\.0$/, "")}y`;
    }
    const s = label.secs;
    let txt;
    if (s < 60) txt = `${Math.round(s)}s`;
    else if (s < 3600) txt = `${Math.round(s / 60)}m`;
    else if (s < 86400) txt = `${(s / 3600).toFixed(1).replace(/\.0$/, "")}h`;
    else txt = `${Math.round(s / 86400)}d`;
    return s < CONF.learnAhead ? "<" + txt : txt;
  }

  /** Button labels for Again / Hard / Good / Easy. */
  function labels(c, crt) { return [1, 2, 3, 4].map(r => fmt(next(c, r, crt).label)); }

  return { CONF, next, labels, today, dayCutoff, rolloverBefore, dayKey, nowSecs };
})();

if (typeof module !== "undefined") module.exports = Sched;
