# Pathao Merchant (Courier) API: facts for tickets 17 and 21

Access date for every source below: 2026-12-13. Tags: [UNVERIFIED] = not found in a primary source. [INFERENCE] = my conclusion, not stated by Pathao. [OBSERVED] = seen in a live call to the sandbox on 2026-12-13.

## Summary for the plan

- One REST API, two hosts: production `https://api-hermes.pathao.com`, sandbox `https://courier-api-sandbox.pathao.com`. Auth is OAuth2 "password" grant: the merchant's own panel e-mail and password plus a client ID and secret. Tokens expire (sandbox gave 90 days [OBSERVED]); a refresh token exists.
- For Bangladesh, `recipient_city`, `recipient_zone` and `recipient_area` are optional. If we leave them out, Pathao fills them from `recipient_address`. If we send them, they must be valid Pathao IDs. So the Police station mapping in ticket 17 is optional for booking.
- Webhooks are signed only by a shared secret that the merchant chooses: Pathao sends it back as plain header `X-PATHAO-Signature`. There is no HMAC and no event ID. Pathao also sends a handshake event (`webhook_integration`) that must be answered with HTTP 202 and one fixed header.
- The `order.paid` (Payment_Invoice) webhook carries only `invoice_id` for one Consignment. It has no amounts. Payout amounts must come from the uploaded paid-invoice file, and I found no public description of that file [UNVERIFIED].
- No rate limit, retry policy or idempotency key is documented [UNVERIFIED]. The sandbox answered slowly (about 20 s per zone-list call in my run [OBSERVED]), so never fetch locations in a request path; cache them.

## 1. Environments, auth, credentials

Source for this section unless stated: Pathao "Developer API" page, https://merchant.pathao.com/courier/developer-api (accessed 2026-12-13). The page is behind the merchant login and is a single-page app. I read its content from the public script it loads, https://merchant.pathao.com/assets/developer-api-BUeN68N0.js. Also the official plugin https://github.com/pathao-eng/courier-woocommerce-plugin (files `pathao-bridge.php`, `plugin-api.php`, `settings-page.php`).

| Item | Value |
|---|---|
| Production base URL | `https://api-hermes.pathao.com` |
| Sandbox base URL | `https://courier-api-sandbox.pathao.com` |
| Token endpoint | `POST {base}/aladdin/api/v1/issue-token`, JSON body |
| Password grant body | `client_id`, `client_secret`, `grant_type: "password"`, `username` (panel login e-mail), `password` (panel login password) |
| Refresh grant body | `client_id`, `client_secret`, `grant_type: "refresh_token"`, `refresh_token` |
| Success 200 | `{token_type: "Bearer", expires_in, access_token, refresh_token}`. `expires_in` is in seconds. The docs sample shows 432000 (5 days). The sandbox returned 7776000 (90 days) [OBSERVED]. |
| Failure 400 | `{message: "The user credentials were incorrect.", type: "error", code: 400}` |
| Calling the API | `Authorization: Bearer <access_token>`, `Content-Type: application/json`, `Accept: application/json` |

Notes:

- The official plugin treats `expires_in` as seconds and defaults to 3600 when it is missing. It also calls `/aladdin/api/v1/external/login` (client ID and secret only) and `GET /aladdin/api/v1/user/short-info`. Neither is in the docs; treat them as undocumented and do not use them [INFERENCE].
- The password grant needs the merchant's real panel password. Keep it only in the secret store, and rotate it with the panel password [INFERENCE].
- Client ID and secret are created on the same Developer API page of the merchant panel (the page has a "generate credentials" action).
- Rate limits: no text about limits in the docs page; no `Retry-After` or rate-limit headers on the sandbox responses I saw [UNVERIFIED]. Use a small delay and back off on HTTP 429 anyway [INFERENCE].
- Error format is uniform: `{message, type: "error", code, errors?: {field: [messages]}}`. HTTP 422 carries the `errors` map. HTTP 401 for an expired or bad token is not documented [UNVERIFIED].

### Sandbox credentials: where they come from

The docs page has a "Sandbox/Test Environment Credentials" block. The page needs a merchant login, but the same values sit in a public script of the panel, https://merchant.pathao.com/assets/store-CvJW3zkT.js (the file name changes with each build). I used those published sandbox credentials only against the sandbox base URL, in memory, for read-only calls. They are not written in any file here or in the JSON. I did not look for or use production credentials.

## 2. Endpoints

All paths start with `/aladdin/api/v1`. Source: Developer API page (see section 1) unless a different source is named.

