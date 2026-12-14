# 17: Pathao Consignments, webhooks and Resync

**What to build:** Each Police station can carry its Pathao city, zone and area IDs, filled from Pathao's location lists. Store books Pathao Consignments for Packed orders whose partner is Pathao, singly or in bulk, sending the cash to collect. A mapped station sends its IDs; an unmapped one is booked with the address text only, which Pathao resolves itself. A successful booking is the Handover for that order: it moves to Handed over, stores the consignment ID and sends the Handed over SMS with the tracking link. Pathao webhooks, verified and idempotent, update orders to Delivered, Partial delivery or Returned. A Resync button pulls the current status for open Consignments. All Pathao calls go through one adapter with a fake for tests.

**Blocked by:** 11, 14, 15

**Status:** done

- [x] An Admin can map Police stations to Pathao city, zone and area from lists the adapter fetched and stored; booking an unmapped station sends no location ids and still succeeds with the fake adapter
- [x] Booking with the fake adapter stores the consignment ID, moves the order to Handed over and sends one SMS with the tracking link; a failed booking leaves the order Packed and shows the reason
- [x] A webhook whose `X-PATHAO-Signature` does not equal the configured secret is refused; a valid one updates the order and writes the Order log; the same event posted twice (same consignment ID, event and `updated_at`) changes nothing the second time
- [x] The `webhook_integration` handshake gets HTTP 202 within 10 seconds with Pathao's integration header
- [x] Pathao delivered, partial and returned statuses map to Delivered, Partial delivery and Returned and update Customer counts
- [x] Resync updates open Consignments from the fake adapter and reports what changed
- [x] Credentials come from configuration; no secret is stored in the repository

**Facts from Pathao's docs** (`../research/pathao-api.md`):

- Hosts: production `https://api-hermes.pathao.com`, sandbox `https://courier-api-sandbox.pathao.com`. Token: `POST /aladdin/api/v1/issue-token`, password grant (client ID, client secret, panel e-mail, panel password), with a refresh grant.
- Book with single `POST /orders`, not `/orders/bulk`, because the bulk call answers 202 without consignment IDs. Fields: `store_id`, `merchant_order_id` (our Order number), `recipient_name` (3-100), `recipient_phone` (11 digits, `01XXXXXXXXX`), `recipient_address` (10-220), `delivery_type` 48, `item_type` 2, `item_quantity`, `item_weight` (0.5-10 kg), `amount_to_collect` (0 when nothing to collect). City, zone and area are optional for Bangladesh. Never send them as null.
- No idempotency key exists and orders cannot be looked up by `merchant_order_id`. Mark "booking started" before the call; after a timeout, staff check the Pathao panel before booking again.
- Webhook: Pathao posts JSON with header `X-PATHAO-Signature` equal to the secret we typed into the panel (no HMAC). Compare in constant time. Retries, ordering and an event ID are not documented, so only move status forward and ignore an older `updated_at`.
- Event to status: `order.delivered` to Delivered, `order.partial-delivery` to Partial delivery, `order.returned` to Returned. Pickup, transit, hold and failure events only write the Order log; failure and hold events flag the order for staff. `order.paid` belongs to ticket 21. Full table in the research file.
- Resync uses `GET /orders/{consignment_id}/info`.
- Pathao location lists are slow (about 20 seconds per call in the sandbox). Fetch them in a background job and store them; never fetch during a request. Sandbox IDs are not proven equal to production IDs, so fetch from production after the credentials arrive. `research/data/pathao-sandbox-locations.json` is a partial sandbox sample for tests only.
- Configuration: `PATHAO_BASE_URL`, `PATHAO_CLIENT_ID`, `PATHAO_CLIENT_SECRET`, `PATHAO_USERNAME`, `PATHAO_PASSWORD`, `PATHAO_STORE_ID`, `PATHAO_WEBHOOK_SECRET`.

## Comments

- Data: migration `20261214170000_pathao_consignments` (schema `apps/backend/prisma/pathao.prisma`) adds `PathaoCity`, `PathaoZone`, `PathaoArea`, `Consignment`, `PathaoWebhookEvent`, enum `ConsignmentState` and `PoliceStation.pathaoCityId`, `pathaoZoneId`, `pathaoAreaId`. No existing row is moved; the Pathao courier partner already came from ticket 14. `seed.ts` also upserts it for databases seeded earlier. See `docs/database-architecture.md`.
- Backend: everything Pathao goes through `PathaoAdapter` (`apps/backend/src/modules/pathao/adapter.ts`); `PATHAO_DRIVER=fake` (default under `NODE_ENV=test`) is an in-memory fake, `http` is the real client with token caching. `PathaoService` books, applies webhook events, resyncs and fetches locations; `OrdersService.move` makes every status change, so Order log rows, history and Customer counts follow the same path as any other transition. The Handed over SMS goes through `OrderSmsService` after the commit.
- Decisions: a `STARTED` Consignment is saved before the call because Pathao has no idempotency key; a timeout becomes `TIMED_OUT` with `needsStaffCheck` and the order cannot be booked again until staff use Clear check (it never retries by itself). A refusal leaves the order Packed with the reason. Pickup, hold and failure events only flag the Consignment for staff; `order.paid` only stores the invoice ID for ticket 21. Pathao's `updated_at` is Bangladesh time and is read as such.
- API: `GET /admin/pathao`, `POST /admin/pathao/book`, `POST /admin/pathao/resync`, `POST /admin/pathao/orders/:orderId/clear-check`, `GET /admin/pathao/locations`, `POST /admin/pathao/locations/sync` and the public `POST /webhooks/pathao` (the secret is the only check). Stations take `pathaoCityId`, `pathaoZoneId` and `pathaoAreaId` on `PATCH /admin/locations/stations/:id`. Documented in `docs/api-documentation.md`. Configuration: `PATHAO_DRIVER`, `PATHAO_BASE_URL`, `PATHAO_CLIENT_ID`, `PATHAO_CLIENT_SECRET`, `PATHAO_USERNAME`, `PATHAO_PASSWORD`, `PATHAO_STORE_ID`, `PATHAO_WEBHOOK_SECRET` (names only in `.env.example`; no value is in the repository).
- Admin: a Pathao page (`/pathao`, `handover.manage`) with the booking queue ("Send N to Pathao"), the Consignments to follow, "Resync with Pathao" and "Clear check"; a Consignment panel on the order detail; on Locations, "Fetch Pathao locations" and a Pathao city, zone and area picker on each Police station (`location.manage`).
- Tests: `apps/backend/test/pathao.test.ts` covers every box above with the fake adapter; the real `HttpPathaoAdapter` is tested against a stubbed `fetch` (login, token reuse and renewal after a 401, validation errors, timeout), so no test reaches Pathao.
