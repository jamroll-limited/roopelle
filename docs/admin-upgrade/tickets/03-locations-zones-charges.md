# 03: Police stations, Zones and per-station delivery charge

**What to build:** The full Bangladesh list of divisions, districts and Police stations is loaded once, and an Admin can add a missing Police station. Admin groups Police stations into Zones, each with a delivery charge, and a Police station can override its Zone's charge. Anything that needs a delivery charge asks one place, which resolves station override, then Zone, then a fallback. Addresses and orders store the Police station alongside the address text. The district-name zones and shipping-method charges are migrated into this model and removed. (The default Delivery partner per Zone and station is added in ticket 14.)

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Divisions, districts and Police stations are seeded and can be browsed and searched in the admin
- [x] An Admin can add a Police station under a district and it appears in pickers at once
- [x] An Admin can create a Zone, add Police stations to it and set its charge; a station belongs to at most one Zone
- [x] A Police station's charge override wins over its Zone; removing the override falls back to the Zone
- [x] The charge lookup returns station override, Zone charge, or the fallback, in that order, and is the only place the storefront and admin get a charge from
- [x] Existing shipping zones and method charges are migrated so current districts still price the same; the old district-string zones are removed
- [x] Saved addresses accept a Police station and keep the free-text address line

**Facts for the seed** (`../research/bd-locations.md`):

- Seed from `../research/data/bd-locations.json`: 8 divisions, 64 districts, 612 Police stations (495 upazilas + 117 city police stations), each with English and Bangla names.
- Keep each row's `id` as an external code beside our own key: BBS geocodes for divisions, districts and upazilas (`BD3026`, `BD30260072`), and `MT-<district code>-<slug>` for city stations. Admin-added stations have no code.
- Missing from the open data and to be added by an Admin before switch-over: Fatullah, Siddhirganj, Ashulia and a few similar stations inside an upazila.
- Starter Zones from the live site: "Inside Dhaka" Tk 70 for every Police station in Dhaka district, fallback Tk 130. The new app's seed (`apps/backend/prisma/seed.ts`) has 80 and 120, so use the live figures. Whether "Inside Dhaka" covers Savar, Dhamrai, Keraniganj, Nawabganj and Dohar is an owner decision.

## Comments

- Built as `apps/backend/prisma/locations.prisma` plus migration `20261214030000_locations_zones_charges`. The charge lookup is `resolveStation` / `delivery` in `apps/backend/src/modules/cart/shipping.ts`; cart, checkout, `GET /delivery` and the admin all use it.
- Admin: Locations page (`/locations`, permission `location.manage`, Admin role only) with a Police stations tab and a Zones tab. Storefront: a Division, District and optional Police station picker in the cart and checkout. A district with no Police station chosen is priced by the fallback Zone.
- Migration: a zone with several methods takes the cheapest active method's charge (the old rule took the first by sort order); `minOrderAmount` is dropped; Netrokona and Chapainawabganj are renamed to the open data's Netrakona and Chapainababganj in saved addresses and carts. `test/locations-migration.test.ts` runs the move against a database built at the previous migration.
- Seed uses the live figures: Inside Dhaka Tk 70 (free from Tk 2,000), fallback Outside Dhaka Tk 130. Owner decision still open: whether Inside Dhaka covers Savar, Dhamrai, Keraniganj, Nawabganj and Dohar (all Dhaka district stations are in it for now). Fatullah, Siddhirganj, Ashulia and similar stations still need adding by an Admin.
- Delivery partner per Zone and station is ticket 14.
