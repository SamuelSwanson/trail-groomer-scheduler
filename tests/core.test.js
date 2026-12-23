import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAvailability } from '../js/availability.js';
import { autoFill, countShifts, dayIssues, isAvailable } from '../js/scheduler.js';
import { cleanData, cleanGroomer, isWaiverName } from '../js/model.js';
import { monthDates, weekday } from '../js/dates.js';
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
