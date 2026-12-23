import { GOOGLE_CLIENT_ID } from './config.js';
import { DAY_NAMES, dateLabel, isIso, monthDates, monthLabel, seasonOf, shiftMonth, today, usualSeason, weekday } from './dates.js';
import { Drive, googleSignIn, loadGoogle } from './drive.js';
import { formatHours, hoursOn, setHours, yearTotals } from './hours.js';
import { CREW_SIZE, PERIODS, SEASONS, STATUSES, WAIVERS, cleanData, cleanDay, cleanGroomer, hasAvailability, isAlwaysOn, waiverProblem, waiverState, worksIn } from './model.js';
import { autoFill, countShifts, dayIssues, isAvailable, weeksBelowMin } from './scheduler.js';
import { readSheets, rowsToGroomers } from './sheet.js';
import { ConflictError, Store, canUseFolders, copyFolder, hasAccess, pickFolder, pickFolderToCopy, rememberedFolder } from './store.js';
import { badge, button, check, dialog, field, guard, h, select, toast } from './ui.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const isDemo = new URLSearchParams(location.search).has('demo');
const state = { store: null, folder: null, drive: null, data: cleanData(null), month: today().slice(0, 7), year: Number(today().slice(0, 4)), season: usualSeason(today()), tab: 'schedule' };

const byId = () => new Map(state.data.groomers.map((g) => [g.id, g]));
const sorted = () => [...state.data.groomers].sort((a, b) => a.name.localeCompare(b.name));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayOf = (date) => cleanDay(state.data.days[date]);

/** Saves first and only then shows the change, so the screen never claims something that was not saved. */
const commit = (change, message) => oneAtATime(async () => {
  const next = structuredClone(state.data);
  change(next);
  const cleaned = cleanData(next);
  try { await state.store.save(cleaned); } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
    await loadLatest();
    document.querySelectorAll('dialog').forEach((el) => el.close());
    render();
    throw new Error('Someone changed the schedule on another device or window. The latest version is showing now, so please make your change again.');
  }
  state.data = cleaned;
  render();
  if (message) toast(message);
});
let lastTask = Promise.resolve();
/** Saving and refreshing take turns, so a refresh can never slip in halfway through a save. */
function oneAtATime(task) {
  const result = lastTask.then(task);
  lastTask = result.catch(() => {});
  return result;
}
/** Uses a new Store each time, so the data on screen always matches the version that Store checks against. */
async function loadLatest(isStillWanted = () => true) {
  const store = new Store(state.folder);
  const data = await store.load();
  if (isStillWanted()) Object.assign(state, { store, data: data ?? cleanData(null) });
}
const isEditing = () => Boolean(document.querySelector('dialog'));
/** Coming back to the page shows changes made on another device. Never while something is being edited. */
document.addEventListener('visibilitychange', guard(async () => {
  const wanted = () => state.drive && !state.drive.expired && !document.hidden && !isEditing();
  if (!wanted()) return;
  await oneAtATime(async () => {
    if (!wanted()) return;
    await loadLatest(() => !isEditing());
    if (!isEditing()) render();
  });
}));

// ---------- Start ----------
async function openFolder(folder) {
  state.folder = folder;
  await loadLatest();
  if (!state.data.groomers.length) state.tab = 'groomers';
  render();
}
async function start() {
  if (isDemo) {
    await openFolder(await navigator.storage.getDirectory());
    return;
  }
  const folder = canUseFolders() ? await rememberedFolder() : null;
  if (folder && !usesDrive() && await hasAccess(folder)) {
    try { await openFolder(folder); return; } catch (error) { toast(error.message, true); }
  }
  chooseStorage(folder);
}

const STORAGE_KEY = 'trail-groomer-storage';
const usesDrive = () => GOOGLE_CLIENT_ID !== '' && localStorage.getItem(STORAGE_KEY) === 'drive';
function chooseStorage(folder) {
  if (!GOOGLE_CLIENT_ID && !canUseFolders()) {
    welcome('Please open this page in Chrome or Edge. Safari and Firefox can\'t save to a folder on your computer.');
    return;
  }
  const useFolder = async (picked) => {
    await openFolder(picked);
    localStorage.removeItem(STORAGE_KEY);
  };
  const google = GOOGLE_CLIENT_ID && button('Sign in with Google', guard(openDrive), usesDrive() || !folder ? 'primary' : '');
  const reopen = folder && button(`Open "${folder.name}"`, guard(async () => {
    if (await hasAccess(folder, true)) await useFolder(folder);
    else toast('The browser needs permission to use that folder.', true);
  }), usesDrive() ? '' : 'primary');
  const choose = canUseFolders() && button(folder ? 'Use a different folder' : 'Choose a folder',
    guard(async () => useFolder(await pickFolder())), folder || google ? '' : 'primary');
  if (google) loadGoogle().catch((error) => toast(error.message, true));
  welcome(usesDrive() ? 'Welcome back. Sign in to open your schedule.'
    : folder ? 'Welcome back. The browser needs your OK to open the folder again.'
      : 'Choose where to keep the people, schedule, hours, and waivers.', ...(usesDrive() ? [google, reopen, choose] : [reopen, google, choose]));
  if (google) {
    main.firstChild.append(h('p', { className: 'muted' }, 'Google Drive works on phones and computers. The scheduler can only see files it created, not the rest of your Drive.'));
  }
}
function welcome(message, ...actions) {
  nav.hidden = true;
  main.replaceChildren(h('section', { className: 'welcome' }, h('h1', {}, 'Trail Groomer Scheduler'),
    h('p', { role: 'status' }, message), h('div', { className: 'row' }, actions),
    canUseFolders() && h('p', { className: 'muted' }, 'With a folder, everything stays on this computer and nothing is uploaded.')));
}

