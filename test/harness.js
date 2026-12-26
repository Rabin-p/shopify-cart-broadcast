// Fake browser + Shopify Cart API. Each setup() gets a fresh window, server, fetch, XHR and script copy.

import { readFileSync } from 'node:fs';

// BROADCAST_FILE lets CI run the suite against the minified build
const SCRIPT = new URL(`../${process.env.BROADCAST_FILE || 'events-broadcast.js'}`, import.meta.url);

export const ALL_EVENTS = [
  'shopify:cart-added',
  'shopify:cart-changed',
  'shopify:cart-updated-items',
  'shopify:cart-cleared',
  'shopify:cart-fetched',
  'shopify:cart-updated',
  'shopify:cart-error'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Let pending timers, promises and fake network delays settle. */
export const settle = (ms = 30) => sleep(ms);

function createServer() {
  const state = { items: [], note: null };
  const delays = []; // [{ path, ms }] consumed by the next matching request
  const failures = []; // [{ path, status, body }]
  const requests = []; // every path hit, in order

  const cart = () => ({
    token: 'test-token',
    note: state.note,
    item_count: state.items.reduce((n, i) => n + i.quantity, 0),
    total_price: state.items.reduce((n, i) => n + i.quantity * 1000, 0),
    items: state.items.map((i) => ({ ...i }))
  });

  // Real mutation responses differ from /cart.js (seen on a live store)
  const mutationCart = () => {
    const c = cart();
    c.items = c.items.map((i) => ({ ...i, untranslated_product_title: 'Tee' }));
    return { ...c, items_added: [], items_removed: [] };
  };

  const parse = (body) => {
    if (!body) return {};
    if (typeof body === 'string') return JSON.parse(body);
    if (body instanceof FormData || body instanceof URLSearchParams) return Object.fromEntries(body);
    return body;
  };

  /** Returns { status, json, delay } — the body is computed when the request arrives. */
  function handle(method, url, rawBody) {
    const path = new URL(url, 'https://shop.test/').pathname;
    requests.push(path);

    const di = delays.findIndex((d) => d.path === path);
    const delay = di === -1 ? 0 : delays.splice(di, 1)[0].ms;
    const fi = failures.findIndex((f) => f.path === path);
    if (fi !== -1) {
      const f = failures.splice(fi, 1)[0];
      return { status: f.status, json: f.body, delay };
    }

    const body = parse(rawBody);
    const route = path.replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/cart)/i, ''); // strip locale prefix

    if (route === '/cart.js' || route === '/cart.json') return { status: 200, json: cart(), delay };
    if (route.startsWith('/cart/add')) {
      const id = Number(body.id);
      const quantity = Number(body.quantity || 1);
      const line = state.items.find((i) => i.id === id);
      if (line) line.quantity += quantity;
      else state.items.push({ id, key: `${id}:k`, quantity });
      return { status: 200, json: { id, key: `${id}:k`, quantity }, delay };
    }
    if (route.startsWith('/cart/change')) {
      const line = state.items.find((i) => i.key === body.id || i.id === Number(body.id));
      if (line) line.quantity = Number(body.quantity);
      state.items = state.items.filter((i) => i.quantity > 0);
      return { status: 200, json: mutationCart(), delay };
    }
    if (route.startsWith('/cart/update')) {
      if ('note' in body) state.note = body.note;
      return { status: 200, json: { ...mutationCart(), ...(body.sections ? { sections: { s: '<div></div>' } } : {}) }, delay };
    }
    if (route.startsWith('/cart/clear')) {
      state.items = [];
      return { status: 200, json: mutationCart(), delay };
    }
    return { status: 200, json: { ok: true }, delay };
  }

  return {
    handle,
    requests,
    cart,
    state,
    /** Delay the response of the next request to `path` by `ms`. */
    delayNext: (path, ms) => delays.push({ path, ms }),
    /** Make the next request to `path` fail with `status` and JSON `body` (status 0 = network error). */
    failNext: (path, status, body) => failures.push({ path, status, body })
  };
}

function createFetch(server) {
  const fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init.method || (input instanceof Request ? input.method : 'GET');
    const { status, json, delay } = server.handle(method, url, init.body);
    if (delay) await sleep(delay);
    if (status === 0) throw new TypeError('Failed to fetch'); // simulated network failure
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return fetch;
}

function createXHR(server) {
  // A fresh class per setup, because the script patches the prototype.
  return class FakeXHR extends EventTarget {
    constructor() {
      super();
      this.readyState = 0;
      this.status = 0;
      this.responseType = '';
      this._body = null;
      this.networkError = false;
    }
    open(method, url) {
      this._method = method;
      this._url = String(url);
      this.readyState = 1;
    }
    get responseText() {
      if (this.responseType !== '' && this.responseType !== 'text') {
        throw new DOMException("responseText is only available if responseType is '' or 'text'.", 'InvalidStateError');
      }
      return this._body ?? '';
    }
    get response() {
      if (this.responseType === 'json') {
        try { return JSON.parse(this._body); } catch { return null; }
      }
      return this._body;
    }
    send(body) {
      const { status, json, delay } = server.handle(this._method, this._url, body);
      setTimeout(() => {
        this.readyState = 4;
        if (this.networkError) {
          this.status = 0;
          this.dispatchEvent(new Event('error'));
        } else {
          this.status = status;
          this._body = JSON.stringify(json);
          this.dispatchEvent(new Event('load'));
        }
        this.dispatchEvent(new Event('loadend'));
      }, delay);
    }
  };
}

/**
 * Build a fresh environment and load the broadcaster into it.
 * @param {{ shopify?: object, load?: boolean }} [opts]
 */
export async function setup({ shopify, load = true } = {}) {
  const server = createServer();
  const win = new EventTarget();
  win.location = { href: 'https://shop.test/products/tee', origin: 'https://shop.test' };
  if (shopify) win.Shopify = shopify;
  win.fetch = createFetch(server);

  globalThis.window = win;
  globalThis.XMLHttpRequest = createXHR(server);

  const events = [];
  for (const type of ALL_EVENTS) win.addEventListener(type, (e) => events.push({ type, detail: e.detail }));

  if (load) await loadScript();

  return {
    win,
    server,
    events,
    /** Events of one type. */
    of: (type) => events.filter((e) => e.type === type),
    /** Event types in order. */
    types: () => events.map((e) => e.type),
    fetch: (...args) => win.fetch(...args),
    xhr: () => new globalThis.XMLHttpRequest(),
    /** Dispatch a Shopify standard event, e.g. ('lines-update', { context, promise }). */
    standard: (name, props = {}) => win.dispatchEvent(Object.assign(new Event(`shopify:cart:${name}`, { bubbles: true }), props))
  };
}

// Run the file as a classic script, fresh each time (works in Node and Bun; no module cache)
export async function loadScript() {
  new Function(`'use strict';\n${readFileSync(SCRIPT, 'utf8')}`)(); // strict, like ESM
}

/** A promise with its resolve/reject exposed, like the events library's createPromise(). */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

export const post = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
