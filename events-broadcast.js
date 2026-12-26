/**
 * Shopify Cart Event Broadcaster
 * Re-broadcasts Shopify Cart API fetch/XHR calls (and Shopify's standard cart events) as DOM CustomEvents.
 *
 * @license MIT
 * @see https://github.com/Rabin-p/shopify-cart-broadcast
 */
(() => {
  if (typeof window === 'undefined') return; // SSR
  if (window.ShopifyCartBroadcasterInitialized) return;
  window.ShopifyCartBroadcasterInitialized = true;

  // Native fetch, so our own cart read isn't intercepted
  const originalFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

  const ACTION_EVENTS = {
    add: 'shopify:cart-added',
    change: 'shopify:cart-changed',
    update: 'shopify:cart-updated-items',
    clear: 'shopify:cart-cleared'
  };
  const FETCHED = 'shopify:cart-fetched';

  // /cart.js(on), /cart/{action}(.js|.json), locale prefixes allowed
  const CART_PATH = /\/cart(?:\/(add|change|update|clear))?(\.js|\.json)?$/;

  const getCartEventConfig = (url) => {
    try {
      const path = new URL(String(url), window.location.href).pathname;
      const match = CART_PATH.exec(path);
      if (!match) return null;
      const [, action, ext] = match;
      if (action) return { name: ACTION_EVENTS[action], endpoint: `/cart/${action}` };
      return ext ? { name: FETCHED, endpoint: `/cart${ext}` } : null; // bare /cart is HTML
    } catch (e) {
      return null;
    }
  };

  let requestSeq = 0;
  let appliedSeq = 0;
  let lastFingerprint = null;
  let mutationCount = 0; // intercepted add/change/update/clear requests

  // Cart state only: mutation responses carry extra fields that /cart.js doesn't
  const fingerprint = (cart) => {
    try {
      return JSON.stringify([
        cart.token, cart.note, cart.attributes, cart.item_count, cart.total_price,
        cart.total_discount, cart.currency, cart.discount_codes,
        (cart.items || []).map((i) => [
          i.key, i.quantity, i.final_line_price, i.properties,
          i.selling_plan_allocation && i.selling_plan_allocation.selling_plan && i.selling_plan_allocation.selling_plan.id
        ])
      ]);
    } catch (e) {
      return null;
    }
  };

  const fire = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

  // origin: seq of the request that caused this cart (the add, for add refetches)
  // name null: our own sync read, only cart-updated may fire
  const broadcast = (name, cart, seq, extra, origin = seq) => {
    if (name) fire(name, { cart, ...extra });

    if (seq < appliedSeq) return; // stale response

    // Skip unchanged reads (prevents fetch loops) and results a later request already announced
    const fp = fingerprint(cart);
    const unchanged = fp !== null && fp === lastFingerprint;
    const announced = unchanged && (!name || name === FETCHED || appliedSeq > origin);
    appliedSeq = seq;
    if (announced) return;
    lastFingerprint = fp;

    fire('shopify:cart-updated', { cart });
  };

  const cartUrl = () => {
    const root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
    return `${root.replace(/\/?$/, '/')}cart.js`;
  };

  const readCart = () =>
    originalFetch(cartUrl(), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      });

  const handleSuccess = (config, data, payload, seq) => {
    setTimeout(() => {
      if (config.name !== ACTION_EVENTS.add) {
        broadcast(config.name, data, seq, { payload });
        return;
      }
      // /cart/add returns only the added items
      const refetchSeq = ++requestSeq;
      readCart()
        .then((cart) => broadcast(config.name, cart, refetchSeq, { itemsAdded: data, payload }, seq))
        .catch((err) => console.error('ShopifyCartBroadcaster: Failed to fetch fallback cart state', err));
    }, 0);
  };

  const handleError = (config, error, payload) => {
    setTimeout(() => fire('shopify:cart-error', { endpoint: config.endpoint, error, payload }), 0);
  };

  const extractPayload = (options, input) => {
    try {
      if (typeof Request !== 'undefined' && input instanceof Request) {
        return '[Request Object Payload]';
      }
      const body = options && options.body;
      if (!body) return null;
      return typeof body === 'string' ? JSON.parse(body) : body;
    } catch (e) {
      return (options && options.body) || null;
    }
  };

  // Standard events: catch writes that skip /cart/*.js (e.g. Shopify.actions.updateCart)
  const syncCart = () => {
    const seq = ++requestSeq;
    readCart()
      .then((cart) => broadcast(null, cart, seq))
      .catch((err) => console.error('ShopifyCartBroadcaster: Failed to sync cart after standard event', err));
  };

  const onStandardEvent = (e) => {
    const before = mutationCount;
    const promise = e.promise || (e.detail && e.detail.promise);
    // Theme events usually wrap a /cart/*.js call we already caught
    const done = () => {
      if (e.context === 'standard-action' || mutationCount === before) syncCart();
    };
    if (promise && typeof promise.then === 'function') promise.then(done, () => {}); // rejected: no change
    else setTimeout(done, 0);
  };

  ['lines', 'note', 'discount', 'attributes'].forEach((t) =>
    window.addEventListener(`shopify:cart:${t}-update`, onStandardEvent, true));

  // 1. FETCH
  if (originalFetch) {
    window.fetch = function (...args) {
      const [input, options] = args;
      const url = typeof Request !== 'undefined' && input instanceof Request ? input.url : input;
      const config = getCartEventConfig(url);

      const responsePromise = originalFetch.apply(this, args);
      if (!config) return responsePromise;

      const seq = ++requestSeq;
      if (config.name !== FETCHED) mutationCount++;
      const payload = extractPayload(options, input);

      responsePromise.then(
        (response) => {
          response.clone().json()
            .then((data) => (response.ok ? handleSuccess(config, data, payload, seq) : handleError(config, data, payload)))
            .catch((err) => {
              if (response.ok) console.error('ShopifyCartBroadcaster: Fetch JSON parsing failed', err);
              else handleError(config, { status: response.status }, payload);
            });
        },
        (netErr) => handleError(config, netErr, payload)
      );

      return responsePromise;
    };
  }

  // 2. XHR
  if (typeof XMLHttpRequest === 'undefined') return;

  const xhrConfigs = new WeakMap();

  const readXhrJson = (xhr) => {
    if (xhr.responseType === 'json') {
      if (xhr.response === null) throw new Error('Invalid JSON response');
      return xhr.response;
    }
    if (xhr.responseType === '' || xhr.responseType === 'text') return JSON.parse(xhr.responseText);
    throw new Error(`Unsupported responseType "${xhr.responseType}"`);
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const config = getCartEventConfig(url);
    if (config) xhrConfigs.set(this, config);
    else xhrConfigs.delete(this);
    return originalOpen.apply(this, [method, url, ...rest]);
  };

  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    const config = xhrConfigs.get(this);
    if (config) {
      const xhr = this;
      const seq = ++requestSeq;
      if (config.name !== FETCHED) mutationCount++;
      let payload = null;
      try { payload = typeof body === 'string' ? JSON.parse(body) : (body ?? null); } catch (e) { payload = body; }

      const onLoad = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          let data;
          try {
            data = readXhrJson(xhr);
          } catch (err) {
            console.error('ShopifyCartBroadcaster: XHR JSON parsing failed', err);
            return;
          }
          handleSuccess(config, data, payload, seq);
        } else {
          let errData;
          try { errData = readXhrJson(xhr); } catch (e) { errData = { status: xhr.status }; }
          handleError(config, errData, payload);
        }
      };
      const onError = () => handleError(config, { status: xhr.status }, payload);

      // Per-send listeners, removed on loadend
      xhr.addEventListener('load', onLoad);
      xhr.addEventListener('error', onError);
      xhr.addEventListener('timeout', onError);
      xhr.addEventListener('loadend', () => {
        xhr.removeEventListener('load', onLoad);
        xhr.removeEventListener('error', onError);
        xhr.removeEventListener('timeout', onError);
      }, { once: true });
    }
    return originalSend.apply(this, [body]);
  };
})();
