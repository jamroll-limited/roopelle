# Bangladesh divisions, districts and Police stations: seed data for ticket 03

Access date for every source below: 2026-12-13. Tags: [UNVERIFIED] = not confirmed in a primary source. [INFERENCE] = my conclusion.

## Summary for the plan

- Seed file: `data/bd-locations.json`. It has 8 divisions, 64 districts and 612 Police stations. 495 are upazilas and 117 are metropolitan police stations in 9 cities. Every row has an English and a Bangla name.
- Divisions, districts and upazilas come from `nuhil/bangladesh-geocode` (MIT). Every BBS code in it matches the government-sourced HDX file, so the IDs are BBS geocodes.
- City police stations have no public code, so their ID is built: `MT-<district BBS code>-<slug>`, for example `MT-BD3026-gulshan`.
- 29 rows need a human check before launch: 12 stations newer than the police site, named from Bangla Wikipedia (RMP 7, SMP 4, DMP Hatirjheel), and 17 rows with a name we transliterated ourselves (Mymensingh and Rangpur English names, Barishal Bangla names). All other city Bangla names also come from Bangla Wikipedia.
- Some real Police stations that are not upazilas are missing, for example Fatullah, Siddhirganj and Ashulia (all near Dhaka). Ticket 03 already lets an Admin add a missing Police station. Add these before switch-over.

## 1. Upazila or thana: what "Police station" means here

- A thana is a police jurisdiction (Bengal regulation of 7 November 1792). From 1982 each rural thana was renamed an upazila, the sub-district. So outside cities, one upazila is one Police station [INFERENCE: a few upazilas have extra stations, see section 5]. Sources: https://en.wikipedia.org/wiki/Thanas_of_Bangladesh, https://en.banglapedia.org/index.php/Thana.
- Cities with metropolitan police are split into several police stations that are not upazilas. The upazila lists leave most of them out. Dhaka district in the upazila list has only Savar, Dhamrai, Keraniganj, Nawabganj and Dohar, and none of the 50 Dhaka city stations.
- So "Police station" in our data is the upazila outside cities plus the metropolitan police station inside the 9 metro cities. This matches what customers and couriers say ("Mirpur", "Gulshan", "Savar"). The glossary term stays "Police station". "Upazila" and "thana" appear only in this file and in the `kind` field.

## 2. File format

```json
{ "meta": { "generated", "counts", "id_scheme", "sources", "caveats" },
  "divisions": [ { "id": "BD30", "name": "Dhaka", "bn_name": "ঢাকা",
    "districts": [ { "id": "BD3026", "name": "Dhaka", "bn_name": "ঢাকা",
      "police_stations": [ { "id": "MT-BD3026-gulshan", "name": "Gulshan", "bn_name": "গুলশান",
        "kind": "metro_thana", "unit": "DMP", "source": "name: police.gov.bd; bn_name: bn.wikipedia" } ] } ] } ] }
```

- `kind` is `upazila` or `metro_thana`. `unit` (metro only) is the police unit: DMP, CMP, KMP, RMP, SMP, BMP, GMP, RpMP, MMP.
- `id` never changes once seeded. Store it as an external code next to our own primary key, so an Admin-added station (no code) works the same way.
- Order: divisions, districts and stations are sorted by English name.

## 3. Counts (asserted when the file was built on 2026-12-13)

| Level | Count | Source |
|---|---|---|
| Divisions | 8 | nuhil, matches HDX ADM1 |
| Districts | 64 | nuhil, matches HDX ADM2 |
| Upazilas | 495 | nuhil, all 495 codes found in HDX ADM3 |
| Metro police stations | 117 | see table below |
| Police stations total | 612 | every district has at least one |

| City (unit) | Stations | English names from | Bangla names from |
|---|---|---|---|
| Dhaka (DMP) | 50 | police.gov.bd (49) + bn.wikipedia (Hatirjheel) | bn.wikipedia |
| Chattogram (CMP) | 15 | police.gov.bd + cmp.gov.bd | bn.wikipedia |
| Rajshahi (RMP) | 11 | police.gov.bd (4) + bn.wikipedia (7) | bn.wikipedia |
| Sylhet (SMP) | 9 | police.gov.bd (5) + bn.wikipedia (4) | bn.wikipedia |
| Khulna (KMP) | 8 | police.gov.bd | bn.wikipedia |
| Mymensingh (MMP) | 8 | our transliteration | bn.wikipedia |
| Gazipur (GMP) | 7 | gmp.gov.bd | bn.wikipedia |
| Rangpur (RpMP) | 6 | our transliteration | rpmp.gov.bd |
| Barishal (BMP) | 3 | police.gov.bd | our transliteration |

Five city stations are the same station as an upazila already in the list. They were kept once, as the upazila: CMP Karnaphuli, RMP Paba, SMP South Surma (upazila Dakkhin Surma), BMP Kotwali Model (upazila Barishal Sadar (Kotwali)) and GMP Sadar (upazila Gazipur Sadar). Narayanganj and Cumilla have city corporations but no metropolitan police, so their upazilas cover them.

## 4. Sources compared

