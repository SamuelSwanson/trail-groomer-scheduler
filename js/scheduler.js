import { addDays, monthDates, weekday, weekStart } from './dates.js';
import { CREW_SIZE, PERIODS, cleanDay, isAlwaysOn, waiverProblem, worksIn } from './model.js';

const PERIOD_KEYS = Object.keys(PERIODS);
// alwaysOn outweighs a crew one person short: the always-on person matters more than a full crew.
const COST = { alwaysOn: 30000, missing: 10000, belowMin: 300, lockedConflict: 60, backToBack: 15, share: 3, notPreferred: 4, morning: 1 };
const RESTARTS = 12;
const MAX_PASSES = 20;

export function isAvailable(g, date, period) {
  if (!worksIn(g, 'winter') || g.status === 'out' || g.off.some((r) => date >= r.from && date <= r.to)) return false;
  if (g.status === 'substitute' && !g.days.some((d) => d.am || d.pm)) return true;
  const day = g.days[weekday(date)];
  return period ? day[period] : day.am || day.pm;
}

/** Things a scheduler should look at for one day. */
export function dayIssues(date, day, groomersById) {
  if (day.closed) return [];
  const issues = [];
  const missing = CREW_SIZE - day.people.length;
  if (missing > 0) issues.push({ type: 'gap', text: `Needs ${missing} more` });
  for (const { id } of day.people) {
    const g = groomersById.get(id);
    if (!g) continue;
    if (!isAvailable(g, date, day.period)) issues.push({ type: 'conflict', id, text: `${g.name} is not available` });
    const waiver = waiverProblem(g, date);
    if (waiver) issues.push({ type: 'waiver', id, text: waiver });
  }
  for (const g of groomersById.values()) {
    if (!isAlwaysOn(g, date) || day.people.some((p) => p.id === g.id)) continue;
    issues.push({ type: 'always', id: g.id, text: isAvailable(g, date) ? `${g.name} should be on` : `${g.name} is off (always-on day)` });
  }
  return issues;
}

