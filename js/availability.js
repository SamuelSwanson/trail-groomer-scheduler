// Turns free-text notes such as "Mon-Thurs evenings" into checkboxes and dates off.
// It is a best guess: every imported person is marked for review.
import { toIso } from './dates.js';
import { emptyWeek } from './model.js';

const DAY = '(?:mon(?:day)?s?|tue(?:s(?:day)?)?s?|wed(?:nesday)?s?|thu(?:rs?(?:day)?)?s?|fri(?:day)?s?|sat(?:urday)?s?|sun(?:day)?s?|th|m|t|w|f)';
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const DATE = `(?:\\d{1,2}/\\d{1,2}|${MONTH}\\.?\\s+\\d{1,2})`;
const RANGE = `(${DATE})(?:\\s*[-–]\\s*(${DATE}|\\d{1,2})(?![\\d/]))?`;
const ALL = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];
const BOTH = ['am', 'pm'];

const TOKENS = new RegExp([
  '(?<nightsWeekends>\\b(?:evenings?|eves?|nights?)\\s*(?:and|&)\\s*weekends?\\b)',
  '(?<all>\\bflexible\\b|\\bmost days\\b|\\bany\\s?(?:day|time)\\b)',
  `(?<dayRange>\\b${DAY}\\s*(?:-|–|to|thru)\\s*${DAY}\\b)`,
  '(?<weekend>\\bweekends?\\b)', '(?<weekdays>\\bweekdays?\\b)',
  '(?<both>\\ball day\\b|\\bmornings?\\s*(?:/|and|or)\\s*evenings?\\b)',
  '(?<pm>\\b(?:evenings?|eves?|nights?|afternoons?|pm|after\\s+\\d{1,2}(?::\\d\\d)?(?:\\s*pm)?)\\b)',
  '(?<am>\\b(?:early|mornings?|am)\\b)',
  `(?<day>\\b${DAY}\\b)`,
].join('|'), 'gi');

function dayIndex(word) {
  const w = word.toLowerCase();
  if (w.startsWith('su')) return 0;
  if (w.startsWith('sa')) return 6;
  if (w.startsWith('th')) return 4;
  return { m: 1, t: 2, w: 3, f: 5 }[w[0]];
}

function tokenize(source) {
  const out = [];
  for (const m of source.matchAll(TOKENS)) {
    // One- and two-letter words only count in capitals, so "I am" is not a morning.
    if (/^(m|t|w|f|th|am|pm)$/i.test(m[0]) && m[0] !== m[0].toUpperCase()) continue;
    const kind = Object.keys(m.groups).find((k) => m.groups[k]);
    if (kind === 'nightsWeekends') {
      out.push({ days: WEEKDAYS }, { periods: ['pm'] }, { days: WEEKEND }, { periods: BOTH });
    } else if (kind === 'all') out.push({ days: ALL, all: true });
    else if (kind === 'weekend') out.push({ days: WEEKEND });
    else if (kind === 'weekdays') out.push({ days: WEEKDAYS });
    else if (kind === 'day') out.push({ days: [dayIndex(m[0])] });
    else if (kind === 'dayRange') {
      const [a, b] = m[0].match(new RegExp(`\\b${DAY}\\b`, 'gi')).map(dayIndex);
      const days = [a];
      for (let d = a; d !== b;) days.push(d = (d + 1) % 7);
      out.push({ days });
    } else out.push({ periods: kind === 'both' ? BOTH : [kind] });
  }
  return out;
}

/** Groups days with the time of day written before or after them. */
function groupDays(source) {
  const groups = [];
  let open = null;
  let pending = null;
  const close = (periods) => {
    if (open) groups.push({ ...open, periods: periods ?? pending ?? BOTH });
    open = null;
    pending = null;
  };
  for (const token of tokenize(source)) {
    if (token.periods) {
      if (open) {
        // "Eves T, TH, F, all day Sat": a new time after days that already have one starts a group.
        close(token.periods);
      } else pending = [...new Set([...(pending ?? []), ...token.periods])];
    } else if (open && Boolean(open.all) === Boolean(token.all)) {
      open.days = [...open.days, ...token.days];
    } else {
      if (open) close();
      open = { days: [...token.days], all: token.all };
    }
  }
  if (!open && !groups.length && pending) open = { days: ALL };
  close();
  return groups;
}