| Source | Licence | Use | Verdict |
|---|---|---|---|
| nuhil/bangladesh-geocode, https://github.com/nuhil/bangladesh-geocode | MIT | Divisions, districts, upazilas, Bangla names, BBS codes | Base. Active (last push 2026-12-01), stable IDs, built from HDX |
| HDX COD-AB Bangladesh, https://data.humdata.org/dataset/cod-ab-bgd (source BBS, via OCHA) | CC BY-IGO | Cross-check of every code | All nuhil codes match. Its public file has 495 upazilas + 12 city corporations, no city police stations |
| Bangladesh Police unit pages, `https://www.police.gov.bd/en/<unit>_metropolitan_police` (dhaka, chittagong, khulna, rajshahi, sylhet, barisal) | Public government page | City station English names | Primary, but some pages are out of date (RMP lists 4, Bangla Wikipedia lists 12) |
| https://cmp.gov.bd/old/index.php?cPath=295, https://gmp.gov.bd/, https://rpmp.gov.bd/ | Public government pages | CMP, GMP, RpMP station lists | Primary |
| Bangla Wikipedia articles for each metropolitan police unit | CC BY-SA 4.0 (names are facts) | Bangla names; stations newer than the police site | Secondary, needs a check |
| mohammadgolamrabbii/Bangladesh-Administrative-Atlas | MIT | Considered | Rejected: built 2026-12-05, 0 stars, duplicate city stations (Kotwali and "DCC (Kotwali)", Lalbag and Lalbagh) |
| rajuAhmed1705/bangladesh-address | MIT | Considered | Rejected: only 29 city stations |
| bbs.gov.bd, dmp.gov.bd district pages, kmp/smp/bmp.gov.bd | n/a | Wanted | Did not load from here (timeout or 403) |

## 5. Comparison with the Medigo Police station list

The Medigo admin (reference app, `.scratch/medigo/raw/option-lists.md`, "Police Station (Area) select") has 758 options. Compared by normalised name:

- 513 match a station in our file exactly, and about 47 more differ only in spelling (Kadamtoli/Kadamtali, Keranigonj/Keraniganj).
- 63 are the literal option "Other".
- About 64 are "Area - sub-area" entries (Badda - DIT Road, Uttara - Azampur, Mirpur 1 - Paikpara). The rest are neighbourhoods and landmarks (Farmgate, Basabo, Chowrasta Mor). These are delivery areas, not Police stations. In our model they belong in the free-text address line, or become Pathao areas in ticket 17.
- Real Police stations that are in Medigo but not in our file: Fatullah and Siddhirganj (Narayanganj), Ashulia (Dhaka district), Bhojeshwar (Shariatpur), Darshana (Chuadanga), Naragati (Narail), Chandraganj (Lakshmipur). These are extra police stations inside an upazila, and the open datasets do not list them [INFERENCE]. An Admin adds them through ticket 03.

## 6. Starter Zones (ticket 03)

The live site has only two charges: Inside Dhaka Tk 70 and Outside Dhaka Tk 130 (`live-roopelle-site.md`, section 5). The current seed has 80 and 120 in `apps/backend/prisma/seed.ts`, so the live figures win. Starter data:

- Zone "Inside Dhaka", Tk 70: every Police station in Dhaka district (50 city stations + Savar, Dhamrai, Keraniganj, Nawabganj, Dohar). This keeps today's district-based price.
- Fallback, Tk 130: everything else.
- Owner decision: does "Inside Dhaka" mean the 50 city stations only? If so, move the five upazilas to the fallback. The shipping page says "Dhaka City" for delivery time but "Inside Dhaka" for price.

## 7. Refresh

- The file is seed data, loaded once. After that the database is the source of truth, and Admins add or rename stations.
- To refresh: take the next nuhil release, check its codes against the latest HDX COD-AB file, and diff by `id`. Add new codes; never delete a code that addresses or orders use. Recheck the city station lists on police.gov.bd and the unit sites.

## Open questions

1. Before launch, a person who knows the cities should check the 29 rows whose `source` has `bn.wikipedia` as the name source or contains `ours`.
2. Owner: which stations does "Inside Dhaka" (Tk 70) cover? See section 6.
3. Which extra non-upazila stations near Dhaka (Fatullah, Siddhirganj, Ashulia, others) should be added before switch-over? Past order addresses would show which ones customers use.

## Sources

- https://github.com/nuhil/bangladesh-geocode (MIT)
- https://data.humdata.org/dataset/cod-ab-bgd (CC BY-IGO; source Bangladesh Bureau of Statistics)
- https://www.police.gov.bd/en/dhaka_metropolitan_police, `/chittagong_metropolitan_police`, `/khulna_metropolitan_police`, `/rajshahi_metropolitan_police`, `/sylhet_metropolitan_police`, `/barisal_metropolitan_police`
- https://cmp.gov.bd/old/index.php?cPath=295, https://gmp.gov.bd/, https://rpmp.gov.bd/
- https://bn.wikipedia.org/ (articles for each metropolitan police unit; CC BY-SA 4.0)
- https://en.wikipedia.org/wiki/Thanas_of_Bangladesh, https://en.banglapedia.org/index.php/Thana