| Purpose | Method and path | Request | Success response | Notes |
|---|---|---|---|---|
| Issue / refresh token | `POST /issue-token` | see section 1 | 200 token object | |
| List stores | `GET /stores` | none | `data.data[]`: `store_id, store_name, store_address, is_active, city_id, zone_id, hub_id, is_default_store, is_default_return_store` | Paged, `per_page` up to 1000. [OBSERVED] 200 on sandbox. |
| Create store | `POST /stores` | `name, contact_name, contact_number, secondary_contact?, address (10-65 chars), city_id, zone_id, area_id` | store object | Needs Pathao approval, about 1 hour. Not needed for us: the merchant already has a store; use its `store_id`. |
| List cities | `GET /city-list` | none | `data.data[]`: `{city_id, city_name}` | [OBSERVED] 64 cities in sandbox. The plugin uses `/countries/1/city-list`. |
| List zones | `GET /cities/{city_id}/zone-list` | none | `data.data[]`: `{zone_id, zone_name}` | [OBSERVED] 200. Dhaka (city_id 1) has 367 zones in the sandbox. |
| List areas | `GET /zones/{zone_id}/area-list` | none | `data.data[]`: `{area_id, area_name, home_delivery_available, pickup_available}` | Shape from docs; not called live by me (see section 6). |
| Create order | `POST /orders` | see below | 200, see below | One Consignment per call. |
| Create bulk orders | `POST /orders/bulk` | `{orders: [order, ...]}` (same fields per order) | 202 `{message: "Your bulk order creation request is accepted, please wait some time to complete order creation.", type: "success", code: 202, data: true}` | Async: the response has no consignment IDs. 422 `errors.orders` if not an array. Prefer single `POST /orders` so we get each `consignment_id` at once [INFERENCE]. |
| Order short info | `GET /orders/{consignment_id}/info` | none | `data: {consignment_id, merchant_order_id, order_status, order_status_slug, updated_at, invoice_id}` | `invoice_id` is `null` until paid. 404 "Invalid order id" for an unknown ID. This is the call for Resync. |
| Price calculation | `POST /merchant/price-plan` | `store_id, item_type, delivery_type, item_weight, recipient_city, recipient_zone` (all required) | `data: {price, discount, promo_discount, plan_id, cod_enabled, cod_percentage, additional_charge, final_price}` | Sample: `cod_percentage` 0.01 (1%). |

I found no documented endpoint to register webhooks, to list or download invoices, or to look up an order by `merchant_order_id` [UNVERIFIED]. Webhooks are set in the panel (section 3).

### Create order: fields

| Field | Type | Required | Rule (from docs) |
|---|---|---|---|
| `store_id` | integer | yes | The merchant's store; sets the pickup location. |
| `merchant_order_id` | string | no | "Merchant order info/tracking id". No length or uniqueness rule is stated [UNVERIFIED]. We should send our Order number. |
| `recipient_name` | string | yes | 3 to 100 characters. |
| `recipient_phone` | string | yes | Exactly 11 characters for Bangladesh, example format `017XXXXXXXX`. Send as local number without `+880` [INFERENCE]. |
| `recipient_secondary_phone` | string | no | Same length rule. |
| `recipient_address` | string | yes | 10 to 220 characters. |
| `recipient_city`, `recipient_zone` | integer | no (Bangladesh) | "Do not send a null value"; if omitted Pathao fills them from the address. Also see https://pathao.com/bn/blog/api-merchant-auto-address-feature/ (2025-07-23): if you send them, the mapping must be valid. |
| `recipient_area` | integer | no | Same. |
| `delivery_type` | integer | yes | 48 = Normal delivery, 12 = On-demand delivery. |
| `item_type` | integer | yes | 1 = Document, 2 = Parcel. Use 2 for cosmetics. |
| `item_quantity` | integer | yes | Number of parcels. |
| `item_weight` | float | yes | Minimum 0.5 kg, maximum 10 kg. |
| `amount_to_collect` | integer | yes | The Cash on delivery amount the Delivery partner collects. Use 0 for an order with nothing to collect. |
| `special_instruction` | string | no | No length limit stated [UNVERIFIED]. |
| `item_description` | string | no | No length limit stated [UNVERIFIED]. |

The docs also show a variant of the example with `sender_name` (3 to 64 characters) and `sender_phone` (11 characters). It is not marked required in the main example [UNVERIFIED which stores need it].