function parseDate(s, season, fallbackMonth) {
  let month = fallbackMonth;
  let day;
  if (s.includes('/')) [month, day] = s.split('/').map(Number);
  else if (/^\d+$/.test(s)) day = Number(s);
  else {
    month = 1 + ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      .indexOf(s.slice(0, 3).toLowerCase());
    day = Number(s.match(/\d+$/)[0]);
  }
  return { month, iso: toIso(month >= 7 ? season : season + 1, month, day) };
}

function dateRanges(source, season, prefix = '') {
  const out = [];
  for (const m of source.matchAll(new RegExp(prefix + RANGE, 'gi'))) {
    const from = parseDate(m[1], season);
    const to = m[2] ? parseDate(m[2], season, from.month) : from;
    if (from.iso && to.iso && from.iso <= to.iso) out.push({ from: from.iso, to: to.iso });
  }
  return out;
}

/**
 * @param {string} normal  text in the normal color
 * @param {string} red     text in red, which means "cannot groom"
 * @param {number} season  year the winter starts in
 */
export function parseAvailability(normal, red, season) {
  const all = `${normal} ${red}`;
  const result = { status: 'regular', days: emptyWeek(), preferred: [], off: [], minPerWeek: null, maxPerWeek: null };

  if (/\bsubstitute\b/i.test(all)) result.status = 'substitute';
  if (/\bout (?:for|until)\b/i.test(all)) result.status = 'out';

  const perWeek = all.match(/(?:(\d)\s*-\s*)?(\d)\s*days?\s*(?:\/|per|a)\s*week/i);
  if (perWeek) {
    result.minPerWeek = Number(perWeek[1]) || null;
    result.maxPerWeek = Number(perWeek[2]) || null;
  }

  const UNTIL = new RegExp(`no grooming until(?: after)?\\s+(${DATE})`, 'gi');
  for (const m of all.matchAll(UNTIL)) {
    const { iso } = parseDate(m[1], season);
    if (iso) result.off.push({ from: `${season}-07-01`, to: iso });
  }
  const NO = /\bno\s+[^.;()]*/gi;
  const strip = (s) => s.replace(UNTIL, ' ');
  const plain = strip(normal);
  const negative = `${strip(red)} ; ${(plain.match(NO) ?? []).join(' ; ')}`;
  const positive = plain.replace(NO, ' ');

  result.off.push(...dateRanges(strip(red), season), ...dateRanges(plain, season, '\\boff\\s+'));

  const withoutDates = (s) => s.replace(new RegExp(RANGE, 'gi'), ' ');
  const groups = groupDays(withoutDates(positive).replace(/\([^)]*\)?/g, ' '));
  for (const g of groups) for (const d of g.days) for (const p of g.periods) result.days[d][p] = true;
  if (groups.some((g) => g.all)) {
    result.preferred = [...new Set(groups.filter((g) => !g.all).flatMap((g) => g.days))];
  } else if (/\bweekends?\b.*\boccasional(?:ly)?\s+weekdays?\b/i.test(positive)) {
    result.preferred = [...WEEKEND];
  }

  const banned = new Set(groupDays(withoutDates(negative)).flatMap((g) => g.days));
  const usable = (d) => result.days[d].am || result.days[d].pm;
  // "No weekends-weekday evenings" would rule out everything, so keep only the weekend part.
  if (ALL.filter(usable).length && ALL.filter(usable).every((d) => banned.has(d))) {
    WEEKDAYS.forEach((d) => banned.delete(d));
  }
  for (const d of banned) result.days[d] = { am: false, pm: false };
  result.preferred = result.preferred.filter((d) => !banned.has(d));
  return result;
}
