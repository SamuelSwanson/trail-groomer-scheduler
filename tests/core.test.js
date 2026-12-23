import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAvailability } from '../js/availability.js';
import { autoFill, countShifts, dayIssues, isAvailable, weeksBelowMin } from '../js/scheduler.js';
import { cleanData, cleanGroomer, isWaiverName, waiverProblem, waiverState } from '../js/model.js';
import { monthDates, weekday } from '../js/dates.js';
import { formatHours, hoursOn, setHours, yearTotals } from '../js/hours.js';
import { parseCsv, rowsToGroomers } from '../js/sheet.js';

// Compact view: "Su Mo Tu We Th Fr Sa" as - (none), a, p, or b (both)
const shape = (r) => r.days.map((d) => (d.am && d.pm ? 'b' : d.am ? 'a' : d.pm ? 'p' : '-')).join('');
const parse = (normal, red = '') => parseAvailability(normal, red, 2026);

for (const [normal, red, expected] of [
  ['Mon-Thurs evenings ', 'No weekends-weekday evenings', '-pppp--'],
  ['Friday AM (some other AM as needed). Interested in Palmer also.', '', '-----a-'],
  ['Thursday eves, ', 'No grooming until after Jan. 7', '----p--'],
  ['Occasional weekdays', '', '-bbbbb-'],
  ['Mondays (sled inspect day). Otherwise flexible', '', 'bbbbbbb'],
  ['Mon-Fri after 4, Saturday/Sunday early  ', '(no tuesday, second wed and friday)', 'ap--p-a'],
  ['Tenatively nights and weekends 1-2 days/week', '', 'bpppppb'],
  ['Wed-Fri evenings, weekend morning/evenings  (1 day/week, grooming Palmer as well)', '', 'b--pppb'],
  ['Weekdays  ', '(No saturday/sundays)', '-bbbbb-'],
  ['Early Mornings ', '2/27-4/1', 'aaaaaaa'],
  ['Evenings and Weekends, available 2/28 weekend. ', 'Tuesdays, Off Feb 7-23,', 'bp-pppb'],
  ['Tuesday and Thursday after 6pm', '', '--p-p--'],
  ['Evenings and most days(will need prior notice for days) ', 'Feb 20-22, 3/5 & 3/20-22', 'ppppppp'],
  ['Eves T, TH, F eves,  all day Saturday and Sunday ', 'NO MON or WED, Feb. 3', 'b-p-ppb'],
  ['Weekdays after 4pm and weekend afternoons. ', 'Feb 13-16', 'ppppppp'],
  ['M, T, W, TH, eves, ', '3/20', '-pppp--'],
  ['Helper with moving into barn and trail prep.', '', '-------'],
]) test(`reads "${normal}${red}"`, () => assert.equal(shape(parse(normal, red)), expected));

test('reads dates off, limits, preferences and status', () => {
  assert.deepEqual(parse('', 'Feb 20-22, 3/5 & 3/20-22').off, [
    { from: '2027-02-20', to: '2027-02-22' }, { from: '2027-03-05', to: '2027-03-05' }, { from: '2027-03-20', to: '2027-03-22' }]);
  assert.deepEqual(parse('', '3/7-4/12').off, [{ from: '2027-03-07', to: '2027-04-12' }]);
  assert.equal(parse('No grooming until after Jan. 7').off[0].to, '2027-01-07');
  assert.deepEqual(parse('available 2/28 weekend').off, []);
  assert.equal(parse('nights and weekends 1-2 days/week').maxPerWeek, 2);
  assert.equal(parse('nights and weekends 1-2 days/week').minPerWeek, 1);
  assert.equal(parse('evenings 2 days/week').minPerWeek, null);
  assert.deepEqual(parse('Flexible, Tuesdays are best').preferred, [2]);
  assert.equal(parse('', 'Substitute Only').status, 'substitute');
  assert.equal(parse('Out for the season').status, 'out');
});

const person = (name, days, extra = {}) => cleanGroomer({ id: name, name, days: Array.from({ length: 7 },
  (_, i) => ({ am: false, pm: days.includes(i) })), ...extra });
const EVERY = [0, 1, 2, 3, 4, 5, 6];
const month = '2027-01';
const dates = monthDates(month);

