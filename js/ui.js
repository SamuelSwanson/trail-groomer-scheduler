// Small helpers for building the page. Text is always set as text, never as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
export const button = (label, onclick, className = '') => h('button', { type: 'button', className, onclick }, label);
export const field = (label, control, hint) => h('label', { className: 'field' }, h('span', {}, label), control,
  hint && h('small', {}, hint));
export const check = (label, props) => h('label', { className: 'check' }, h('input', { type: 'checkbox', ...props }), label);
export const select = (options, value, props = {}) => {
  const option = ([key, label]) => h('option', { value: key, selected: key === value }, label);
  return h('select', props, options.map((o) => (o.group
    ? o.items.length > 0 && h('optgroup', { label: o.group }, o.items.map(option)) : option(o))));
};
export const badge = (text, type) => h('span', { className: `badge ${type}` }, text);

let toastTimer;
export function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = isError ? 'error' : '';
  // A popover that is re-shown sits above any open dialog.
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidePopover(); }, isError ? 9000 : 3500);
}
/** Runs an action and shows any failure instead of losing it. */
export const guard = (action) => async (...args) => {
  try { return await action(...args); } catch (error) {
    if (error.name !== 'AbortError') { console.error(error); toast(error.message, true); }
    return undefined;
  }
};

/** onSubmit may return false to keep the dialog open. */
export function dialog({ title, body, submit = 'Save', onSubmit, extra = [] }) {
  let busy = false;
  // Saving can take a moment online, so a second tap is ignored until the first one finishes.
  const run = (action) => guard(async () => {
    if (busy) return;
    busy = true;
    save.disabled = true;
    try { if (await action() !== false) el.close(); } finally { busy = false; save.disabled = false; }
  })();
  const save = h('button', { type: 'submit', className: 'primary' }, submit);
  const el = h('dialog', { onclose: () => el.remove() },
    h('form', { onsubmit: (event) => { event.preventDefault(); return run(onSubmit); } },
    h('h2', {}, title), h('div', { className: 'dialog-body' }, body),
    h('footer', {}, extra.map(([label, action, className]) => button(label, () => run(action), className)), h('span', { className: 'spacer' }),
    button('Cancel', () => el.close()), save)));
  document.body.append(el);
  el.showModal();
  return el;
}
