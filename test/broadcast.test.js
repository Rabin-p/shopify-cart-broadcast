import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup, settle, loadScript, post, deferred } from './harness.js';

describe('event mapping', () => {
  test('/cart/add fires cart-added with the full cart, itemsAdded and payload, then cart-updated', async () => {
    const t = await setup();
    await t.fetch('/cart/add.js', post({ id: 1, quantity: 2 }));
    await settle();

    assert.deepEqual(t.types(), ['shopify:cart-added', 'shopify:cart-updated']);
    const { detail } = t.of('shopify:cart-added')[0];
    assert.equal(detail.cart.item_count, 2);
    assert.deepEqual(detail.itemsAdded, { id: 1, key: '1:k', quantity: 2 });
    assert.deepEqual(detail.payload, { id: 1, quantity: 2 });
    assert.deepEqual(Object.keys(detail), ['cart', 'itemsAdded', 'payload']);
    assert.equal(t.of('shopify:cart-updated')[0].detail.cart.item_count, 2);
  });

  test('change / update / clear map to their events', async () => {
    const t = await setup();
    await t.fetch('/cart/add.js', post({ id: 1, quantity: 1 }));
    await settle();
    await t.fetch('/cart/change.js', post({ id: '1:k', quantity: 3 }));
    await t.fetch('/cart/update.js', post({ note: 'hi' }));
    await t.fetch('/cart/clear.js', { method: 'POST' });
    await settle();

    assert.deepEqual(t.types(), [
      'shopify:cart-added', 'shopify:cart-updated',
      'shopify:cart-changed', 'shopify:cart-updated',
      'shopify:cart-updated-items', 'shopify:cart-updated',
      'shopify:cart-cleared', 'shopify:cart-updated'
    ]);
    assert.equal(t.of('shopify:cart-changed')[0].detail.cart.item_count, 3);
    assert.equal(t.of('shopify:cart-updated-items')[0].detail.cart.note, 'hi');
    assert.equal(t.of('shopify:cart-cleared')[0].detail.cart.item_count, 0);
  });

  test('/cart.js and /cart.json reads fire cart-fetched (Horizon reads cart.json)', async () => {
    const t = await setup();
    await t.fetch('/cart.json');
    await t.fetch('/cart.js');
    await settle();
    assert.equal(t.of('shopify:cart-fetched').length, 2);
  });

  test('endpoints without extension, locale prefixes, URL objects and Request objects are detected', async () => {
    const t = await setup();
    await t.fetch('/cart/add', post({ id: 1 }));
    await t.fetch('/fr/cart/add.js', post({ id: 2 }));
    await t.fetch(new URL('/cart/change.js', 'https://shop.test'), post({ id: '1:k', quantity: 5 }));
    await t.fetch(new Request('https://shop.test/cart/update.js', { method: 'POST', body: '{}' }));
    await settle();

    assert.equal(t.of('shopify:cart-added').length, 2);
    assert.equal(t.of('shopify:cart-changed').length, 1);
    assert.equal(t.of('shopify:cart-updated-items')[0].detail.payload, '[Request Object Payload]');
  });

  test('look-alike URLs and the /cart HTML page are ignored', async () => {
    const t = await setup();
    await t.fetch('/cart/add-ons');
    await t.fetch('/cart');
    await t.fetch('/products/cart-tote.js');
    await t.fetch('/cart/addresses.json');
    await settle();
    assert.deepEqual(t.events, []);
  });

  test('the caller can still read the response body', async () => {
    const t = await setup();
    const data = await t.fetch('/cart/add.js', post({ id: 9 })).then((r) => r.json());
    await settle(); // let the broadcast finish so it can't leak into the next test
    assert.equal(data.id, 9);
  });

  test('FormData payloads pass through', async () => {
    const t = await setup();
    const fd = new FormData();
    fd.append('id', '4');
    await t.fetch('/cart/add.js', { method: 'POST', body: fd });
    await settle();
    assert.ok(t.of('shopify:cart-added')[0].detail.payload instanceof FormData);
  });
});

