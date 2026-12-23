// Reads .xlsx and .csv files in the browser, keeping track of red text. No libraries needed.
import { parseAvailability } from './availability.js';
import { cleanGroomer } from './model.js';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PART = 50 * 1024 * 1024;

async function unzip(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('That is not an Excel (.xlsx) file.');
  const entries = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
    entries.set(name, {
      method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true),
      full: view.getUint32(at + 24, true), at: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name) => {
    const e = entries.get(name);
    if (!e) return null;
    if (e.full > MAX_PART) throw new Error('That spreadsheet is too large.');
    const begin = e.at + 30 + view.getUint16(e.at + 26, true) + view.getUint16(e.at + 28, true);
    let stream = new Blob([new Uint8Array(buffer, begin, e.size)]).stream();
    if (e.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const xml = await new Response(stream).text();
    return new DOMParser().parseFromString(xml, 'application/xml');
  };
}

const tags = (node, name) => (node ? [...node.getElementsByTagNameNS('*', name)] : []);
function isRed(font) {
  const rgb = tags(font, 'color')[0]?.getAttribute('rgb');
  if (!rgb) return false;
  const [r, g, b] = [rgb.slice(-6, -4), rgb.slice(-4, -2), rgb.slice(-2)].map((h) => parseInt(h, 16));
  return r > 170 && g < 100 && b < 100;
}
function readRuns(node) {
  const runs = tags(node, 'r');
  const join = (n) => tags(n, 't').map((t) => t.textContent).join('');
  // red: null means "use the cell's own font color".
  if (!runs.length) return [{ text: join(node), red: null }];
  return runs.map((r) => ({ text: join(r), red: tags(r, 'color').length ? isRed(r) : null }));
}
const columnOf = (ref) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(buffer) {
  const part = await unzip(buffer);
  const [workbook, rels, strings, styles] = await Promise.all(['xl/workbook.xml',
    'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml'].map(part));
  if (!workbook || !rels) throw new Error('That is not an Excel (.xlsx) file.');
  const shared = tags(strings, 'si').map(readRuns);
  const redFonts = tags(tags(styles, 'fonts')[0], 'font').map(isRed);
  const redStyles = tags(tags(styles, 'cellXfs')[0], 'xf')
    .map((xf) => redFonts[Number(xf.getAttribute('fontId'))] ?? false);
  const targets = new Map(tags(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));

  const sheets = [];
  for (const sheet of tags(workbook, 'sheet')) {
    const id = [...sheet.attributes].find((a) => a.localName === 'id')?.value;
    const target = targets.get(id) ?? '';
    const xml = await part(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    const rows = tags(xml, 'row').map((row) => {
      const cells = [];
      for (const c of tags(row, 'c')) {
        const value = tags(c, 'v')[0]?.textContent ?? '';
        const type = c.getAttribute('t');
        const runs = type === 's' ? shared[Number(value)] ?? []
          : type === 'inlineStr' ? readRuns(c) : [{ text: value, red: null }];
        const cellRed = redStyles[Number(c.getAttribute('s') ?? 0)] ?? false;
        cells[columnOf(c.getAttribute('r'))] = runs.map((r) => ({ text: r.text, red: r.red ?? cellRed }));
      }
      return cells;
    });
    sheets.push({ name: sheet.getAttribute('name'), rows });
  }
  return sheets;
}

export function parseCsv(source) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const endCell = () => { rows.at(-1).push([{ text: cell, red: false }]); cell = ''; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') endCell();
    else if (c === '\n') { endCell(); rows.push([]); } else if (c !== '\r') cell += c;
  }
  endCell();
  return rows;
}

const HEADERS = { name: /groomer|name/i, phone: /phone/i, email: /e-?mail/i, availability: /availab/i, emergency: /emergency/i };
const plain = (cell) => (cell ?? []).map((r) => r.text).join('').replace(/\s+/g, ' ').trim();
const colored = (cell, red) => (cell ?? []).filter((r) => r.red === red).map((r) => r.text).join(' ');

/** Turns sheet rows into groomers. Returns [] when there is no "Groomer" heading row. */
export function rowsToGroomers(rows, season) {
  const headerAt = rows.findIndex((r) => HEADERS.name.test(plain(r[0])) || r.some((c) => HEADERS.availability.test(plain(c))));
  if (headerAt < 0) return [];
  const columns = {};
  for (const [key, pattern] of Object.entries(HEADERS)) {
    columns[key] = rows[headerAt].findIndex((c) => pattern.test(plain(c)));
  }
  if (columns.name < 0) return [];
  return rows.slice(headerAt + 1).filter((r) => plain(r[columns.name])).map((r) => {
    const at = (key) => r[columns[key]];
    const cell = at('availability');
    return cleanGroomer({
      name: plain(at('name')), phone: plain(at('phone')), email: plain(at('email')),
      emergency: plain(at('emergency')), notes: plain(cell), needsReview: true,
      ...parseAvailability(colored(cell, false), colored(cell, true), season),
    });
  });
}

/** Returns [{ name, rows }] with one entry per tab that has any rows. */
export async function readSheets(file) {
  if (file.size > MAX_BYTES) throw new Error('That file is too large.');
  const sheets = /\.csv$/i.test(file.name)
    ? [{ name: file.name, rows: parseCsv(await file.text()) }]
    : await readXlsx(await file.arrayBuffer());
  return sheets.filter((s) => rowsToGroomers(s.rows, 2000).length);
}