// ---------- Google Drive ----------
const askToReconnect = (drive) => new Promise((resolve, reject) => {
  dialog({
    title: 'Reconnect to Google Drive', submit: 'Reconnect',
    body: h('p', {}, 'Google signs the scheduler out after about an hour. Reconnect to keep going. Nothing you typed is lost.'),
    onSubmit: async () => { await drive.signIn(); resolve(); },
  }).addEventListener('close', () => reject(new Error('Not saved: the scheduler is not connected to Google Drive.')));
});
async function openDrive() {
  const drive = new Drive({ signIn: () => googleSignIn(GOOGLE_CLIENT_ID), askToReconnect });
  await drive.signIn();
  welcome('Opening your Google Drive…');
  try {
    const folder = await drive.openFolder();
    const finish = async () => {
      state.drive = drive;
      await openFolder(folder);
      localStorage.setItem(STORAGE_KEY, 'drive');
    };
    if (await new Store(folder).load()) await finish();
    else firstDriveUse(folder, finish);
  } catch (error) {
    state.drive = null;
    await leaveStorage();
    throw error;
  }
}
/** Nothing is in Drive yet: bring over the folder on this computer, or start empty. */
function firstDriveUse(folder, finish) {
  const copy = canUseFolders() && button('Copy my folder to Drive', guard(async () => {
    const source = await pickFolderToCopy();
    try { await copyFolder(source, folder, (message) => welcome(message)); } catch (error) {
      firstDriveUse(folder, finish);
      throw error;
    }
    await finish();
    toast('Copied to Google Drive. The folder on this computer was not changed and will no longer be updated.');
  }), 'primary');
  welcome(copy ? 'You\'re signed in, and there is no schedule in this Google Drive yet. Copy the folder you\'ve been using, or start with an empty schedule.'
    : 'You\'re signed in, and there is no schedule in this Google Drive yet. To bring over an existing schedule, sign in on the computer that has it first.',
  copy, button('Start empty', guard(finish)));
}
async function leaveStorage() {
  Object.assign(state, { drive: null, store: null, folder: null, data: cleanData(null) });
  chooseStorage(canUseFolders() ? await rememberedFolder() : null);
}

function render() {
  nav.hidden = false;
  nav.replaceChildren(...[h('strong', {}, 'Trail Groomer Scheduler'),
    ...[['schedule', 'Calendar'], ['groomers', 'People'], ['hours', 'Hours']].map(([key, label]) => h('button', {
      type: 'button', className: 'tab', 'aria-current': state.tab === key ? 'page' : null,
      onclick: () => { state.tab = key; render(); },
    }, label)),
    isDemo && badge('Demo: practice data only', 'warn'),
    h('span', { className: 'spacer' }),
    state.drive ? button('Sign out', guard(leaveStorage), 'link')
      : GOOGLE_CLIENT_ID !== '' && !isDemo && button('Use Google Drive', guard(leaveStorage), 'link')].filter(Boolean));
  const view = { schedule: calendarView, groomers: groomersView, hours: hoursView }[state.tab];
  main.replaceChildren(...view().filter(Boolean));
}

// ---------- Calendar ----------
/** The month page. Each season supplies its own buttons, summary, day boxes, and footer. */
function calendarView() {
  const people = byId();
  const dates = monthDates(state.month);
  const { title, actions, summary, cell, footer } = (state.season === 'winter' ? winterMonth : summerMonth)(dates, people);
  const move = (n) => () => { state.month = shiftMonth(state.month, n); render(); };
  return [
    h('div', { className: 'toolbar no-print' },
      button('‹', move(-1), 'icon'), h('h1', {}, monthLabel(state.month)), button('›', move(1), 'icon'),
      h('div', { className: 'toggle', role: 'group', 'aria-label': 'Season' }, Object.entries(SEASONS).map(([key, label]) => h('button', {
        type: 'button', 'aria-pressed': String(state.season === key), onclick: () => { state.season = key; render(); },
      }, label))),
      h('span', { className: 'spacer' }), actions),
    h('h1', { className: 'print-only' }, `${title}: ${monthLabel(state.month)}`),
    summary && h('div', { className: 'summary no-print' }, summary),
    h('div', { className: 'calendar' },
      DAY_NAMES.map((n) => h('div', { className: 'dow' }, n)),
      Array.from({ length: weekday(dates[0]) }, () => h('div', { className: 'blank' })),
      dates.map(cell)),
    footer,
  ];
}
const printButton = () => button('Print', () => window.print());

