// Google Drive as a place to keep the data. DriveFolder has the same methods as a folder picked on the computer,
// so Store works with either one. Access is limited to files this app created (the drive.file permission),
// and the access pass is only ever held in memory.
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SCRIPT = 'https://accounts.google.com/gsi/client';
const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const ROOT_NAME = 'Trail Groomer Scheduler';
const ROOT_TAG = { trailGroomer: 'root' }; // finds the folder even after someone renames or moves it
const RENEW_EARLY_MS = 60_000;
const RETRY_WAITS_MS = [500, 1500];

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const notFound = (name) => new DOMException(`${name} was not found.`, 'NotFoundError');
const quote = (text) => `'${text.replace(/[\\']/g, '\\$&')}'`;

let script;
/** Load this before the sign-in button is pressed, so the browser doesn't block the sign-in window. */
export function loadGoogle() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  script ??= new Promise((resolve, reject) => {
    const el = Object.assign(document.createElement('script'), { src: SCRIPT, async: true, onload: resolve });
    el.onerror = () => { script = undefined; el.remove(); reject(new Error('Google sign-in could not load. Check your internet connection.')); };
    document.head.append(el);
  });
  return script;
}

/** Opens Google's sign-in window. Only works right after a click. Returns { token, seconds }. */
export async function googleSignIn(clientId) {
  await loadGoogle();
  const { oauth2 } = globalThis.google.accounts;
  return new Promise((resolve, reject) => {
    oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (reply) => {
        if (reply.error) reject(new Error('Google did not allow the sign-in. Please try again.'));
        else if (!oauth2.hasGrantedAllScopes(reply, SCOPE)) reject(new Error('The scheduler needs the Google Drive permission to save. Sign in again and check that box.'));
        else resolve({ token: reply.access_token, seconds: Number(reply.expires_in) });
      },
      error_callback: ({ type }) => reject(new Error(type === 'popup_failed_to_open'
        ? 'The browser blocked the sign-in window. Allow pop-ups for this page, then try again.'
        : 'The sign-in window was closed before it finished.')),
    }).requestAccessToken({ prompt: '' });
  });
}

export class Drive {
  #signIn;
  #askToReconnect;
  #token = null;
  #expiresAt = 0;
  #renewing = null;

  /** `askToReconnect` shows a button that calls signIn(), and resolves once that worked. */
  constructor({ signIn, askToReconnect }) {
    this.#signIn = signIn;
    this.#askToReconnect = askToReconnect;
  }

