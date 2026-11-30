import esbuild from 'esbuild';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const d = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(d, '._xapi-verify.bundle.mjs');

// Shim a browser + fake LRS BEFORE any bundled module code runs (esbuild
// prepends the banner above the imports, so xapi.ts's module-load-time
// readLaunch() sees these launch params).
const banner = `
globalThis.__uuid = 0;
globalThis.__lrs = { state: new Map(), statements: [], calls: [], failPost: false };
const __store = new Map();
const __localStorage = {
  getItem: (k) => (__store.has(k) ? __store.get(k) : null),
  setItem: (k, v) => __store.set(k, String(v)),
  removeItem: (k) => __store.delete(k),
  clear: () => __store.clear(),
};
const __crypto = {
  randomUUID: () => 'uuid-' + (++globalThis.__uuid),
  getRandomValues: (a) => a,
};
const __params = new URLSearchParams();
__params.set('endpoint', 'https://lrs.test/');
__params.set('auth', 'Basic dGVzdA==');
__params.set('actor', JSON.stringify({ mbox: ['mailto:learner@test.com'], name: ['Chris'] }));
__params.set('registration', 'REG-FIRST-LAUNCH');
__params.set('activity_id', 'https://docebo.test/course/123');
globalThis.window = {
  location: { search: '?' + __params.toString() },
  localStorage: __localStorage,
  crypto: __crypto,
};
globalThis.localStorage = __localStorage;
function __resp(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  const u = String(url);
  globalThis.__lrs.calls.push({ url: u, method });
  if (u.includes('/activities/state')) {
    if (method === 'PUT') { globalThis.__lrs.state.set(u, opts.body); return __resp(204, ''); }
    if (method === 'DELETE') { globalThis.__lrs.state.delete(u); return __resp(204, ''); }
    const v = globalThis.__lrs.state.get(u);
    return v === undefined ? __resp(404, '') : __resp(200, v);
  }
  if (u.includes('/statements')) {
    if (globalThis.__lrs.failPost) return __resp(500, '');
    try { for (const s of JSON.parse(opts.body)) globalThis.__lrs.statements.push(s); } catch {}
    return __resp(200, '[]');
  }
  return __resp(404, '');
};
`;

await esbuild.build({
  entryPoints: [path.join(d, '_xapi-verify.entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile: out,
  banner: { js: banner },
  logLevel: 'warning',
  loader: { '.webp': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
});

await import(pathToFileURL(out).href);