function winterMonth(dates, people) {
  // Past days can't be fixed, so they are not flagged when someone becomes always-on later.
  const issues = new Map(dates.map((d) => [d, dayIssues(d, dayOf(d), people)
    .filter((i) => i.type !== 'always' || d >= today())]));
  const started = dates.some((d) => dayOf(d).people.length);
  const count = (type) => dates.filter((d) => issues.get(d).some((i) => i.type === type)).length;
  const unsigned = new Set(dates.flatMap((d) => issues.get(d).filter((i) => i.type === 'waiver').map((i) => i.id)));
  return {
    title: 'Trail Grooming',
    actions: [button('Clear', guard(clearMonth)), printButton(),
      button(started ? 'Re-fill month' : 'Auto-fill month', guard(fillMonth), 'primary')],
    summary: started && [
      count('gap') ? badge(`${plural(count('gap'), 'day')} short of ${CREW_SIZE} people`, 'bad') : badge('Every day is covered', 'good'),
      count('conflict') > 0 && badge(`${plural(count('conflict'), 'day')} with someone unavailable`, 'bad'),
      count('always') > 0 && badge(`${plural(count('always'), 'day')} missing an always-on person`, 'bad'),
      unsigned.size > 0 && badge(`${plural(unsigned.size, 'scheduled groomer')} with missing or expired waivers`, 'warn')],
    cell: (d) => dayCell(d, dayOf(d), issues.get(d), people, started),
    footer: started && shiftCounts(dates, people),
  };
}

function summerMonth(dates, people) {
  const entries = dates.flatMap((d) => hoursOn(state.data.hours, d, 'summer').map((e) => ({ ...e, date: d })));
  const waiting = entries.filter((e) => !e.hours && e.date <= today()).length;
  return {
    title: 'Summer Trail Work',
    actions: [printButton()],
    summary: [badge(`${formatHours(entries.reduce((sum, e) => sum + (e.hours ?? 0), 0))} this month`, 'good'),
      waiting > 0 && badge(`Hours still needed: ${waiting}`, 'warn'),
      h('span', { className: 'muted' }, 'Click a day to add people and hours.')],
    cell: (d) => summerCell(d, people),
  };
}
function summerCell(date, people) {
  return h('button', {
    type: 'button', onclick: () => editSummerDay(date), className: `day${date === today() ? ' today' : ''}`,
    'aria-label': `Edit ${dateLabel(date)}`,
  }, h('span', { className: 'day-head' }, h('b', {}, Number(date.slice(8)))),
  hoursOn(state.data.hours, date, 'summer').map(({ id, hours }) => {
    const waiver = waiverProblem(people.get(id), date);
    return h('span', { className: 'person' }, people.get(id).name, hours && h('span', { className: 'muted' }, ` ${formatHours(hours)}`),
      !hours && date <= today() && h('span', { className: 'flag no-print' }, 'Needs hours'),
      waiver && h('span', { className: 'flag no-print' }, `⚠ ${waiver}`));
  }));
}
function editSummerDay(date) {
  const editor = hoursEditor(date, 'summer');
  dialog({
    title: `${dateLabel(date)}: summer trail work`,
    body: [editor.el, h('p', { className: 'muted' }, 'Leave hours blank if you don\'t know them yet. New volunteers can be added on the People page.')],
    onSubmit: () => {
      const entries = editor.read();
      return commit((data) => setHours(data.hours, date, 'summer', entries), 'Hours saved.');
    },
  });
}
/** Rows of person + hours for one day. `suggested` ids get a blank row when nothing is logged for them. */
function hoursEditor(date, season, suggested = []) {
  const logged = hoursOn(state.data.hours, date, season);
  const groups = [[`${SEASONS[season]} volunteers`, true], ['Others', false]].map(([group, match]) => ({
    group, items: sorted().filter((g) => worksIn(g, season) === match).map((g) => [g.id, g.name]),
  }));
  const rows = h('div', {});
  const add = ({ id = '', hours = null } = {}) => {
    const row = h('div', { className: 'row' },
      select([['', 'Choose a person'], ...groups], id, { 'aria-label': 'Person' }),
      h('input', { type: 'number', min: 0.25, max: 24, step: 0.25, value: hours ?? '', placeholder: 'Hours', 'aria-label': 'Hours worked' }),
      button('Remove', () => row.remove(), 'link'));
    rows.append(row);
  };
  logged.forEach(add);
  suggested.filter((id) => !logged.some((e) => e.id === id)).forEach((id) => add({ id }));
  if (!rows.children.length) add();
  return {
    el: h('fieldset', { className: 'hours' }, h('legend', {}, 'Hours worked'), rows, button('Add person', () => add())),
    read: () => {
      const entries = [...rows.children].map((row) => ({
        id: row.querySelector('select').value, hours: Number(row.querySelector('input').value) || null,
      })).filter((e) => e.id || e.hours);
      if (entries.some((e) => !e.id)) throw new Error('Choose a person for each row that has hours.');
      if (new Set(entries.map((e) => e.id)).size < entries.length) throw new Error('Someone is listed twice in the hours.');
      if (date > today() && entries.some((e) => e.hours)) throw new Error('That day hasn\'t happened yet, so leave the hours blank.');
      return entries;
    },
  };
}