test('fills every day with two available people and shares shifts evenly', () => {
  const groomers = 'ABCDEFGH'.split('').map((n) => person(n, EVERY));
  const days = autoFill({ groomers, days: {}, month });
  for (const d of dates) {
    assert.equal(days[d].people.length, 2);
    for (const p of days[d].people) assert.ok(isAvailable(groomers.find((g) => g.id === p.id), d, days[d].period));
  }
  const counts = [...countShifts(days, dates).values()];
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, String(counts));
});

test('two people are only paired when they share a time of day', () => {
  const a = person('A', EVERY);
  const b = cleanGroomer({ id: 'B', name: 'B', days: EVERY.map(() => ({ am: true, pm: false })) });
  assert.ok(Object.values(autoFill({ groomers: [a, b], days: {}, month })).every((d) => d.people.length === 1));
});

test('respects dates off, limits, substitutes, locks, closed and past days', () => {
  const groomers = [person('A', EVERY, { off: [{ from: '2027-01-10', to: '2027-01-12' }] }), person('B', EVERY, { maxPerWeek: 1 }),
    person('C', EVERY, { maxPerMonth: 3 }), person('S', EVERY, { status: 'substitute' }), person('D', EVERY)];
  const before = { '2027-01-02': { people: [{ id: 'S' }] }, '2027-01-15': { people: [{ id: 'S', locked: true }] }, '2027-01-16': { closed: true } };
  const days = autoFill({ groomers, days: before, month, from: '2027-01-05' });
  const has = (d, id) => days[d].people.some((p) => p.id === id);
  assert.ok(!['2027-01-10', '2027-01-11', '2027-01-12'].some((d) => has(d, 'A')));
  assert.ok((countShifts(days, dates).get('C') ?? 0) <= 3);
  for (let i = 2; i < dates.length; i += 7) assert.ok((countShifts(days, dates.slice(i, i + 7)).get('B') ?? 0) <= 1);
  assert.deepEqual(dates.filter((d) => has(d, 'S')), ['2027-01-02', '2027-01-15']);
  assert.equal(days['2027-01-15'].people.length, 2);
  assert.equal(days['2027-01-16'].people.length, 0);
  assert.equal(days['2027-01-03'].people.length, 0);
});

test('a missing waiver warns but does not block scheduling', () => {
  const groomers = [person('A', EVERY), person('B', EVERY, { waivers: [{ signedOn: '2026-12-01' }, { file: 'b.pdf' }] }),
    person('C', EVERY, { waivers: [{ signedOn: '2026-12-01' }] })];
  assert.ok(Object.values(autoFill({ groomers, days: {}, month })).every((d) => d.people.length === 2));
  const check = (...ids) => dayIssues('2027-01-05', { period: 'pm', people: ids.map((id) => ({ id })) },
    new Map(groomers.map((g) => [g.id, g]))).map((i) => i.text);
  assert.deepEqual(check('A', 'B'), ['Needs Waiver 1 and Waiver 2']);
  assert.deepEqual(check('B', 'C'), ['Needs Waiver 2']);
  // Data saved by the first version had one waiver.
  assert.equal(cleanGroomer({ name: 'Old', waiver: { file: 'old.pdf' } }).waivers[0].file, 'old.pdf');
});

test('an always-on person works that weekday every week', () => {
  const inspector = person('I', EVERY, { always: [1], maxPerWeek: 1, off: [{ from: '2027-01-11', to: '2027-01-11' }] });
  const groomers = [...'ABCDEF'].map((n) => person(n, EVERY)).concat(inspector);
  const days = autoFill({ groomers, days: {}, month });
  const worked = dates.filter((d) => days[d].people.some((p) => p.id === 'I'));
  for (const d of ['2027-01-04', '2027-01-18', '2027-01-25']) assert.ok(worked.includes(d), d);
  assert.ok(!worked.includes('2027-01-11'));
  assert.ok(dates.every((d) => days[d].people.length === 2));
  // The weekly limit is saved for the always-on day.
  assert.ok(!worked.some((d) => d > '2027-01-17' && d < '2027-01-30' && weekday(d) !== 1));

  const all = new Map(groomers.map((g) => [g.id, g]));
  const issues = (d, ...ids) => dayIssues(d, { period: 'pm', people: ids.map((id) => ({ id })) }, all)
    .filter((i) => i.type === 'always').map((i) => i.text);
  assert.deepEqual(issues('2027-01-04', 'A', 'B'), ['I should be on']);
  assert.deepEqual(issues('2027-01-11', 'A', 'B'), ['I is off (always-on day)']);
  assert.deepEqual(issues('2027-01-04', 'A', 'I'), []);
  assert.deepEqual(issues('2027-01-05', 'A', 'B'), []);
});