Success 200: `{message: "Order Created Successfully", type: "success", code: 200, data: {consignment_id, merchant_order_id, order_status: "Pending", delivery_fee}}`. The `consignment_id` is a 14-character string. Failure 422: `{message: "Please fix the given errors", type: "error", code: 422, errors: {field: ["The ... field is required."]}}`.

No idempotency key exists for booking [UNVERIFIED]. If a booking call times out, we cannot look the order up by `merchant_order_id` through the API. So store a "booking started" mark before the call and make staff check the Pathao panel before re-booking [INFERENCE].

## 3. Webhooks

Sources: Developer API page, "Webhook Integration" section (see section 1); official plugin https://github.com/pathao-eng/courier-woocommerce-plugin (`pathao-bridge.php`); https://github.com/pathao-eng/courier-woocommerce-plugin/issues/46.

**Registration.** In the merchant panel, Developer API page, "Webhook Integration": enter a Callback URL (HTTPS URL, POST) and a Webhook secret, and choose "All events" or selected events. The merchant chooses the secret ("Secret provided by you during integration"). There is a TEST button per event. Registering is a panel action, not a public API call [INFERENCE from the docs having no such endpoint].

**What Pathao sends.** A `POST` with JSON body and two headers: `Content-Type: application/json` and `X-PATHAO-Signature: <the webhook secret>`. Verification = compare the header with our stored secret (plain equality, no HMAC, no timestamp). Use a constant-time compare and HTTPS [INFERENCE].

**Integration handshake.** When the callback is saved or tested, Pathao posts `{"event": "webhook_integration"}`. The panel then checks that our URL:

1. is reachable;
2. resolves within 3 redirects;
3. has a valid SSL certificate, if HTTPS;
4. answers within 10 seconds;
5. returns HTTP **202** for this event;
6. returns a response header (name and value shown in the panel; optional now, "in the future" required): the official plugin sends `X-Pathao-Merchant-Webhook-Integration-Secret: f3992ecc-59da-4cbe-a049-a13da2018d51`. This value is a fixed constant printed in the plugin and in issue #46, not our secret. The panel reads the header name and value from the merchant's own data, so confirm the value in the panel when the merchant logs in [UNVERIFIED whether it is per merchant].

Issue #46 says a failing check can make Pathao delete an active webhook. So the endpoint must answer the handshake correctly before it goes live.

**Retries, ordering, idempotency.** The docs state no retry policy, no event ID and no ordering guarantee [UNVERIFIED]. The docs also do not state what status we should return for real events; return 202 as for the handshake [INFERENCE]. Dedupe key: `consignment_id` + `event` + `updated_at` [INFERENCE]. `consignment_id` + `event` alone (as in the ticket) would drop a legitimate second `order.updated`. Make the status change only move forward and ignore a stale `updated_at`.

**Payload properties.**

| Property | Meaning |
|---|---|
| `consignment_id` | 14 characters, always present. |
| `merchant_order_id` | The value we sent at booking. Can be null in a return sample. |
| `event` | Event slug such as `order.delivered`. |
| `order_status`, `order_status_slug` | Text status, e.g. "Partial Delivery" / `PARTIAL_DELIVERY`. The format differs from the short-info call (sample slug `Pending`), so map on `event`, not on slug [INFERENCE]. |
| `updated_at` | Local time of Bangladesh (GMT+6), `YYYY-MM-DD HH:mm:ss`. |
| `timestamp` | ISO time. |
| `store_id` | Store of the order. |
| `reason` | Free text on failure, return and partial events. |
| `delivery_fee`, `total_fee` | Only on `Order_Created`, `Order_Updated`, `Pickup_Requested`, `At_the_Sorting_HUB`. `total_fee` = delivery fee + COD fee + additional charge − discounts. |
| `collected_amount` | On delivered, partial delivery, paid-return and exchange events. |
| `invoice_id`, `payment_status` | On the Payment_Invoice event. |
| `return_consignment_id`, `return_type` | On the three return-leg events. `return_type` is one of `return`, `paid-return`, `exchange`, `partial-delivery`. |

### Event to our status

"Our status" uses the GLOSSARY words. Handed over is defined there as "booked with Pathao and given a Consignment", so a successful `POST /orders` already makes the Order Handed over. The later events below only add Order log lines unless noted.