function dayCell(date, day, issues, people, started) {
  const has = (type, id) => issues.find((i) => i.type === type && i.id === id);
  const gap = issues.find((i) => i.type === 'gap');
  const logged = hoursOn(state.data.hours, date, 'winter');
  const worked = (id) => logged.find((e) => e.id === id)?.hours;
  const helpers = logged.filter((e) => e.hours && (day.closed || !day.people.some((p) => p.id === e.id)));
  return h('button', {
    type: 'button', onclick: () => editDay(date),
    className: ['day', date === today() && 'today', day.closed && 'closed', started && gap && 'short'].filter(Boolean).join(' '),
    'aria-label': `Edit ${dateLabel(date)}`,
  },
  h('span', { className: 'day-head' }, h('b', {}, Number(date.slice(8))),
    !day.closed && day.people.length > 0 && day.period && h('span', { className: 'period' }, PERIODS[day.period])),
  day.closed ? h('span', { className: 'muted' }, 'No grooming') : day.people.map(({ id, locked }) => h('span', {
    className: `person${has('conflict', id) ? ' conflict' : ''}`,
  }, people.get(id)?.name,
  worked(id) && h('span', { className: 'muted no-print' }, ` ${formatHours(worked(id))}`),
  locked && h('span', { className: 'no-print', title: 'Locked' }, ' 🔒'),
  has('conflict', id) && h('span', { className: 'flag no-print' }, 'Not available'),
  has('waiver', id) && h('span', { className: 'flag no-print' }, `⚠ ${has('waiver', id).text}`))),
  helpers.map((e) => h('span', { className: 'muted no-print' }, `+ ${people.get(e.id).name} ${formatHours(e.hours)}`)),
  started && gap && h('span', { className: 'gap' }, gap.text),
  started && issues.filter((i) => i.type === 'always').map((i) => h('span', { className: 'gap no-print' }, `⚠ ${i.text}`)),
  day.note && h('span', { className: 'note' }, day.note));
}
function shiftCounts(dates, people) {
  const counts = countShifts(state.data.days, dates);
  const rows = [...people.values()].filter((g) => (g.status === 'regular' && worksIn(g, 'winter')) || counts.has(g.id))
    .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  const belowMin = (g) => {
    const weeks = weeksBelowMin(g, state.data.days, state.month, today());
    return weeks > 0 && h('span', { className: 'flag' }, `⚠ Under ${g.minPerWeek} a week in ${weeks} week${weeks === 1 ? '' : 's'}`);
  };
  return h('section', { className: 'counts no-print' }, h('h2', {}, 'Shifts this month'),
    h('ul', {}, rows.map((g) => h('li', {}, h('span', {}, g.name, belowMin(g)), h('b', {}, counts.get(g.id) ?? 0)))));
}

async function fillMonth() {
  if (!state.data.groomers.some((g) => g.status === 'regular' && hasAvailability(g))) {
    throw new Error('Add groomers and the days they can work first.');
  }
  const { month } = state;
  if (month < today().slice(0, 7)) throw new Error('That month is over, so it was left as is.');
  await commit((data) => Object.assign(data.days, autoFill({ groomers: data.groomers, days: data.days, month, from: today() })),
    'Schedule filled. Past days and locked people were kept.');
}
function clearMonth() {
  dialog({
    title: `Clear ${monthLabel(state.month)}?`, submit: 'Clear month',
    body: h('p', {}, 'This removes everyone from this month, including locked people, notes, and no-grooming days. Hours worked are kept.'),
    onSubmit: () => commit((data) => monthDates(state.month).forEach((d) => delete data.days[d]), 'Month cleared.'),
  });
}

