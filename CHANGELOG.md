# Changelog

All notable changes to this project. Versions follow [Semantic Versioning](https://semver.org/).

## 1.3.1 — 2026-12-26

No code changes.

### Changed
- Releases are now published to npm from GitHub Actions, with
  [provenance](https://docs.npmjs.com/generating-provenance-statements), so you can check that
  a version was built from this repo.

## 1.3.0 — 2026-12-26

### Added
- **Changes made with `Shopify.actions.updateCart` are now caught.** Shopify's standard
  storefront actions (June 2026) write through the Storefront API, not `/cart/*.js`, so there
  was no request to intercept: note, discount and attribute changes were missed entirely, and
  line changes were only caught when the theme happened to re-read the cart. The script now
  listens for Shopify's `shopify:cart:*-update` events, waits for the change to finish, reads
  `/cart.js` and fires `shopify:cart-updated` once (de-duplicated against the theme's own reads).
  Theme events that wrap a `/cart/*.js` call add no extra request. No existing event or
  `detail` shape changes.

## 1.2.1 — 2026-12-26

### Fixed
- One `shopify:cart-updated` per add on themes that read the cart right after adding
  (Horizon reads `/cart.json`). 1.2.0 sent two identical ones, so listeners that act once per
  event (analytics, toasts, opening a drawer) ran twice. `shopify:cart-added` still fires
  for every add, and other mutations still always fire `shopify:cart-updated`.

### Docs
- README: screenshots of the events firing on a real Shopify store (Horizon theme).

## 1.2.0 — 2026-12-26

Bug fixes. Event names and `detail` shapes are unchanged.

### Fixed
- **No more fetch loops.** `shopify:cart-updated` no longer fires for a cart read
  (`/cart.js`, `/cart.json`) that returns the same cart as last time. Before, a listener that
  re-read the cart on `shopify:cart-updated` caused an endless request loop.
  `shopify:cart-fetched` still fires on every read.
- **No stale carts.** When responses arrive out of order (e.g. rapid add-to-cart clicks),
  an older cart is no longer re-broadcast as `shopify:cart-updated` after a newer one.
- XHR requests with `responseType = 'json'` were silently dropped. They now fire events.
- `/cart.json` reads (used by Shopify's Horizon theme) are now detected as `shopify:cart-fetched`.
- `fetch(new URL(...))` cart calls are now detected.
- A reused `XMLHttpRequest` object no longer fires duplicate events.
- XHR timeouts now fire `shopify:cart-error`.
- Importing during SSR (no `window`) no longer throws.
- The cart read after `/cart/add` uses `Shopify.routes.root`, so it follows the store's locale path.

### Changed
- The minified build (`events-broadcast.min.js`) is now published to npm, and the CDN
  default (`cdn.jsdelivr.net/npm/shopify-cart-broadcast`) serves it. It's built on `prepack`,
  so it's in the package whether you publish with npm, pnpm, Yarn or Bun.
- Install docs for pnpm, Yarn, Bun and Deno. CI installs the packed package with npm, pnpm,
  Yarn and Bun and checks that it imports and bundles.
- Added a test suite (runs under Node and `bun test`) and CI.

## 1.1.0

- Docs: live event-feed demo and README hero GIF.

## 1.0.0

- Initial release.