describe('cart-updated de-duplication (fix: infinite loop)', () => {
  test('a listener that re-reads the cart on cart-updated does not loop', async () => {
    const t = await setup();
    t.win.addEventListener('shopify:cart-updated', () => t.fetch('/cart.js'));

    await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle(100);

    const reads = t.server.requests.filter((p) => p === '/cart.js').length;
    // 1 internal refetch after the add + 1 from the listener. Before the fix this grew forever.
    assert.equal(reads, 2);
    assert.equal(t.of('shopify:cart-updated').length, 1);
    assert.equal(t.of('shopify:cart-fetched').length, 1);
  });

  test('no loop after a mutation whose response is shaped differently from /cart.js', async () => {
    const t = await setup();
    await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle();
    t.win.addEventListener('shopify:cart-updated', () => t.fetch('/cart.js'));

    await t.fetch('/cart/change.js', post({ id: '1:k', quantity: 2 }));
    await settle(100);

    assert.equal(t.of('shopify:cart-updated').length, 2); // add + change
    assert.equal(t.of('shopify:cart-fetched').length, 1); // listener's read, no follow-up
  });

  test('repeated identical reads fire cart-fetched every time but cart-updated once', async () => {
    const t = await setup();
    for (let i = 0; i < 3; i++) await t.fetch('/cart.js');
    await settle();
    assert.equal(t.of('shopify:cart-fetched').length, 3);
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });

  test('a read that sees a changed cart fires cart-updated', async () => {
    const t = await setup();
    await t.fetch('/cart.js');
    await settle();
    t.server.state.items.push({ id: 7, key: '7:k', quantity: 1 }); // changed elsewhere (e.g. another tab)
    await t.fetch('/cart.js');
    await settle();
    assert.equal(t.of('shopify:cart-updated').length, 2);
  });

  test('a theme read right after an add does not cause a second cart-updated (Horizon)', async () => {
    const t = await setup();
    t.server.delayNext('/cart.js', 30); // our refetch lands after the theme's read, as seen live
    // Horizon reads cart.json as soon as /cart/add responds
    await t.fetch('/cart/add.js', post({ id: 1 })).then((r) => r.json()).then(() => t.fetch('/cart.json'));
    await settle(60);

    assert.equal(t.of('shopify:cart-added').length, 1);
    assert.equal(t.of('shopify:cart-fetched').length, 1);
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });

  test('the same holds when the theme read is slower than the internal refetch', async () => {
    const t = await setup();
    t.server.delayNext('/cart.json', 40);
    await t.fetch('/cart/add.js', post({ id: 1 })).then((r) => r.json()).then(() => t.fetch('/cart.json'));
    await settle(100);
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });

  test('mutations always fire cart-updated, even when nothing changed', async () => {
    const t = await setup();
    await t.fetch('/cart/update.js', post({ note: 'same' }));
    await t.fetch('/cart/update.js', post({ note: 'same' }));
    await settle();
    assert.equal(t.of('shopify:cart-updated').length, 2);
  });

  test('Section Rendering `sections` HTML does not count as a cart change', async () => {
    const t = await setup();
    await t.fetch('/cart/update.js', post({ sections: ['s'] }));
    await settle();
    assert.ok(t.of('shopify:cart-updated-items')[0].detail.cart.sections, 'sections stay in detail.cart');
    await t.fetch('/cart.js');
    await settle();
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });
});

describe('ordering (fix: stale cart after rapid adds)', () => {
  test('a slow refetch that arrives after a newer one does not roll cart-updated back', async () => {
    const t = await setup();
    t.server.delayNext('/cart.js', 80); // the refetch after the first add is slow

    await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle(10); // first refetch is now in flight (snapshot: 1 item)
    await t.fetch('/cart/add.js', post({ id: 2 }));
    await settle(150);

    const updates = t.of('shopify:cart-updated');
    assert.equal(updates.length, 1, 'the stale cart is not re-broadcast as an update');
    assert.equal(updates[0].detail.cart.item_count, 2);
    assert.equal(t.of('shopify:cart-added').length, 2, 'every add still fires cart-added');
  });

  test('a slow mutation response that arrives late does not roll cart-updated back', async () => {
    const t = await setup();
    t.server.delayNext('/cart/change.js', 60);
    const slow = t.fetch('/cart/change.js', post({ id: 1, quantity: 0 }));
    await t.fetch('/cart/update.js', post({ note: 'newer' }));
    await slow;
    await settle();

    const updates = t.of('shopify:cart-updated');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].detail.cart.note, 'newer');
  });
});