function editDay(date) {
  const day = dayOf(date);
  const groups = { free: [], sub: [], no: [] };
  for (const g of sorted()) {
    if (!worksIn(g, 'winter') && !day.people.some((p) => p.id === g.id)) continue;
    const key = !isAvailable(g, date) ? 'no' : g.status === 'substitute' ? 'sub' : 'free';
    const when = Object.keys(PERIODS).filter((p) => isAvailable(g, date, p)).map((p) => PERIODS[p].toLowerCase());
    groups[key].push([g.id, `${g.name}${key !== 'no' && when.length === 1 ? ` (${when[0]} only)` : ''}${isAlwaysOn(g, date) ? ' ★ always on' : ''}${waiverProblem(g, date) ? ` ⚠ ${waiverProblem(g, date)}` : ''}`]);
  }
  const slots = Array.from({ length: CREW_SIZE }, (_, i) => {
    const current = day.people[i];
    const lock = check('Lock', { checked: current?.locked ?? false });
    const who = select([['', 'Nobody'], { group: 'Available', items: groups.free },
      { group: 'Substitutes', items: groups.sub }, { group: 'Not available', items: groups.no }], current?.id ?? '',
    { onchange: () => { lock.firstChild.checked = who.value !== ''; } });
    return { who, lock };
  });
  const period = select([['', 'Choose for me'], ...Object.entries(PERIODS)], day.periodLocked ? day.period : '');
  const logged = hoursOn(state.data.hours, date, 'winter');
  const hours = (date <= today() || logged.length > 0) && hoursEditor(date, 'winter', day.people.map((p) => p.id));
  const closed = check('No grooming this day', { checked: day.closed });
  const note = h('input', { value: day.note, maxLength: 200 });
  dialog({
    title: dateLabel(date),
    body: [slots.map(({ who, lock }, i) => h('div', { className: 'slot' }, field(`Groomer ${i + 1}`, who), lock)),
      h('p', { className: 'muted' }, 'Locked people stay put when you re-fill the month.'),
      field('Time of day', period), field('Note (prints on the calendar)', note), closed, hours && hours.el],
    onSubmit: () => {
      const people = slots.filter((s) => s.who.value).map((s) => ({ id: s.who.value, locked: s.lock.firstChild.checked }));
      if (people.length > 1 && new Set(people.map((p) => p.id)).size < people.length) {
        toast('Pick two different people.', true);
        return false;
      }
      const worked = hours && hours.read().filter((e) => e.hours);
      const all = byId();
      const works = (p) => people.every(({ id }) => isAvailable(all.get(id), date, p));
      const automatic = [day.period, 'pm', 'am'].find((p) => p && works(p)) ?? day.period ?? 'pm';
      return commit((data) => {
        data.days[date] = {
          people, note: note.value.trim(), closed: closed.firstChild.checked,
          period: period.value || automatic, periodLocked: Boolean(period.value),
        };
        if (worked) setHours(data.hours, date, 'winter', worked);
      });
    },
  });
}

// ---------- Hours ----------
function hoursView() {
  const people = byId();
  const totals = yearTotals(state.data.hours, state.year);
  const rows = [...totals].sort(([a, x], [b, y]) => y.total - x.total || people.get(a).name.localeCompare(people.get(b).name));
  const columns = [...Object.keys(SEASONS), 'total'];
  const cells = (row) => columns.map((key) => h('td', {}, row[key] ? formatHours(row[key]) : '–'));
  const everyone = Object.fromEntries(columns.map((key) => [key, rows.reduce((sum, [, row]) => sum + row[key], 0)]));
  const move = (n) => () => { state.year += n; render(); };
  return [
    h('div', { className: 'toolbar no-print' }, button('‹', move(-1), 'icon'), h('h1', {}, `Volunteer hours ${state.year}`),
      button('›', move(1), 'icon'), h('span', { className: 'spacer' }), printButton()),
    h('h1', { className: 'print-only' }, `Volunteer hours ${state.year}`),
    rows.length === 0
      ? h('p', { className: 'empty' }, `No hours for ${state.year} yet. Click a day on the calendar to add some.`)
      : h('div', { className: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Name', ...Object.values(SEASONS), 'Total'].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows.map(([id, row]) => h('tr', {}, h('td', {}, h('b', {}, people.get(id).name)), cells(row)))),
        h('tfoot', {}, h('tr', {}, h('th', {}, 'Everyone'), cells(everyone))))),
    h('p', { className: 'muted' }, 'January through December, by the day the work was done.'),
  ];
}

