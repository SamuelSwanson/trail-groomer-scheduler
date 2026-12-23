// Volunteer hours. They are stored apart from the winter schedule, so re-filling or clearing a month never loses them.
import { SEASONS } from './model.js';

export const hoursOn = (hours, date, season) => (hours[date] ?? []).filter((e) => e.season === season);
/** Replaces one season's entries for a day and leaves the other season alone. Changes `hours`. */
export function setHours(hours, date, season, entries) {
  hours[date] = [...(hours[date] ?? []).filter((e) => e.season !== season), ...entries.map((e) => ({ ...e, season }))];
}
export const formatHours = (n) => `${Math.round(n * 100) / 100} h`;

/** Hours for one calendar year, as Map(id -> { winter, summer, total }). */
export function yearTotals(hours, year) {
  const totals = new Map();
  for (const [date, entries] of Object.entries(hours)) {
    if (!date.startsWith(`${year}-`)) continue;
    for (const { id, season, hours: worked } of entries) {
      if (!worked) continue;
      const row = totals.get(id) ?? { ...Object.fromEntries(Object.keys(SEASONS).map((s) => [s, 0])), total: 0 };
      row[season] += worked;
      row.total += worked;
      totals.set(id, row);
    }
  }
  return totals;
}