  get expired() { return !this.#token || Date.now() > this.#expiresAt - RENEW_EARLY_MS; }

  async signIn() {
    const { token, seconds } = await this.#signIn();
    this.#token = token;
    this.#expiresAt = Date.now() + seconds * 1000;
  }
  reconnect() {
    this.#renewing ??= this.#askToReconnect(this).finally(() => { this.#renewing = null; });
    return this.#renewing;
  }

  async request(url, { headers, ...options } = {}, attempt = 0) {
    if (this.expired) await this.reconnect();
    let response;
    try {
      response = await fetch(url, { cache: 'no-store', ...options, headers: { ...headers, Authorization: `Bearer ${this.#token}` } });
    } catch { throw new Error('Could not reach Google Drive. Check your internet connection and try again.'); }
    if (response.ok) return response;
    if (response.status === 404) throw notFound('That file');
    if (response.status === 401 && attempt === 0) {
      this.#token = null;
      return this.request(url, { headers, ...options }, 1);
    }
    const busy = response.status === 429 || response.status >= 500;
    if (busy && options.method !== 'PUT' && attempt < RETRY_WAITS_MS.length) {
      await wait(RETRY_WAITS_MS[attempt]);
      return this.request(url, { headers, ...options }, attempt + 1);
    }
    const reason = (await response.json().catch(() => null))?.error?.message;
    throw new Error(`Google Drive could not do that${reason ? `: ${reason}` : ` (error ${response.status}).`}`);
  }
  async json(url, method = 'GET', body = undefined) {
    const response = await this.request(url, body
      ? { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : { method });
    return response.json();
  }

  async* list(query) {
    let pageToken = '';
    do {
      const params = new URLSearchParams({ q: `${query} and trashed = false`, orderBy: 'createdTime', pageSize: '200', fields: 'nextPageToken,files(id,name)' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.json(`${FILES}?${params}`);
      yield* page.files;
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  /** The oldest match, so two devices always agree on which one to use. */
  async first(query) {
    for await (const file of this.list(query)) return file;
    return null;
  }

  async openFolder() {
    const [[key, value]] = Object.entries(ROOT_TAG);
    const found = await this.first(`mimeType = '${FOLDER_TYPE}' and appProperties has { key='${key}' and value='${value}' }`);
    const { id } = found ?? await this.json(`${FILES}?fields=id`, 'POST', { name: ROOT_NAME, mimeType: FOLDER_TYPE, appProperties: ROOT_TAG });
    return new DriveFolder(this, id, ROOT_NAME);
  }

  /** Creates or replaces a file. Drive swaps the content in only once all of it has arrived. */
  async upload({ id, name, parent }, content) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: 'application/json' });
    const start = await this.request(`${UPLOAD}${id ? `/${id}` : ''}?uploadType=resumable&fields=id`, {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(id ? {} : { name, parents: [parent] }),
    });
    const target = start.headers.get('Location');
    if (!target?.startsWith(`${UPLOAD}`)) throw new Error('Google Drive did not accept the upload. Please try again.');
    return (await this.request(target, { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' } })).json();
  }
}

class DriveFolder {
  #drive;
  #id;
  #files = new Map(); // name -> Drive id, only for files known to exist
  #folders = new Map();

  constructor(drive, id, name) {
    this.#drive = drive;
    this.#id = id;
    this.name = name;
  }

  #query(name, isFolder) {
    return `name = ${quote(name)} and ${quote(this.#id)} in parents and mimeType ${isFolder ? '=' : '!='} '${FOLDER_TYPE}'`;
  }
  async #idOf(name) {
    if (!this.#files.has(name)) {
      const found = await this.#drive.first(this.#query(name, false));
      if (found) this.#files.set(name, found.id);
    }
    return this.#files.get(name);
  }

  async getFileHandle(name, { create = false } = {}) {
    const id = await this.#idOf(name);
    if (!id && !create) throw notFound(name);
    return {
      getFile: async () => {
        try {
          return await (await this.#drive.request(`${FILES}/${id}?alt=media`)).blob();
        } catch (error) {
          if (error.name === 'NotFoundError') this.#files.delete(name);
          throw error;
        }
      },
      createWritable: async () => {
        let content = '';
        return {
          write: async (value) => { content = value; },
          close: async () => {
            const saved = await this.#drive.upload({ id, name, parent: this.#id }, content);
            this.#files.set(name, saved.id);
          },
        };
      },
    };
  }

  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.#folders.has(name)) {
      const found = await this.#drive.first(this.#query(name, true));
      if (!found && !create) throw notFound(name);
      const { id } = found ?? await this.#drive.json(`${FILES}?fields=id`, 'POST', { name, mimeType: FOLDER_TYPE, parents: [this.#id] });
      this.#folders.set(name, new DriveFolder(this.#drive, id, name));
    }
    return this.#folders.get(name);
  }

  async* keys() {
    for await (const { name } of this.#drive.list(`${quote(this.#id)} in parents`)) yield name;
  }
  /** Moves the file to the Drive trash, where it can still be restored for 30 days. */
  async removeEntry(name) {
    const id = await this.#idOf(name);
    if (!id) return;
    await this.#drive.json(`${FILES}/${id}?fields=id`, 'PATCH', { trashed: true });
    this.#files.delete(name);
  }
}