// ---------- People ----------
function describeDays(g) {
  if (!worksIn(g, 'winter')) return '–';
  if (!hasAvailability(g)) return g.status === 'substitute' ? 'Any day, when asked' : 'No days set';
  const label = (d) => (d.am && d.pm ? 'any time' : d.am ? 'mornings' : d.pm ? 'evenings' : '');
  const groups = new Map();
  [1, 2, 3, 4, 5, 6, 0].forEach((i) => {
    const key = label(g.days[i]);
    if (key) groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  return [...groups].map(([key, days]) => `${days.length === 7 ? 'Every day' : days.map((i) => DAY_NAMES[i]).join(', ')} ${key}`).join('; ');
}
function describeLimits({ minPerWeek: min, maxPerWeek: max }) {
  if (!min && !max) return '';
  const range = min && max ? (min === max ? `${min}` : `${min} to ${max}`) : min ? `At least ${min}` : `Up to ${max}`;
  return `${range} day${(max ?? min) === 1 ? '' : 's'} a week`;
}
function describeOff(g) {
  const upcoming = g.off.filter((r) => r.to >= today());
  return upcoming.map((r) => (r.from === r.to ? dateLabel(r.from)
    : r.from <= today() ? `Until ${dateLabel(r.to)}` : `${dateLabel(r.from)} to ${dateLabel(r.to)}`)).join('; ');
}
const seasonBadges = (g) => Object.entries(SEASONS).filter(([key]) => worksIn(g, key)).map(([, label]) => badge(label, 'plain'));
function groomersView() {
  const people = sorted();
  const review = people.filter((g) => g.needsReview).length;
  const unsigned = people.filter((g) => waiverProblem(g, today())).length;
  const expiring = people.filter((g) => g.waivers.some((w) => waiverState(w, today()) === 'soon')).length;
  const openEditor = (g) => () => editGroomer(g);
  return [
    h('div', { className: 'toolbar' }, h('h1', {}, 'People'), h('span', { className: 'spacer' }),
      button('Import sheet', importSheet, people.length ? '' : 'primary'), button('Add person', openEditor(null))),
    people.length === 0
      ? h('p', { className: 'empty' }, 'No one here yet. Import the contact list (.xlsx or .csv) to get started.')
      : [h('div', { className: 'summary' },
        review > 0 && badge(`${review} to check after import`, 'warn'),
        unsigned > 0 ? badge(`${unsigned} with missing or expired waivers`, 'warn') : badge('All waivers signed', 'good'),
        expiring > 0 && badge(`${expiring} with waivers expiring soon`, 'warn')),
      h('div', { className: 'table people' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Name', 'Contact', 'Can groom', 'Dates off', 'Waivers', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, people.map((g) => h('tr', {},
          h('td', {}, h('b', {}, g.name), seasonBadges(g), worksIn(g, 'winter') && g.status !== 'regular' && badge(STATUSES[g.status], 'plain'), g.needsReview && badge('Check', 'warn')),
          h('td', {}, g.phone, h('br'), h('span', { className: 'muted' }, g.email)),
          h('td', {}, describeDays(g), describeLimits(g) && h('div', {}, describeLimits(g)), g.always.length > 0 && h('div', {}, h('b', {}, `Always on ${g.always.map((i) => DAY_NAMES[i]).join(', ')}`)),
            g.notes && h('div', { className: 'muted' }, `“${g.notes}”`)),
          h('td', {}, describeOff(g) || '–'),
          h('td', {}, g.waivers.map((w, i) => h('div', { className: 'waiver' },
            waiverBadge(w, i),
            w.file && viewButton(w, i, 'View')))),
          h('td', {}, button('Edit', openEditor(g)))))))),
      ],
  ].flat();
}

function waiverBadge(w, i) {
  const state = waiverState(w, today());
  const label = {
    missing: `⚠ ${WAIVERS[i]} not signed`,
    expired: `⚠ ${WAIVERS[i]} expired ${w.expiresOn}`,
    soon: `⚠ ${WAIVERS[i]} expires ${w.expiresOn}`,
    good: `✓ ${WAIVERS[i]}${w.expiresOn ? ` until ${w.expiresOn}` : w.signedOn ? ` ${w.signedOn}` : ''}`,
  }[state];
  return badge(label, state === 'good' ? 'good' : 'warn');
}
const viewButton = (waiver, i, label) => h('button', {
  type: 'button', className: 'link', 'aria-label': `View ${WAIVERS[i]}`, onclick: guard(() => viewWaiver(waiver)),
}, label);
async function viewWaiver(waiver) {
  if (state.drive?.expired) {
    await state.drive.reconnect();
    toast('Reconnected. Tap View again.');
    return;
  }
  const tab = window.open('', '_blank'); // opened before waiting, so it is not blocked as a pop-up
  try {
    const url = URL.createObjectURL(await state.store.openWaiver(waiver.file));
    if (tab) tab.location = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) { tab?.close(); throw error; }
}

