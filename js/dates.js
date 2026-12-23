// Dates are plain "YYYY-MM-DD" strings, so they sort and compare correctly without time zones.
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const pad = (n) => String(n).padStart(2, '0');
const utc = (iso) => new Date(`${iso}T00:00:00Z`);

/** Returns null when the day does not exist (such as Feb 30). */
export function toIso(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}
export const isIso = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && toIso(...s.split('-').map(Number)) === s;
export const weekday = (iso) => utc(iso).getUTCDay();
export function addDays(iso, n) {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const weekStart = (iso) => addDays(iso, -weekday(iso));
export function today() {
  const d = new Date();
  return toIso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
/** month is "YYYY-MM" */
export function monthDates(month) {
  const out = [];
  for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) out.push(d);
  return out;
}
export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}
export function dateLabel(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${DAY_NAMES[weekday(iso)]}, ${MONTH_NAMES[m - 1].slice(0, 3)} ${d}`;
}
/** Which kind of trail work is usual on a date: summer is May through October. */
export const usualSeason = (iso) => (iso.slice(5, 7) >= '05' && iso.slice(5, 7) <= '10' ? 'summer' : 'winter');
/** A winter season is named by the year it starts in: Dec 2026 and Feb 2027 are both 2026. */
export function seasonOf(iso) {
  const [y, m] = iso.split('-').map(Number);
  return m >= 7 ? y : y - 1;
}