describe('XMLHttpRequest', () => {
  const send = (t, method, url, body, configure) =>
    new Promise((resolve) => {
      const xhr = t.xhr();
      xhr.open(method, url);
      configure?.(xhr);
      xhr.addEventListener('loadend', () => resolve(xhr));
      xhr.send(body);
    });

  test('text responses are broadcast', async () => {
    const t = await setup();
    await send(t, 'POST', '/cart/add.js', JSON.stringify({ id: 1 }));
    await settle();
    assert.deepEqual(t.types(), ['shopify:cart-added', 'shopify:cart-updated']);
    assert.deepEqual(t.of('shopify:cart-added')[0].detail.payload, { id: 1 });
  });

  test("responseType = 'json' is broadcast (fix: was silently dropped)", async () => {
    const t = await setup();
    await send(t, 'POST', '/cart/change.js', JSON.stringify({ id: 1, quantity: 0 }), (x) => { x.responseType = 'json'; });
    await settle();
    assert.deepEqual(t.types(), ['shopify:cart-changed', 'shopify:cart-updated']);
  });

  test('non-2xx responses fire cart-error with the response body', async () => {
    const t = await setup();
    t.server.failNext('/cart/add.js', 422, { status: 422, message: 'Sold out' });
    await send(t, 'POST', '/cart/add.js', JSON.stringify({ id: 1 }));
    await settle();
    assert.deepEqual(t.types(), ['shopify:cart-error']);
    assert.deepEqual(t.of('shopify:cart-error')[0].detail, {
      endpoint: '/cart/add',
      error: { status: 422, message: 'Sold out' },
      payload: { id: 1 }
    });
  });

  test('network errors fire cart-error', async () => {
    const t = await setup();
    await send(t, 'GET', '/cart.js', undefined, (x) => { x.networkError = true; });
    await settle();
    assert.deepEqual(t.types(), ['shopify:cart-error']);
    assert.equal(t.of('shopify:cart-error')[0].detail.endpoint, '/cart.js');
  });

  test('a reused XHR object does not fire duplicate events', async () => {
    const t = await setup();
    const xhr = t.xhr();
    const go = (body) => new Promise((resolve) => {
      xhr.open('POST', '/cart/update.js');
      xhr.addEventListener('loadend', resolve, { once: true });
      xhr.send(body);
    });
    await go(JSON.stringify({ note: 'a' }));
    await go(JSON.stringify({ note: 'b' }));
    await settle();
    assert.equal(t.of('shopify:cart-updated-items').length, 2);
  });

  test('non-cart XHRs are untouched', async () => {
    const t = await setup();
    await send(t, 'GET', '/search/suggest.json');
    await settle();
    assert.deepEqual(t.events, []);
  });
});

describe('errors', () => {
  test('non-2xx fetch fires cart-error with the response body', async () => {
    const t = await setup();
    t.server.failNext('/cart/add.js', 422, { status: 422, description: 'Out of stock' });
    const res = await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle();
    assert.equal(res.status, 422, 'the caller still gets the original response');
    assert.deepEqual(t.of('shopify:cart-error')[0].detail.error, { status: 422, description: 'Out of stock' });
    assert.equal(t.of('shopify:cart-updated').length, 0);
  });

  test('network failures fire cart-error and the caller still sees the rejection', async () => {
    const t = await setup();
    t.server.failNext('/cart/change.js', 0);
    await assert.rejects(t.fetch('/cart/change.js', post({ id: 1, quantity: 1 })), TypeError);
    await settle();
    const [err] = t.of('shopify:cart-error');
    assert.equal(err.detail.endpoint, '/cart/change');
    assert.ok(err.detail.error instanceof TypeError);
  });
});