function offEditor(ranges) {
  const rows = h('div', {});
  const add = (range = {}) => {
    const row = h('div', { className: 'row off' },
      h('input', { type: 'date', value: range.from ?? '', 'aria-label': 'First day off' }), 'to',
      h('input', { type: 'date', value: range.to ?? '', 'aria-label': 'Last day off' }),
      button('Remove', () => row.remove(), 'link'));
    rows.append(row);
  };
  ranges.forEach(add);
  return {
    el: h('fieldset', {}, h('legend', {}, 'Dates they can\'t groom'), rows, button('Add dates', () => add())),
    read: () => [...rows.children].map((row) => [...row.querySelectorAll('input')].map((i) => i.value))
      .filter(([from, to]) => from || to).map(([from, to]) => ({ from: from || to, to: to || from })),
  };
}

function editGroomer(existing) {
  const g = existing ?? cleanGroomer({ seasons: [state.season] });
  const input = (key, props = {}) => h('input', { value: g[key] ?? '', ...props });
  const inputs = {
    name: input('name', { required: true, maxLength: 100 }), phone: input('phone', { type: 'tel' }),
    email: input('email', { type: 'email' }), emergency: input('emergency'),
    notes: h('textarea', { value: g.notes, rows: 2, maxLength: 1000 }),
  };
  const status = select(Object.entries(STATUSES), g.status);
  const winterOnly = h('div', {});
  const showWinter = () => { winterOnly.hidden = !seasons.winter.firstChild.checked; };
  const seasons = Object.fromEntries(Object.entries(SEASONS).map(([key, label]) => [key,
    check(key === 'winter' ? `${label} grooming` : `${label} trail work`, { checked: worksIn(g, key), onchange: () => showWinter() })]));
  const limit = (key, max, placeholder = 'No limit') => input(key, { type: 'number', min: 1, max, placeholder });
  const limits = { minPerWeek: limit('minPerWeek', 7, 'No minimum'), maxPerWeek: limit('maxPerWeek', 7), maxPerMonth: limit('maxPerMonth', 31) };
  const grid = g.days.map((d, i) => ({
    am: h('input', { type: 'checkbox', checked: d.am, 'aria-label': `${DAY_NAMES[i]} morning` }),
    pm: h('input', { type: 'checkbox', checked: d.pm, 'aria-label': `${DAY_NAMES[i]} evening` }),
    prefer: h('input', { type: 'checkbox', checked: g.preferred.includes(i), 'aria-label': `${DAY_NAMES[i]} preferred` }),
    always: h('input', { type: 'checkbox', checked: g.always.includes(i), 'aria-label': `${DAY_NAMES[i]} always on` }),
  }));
  const gridRow = (label, key) => h('tr', {}, h('th', {}, label), grid.map((d) => h('td', {}, d[key])));
  const off = offEditor(g.off);
  const waivers = g.waivers.map((w) => ({
    signedOn: h('input', { type: 'date', value: w.signedOn ?? '' }),
    expiresOn: h('input', { type: 'date', value: w.expiresOn ?? '' }),
    upload: h('input', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg' }),
  }));

  winterOnly.append(field('Winter status', status),
    h('fieldset', {}, h('legend', {}, 'When they can groom'), h('table', { className: 'week' },
      h('tr', {}, h('td'), DAY_NAMES.map((n) => h('th', {}, n))),
      gridRow('Morning', 'am'), gridRow('Evening', 'pm'), gridRow('Prefers', 'prefer'), gridRow('Always on', 'always')),
    h('p', { className: 'muted' }, '"Always on" puts them on that day every week, such as for inspections, even past the limits below.'),
    h('div', { className: 'grid' }, field('Days a week, at least', limits.minPerWeek), field('Days a week, at most', limits.maxPerWeek),
      field('Days a month, at most', limits.maxPerMonth))),
    off.el);
  showWinter();

  dialog({
    title: existing ? g.name : 'Add person',
    body: [
      h('div', { className: 'grid' }, field('Name', inputs.name), field('Phone', inputs.phone),
        field('Email', inputs.email), field('Emergency contact', inputs.emergency)),
      field('Notes', inputs.notes),
      h('fieldset', {}, h('legend', {}, 'Which work do they do?'), h('div', { className: 'row' }, Object.values(seasons))),
      winterOnly,
      waivers.map(({ signedOn, expiresOn, upload }, i) => h('fieldset', {}, h('legend', {}, WAIVERS[i]),
        h('div', { className: 'grid' }, field('Date signed', signedOn), field('Expires on', expiresOn, 'Leave blank if it doesn\'t expire'),
          field(g.waivers[i].file ? 'Replace file' : 'Attach signed copy', upload, 'PDF, JPG, or PNG')),
        g.waivers[i].file && viewButton(g.waivers[i], i, 'View current file'))),
    ],
    extra: existing ? [['Delete', () => confirmDelete(g), 'danger']] : [],
    onSubmit: async () => {
      const ranges = off.read();
      if (ranges.some((r) => !isIso(r.from) || !isIso(r.to) || r.from > r.to)) {
        toast('Check the dates off: the first day must come before the last.', true);
        return false;
      }
      const chosen = Object.keys(SEASONS).filter((key) => seasons[key].firstChild.checked);
      if (!chosen.length) throw new Error('Choose winter, summer, or both.');
      const next = { ...g, seasons: chosen, status: status.value, off: ranges, needsReview: false };
      for (const [key, el] of Object.entries(inputs)) next[key] = el.value.trim();
      if (!next.name) { toast('Enter a name.', true); return false; }
      for (const [key, el] of Object.entries(limits)) next[key] = el.value ? Number(el.value) : null;
      if (next.minPerWeek && next.maxPerWeek && next.minPerWeek > next.maxPerWeek) {
        toast('Days a week: "at least" can\'t be more than "at most".', true);
        return false;
      }
      next.days = grid.map((d) => ({ am: d.am.checked, pm: d.pm.checked }));
      const checkedDays = (key) => grid.flatMap((d, i) => (d[key].checked ? [i] : []));
      next.always = checkedDays('always');
      const anyDay = next.status === 'substitute' && !hasAvailability(next);
      const unavailable = next.always.filter((i) => worksIn(next, 'winter') && !anyDay && !next.days[i].am && !next.days[i].pm);
      if (unavailable.length) {
        toast(`Also check Morning or Evening for ${unavailable.map((i) => DAY_NAMES[i]).join(', ')}, since they are always on then.`, true);
        return false;
      }
      if (waivers.some((w) => w.signedOn.value && w.expiresOn.value && w.expiresOn.value < w.signedOn.value)) {
        toast('Check the waiver dates: a waiver can\'t expire before it was signed.', true);
        return false;
      }
      next.preferred = checkedDays('prefer');
      next.waivers = [];
      for (const [i, { signedOn, expiresOn, upload }] of waivers.entries()) {
        const [file] = upload.files;
        next.waivers.push({
          signedOn: signedOn.value || null,
          expiresOn: expiresOn.value || null,
          file: file ? await state.store.addWaiver(next, WAIVERS[i], file) : g.waivers[i].file,
        });
      }
      return commit((data) => {
        const at = data.groomers.findIndex((x) => x.id === next.id);
        if (at < 0) data.groomers.push(next); else data.groomers[at] = next;
      }, `${next.name} saved.`);
    },
  });
}
function confirmDelete(g) {
  dialog({
    title: `Delete ${g.name}?`, submit: 'Delete',
    body: h('p', {}, 'This also removes them from every schedule and deletes their volunteer hours. To keep the history, set their winter status to Out instead. Their waiver files stay in the waivers folder.'),
    onSubmit: () => commit((data) => {
      data.groomers = data.groomers.filter((x) => x.id !== g.id);
    }, `${g.name} deleted.`),
  });
}

function importSheet() {
  const file = h('input', { type: 'file', accept: '.xlsx,.csv', required: true });
  const season = h('input', { type: 'number', value: seasonOf(today()), min: 2000, max: 2100, required: true });
  const picker = h('div', {});
  const status = h('p', { className: 'muted', role: 'status' });
  let sheets = [];
  let tab = null;
  const found = () => {
    const names = new Set(state.data.groomers.map((g) => g.name.toLowerCase()));
    const all = sheets.length ? rowsToGroomers(sheets[Number(tab.value)].rows, Number(season.value)) : [];
    return { all, fresh: all.filter((g) => !names.has(g.name.toLowerCase()) && names.add(g.name.toLowerCase())) };
  };
  const refresh = () => {
    const { all, fresh } = found();
    status.textContent = `${fresh.length} new groomers to add.${all.length > fresh.length ? ` ${all.length - fresh.length} already in your list will be left alone.` : ''}`;
  };
  file.addEventListener('change', guard(async () => {
    sheets = [];
    picker.replaceChildren();
    status.textContent = '';
    if (!file.files[0]) return;
    sheets = await readSheets(file.files[0]);
    if (!sheets.length) throw new Error('No groomers found. The sheet needs a heading row with "Groomer" and "Availability".');
    tab = select(sheets.map((s, i) => [String(i), s.name]), '0', { onchange: refresh });
    picker.replaceChildren(field('Which tab?', tab, 'Pick the list for this season.'));
    refresh();
  }));
  season.addEventListener('change', () => { if (sheets.length) refresh(); });
  dialog({
    title: 'Import contact list', submit: 'Import',
    body: [field('Excel or CSV file', file), picker,
      field('Season starts in', season, 'For winter 2026–27, enter 2026. This sets the year for dates like "3/7-9".'), status],
    onSubmit: async () => {
      if (!sheets.length) return false;
      const { fresh } = found();
      await commit((data) => data.groomers.push(...fresh), `${fresh.length} groomers added. Check each one's days before scheduling.`);
      return true;
    },
  });
}

guard(start)();