export function countShifts(days, dates) {
  const counts = new Map();
  for (const date of dates) {
    const day = days[date];
    if (!day || day.closed) continue;
    for (const { id } of day.people) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * How many days someone should work in the week starting on `sunday`: their minimum, or fewer when they
 * can't work that many. Days outside the month or before `from` can't be filled, so they only count if worked. A week that runs into the next month is left for that month to finish.
 */
function weeklyGoal(g, sunday, days, month, from) {
  if (!g.minPerWeek || g.status !== 'regular' || !addDays(sunday, 6).startsWith(month)) return 0;
  const open = Array.from({ length: 7 }, (_, i) => addDays(sunday, i)).filter((d) => !days[d]?.closed
    && (days[d]?.people?.some((p) => p.id === g.id) || (d.startsWith(month) && d >= from && isAvailable(g, d))));
  return Math.min(g.minPerWeek, g.maxPerWeek ?? Infinity, open.length);
}
const weeksOf = (dates) => [...new Set(dates.map(weekStart))];
/** The number of weeks, from the one containing `from` on, where someone works less than their minimum. */
export function weeksBelowMin(g, days, month, from = '') {
  return weeksOf(monthDates(month).filter((d) => d >= from)).filter((sunday) => {
    const week = Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
    return (countShifts(days, week).get(g.id) ?? 0) < weeklyGoal(g, sunday, days, month, from);
  }).length;
}

/** Small repeatable random generator, so the same input always gives the same schedule. */
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/**
 * Fills a month. People who are always on a weekday go first, even past their shift limits. Locked people, closed days, and days before `from` are kept.
 * Returns new entries for that month's dates; it does not change `days`.
 */
export function autoFill({ groomers, days, month, from = '' }) {
  const dates = monthDates(month);
  const byId = new Map(groomers.map((g) => [g.id, g]));
  const regulars = groomers.filter((g) => g.status === 'regular');
  const start = Object.fromEntries(dates.map((d) => [d, cleanDay(days[d])]));
  const open = dates.filter((d) => d >= from && !start[d].closed);
  const pool = {};
  const locked = {};
  const always = {};
  for (const d of open) {
    locked[d] = start[d].people.filter((p) => p.locked).map((p) => p.id);
    pool[d] = {};
    for (const p of PERIOD_KEYS) {
      pool[d][p] = regulars.filter((g) => isAvailable(g, d, p) && !locked[d].includes(g.id));
    }
  }
  const periodsFor = (d) => (start[d].periodLocked && start[d].period ? [start[d].period] : PERIOD_KEYS);
  const room = (d) => Math.max(0, CREW_SIZE - locked[d].length);
  for (const d of open) {
    always[d] = groomers.filter((g) => isAlwaysOn(g, d) && !locked[d].includes(g.id)
      && periodsFor(d).some((p) => isAvailable(g, d, p)));
  }
  const goals = new Map(weeksOf(open).flatMap((sunday) => regulars
    .map((g) => [`${sunday}|${g.id}`, weeklyGoal(g, sunday, days, month, from)]).filter(([, goal]) => goal > 0)));
  const difficulty = (d) => Math.max(...periodsFor(d).map((p) => pool[d][p].length));

  function solve(order) {
    const crew = {};
    // Include the days around this month so weekly limits and back-to-back days carry over.
    for (let d = addDays(dates[0], -7); d <= addDays(dates.at(-1), 7); d = addDays(d, 1)) {
      const day = start[d] ?? days[d];
      crew[d] = !day || day.closed || open.includes(d) ? [] : day.people.map((p) => p.id);
    }
    const period = {};
    const month_ = new Map();
    const week = new Map();
    const bump = (d, id, n) => {
      if (start[d]) month_.set(id, (month_.get(id) ?? 0) + n);
      const key = `${weekStart(d)}|${id}`;
      week.set(key, (week.get(key) ?? 0) + n);
    };
    const place = (d, ids) => {
      crew[d].forEach((id) => bump(d, id, -1));
      crew[d] = ids;
      ids.forEach((id) => bump(d, id, 1));
    };
    for (const d of Object.keys(crew)) crew[d].forEach((id) => bump(d, id, 1));
    // Placing always-on people up front saves their limited shifts for the days they must work.
    open.forEach((d) => place(d, [...locked[d], ...always[d].slice(0, room(d)).map((g) => g.id)]));

    const personCost = (g, d) => {
      const count = month_.get(g.id) ?? 0;
      let cost = COST.share * (2 * count + 1);
      if (crew[addDays(d, -1)]?.includes(g.id)) cost += COST.backToBack;
      if (crew[addDays(d, 1)]?.includes(g.id)) cost += COST.backToBack;
      if (g.preferred.length && !g.preferred.includes(weekday(d))) cost += COST.notPreferred;
      return cost;
    };
    const belowMin = (g, d) => (week.get(`${weekStart(d)}|${g.id}`) ?? 0) < (goals.get(`${weekStart(d)}|${g.id}`) ?? 0);
    const underLimit = (g, d) => (month_.get(g.id) ?? 0) < (g.maxPerMonth ?? Infinity)
      && (week.get(`${weekStart(d)}|${g.id}`) ?? 0) < (g.maxPerWeek ?? Infinity);

    // Each person's cost is independent of the partner's, so the cheapest people make the best crew.
    const improve = (d) => {
      place(d, locked[d]);
      let best = null;
      for (const p of periodsFor(d)) {
        const must = always[d].filter((g) => isAvailable(g, d, p)).slice(0, room(d));
        const picks = pool[d][p].filter((g) => !must.includes(g) && underLimit(g, d))
          .map((g) => ({ id: g.id, cost: personCost(g, d) - (belowMin(g, d) ? COST.belowMin : 0) }))
          .sort((a, b) => a.cost - b.cost)
          .slice(0, room(d) - must.length);
        const ids = [...locked[d], ...[...must, ...picks].map((x) => x.id)];
        const conflicts = locked[d].filter((id) => byId.has(id) && !isAvailable(byId.get(id), d, p)).length;
        const cost = picks.reduce((sum, x) => sum + x.cost, 0)
          + COST.alwaysOn * (always[d].length - must.length)
          + COST.missing * Math.max(0, CREW_SIZE - ids.length)
          + COST.lockedConflict * conflicts + (p === 'am' ? COST.morning : 0);
        if (!best || cost < best.cost) best = { cost, ids, p };
      }
      place(d, best.ids);
      period[d] = best.p;
      return best.cost;
    };
    order.forEach(improve);
    let previous = '';
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      order.forEach(improve);
      const now = JSON.stringify([crew, period]);
      if (now === previous) break;
      previous = now;
    }
    // Judge the finished month by the weeks still short, not by the discounts used to get there.
    let total = 0;
    for (const d of open) {
      improve(d);
      const without = crew[d];
      place(d, locked[d]);
      const discounts = without.filter((id) => !locked[d].includes(id) && !always[d].some((g) => g.id === id)
        && belowMin(byId.get(id), d)).length;
      place(d, without);
      total += improve(d) + COST.belowMin * discounts;
    }
    for (const [key, goal] of goals) total += COST.belowMin * Math.max(0, goal - (week.get(key) ?? 0));
    return { crew, period, total };
  }

  const random = seeded(7);
  let best = null;
  for (let i = 0; i < RESTARTS; i++) {
    const order = open.map((d) => ({ d, k: difficulty(d) + (i ? random() * 4 : 0) }))
      .sort((a, b) => a.k - b.k || a.d.localeCompare(b.d)).map((x) => x.d);
    const result = solve(order);
    if (!best || result.total < best.total) best = result;
  }
  for (const d of open) {
    start[d].period = best.period[d];
    start[d].people = best.crew[d].map((id) => ({ id, locked: locked[d].includes(id) }));
  }
  return start;
}
