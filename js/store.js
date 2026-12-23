// Saves everything in one folder: one the user picks on the computer, or one in their Google Drive (drive.js).
//   data.json   groomers and schedule
//   backups/    one copy of data.json per day it was changed
//   waivers/    signed waiver files
import { cleanData, isWaiverName } from './model.js';
import { today } from './dates.js';

const DATA_FILE = 'data.json';
const BACKUPS_TO_KEEP = 60;
const FILE_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const MAX_WAIVER_BYTES = 25 * 1024 * 1024;
const extension = (name) => name.split('.').pop().toLowerCase();

export const canUseFolders = () => 'showDirectoryPicker' in window;

// The browser remembers which folder was picked in IndexedDB.
async function handleDb(mode, action) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('trail-groomer-scheduler', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('handles');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = action(db.transaction('handles', mode).objectStore('handles'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
export const rememberedFolder = () => handleDb('readonly', (s) => s.get('folder'));
export async function pickFolder() {
  const folder = await window.showDirectoryPicker({ id: 'groomers', mode: 'readwrite', startIn: 'documents' });
  await handleDb('readwrite', (s) => s.put(folder, 'folder'));
  return folder;
}
/** For copying out of a folder without switching to it. */
export const pickFolderToCopy = () => window.showDirectoryPicker({ id: 'groomers', mode: 'read', startIn: 'documents' });
/** Asking (ask = true) only works right after a click. */
export async function hasAccess(folder, ask = false) {
  if (!folder.queryPermission) return true;
  const options = { mode: 'readwrite' };
  if (await folder.queryPermission(options) === 'granted') return true;
  return ask && await folder.requestPermission(options) === 'granted';
}

async function readFile(folder, name) {
  try {
    return await (await folder.getFileHandle(name)).getFile();
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
}
async function writeFile(folder, name, content) {
  const handle = await folder.getFileHandle(name, { create: true });
  const out = await handle.createWritable(); // written to a temporary file, then swapped in on close
  await out.write(content);
  await out.close();
}

/** Thrown when the saved data is newer than what this page has loaded. */
export class ConflictError extends Error {}

/** Copies the data and waivers into an empty folder. data.json goes last, so a copy that stops early can be run again. */
export async function copyFolder(from, to, onProgress = () => {}) {
  const data = await new Store(from).load();
  if (!data) throw new Error('There is no data.json in that folder. Pick the folder the scheduler has been using.');
  let waivers = null;
  try { waivers = await from.getDirectoryHandle('waivers'); } catch (error) { if (error.name !== 'NotFoundError') throw error; }
  if (waivers) {
    const target = await to.getDirectoryHandle('waivers', { create: true });
    const done = new Set();
    for await (const name of target.keys()) done.add(name);
    const names = [];
    for await (const name of waivers.keys()) if (isWaiverName(name) && !done.has(name)) names.push(name);
    for (const [i, name] of names.entries()) {
      onProgress(`Copying waiver ${i + 1} of ${names.length}…`);
      await writeFile(target, name, await readFile(waivers, name));
    }
  }
  onProgress('Copying the schedule…');
  await new Store(to).save(data);
}

export class Store {
  #folder;
  #savedText = null;
  #queue = Promise.resolve();

  constructor(folder) { this.#folder = folder; }

  /** Returns cleaned data, or null for a new folder. Throws rather than replace a damaged file. */
  async load() {
    const file = await readFile(this.#folder, DATA_FILE);
    if (!file) return null;
    const text = await file.text();
    let raw;
    try { raw = JSON.parse(text); } catch {
      throw new Error('data.json in this folder is damaged. Copy the newest file from the "backups" folder over it, then try again.');
    }
    this.#savedText = text;
    return cleanData(raw);
  }

  save(data) {
    const text = JSON.stringify(data, null, 2);
    const result = this.#queue.then(() => this.#write(text));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #write(text) {
    const file = await readFile(this.#folder, DATA_FILE);
    const current = file && await file.text();
    if (current !== this.#savedText) {
      throw new ConflictError('The schedule was changed somewhere else.');
    }
    if (current) await this.#backUp(current);
    await writeFile(this.#folder, DATA_FILE, text);
    this.#savedText = text;
  }

  async #backUp(text) {
    const folder = await this.#folder.getDirectoryHandle('backups', { create: true });
    const name = `data-${today()}.json`;
    if (await readFile(folder, name)) return;
    await writeFile(folder, name, text);
    const names = [];
    for await (const key of folder.keys()) if (/^data-\d{4}-\d{2}-\d{2}\.json$/.test(key)) names.push(key);
    for (const old of names.sort().slice(0, -BACKUPS_TO_KEEP)) await folder.removeEntry(old);
  }

  async addWaiver(groomer, label, file) {
    const ext = extension(file.name);
    if (!Object.hasOwn(FILE_TYPES, ext)) throw new Error('Waivers need to be a PDF, JPG, or PNG file.');
    if (file.size > MAX_WAIVER_BYTES) throw new Error('That waiver file is larger than 25 MB.');
    const person = `${groomer.name} ${label}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'groomer';
    const name = `${person}-${today()}-${crypto.randomUUID().slice(0, 4)}.${ext}`;
    await writeFile(await this.#folder.getDirectoryHandle('waivers', { create: true }), name, file);
    return name;
  }

  async openWaiver(name) {
    if (!isWaiverName(name)) throw new Error('That waiver file name is not valid.');
    const folder = await this.#folder.getDirectoryHandle('waivers', { create: true });
    const file = await readFile(folder, name);
    if (!file) throw new Error(`${name} is not in the waivers folder.`);
    return new Blob([file], { type: FILE_TYPES[extension(name)] });
  }
}
