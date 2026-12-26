# 🛒 Shopify Cart Broadcaster

[![npm version](https://img.shields.io/npm/v/shopify-cart-broadcast.svg)](https://www.npmjs.com/package/shopify-cart-broadcast)
[![npm downloads](https://img.shields.io/npm/dm/shopify-cart-broadcast.svg)](https://www.npmjs.com/package/shopify-cart-broadcast)
[![minzipped size](https://img.shields.io/bundlephobia/minzip/shopify-cart-broadcast.svg)](https://bundlephobia.com/package/shopify-cart-broadcast)
[![jsDelivr hits](https://img.shields.io/jsdelivr/npm/hm/shopify-cart-broadcast.svg)](https://www.jsdelivr.com/package/npm/shopify-cart-broadcast)
[![license](https://img.shields.io/npm/l/shopify-cart-broadcast.svg)](./LICENSE)

**Reliable cart events for any Shopify theme — in one `<script>` tag.**

<p align="center">
  <img src="https://raw.githubusercontent.com/Rabin-p/shopify-cart-broadcast/main/media/demo.gif" alt="Adding to cart fires shopify:cart-added and shopify:cart-updated DOM events in real time, driving a live free-shipping bar" width="660">
</p>

Shopify themes don't emit consistent, trustworthy cart events. So everyone building a
cart drawer, free-shipping bar, upsell widget, or analytics hook ends up monkey-patching
`window.fetch` by hand — and missing the requests that go through `XMLHttpRequest`.

This is that monkey-patch, done right. It intercepts **both** `fetch` and `XHR`, watches
the Shopify Cart API, and re-broadcasts every change as a clean DOM `CustomEvent`.

```js
window.addEventListener('shopify:cart-updated', (e) => {
  console.log('Cart changed!', e.detail.cart);
});
```

- 🪶 **Zero dependencies**, under 2 KB gzipped, single file.
- 🔌 Covers `fetch` **and** `XMLHttpRequest` — works no matter how your theme/apps talk to the cart.
- 🧩 Also catches changes made with Shopify's own `Shopify.actions.updateCart` ([details](#shopifys-standard-events-and-updatecart)).
- 🎯 Re-fetches the **true cart state** after `/cart/add` (which only returns the added line, not the whole cart).
- 📡 One master `shopify:cart-updated` event for "something changed, re-render": de-duplicated and never out of order.
- 🛡️ Listener errors are isolated — a throwing handler never breaks the store's add-to-cart.

---

## Quick start

### Option A — CDN (great for demos & quick installs)

Add this to your theme's `theme.liquid`, just before `</head>`:

```html
<script src="https://cdn.jsdelivr.net/npm/shopify-cart-broadcast@1/events-broadcast.min.js"></script>
```

`@1` gets every bug fix in 1.x and never a breaking change. Pin an exact version
(e.g. `@1.2.0`) if you'd rather upgrade by hand.

### Option B — package manager

Use whichever you like:

```bash
npm install shopify-cart-broadcast
pnpm add shopify-cart-broadcast
yarn add shopify-cart-broadcast
bun add shopify-cart-broadcast
deno add npm:shopify-cart-broadcast
```

Then import it once, as early as possible in your bundle:

```js
import 'shopify-cart-broadcast';
```

It has no dependencies, so it also works with pnpm's strict `node_modules` and Yarn Plug'n'Play.
Bundlers (Vite, esbuild, webpack, Rollup, `bun build`) keep it in the bundle. Importing it
during SSR does nothing, so it won't break a server build.

### Option C — self-host

Download [`events-broadcast.js`](./events-broadcast.js), drop it in your theme's `assets/`,
and reference it from `theme.liquid`:

```liquid
<script src="{{ 'events-broadcast.js' | asset_url }}" defer></script>
```

---

## Events

Every event's `detail` includes the full `cart` object and the original request `payload`.

| Event | Fires when | `detail` shape |
|---|---|---|
| `shopify:cart-added` | An item is added (`POST /cart/add`) | `{ cart, itemsAdded, payload }` |
| `shopify:cart-changed` | A line is changed (`POST /cart/change`) | `{ cart, payload }` |
| `shopify:cart-updated-items` | Items updated (`POST /cart/update`) | `{ cart, payload }` |
| `shopify:cart-cleared` | Cart emptied (`POST /cart/clear`) | `{ cart, payload }` |
| `shopify:cart-fetched` | Cart read (`GET /cart.js` or `/cart.json`) | `{ cart, payload }` |
| **`shopify:cart-updated`** | **After any cart change** — your go-to for UI sync | `{ cart }` |
| `shopify:cart-error` | A cart request fails (non-2xx or network) | `{ endpoint, error, payload }` |

> For `shopify:cart-added`, the script automatically calls `/cart.js` so `detail.cart`
> is the **complete** cart, while `detail.itemsAdded` holds just what was added.

### When does `shopify:cart-updated` fire?

- After every `add`, `change`, `update` and `clear`. One exception: if the theme reads the
  cart right after an add (Horizon reads `/cart.json`) and that read already announced the new
  cart, the add doesn't announce it a second time. You get one `shopify:cart-updated` per add.
- After a cart **read** (`/cart.js`, `/cart.json`) only if the cart is different from the last
  one broadcast. So re-reading the cart inside a `shopify:cart-updated` listener is safe and
  won't loop. Need every read? Listen to `shopify:cart-fetched`.
- Never with an older cart than one it already sent. If responses arrive out of order (e.g.
  rapid add-to-cart clicks), the late, stale one is skipped.
- After a change made through Shopify's `Shopify.actions.updateCart` (see below).

### Shopify's standard events and `updateCart`

Since June 2026 Shopify has its own [standard storefront events and actions](https://shopify.dev/docs/api/storefront-events-and-actions).
`Shopify.actions.updateCart` writes through the Storefront API instead of `/cart/*.js`, so
there's no Cart API request to intercept. To cover it, the script also listens for Shopify's
`shopify:cart:lines-update`, `note-update`, `discount-update` and `attributes-update` events.
When one fires, it waits for the change to finish, reads `/cart.js`, and fires
**`shopify:cart-updated`** with the new cart, once, even if the theme also reads the cart itself.

- Only `shopify:cart-updated` fires for these changes. `cart-added`, `cart-changed` etc. stay
  tied to their Cart API endpoints, so their `detail` shapes don't change.
- Themes like Horizon and Dawn also send these events around their own `/cart/*.js` calls.
  Those calls are already intercepted, so no extra request is made.
- Shopify's events and this script's events can be used side by side.

---

## On a real store

Shopify's Horizon theme on a test store, with nothing changed except the one `<script>` tag.
The dark panel is a small listener added just for these screenshots (it's not part of the
package): it prints each event as it fires.

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/Rabin-p/shopify-cart-broadcast/main/media/real-store-add.png" alt="Horizon product page after Add to cart. The event panel shows shopify:cart-fetched, then one shopify:cart-updated and shopify:cart-added, with item_count 1 and $949.95."></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/Rabin-p/shopify-cart-broadcast/main/media/real-store-drawer.png" alt="Horizon cart drawer after increasing the quantity to 2. The event panel shows shopify:cart-changed and shopify:cart-updated with item_count 2 and $1,899.90."></td>
  </tr>
  <tr>
    <td><b>Add to cart.</b> Horizon reads <code>/cart.json</code> right after adding; you still get exactly one <code>shopify:cart-updated</code>.</td>
    <td><b>Cart drawer.</b> Changing the quantity fires <code>shopify:cart-changed</code> and <code>shopify:cart-updated</code> with the new total.</td>
  </tr>
</table>

---

## Example: a live free-shipping bar

```js
const THRESHOLD = 5000; // $50.00, in cents

window.addEventListener('shopify:cart-updated', (e) => {
  const total = e.detail.cart.total_price;
  const bar = document.querySelector('#free-shipping-bar');

  bar.textContent = total >= THRESHOLD
    ? '✅ You’ve unlocked free shipping!'
    : `You’re $${((THRESHOLD - total) / 100).toFixed(2)} away from free shipping.`;
});
```

See [`demo.html`](./demo.html) for a runnable example (no Shopify store required).

---

## How it works

The script wraps `window.fetch`, `XMLHttpRequest.prototype.open`, and `.send` once
(guarded against double-init). When a request matches a Cart API endpoint, it lets the
real request run untouched, then dispatches the matching event asynchronously
(`setTimeout(0)`) so your listeners never block or alter Shopify's own cart handling.
It also listens for Shopify's standard cart events, to catch writes that don't go through
the Cart API (see [above](#shopifys-standard-events-and-updatecart)).

---

## Notes & limitations

- Request bodies passed as a `Request` object (rather than `fetch(url, { body })`) can't be
  read synchronously, so `payload` is reported as `'[Request Object Payload]'`. The `cart`
  in `detail` is always accurate regardless.
- Load it **early** (before your theme/apps fire cart requests) so nothing is missed.
- Works with locale-prefixed URLs (`/fr/cart/add.js`), `URL` and `Request` objects, and
  `XMLHttpRequest` (including `responseType = 'json'`).
- Safe to import during SSR: it does nothing when there's no `window`.
- Full-page form posts (a plain `<form action="/cart/add">` with no JavaScript) reload the
  page, so there's no request to intercept.

---

## Contributing

Issues and PRs welcome. Any package manager works:

```bash
npm install && npm test     # or: pnpm install && pnpm test
                            #     yarn install && yarn test
                            #     bun install && bun test
```

The repo commits `package-lock.json` only; other lockfiles are gitignored.

See [CHANGELOG.md](./CHANGELOG.md) for what changed in each release. If this saved you an afternoon of monkey-patching, a ⭐ helps others find it!

## License

[MIT](./LICENSE)