test('an always-on person decides the time of day, and locked people stay', () => {
  const inspector = cleanGroomer({ id: 'I', name: 'I', always: [1], days: EVERY.map(() => ({ am: true, pm: false })) });
  const groomers = [person('A', EVERY), person('B', EVERY), inspector];
  const before = { '2027-01-11': { period: 'pm', people: [{ id: 'A', locked: true }, { id: 'B', locked: true }] } };
  const days = autoFill({ groomers, days: before, month });
  assert.equal(days['2027-01-04'].period, 'am');
  assert.deepEqual(days['2027-01-04'].people.map((p) => p.id), ['I']);
  assert.deepEqual(days['2027-01-11'].people.map((p) => p.id), ['A', 'B']);
});

test('weekly minimums and maximums are both met', () => {
  const groomers = [...'ABCDEFGH'].map((n) => person(n, EVERY)).concat(
    person('M', EVERY, { minPerWeek: 3, maxPerWeek: 4 }), person('N', EVERY, { minPerWeek: 1, maxPerWeek: 1 }),
    person('W', [6], { minPerWeek: 3 }), person('O', EVERY, { minPerWeek: 2, off: [{ from: '2027-01-10', to: '2027-01-16' }] }));
  const days = autoFill({ groomers, days: {}, month });
  assert.ok(dates.every((d) => days[d].people.length === 2));
  for (const start of ['2027-01-03', '2027-01-10', '2027-01-17', '2027-01-24']) {
    const counts = countShifts(days, dates.filter((d) => d >= start).slice(0, 7));
    assert.ok(counts.get('M') >= 3 && counts.get('M') <= 4, `M ${start} ${counts.get('M')}`);
    assert.equal(counts.get('N'), 1);
    assert.equal(counts.get('W'), 1); // can only work Saturdays
    assert.equal((counts.get('O') ?? 0) >= 2, start !== '2027-01-10');
  }
  // Jan 1-2 has only 4 places for the 6 shifts these minimums ask for, so check the full weeks.
  for (const g of groomers) assert.equal(weeksBelowMin(g, days, month, '2027-01-03'), 0, g.name);
  // On their own, a 3-day minimum is met by working both days of that short week.
  const [a, b] = [person('A', EVERY, { minPerWeek: 3 }), person('B', EVERY)];
  assert.equal(weeksBelowMin(a, autoFill({ groomers: [a, b], days: {}, month }), month), 0);
  assert.equal(weeksBelowMin(groomers.find((g) => g.id === 'N'), {}, month), 5);
  assert.equal(weeksBelowMin(groomers.find((g) => g.id === 'N'), {}, month, '2027-01-20'), 2);
});

test('waivers expire after their date', () => {
  const signed = { signedOn: '2026-01-05', expiresOn: '2027-01-05' };
  const g = person('A', EVERY, { waivers: [signed, { signedOn: '2026-01-05' }] });
  assert.equal(waiverProblem(g, '2027-01-05'), '');
  assert.equal(waiverProblem(g, '2027-01-06'), 'Waiver 1 expired');
  assert.deepEqual(['2026-12-05', '2026-12-07', '2027-01-06'].map((d) => waiverState(g.waivers[0], d)), ['good', 'soon', 'expired']);
  assert.equal(waiverState(g.waivers[1], '2099-01-01'), 'good');
});

