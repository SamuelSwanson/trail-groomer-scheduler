// The shape of data.json, and the only place that data is cleaned after being read.
import { addDays, isIso, weekday } from './dates.js';

export const CREW_SIZE = 2;
export const PERIODS = { am: 'Morning', pm: 'Evening' };
/** Every groomer needs all of these. To rename or add one, change this list. */
export const WAIVERS = ['Waiver 1', 'Waiver 2'];
/** Winter is scheduled grooming. Summer is trail work, where only hours are tracked. */
export const SEASONS = { winter: 'Winter', summer: 'Summer' };
export const STATUSES = { regular: 'Regular', substitute: 'Substitute only', out: 'Out' };

const text = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const weekdays = (v) => [...new Set(list(v))].filter((d) => Number.isInteger(d) && d >= 0 && d < 7);
const cap = (v) => (Number.isInteger(v) && v > 0 && v <= 31 ? v : null);
const workedHours = (v) => (Number.isFinite(v) && v > 0 && v <= 24 ? Math.round(v * 100) / 100 : null);
const safeId = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : crypto.randomUUID());
/** Waivers are opened by name from the waivers folder, so a name may not contain a path. */
export const isWaiverName = (v) => typeof v === 'string'
  && /^[\w-][\w .-]{0,150}\.(pdf|png|jpe?g)$/i.test(v);

export const emptyWeek = () => Array.from({ length: 7 }, () => ({ am: false, pm: false }));
export const hasAvailability = (g) => g.days.some((d) => d.am || d.pm);
export const isSigned = (waiver) => Boolean(waiver.signedOn || waiver.file);
/** A waiver still counts on the day it expires. One with no expiry date never expires. */
const isExpired = (waiver, date) => Boolean(waiver.expiresOn && waiver.expiresOn < date);
const EXPIRES_SOON_DAYS = 30;
/** "missing", "expired", "soon" (still good, but expiring within 30 days) or "good". */
export function waiverState(waiver, date) {
  if (!isSigned(waiver)) return 'missing';
  if (isExpired(waiver, date)) return 'expired';
  return isExpired(waiver, addDays(date, EXPIRES_SOON_DAYS)) ? 'soon' : 'good';
}
/** What is wrong with this groomer's waivers on a date, or '' when they are all good. */
export function waiverProblem(g, date) {
  const names = (state) => WAIVERS.filter((_, i) => waiverState(g.waivers[i], date) === state).join(' and ');
  const missing = names('missing');
  const expired = names('expired');
  return [missing && `Needs ${missing}`, expired && `${expired} expired`].filter(Boolean).join('; ');
}
export const worksIn = (g, season) => g.seasons.includes(season);
/** True when this groomer must be on every crew for that weekday, for example to do inspections. */
export const isAlwaysOn = (g, date) => worksIn(g, 'winter') && g.status !== 'out' && g.always.includes(weekday(date));
const cleanWaiver = (raw) => ({
  signedOn: isIso(raw?.signedOn) ? raw.signedOn : null,
  expiresOn: isIso(raw?.expiresOn) ? raw.expiresOn : null,
  file: isWaiverName(raw?.file) ? raw.file : null,
});

export function cleanGroomer(raw = {}) {
  const days = emptyWeek().map((_, i) => ({
    am: Boolean(raw.days?.[i]?.am), pm: Boolean(raw.days?.[i]?.pm),
  }));
  const seasons = Object.keys(SEASONS).filter((s) => list(raw.seasons).includes(s));
  return {
    id: safeId(raw.id),
    name: text(raw.name, 100).trim(),
    phone: text(raw.phone, 60),
    email: text(raw.email, 200),
    emergency: text(raw.emergency, 200),
    notes: text(raw.notes, 1000),
    status: Object.hasOwn(STATUSES, raw.status) ? raw.status : 'regular',
    // Everyone saved before summer work was added is a winter groomer.
    seasons: seasons.length ? seasons : ['winter'],
    days,
    preferred: weekdays(raw.preferred),
    always: weekdays(raw.always),
    off: list(raw.off).filter((r) => isIso(r?.from) && isIso(r?.to) && r.from <= r.to)
      .map(({ from, to }) => ({ from, to })),
    minPerWeek: cap(raw.minPerWeek),
    maxPerWeek: cap(raw.maxPerWeek),
    maxPerMonth: cap(raw.maxPerMonth),
    needsReview: Boolean(raw.needsReview),
    // The first version of the app stored a single `waiver`; keep it as the first one.
    waivers: WAIVERS.map((_, i) => cleanWaiver(raw.waivers?.[i] ?? (i === 0 ? raw.waiver : null))),
  };
}

export function cleanDay(raw = {}) {
  const seen = new Set();
  return {
    period: Object.hasOwn(PERIODS, raw.period) ? raw.period : null,
    periodLocked: Boolean(raw.periodLocked),
    closed: Boolean(raw.closed),
    note: text(raw.note, 200),
    people: list(raw.people)
      .filter((p) => typeof p?.id === 'string' && !seen.has(p.id) && seen.add(p.id))
      .slice(0, CREW_SIZE).map((p) => ({ id: p.id, locked: Boolean(p.locked) })),
  };
}

/** One entry per person and season. `hours` is null when someone signed up but their hours are not in yet. */
function cleanHours(raw, known) {
  const seen = new Set();
  return list(raw).filter((e) => {
    const key = `${e?.season}|${e?.id}`;
    return known.has(e?.id) && Object.hasOwn(SEASONS, e.season) && !seen.has(key) && seen.add(key);
  }).map((e) => ({ id: e.id, season: e.season, hours: workedHours(e.hours) }));
}

export function cleanData(raw) {
  const groomers = list(raw?.groomers).map(cleanGroomer).filter((g) => g.name);
  const known = new Set(groomers.map((g) => g.id));
  const days = {};
  for (const [date, value] of Object.entries(raw?.days ?? {})) {
    if (!isIso(date)) continue;
    const day = cleanDay(value);
    day.people = day.people.filter((p) => known.has(p.id));
    days[date] = day;
  }
  const hours = {};
  for (const [date, value] of Object.entries(raw?.hours ?? {})) {
    const entries = isIso(date) ? cleanHours(value, known) : [];
    if (entries.length) hours[date] = entries;
  }
  return { version: 1, groomers, days, hours };
}
