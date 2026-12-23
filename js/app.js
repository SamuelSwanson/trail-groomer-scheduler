import { DAY_NAMES, dateLabel, isIso, monthDates, monthLabel, seasonOf, shiftMonth, today, weekday } from './dates.js';
import { CREW_SIZE, PERIODS, STATUSES, WAIVERS, cleanData, cleanDay, cleanGroomer, hasAvailability, isAlwaysOn, waiverProblem, waiverState } from './model.js';
import { autoFill, countShifts, dayIssues, isAvailable, weeksBelowMin } from './scheduler.js';
import { readSheets, rowsToGroomers } from './sheet.js';
import { Store, canUseFolders, hasAccess, pickFolder, rememberedFolder } from './store.js';
import { badge, button, check, dialog, field, guard, h, select, toast } from './ui.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const isDemo = new URLSearchParams(location.search).has('demo');
const state = { store: null, data: cleanData(null), month: today().slice(0, 7), tab: 'schedule' };

const byId = () => new Map(state.data.groomers.map((g) => [g.id, g]));
const sorted = () => [...state.data.groomers].sort((a, b) => a.name.localeCompare(b.name));
const dayOf = (date) => cleanDay(state.data.days[date]);

/** Saves first and only then shows the change, so the screen never claims something that was not saved. */
async function commit(change, message) {
  const next = structuredClone(state.data);
  change(next);
  const cleaned = cleanData(next);
  await state.store.save(cleaned);
  state.data = cleaned;
  render();
  if (message) toast(message);
}

// ---------- Start ----------
async function openFolder(folder) {
  const store = new Store(folder);
  const data = await store.load();
  Object.assign(state, { store, data: data ?? cleanData(null) });
  if (!state.data.groomers.length) state.tab = 'groomers';
  render();
}
async function start() {
  if (isDemo) {
    await openFolder(await navigator.storage.getDirectory());
    return;
  }
  if (!canUseFolders()) {
    welcome('Please open this page in Chrome or Edge. Safari and Firefox can\'t save to a folder on your computer.');
    return;
  }
  const folder = await rememberedFolder();
  if (folder && await hasAccess(folder)) {
    try { await openFolder(folder); return; } catch (error) { toast(error.message, true); }
  }
  const choose = button(folder ? 'Use a different folder' : 'Choose a folder',
    guard(async () => openFolder(await pickFolder())), folder ? '' : 'primary');
  const reopen = folder && button(`Open "${folder.name}"`, guard(async () => {
    if (await hasAccess(folder, true)) await openFolder(folder);
    else toast('The browser needs permission to use that folder.', true);
  }), 'primary');
  welcome(folder ? 'Welcome back. The browser needs your OK to open the folder again.'
    : 'Pick a folder to keep the groomer list, schedule, and waivers in. An empty folder in Documents works well.', reopen, choose);
}
function welcome(message, ...actions) {
  nav.hidden = true;
  main.replaceChildren(h('section', { className: 'welcome' }, h('h1', {}, 'Trail Groomer Scheduler'),
    h('p', {}, message), h('div', { className: 'row' }, actions),
    h('p', { className: 'muted' }, 'Everything stays in that folder on this computer. Nothing is uploaded.')));
}

function render() {
  nav.hidden = false;
  nav.replaceChildren(h('strong', {}, 'Trail Groomer Scheduler'),
    ...[['schedule', 'Schedule'], ['groomers', 'Groomers']].map(([key, label]) => h('button', {
      type: 'button', className: 'tab', 'aria-current': state.tab === key ? 'page' : null,
      onclick: () => { state.tab = key; render(); },
    }, label)),
    isDemo && badge('Demo: practice data only', 'warn'));
  main.replaceChildren(...(state.tab === 'schedule' ? scheduleView() : groomersView()));
}