test('data saved before always-on days and expiry dates keeps everything', () => {
  const groomer = { id: 'a', name: 'A', phone: '1', email: 'a@b.c', emergency: 'E', notes: 'N', status: 'substitute',
    days: EVERY.map((i) => ({ am: i === 1, pm: true })), preferred: [2], off: [{ from: '2027-01-01', to: '2027-01-02' }],
    maxPerWeek: 2, maxPerMonth: 5, needsReview: true, waivers: [{ signedOn: '2026-12-01', file: 'a.pdf' }, { signedOn: null, file: null }] };
  const days = { '2027-01-04': { period: 'pm', periodLocked: true, closed: false, note: 'hi', people: [{ id: 'a', locked: true }] } };
  const after = cleanData({ version: 1, groomers: [groomer], days });
  assert.deepEqual(after, { version: 1, days, hours: {},
    groomers: [{ ...groomer, always: [], minPerWeek: null, seasons: ['winter'], waivers: groomer.waivers.map((w) => ({ ...w, expiresOn: null })) }] });
  assert.deepEqual(cleanData(JSON.parse(JSON.stringify(after))), after);
});

test('summer-only people are never scheduled for winter', () => {
  const groomers = [person('A', EVERY), person('B', EVERY), person('S', EVERY, { seasons: ['summer'], always: [1], minPerWeek: 3 })];
  const days = autoFill({ groomers, days: {}, month });
  assert.ok(dates.every((d) => !days[d].people.some((p) => p.id === 'S')));
  assert.equal(weeksBelowMin(groomers[2], days, month), 0);
  assert.ok(!dayIssues('2027-01-04', days['2027-01-04'], new Map(groomers.map((g) => [g.id, g]))).some((i) => i.id === 'S'));
});

test('hours add up by season and calendar year', () => {
  const hours = {};
  setHours(hours, '2026-12-31', 'winter', [{ id: 'a', hours: 2 }]);
  setHours(hours, '2027-01-01', 'winter', [{ id: 'a', hours: 1.25 }]);
  setHours(hours, '2027-07-01', 'summer', [{ id: 'a', hours: 3.5 }, { id: 'b', hours: null }]);
  setHours(hours, '2027-07-01', 'winter', [{ id: 'b', hours: 1 }]);
  setHours(hours, '2027-07-01', 'summer', [{ id: 'a', hours: 4 }, { id: 'b', hours: null }]);
  assert.deepEqual(hoursOn(hours, '2027-07-01', 'winter'), [{ id: 'b', season: 'winter', hours: 1 }]);
  assert.deepEqual([...yearTotals(hours, 2027)], [['a', { winter: 1.25, summer: 4, total: 5.25 }], ['b', { winter: 1, summer: 0, total: 1 }]]);
  assert.equal(formatHours(0.1 + 0.2), '0.3 h');

  const groomers = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  assert.deepEqual(cleanData({ groomers, hours }).hours, hours);
  const bad = [{ id: 'gone', season: 'summer', hours: 1 }, { id: 'a', season: 'fall', hours: 1 }, null,
    { id: 'a', season: 'summer', hours: 99 }, { id: 'a', season: 'summer', hours: 2 }];
  assert.deepEqual(cleanData({ groomers, hours: { '2027-07-01': bad, nope: bad } }).hours, { '2027-07-01': [{ id: 'a', season: 'summer', hours: null }] });
});

test('cleans untrusted data', () => {
  assert.ok(isWaiverName('Pat-Smith-1a2b.pdf'));
  for (const bad of ['../x.pdf', 'a/b.pdf', 'x.html', 'x.svg', '.pdf']) assert.ok(!isWaiverName(bad), bad);
  const data = cleanData({ groomers: [{ id: 'a', name: 'A' }, {}], days: { nope: {}, '2027-01-01': { people: [{ id: 'a' }, { id: 'gone' }] } } });
  assert.equal(data.groomers.length, 1);
  assert.deepEqual(Object.keys(data.days), ['2027-01-01']);
  assert.equal(data.days['2027-01-01'].people.length, 1);
});

test('imports csv rows', () => {
  const [g] = rowsToGroomers(parseCsv('Groomer,Phone,Availability\r\nPat Smith,555-0100,"Mon, Wed evenings"\r\n'), 2026);
  assert.equal(g.name, 'Pat Smith');
  assert.equal(shape(g), '-p-p---');
  assert.equal(weekday('2027-01-04'), 1);
});
