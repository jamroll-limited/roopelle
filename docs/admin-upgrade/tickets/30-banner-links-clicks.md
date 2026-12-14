# 30: Banner link types, popup position and click counts

**What to build:** Banners gain a link type (product, category, brand, offer page or URL) and value, a popup position beside home slider and category top, and a click count. Storefront banner links go through a redirect that counts the click, skipping obvious bots and repeat clicks from the same visitor in a short window. Banners outside their start and end dates stop showing.

**Blocked by:** None (can start immediately)

**Status:** in-review (3 of 4 criteria proven by tests; popup dialog not yet checked in a browser)

- [x] Each link type resolves to the right storefront page; a deleted target falls back to the home page
- [x] A click through the redirect increments the count once; a repeat within the window or a known bot does not
- [ ] The popup banner shows on the storefront and can be closed (served and window-filtered: tested; dialog show/close: built and typechecked, not run in a browser)
- [x] Expired or not-yet-started banners are not served

## Comments

- `GET /api/v1/banners/:id/go` resolves the link (product, category, brand by id; offer page and URL by value), answers 302 with `no-store`, and sends deleted, archived, switched-off, unknown or unsafe targets to `/`. It counts once per banner per visitor (Redis key from IP + user-agent, 30 minutes); bots, scripts, empty user-agents and non-GET requests are redirected but not counted. If Redis is down the click is not counted.
- `GET /api/v1/banners?placement=` and the homepage banner sections serve only active banners whose start/end window contains now, and never expose `clickCount` or `linkValue`.
- Migration `20261214300000_banner_links_clicks`: adds `BannerLinkType`, `linkType`, `linkValue`, `clickCount` and the POPUP placement; every non-blank `linkUrl` becomes `linkType = URL` with the trimmed value as `linkValue`, then `linkUrl` is dropped. Run against the dev database copy and checked by hand; there is no automated test for the data move.
- The click count is read-only in the admin (a column in the list); the admin form's `clickCount` is ignored.
- Storefront: slider and category-top banners link through the redirect; the popup (`components/banner-popup.tsx`) is a native `<dialog>` that shows once per browser session, focuses its close button, closes with Esc or the button, and only receives banners inside their window.
- Tests: `apps/backend/test/banners.test.ts` (11 tests) covers link resolution per type, deleted-target fallback, once-per-window counting, bots, the start/end window, and admin validation and permissions.
- Not done: the popup dialog was not opened in a browser. The three servers started cleanly, but the browser check script was aborted by the run limit. Open the storefront with a POPUP banner in the admin, confirm the dialog appears once per session, closes with Esc and the button, and that a click lands on the target with `clickCount` up by one.
