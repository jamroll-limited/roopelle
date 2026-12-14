# 14: Delivery partners, default partner per area and Delivery man phone pages

**What to build:** An Admin lists Delivery partners: in-house Delivery men (each linked to an Employee with the Delivery man Role) and couriers (Pathao). Each Zone gets a default Delivery partner and a Police station can override it, resolved the same way as the charge. A Delivery man signs in to mobile-first admin pages that show only My handovers, My orders and My ledger, limited to his own records; the pages are empty until tickets 16, 18 and 20 fill them.

**Blocked by:** 01, 03

**Status:** done

- [x] An Admin can create, edit and deactivate in-house and courier Delivery partners; an in-house partner must link to an active Delivery man Employee
- [x] A Zone's default partner applies to its Police stations; a station override wins; the lookup returns the partner for any station
- [x] A Delivery man sees only his three pages and gets 403 on every other admin endpoint and on other Delivery men's records
- [x] The Delivery man pages work on a phone-sized screen (Playwright check at a mobile viewport)
- [x] Deactivating a Delivery partner keeps their history and removes them from new assignments

## Comments

- Backend: `DeliveryPartner` model and migration `20261214140000_delivery_partners` (also adds `Zone.deliveryPartnerId` and `PoliceStation.deliveryPartnerId`, and inserts the courier partner Pathao). `src/modules/delivery/partners.ts` holds the one lookup (`partnerForStation`: station, else Zone, else fallback Zone) and the assignable check; `partners.controller.ts` serves `/admin/delivery-partners`; `delivery-man.controller.ts` serves `/admin/me/*` and `/admin/delivery-men/:partnerId/*`. Admin UI: Setup > Delivery partners, partner selects and columns under Locations, and the three Delivery man pages. A user without `dashboard.view` is sent from `/` to the first page the menu offers.
- Deactivating keeps the partner row, its Employee link and its Zone and station links, so history is unchanged. A deactivated partner cannot be chosen for a Zone or Police station (400); a link that already points at it can stay. An inactive in-house partner cannot be turned back on while its Employee is inactive or no longer holds the Delivery man Role.
- The three Delivery man pages are empty on purpose: Handovers, Orders in delivery and the Partner ledger arrive with tickets 16, 18 and 20. Each response already carries the signed-in Delivery man's `partner` (or `null` before an Admin links him), so those tickets only fill `items` and `lines`, filtered by that partner id.
- Proof: `apps/backend/test/delivery-partners.test.ts` covers all five items, including a sweep of every `/admin` route as a Delivery man (403 except his three own `/me` routes) and another Delivery man's records (403). `e2e/tests/delivery-man.spec.ts` runs the phone-size check at 390px. It runs against the e2e stack by default; `ADMIN_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` point it at another stack.