describe('Shopify standard events (updateCart)', () => {
  // Simulates a Storefront API write: the cart changes without any /cart/*.js call
  const sfapiWrite = (t, fn) => fn(t.server.state);

  test('a standard-action write fires one cart-updated with the new cart', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('note-update', { context: 'standard-action', note: 'gift', promise: d.promise });
    sfapiWrite(t, (s) => { s.note = 'gift'; });
    d.resolve({ cart: {} });
    await settle();

    assert.deepEqual(t.types(), ['shopify:cart-updated']);
    assert.equal(t.of('shopify:cart-updated')[0].detail.cart.note, 'gift');
  });

  test('waits for the promise before reading the cart', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('lines-update', { context: 'standard-action', action: 'add', promise: d.promise });
    await settle();
    assert.equal(t.server.requests.length, 0);

    sfapiWrite(t, (s) => s.items.push({ id: 1, key: '1:k', quantity: 1 }));
    d.resolve({ cart: {} });
    await settle();
    assert.deepEqual(t.server.requests, ['/cart.js']);
    assert.equal(t.of('shopify:cart-updated')[0].detail.cart.item_count, 1);
  });

  test('a theme refresh that reads /cart.json too still gives one cart-updated (Horizon)', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('lines-update', { context: 'standard-action', action: 'update', promise: d.promise });
    sfapiWrite(t, (s) => s.items.push({ id: 1, key: '1:k', quantity: 3 }));
    d.resolve({ cart: {} });
    await t.fetch('/cart.json');
    await settle();

    assert.equal(t.of('shopify:cart-fetched').length, 1);
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });

  test('theme events around a /cart/*.js call add no extra read or event', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('lines-update', { context: 'cart', action: 'update', promise: d.promise });
    await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle();
    d.resolve({ cart: {} });
    await settle();

    assert.deepEqual(t.types(), ['shopify:cart-added', 'shopify:cart-updated']);
    assert.equal(t.server.requests.filter((r) => r === '/cart.js').length, 1); // add's own refetch
  });

  test('theme events with no /cart/*.js call are synced', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('attributes-update', { context: 'cart', promise: d.promise });
    sfapiWrite(t, (s) => { s.note = 'via sfapi'; });
    d.resolve({ cart: {} });
    await settle();
    assert.equal(t.of('shopify:cart-updated').length, 1);
  });

  test('events without a promise are synced on the next tick', async () => {
    const t = await setup();
    sfapiWrite(t, (s) => { s.note = 'done'; });
    t.standard('discount-update', { context: 'standard-action' });
    await settle();
    assert.equal(t.of('shopify:cart-updated')[0].detail.cart.note, 'done');
  });

  test('a rejected promise reads nothing and fires nothing', async () => {
    const t = await setup();
    const d = deferred();
    t.standard('lines-update', { context: 'standard-action', promise: d.promise });
    d.reject(new Error('sold out'));
    await settle();
    assert.equal(t.server.requests.length, 0);
    assert.equal(t.events.length, 0);
  });

  test('an unchanged cart fires nothing', async () => {
    const t = await setup();
    await t.fetch('/cart.js');
    await settle();
    t.standard('note-update', { context: 'standard-action' });
    await settle();
    assert.deepEqual(t.types(), ['shopify:cart-fetched', 'shopify:cart-updated']);
  });
});

describe('setup & environment', () => {
  test('uses Shopify.routes.root for the internal cart read', async () => {
    const t = await setup({ shopify: { routes: { root: '/fr/' } } });
    await t.fetch('/fr/cart/add.js', post({ id: 1 }));
    await settle();
    assert.ok(t.server.requests.includes('/fr/cart.js'));
    assert.equal(t.of('shopify:cart-added')[0].detail.cart.item_count, 1);
  });

  test('the internal cart read does not fire cart-fetched', async () => {
    const t = await setup();
    await t.fetch('/cart/add.js', post({ id: 1 }));
    await settle();
    assert.equal(t.of('shopify:cart-fetched').length, 0);
  });

  test('loading the script twice does not double-wrap', async () => {
    const t = await setup();
    await loadScript();
    await t.fetch('/cart/clear.js', { method: 'POST' });
    await settle();
    assert.equal(t.of('shopify:cart-cleared').length, 1);
  });

  test('importing without a window (SSR) is a no-op', async () => {
    const saved = globalThis.window;
    delete globalThis.window;
    try {
      await assert.doesNotReject(loadScript());
    } finally {
      globalThis.window = saved;
    }
  });
});
