// A small in-memory stand-in for the parts of the Google Drive API that js/drive.js uses.
export function fakeDrive() {
  const files = new Map();
  const tokens = new Set();
  const uploads = new Map();
  let next = 0;
  let failure = null;
  const reply = (body, status = 200, headers = {}) => new Response(body instanceof Blob ? body : JSON.stringify(body), { status, headers });

  function matches(file, query) {
    return query.split(' and ').every((part) => {
      let m;
      if (part === 'trashed = false') return !file.trashed;
      if ((m = part.match(/^name = '(.*)'$/))) return file.name === m[1].replace(/\\(.)/g, '$1');
      if ((m = part.match(/^'(.*)' in parents$/))) return file.parents?.includes(m[1]);
      if ((m = part.match(/^mimeType (!?=) '(.*)'$/))) return (file.mimeType === m[2]) === (m[1] === '=');
      if (part === "appProperties has { key='trailGroomer'") return file.appProperties?.trailGroomer === 'root';
      if (part === "value='root' }") return true;
      throw new Error(`Unknown query: ${part}`);
    });
  }
  async function fetch(address, { method = 'GET', headers = {}, body } = {}) {
    const url = new URL(address);
    if (!tokens.has(headers.Authorization?.replace('Bearer ', ''))) return reply({ error: { message: 'Invalid Credentials' } }, 401);
    if (failure?.when(address, method)) {
      const { status } = failure;
      failure = null;
      return reply({ error: { message: 'Test failure' } }, status);
    }
    const id = url.pathname.match(/\/files\/([^/]+)$/)?.[1];
    if (id && !files.has(id)) return reply({}, 404);
    if (method === 'PUT') {
      const target = uploads.get(url.searchParams.get('upload_id'));
      const saved = { ...target, content: body };
      files.set(saved.id, saved);
      return reply({ id: saved.id });
    }
    if (url.pathname.startsWith('/upload/')) {
      const key = String(++next);
      uploads.set(key, id ? files.get(id) : { id: `f${++next}`, ...JSON.parse(body) });
      return reply({}, 200, { Location: `${url.origin}${url.pathname}?upload_id=${key}` });
    }
    if (method === 'GET' && id) return reply(files.get(id).content);
    if (method === 'GET') return reply({ files: [...files.values()].filter((f) => matches(f, url.searchParams.get('q'))).map(({ id: i, name }) => ({ id: i, name })) });
    if (method === 'PATCH') Object.assign(files.get(id), JSON.parse(body));
    const saved = id ? files.get(id) : { id: `f${++next}`, ...JSON.parse(body) };
    files.set(saved.id, saved);
    return reply({ id: saved.id });
  }
  return {
    fetch,
    newToken: () => { const token = `t${++next}`; tokens.add(token); return token; },
    revokeTokens: () => tokens.clear(),
    failNext: (status, when = () => true) => { failure = { status, when }; },
    names: () => [...files.values()].filter((f) => !f.trashed).map((f) => f.name),
  };
}