// ---------- Schedule ----------
function scheduleView() {
  const people = byId();
  const dates = monthDates(state.month);
  // Past days can't be fixed, so they are not flagged when someone becomes always-on later.
  const issues = new Map(dates.map((d) => [d, dayIssues(d, dayOf(d), people)
    .filter((i) => i.type !== 'always' || d >= today())]));
  const started = dates.some((d) => dayOf(d).people.length);
  const count = (type) => dates.filter((d) => issues.get(d).some((i) => i.type === type)).length;
  const unsigned = new Set(dates.flatMap((d) => issues.get(d).filter((i) => i.type === 'waiver').map((i) => i.id)));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const move = (n) => () => { state.month = shiftMonth(state.month, n); render(); };

  return [
    h('div', { className: 'toolbar no-print' },
      button('‹', move(-1), 'icon'), h('h1', {}, monthLabel(state.month)), button('›', move(1), 'icon'),
      h('span', { className: 'spacer' }),
      button('Clear', guard(clearMonth)),
      button('Print', () => window.print()),
      button(started ? 'Re-fill month' : 'Auto-fill month', guard(fillMonth), 'primary')),
    h('h1', { className: 'print-only' }, `Trail Grooming: ${monthLabel(state.month)}`),
    started && h('div', { className: 'summary no-print' },
      count('gap') ? badge(`${plural(count('gap'), 'day')} short of ${CREW_SIZE} people`, 'bad') : badge('Every day is covered', 'good'),
      count('conflict') > 0 && badge(`${plural(count('conflict'), 'day')} with someone unavailable`, 'bad'),
      count('always') > 0 && badge(`${plural(count('always'), 'day')} missing an always-on person`, 'bad'),
      unsigned.size > 0 && badge(`${plural(unsigned.size, 'scheduled groomer')} with missing or expired waivers`, 'warn')),
    h('div', { className: 'calendar' },
      DAY_NAMES.map((n) => h('div', { className: 'dow' }, n)),
      Array.from({ length: weekday(dates[0]) }, () => h('div', { className: 'blank' })),
      dates.map((d) => dayCell(d, dayOf(d), issues.get(d), people, started))),
    started && shiftCounts(dates, people),
  ];
}
function dayCell(date, day, issues, people, started) {
  const has = (type, id) => issues.find((i) => i.type === type && i.id === id);
  const gap = issues.find((i) => i.type === 'gap');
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
  locked && h('span', { className: 'no-print', title: 'Locked' }, ' 🔒'),
  has('conflict', id) && h('span', { className: 'flag no-print' }, 'Not available'),
  has('waiver', id) && h('span', { className: 'flag no-print' }, `⚠ ${has('waiver', id).text}`))),
  started && gap && h('span', { className: 'gap' }, gap.text),
  started && issues.filter((i) => i.type === 'always').map((i) => h('span', { className: 'gap no-print' }, `⚠ ${i.text}`)),
  day.note && h('span', { className: 'note' }, day.note));
}
function shiftCounts(dates, people) {
  const counts = countShifts(state.data.days, dates);
  const rows = [...people.values()].filter((g) => g.status === 'regular' || counts.has(g.id))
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
  const filled = autoFill({ groomers: state.data.groomers, days: state.data.days, month, from: today() });
  await commit((data) => Object.assign(data.days, filled), 'Schedule filled. Past days and locked people were kept.');
}
function clearMonth() {
  dialog({
    title: `Clear ${monthLabel(state.month)}?`, submit: 'Clear month',
    body: h('p', {}, 'This removes everyone from this month, including locked people, notes, and no-grooming days.'),
    onSubmit: () => commit((data) => monthDates(state.month).forEach((d) => delete data.days[d]), 'Month cleared.'),
  });
}