| Event value | Event slug | Our action |
|---|---|---|
| `Order_Created` | `order.created` | Stay Handed over; log; save `delivery_fee`, `total_fee`. |
| `Order_Updated` | `order.updated` | Log; refresh fees. |
| `Pickup_Requested` | `order.pickup-requested` | Log; refresh fees. |
| `Assigned_for_Pickup` | `order.assigned-for-pickup` | Log. |
| `Picked` | `order.picked` | Log. Goods have physically left us. |
| `Pickup_Failed` | `order.pickup-failed` | Log; flag for staff [INFERENCE]. |
| `Pickup_Cancelled` | `order.pickup-cancelled` | Log; flag for staff [INFERENCE]. |
| `At_the_Sorting_HUB` | `order.at-the-sorting-hub` | Log; refresh fees. |
| `In_Transit` | `order.in-transit` | Log. |
| `Received_at_Last_Mile_HUB` | `order.received-at-last-mile-hub` | Log. |
| `Assigned_for_Delivery` | `order.assigned-for-delivery` | Log. |
| `On_Hold` | `order.on-hold` | Log; flag for staff [INFERENCE]. |
| `Delivery_Failed` | `order.delivery-failed` | Log with `reason`; flag for staff [INFERENCE]. |
| `Delivered` | `order.delivered` | **Delivered**. Save `collected_amount`; compare with the Order's amount to collect. |
| `Partial_Delivery` | `order.partial-delivery` | **Partial delivery**. Save `collected_amount` and `reason`; the refused items return as a Return. |
| `Return` | `order.returned` | **Returned**. Save `reason`. |
| `paid_return` | `order.paid-return` | Return where `collected_amount` is sent. Exact meaning is not documented [UNVERIFIED]; log and flag for staff. |
| `exchange` | `order.exchanged` | Exchange flow. Not in our scope; log and flag [INFERENCE]. |
| `return_id_created` | `order.return-id-created` | Return leg started (`return_consignment_id`); log. |
| `return_in_transit` | `order.return-in-transit` | Log. |
| `Returned_to_Merchant` | `order.returned-to-merchant` | Goods are back with us: staff can put stock back [INFERENCE]; log. |
| `Payment_Invoice` | `order.paid` | **Pathao payout** event: see section 4. |
| `store_created`, `store_updated` | `store.created`, `store.updated` | Ignore (we do not create stores). |

When the Order is not found for a `consignment_id`, log and answer 202 so Pathao does not treat the callback as failed [INFERENCE].

## 4. Pathao payout (invoice)

- **Webhook.** `Payment_Invoice` / `order.paid` sample payload: `consignment_id`, `merchant_order_id`, `payment_status: "Paid"`, `invoice_id`, `updated_at`. There is one event per Consignment, and **no amounts** (no collected amount, delivery fee, COD fee, discount or payout). The same `invoice_id` repeats across many Consignments of one payout. So the webhook can link Consignments to an invoice, but cannot give the payout total.
- **Resync.** `GET /orders/{consignment_id}/info` returns `invoice_id` (null until paid). Resync can fill the link if a webhook was lost.
- **Expected amount per Consignment.** The GLOSSARY says Pathao payout = amount collected minus delivery charge and COD fee. From the API we can compute: `collected_amount` (Delivered or Partial delivery webhook) minus `total_fee` (fee events) [INFERENCE]. Compare this with the uploaded file.
- **Paid-invoice file.** I did not find a public description of the export (format, columns such as collected amount, delivery fee, COD fee, discount, payout) [UNVERIFIED]. Help-center pages only say that payments are made on 5 days a week to a bank account or bKash: https://help.pathao.com/how-will-i-receive-payment/ . The merchant panel's payment pages need a login. Ask the merchant for one real sample file (with names and phone numbers removed) before building the parser in ticket 21.
- **Partial delivery rules** (how the customer is charged): https://help.pathao.com/product-partial-delivery/ . I did not extract detailed fee rules from it [UNVERIFIED].
- **Re-post is a no-op.** Key a payout line by `invoice_id` + `consignment_id`; the webhook and the uploaded file can then be applied in any order [INFERENCE, matches ticket 21].

## 5. Locations, Police stations and production IDs

- The Pathao hierarchy is city → zone → area, each with an integer ID. IDs are used in `recipient_city`, `recipient_zone`, `recipient_area` and in the price call.
- Our Police station is not a Pathao concept. Mapping Police station → Pathao zone (and optionally area) needs a table that staff can edit [INFERENCE]. Booking works without it, because Pathao resolves the address itself (section 2).
- Do sandbox IDs equal production IDs? Not documented [UNVERIFIED]. The docs' own example lists show Dhaka = 1, Chittagong = 2, Rajshahi = 4, and the sandbox returned Dhaka = 1 [OBSERVED], which suggests shared master data, but the sandbox returned 64 cities and the zone/area lists may differ [INFERENCE]. Do not ship sandbox IDs into production. Re-fetch from production with the real credentials, in a background job, and store the result.
- Saved sandbox data: `docs/admin-upgrade/research/data/pathao-sandbox-locations.json`. It is **partial**, see section 6.