function editDay(date) {
  const day = dayOf(date);
  const groups = { free: [], sub: [], no: [] };
  for (const g of sorted()) {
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
  const closed = check('No grooming this day', { checked: day.closed });
  const note = h('input', { value: day.note, maxLength: 200 });
  dialog({
    title: dateLabel(date),
    body: [slots.map(({ who, lock }, i) => h('div', { className: 'slot' }, field(`Groomer ${i + 1}`, who), lock)),
      h('p', { className: 'muted' }, 'Locked people stay put when you re-fill the month.'),
      field('Time of day', period), field('Note (prints on the calendar)', note), closed],
    onSubmit: () => {
      const people = slots.filter((s) => s.who.value).map((s) => ({ id: s.who.value, locked: s.lock.firstChild.checked }));
      if (people.length > 1 && new Set(people.map((p) => p.id)).size < people.length) {
        toast('Pick two different people.', true);
        return false;
      }
      const all = byId();
      const works = (p) => people.every(({ id }) => isAvailable(all.get(id), date, p));
      const automatic = [day.period, 'pm', 'am'].find((p) => p && works(p)) ?? day.period ?? 'pm';
      return commit((data) => {
        data.days[date] = {
          people, note: note.value.trim(), closed: closed.firstChild.checked,
          period: period.value || automatic, periodLocked: Boolean(period.value),
        };
      });
    },
  });
}

// ---------- Groomers ----------
function describeDays(g) {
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
function groomersView() {
  const people = sorted();
  const review = people.filter((g) => g.needsReview).length;
  const unsigned = people.filter((g) => waiverProblem(g, today())).length;
  const expiring = people.filter((g) => g.waivers.some((w) => waiverState(w, today()) === 'soon')).length;
  const openEditor = (g) => () => editGroomer(g);
  return [
    h('div', { className: 'toolbar' }, h('h1', {}, 'Groomers'), h('span', { className: 'spacer' }),
      button('Import sheet', importSheet, people.length ? '' : 'primary'), button('Add groomer', openEditor(null))),
    people.length === 0
      ? h('p', { className: 'empty' }, 'No groomers yet. Import the contact list (.xlsx or .csv) to get started.')
      : [h('div', { className: 'summary' },
        review > 0 && badge(`${review} to check after import`, 'warn'),
        unsigned > 0 ? badge(`${unsigned} with missing or expired waivers`, 'warn') : badge('All waivers signed', 'good'),
        expiring > 0 && badge(`${expiring} with waivers expiring soon`, 'warn')),
      h('div', { className: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Groomer', 'Contact', 'Can groom', 'Dates off', 'Waivers', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, people.map((g) => h('tr', {},
          h('td', {}, h('b', {}, g.name), g.status !== 'regular' && badge(STATUSES[g.status], 'plain'), g.needsReview && badge('Check', 'warn')),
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
  const g = existing ?? cleanGroomer();
  const input = (key, props = {}) => h('input', { value: g[key] ?? '', ...props });
  const inputs = {
    name: input('name', { required: true, maxLength: 100 }), phone: input('phone', { type: 'tel' }),
    email: input('email', { type: 'email' }), emergency: input('emergency'),
    notes: h('textarea', { value: g.notes, rows: 2, maxLength: 1000 }),
  };
  const status = select(Object.entries(STATUSES), g.status);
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

  dialog({
    title: existing ? g.name : 'Add groomer',
    body: [
      h('div', { className: 'grid' }, field('Name', inputs.name), field('Status', status), field('Phone', inputs.phone),
        field('Email', inputs.email), field('Emergency contact', inputs.emergency)),
      field('Notes', inputs.notes),
      h('fieldset', {}, h('legend', {}, 'When they can groom'), h('table', { className: 'week' },
        h('tr', {}, h('td'), DAY_NAMES.map((n) => h('th', {}, n))),
        gridRow('Morning', 'am'), gridRow('Evening', 'pm'), gridRow('Prefers', 'prefer'), gridRow('Always on', 'always')),
      h('p', { className: 'muted' }, '"Always on" puts them on that day every week, such as for inspections, even past the limits below.'),
      h('div', { className: 'grid' }, field('Days a week, at least', limits.minPerWeek), field('Days a week, at most', limits.maxPerWeek),
        field('Days a month, at most', limits.maxPerMonth))),
      off.el,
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
      const next = { ...g, status: status.value, off: ranges, needsReview: false };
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
      const unavailable = next.always.filter((i) => !anyDay && !next.days[i].am && !next.days[i].pm);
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
    body: h('p', {}, 'This also removes them from every schedule, past and future. To keep the history, set their status to Out instead. Their waiver files stay in the waivers folder.'),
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