## 6. Sandbox crawl result and limits

File: `data/pathao-sandbox-locations.json` (read-only calls with the public sandbox credentials from the docs; no order or store was created).

- Fetched: city list (64 cities), zone lists for 30 of the 64 cities (858 zones, including Dhaka with 367).
- **Not fetched**: zone lists for 34 cities (`zones: null`) and all area lists (`areas: null`, `meta.counts.areas = 0`). The run was cut short because the sandbox took roughly 20 seconds per zone-list call. The area-list endpoint was therefore not called live; its shape is from the docs only.
- `meta.complete` is `false`. The `note` in the file says the same. Re-run the crawl against production later instead of finishing the sandbox one.
- The sandbox store list holds about 119 stores that are not ours (shared test account). Do not use sandbox store IDs for anything.

## 7. What the merchant must supply (env vars)

| Env var | Meaning | Where it comes from |
|---|---|---|
| `PATHAO_BASE_URL` | `https://api-hermes.pathao.com` for production, sandbox URL for tests | Section 1. |
| `PATHAO_CLIENT_ID` | OAuth client ID | Merchant panel, Developer API page. |
| `PATHAO_CLIENT_SECRET` | OAuth client secret | Same page. |
| `PATHAO_USERNAME` | Panel login e-mail | Merchant. |
| `PATHAO_PASSWORD` | Panel login password | Merchant. |
| `PATHAO_STORE_ID` | Integer store ID used for `store_id` | Merchant panel or `GET /stores`. |
| `PATHAO_WEBHOOK_SECRET` | Value we expect in `X-PATHAO-Signature` | We generate it and type it into the panel's webhook form; it is not issued by Pathao. |

Also needed: the public HTTPS callback URL for the panel (a Roopelle-owned URL; has to answer the handshake in section 3).

## Open questions

1. What are the exact columns and file format of the Pathao paid-invoice export? Need a sample file from the merchant [UNVERIFIED].
2. Is the handshake response header value the same for every merchant, or per merchant? The panel shows it after login.
3. Does Pathao retry failed webhook deliveries, how often, and in which order do events arrive? Not documented.
4. Are there rate limits on the API? Not documented.
5. Are production city, zone and area IDs the same as the sandbox ones? Not documented.
6. Does the Payment_Invoice event fire per Consignment only, or also once per invoice? The sample shows per Consignment.
7. What do `paid_return` and `exchange` mean for fees and for our Returned status?
8. Should Handed over be set at booking (GLOSSARY wording) or only at `order.picked`? I followed the GLOSSARY.
9. Does Pathao reject a duplicate `merchant_order_id`?
10. Do we skip the Police station → Pathao zone mapping and let Pathao read the address (it is optional), or keep the mapping for pricing and delivery quality?

## Sources

- Pathao Developer API page (login-gated): https://merchant.pathao.com/courier/developer-api , content read from https://merchant.pathao.com/assets/developer-api-BUeN68N0.js ; sandbox credential block rendered from https://merchant.pathao.com/assets/store-CvJW3zkT.js (accessed 2026-12-13).
- Pathao official WooCommerce plugin: https://github.com/pathao-eng/courier-woocommerce-plugin (accessed 2026-12-13).
- Plugin issue on webhook checks: https://github.com/pathao-eng/courier-woocommerce-plugin/issues/46 (accessed 2026-12-13).
- Pathao blog, auto address feature (2025-07-23): https://pathao.com/bn/blog/api-merchant-auto-address-feature/ (accessed 2026-12-13).
- Pathao help center: https://help.pathao.com/how-will-i-receive-payment/ , https://help.pathao.com/product-partial-delivery/ , https://help.pathao.com/integrate-pathao-panel-with-website/ (accessed 2026-12-13).
- Live sandbox calls, base URL `https://courier-api-sandbox.pathao.com` (2026-12-13): `issue-token`, `GET /stores`, `GET /city-list`, `GET /cities/{id}/zone-list`.
- Our spec: `docs/admin-upgrade/tickets/` tickets 17 and 21; `GLOSSARY.md`.
