# Performance report

Measured 2026-11-30 with `node scripts/perf.mjs`. Production builds, 1,600 fixture products, warm cache, median of 5 runs, browser and server **on the same laptop** (so "desktop" has no network delay). `mobile-4g` = 150 ms latency, 1.6 Mbit/s, 4× CPU slowdown. These numbers show the code's cost; they are not a promise for a hosted site.

| Profile | Page | TTFB ms | LCP ms | CLS | Load ms | Requests | Total KB | JS KB | CSS KB | Images KB |
|---|---|---|---|---|---|---|---|---|---|---|
| desktop | Home | 4 | 64 | 0.000 | 87 | 61 | 299 | 164 | 7 | 20 |
| desktop | Shop | 8 | 84 | 0.000 | 85 | 60 | 296 | 167 | 7 | 14 |
| desktop | Product | 3 | 64 | 0.000 | 83 | 62 | 298 | 169 | 7 | 15 |
| desktop | Search | 8 | 68 | 0.000 | 85 | 57 | 291 | 167 | 7 | 5 |
| desktop | Cart | 2 | 52 | 0.016 | 68 | 55 | 284 | 167 | 7 | 0 |
| desktop | Checkout | 2 | 52 | 0.016 | 69 | 56 | 286 | 169 | 7 | 0 |
| mobile-4g | Home | 151 | 672 | 0.000 | 1514 | 36 | 263 | 164 | 7 | 4 |
| mobile-4g | Shop | 151 | 612 | 0.000 | 1528 | 33 | 257 | 167 | 7 | 5 |
| mobile-4g | Product | 151 | 656 | 0.000 | 1572 | 41 | 268 | 169 | 7 | 11 |
| mobile-4g | Search | 151 | 572 | 0.000 | 1506 | 33 | 256 | 167 | 7 | 3 |
| mobile-4g | Cart | 151 | 640 | 0.032 | 1500 | 37 | 256 | 167 | 7 | 0 |
| mobile-4g | Checkout | 151 | 1780 | 0.016 | 1508 | 38 | 259 | 169 | 7 | 0 |

| API | cold ms | warm median ms |
|---|---|---|
| homepage | – | 1.7 |
| listing | 34 | 0.8 |
| listing+filters | 36 | 0.9 |
| search | 33 | 2.0 |
| suggest | 9 | 0.8 |
| product | – | 0.7 |
| cart | – | 0.3 |


| Target | Result |
|---|---|
| LCP < 2 s | Met on all six pages, both profiles (slowest: checkout on mobile, 1.8 s) |
| CLS < 0.1 | Met (worst 0.032) |
| TTFB < 500 ms | Met (151 ms on mobile is the simulated latency) |
| About 1 s load | Met for LCP except mobile checkout. The mobile `load` event is ~1.5 s |
| INP < 200 ms | **Not measured** |

What changed during measurement: importing zod into the browser through the CommonJS shared package cost 100 KB. Separate entry points (`@roopelle/shared/money`, `/bd`, `/enums`) cut JS from 265 to 165 KB and mobile checkout LCP from 2.3 to 1.8 s.

Database: search uses `Product_searchVector_idx` (bitmap index scan, ~1 ms); slug lookup is an index scan. Import of 1,600 products: 24 s.

Not done: measurement on real hosting, real product photos, concurrent-load testing, CDN.

## After the Home v2 design (2026-11-30)

Same method. Home: LCP 72 ms desktop, 796 ms on simulated mobile 4G (672 before); CLS 0; 420 KB on mobile (263 before, the difference is the design's images). Mobile `load` event 2.3 s.

## Admin upgrade: queued product import

The 1,600 simple-product fixture uses BullMQ, Redis and local containerized PostgreSQL, without remote image downloads. The original job finished all rows in 166.9 s, after the test's 120 s deadline. A sampled product took 44 SQL statements; database execution accounted for only a small part of elapsed time. Removing redundant lookups, empty relation deletes and the variant re-read reduced standalone job time to 131.1 s on the same workstation.

The final full-suite run with PostgreSQL driver pipelining enabled recorded 66.966 s between the job's start and finish, with 1,600 created and zero failed. Workstation load varied between runs, so the timing difference is not a measurement of pipelining alone.

The integration check requires 1,600 created, no failures and correct category totals within 240 s, with no 30 s gap in worker progress. These are local regression limits, not a hosted throughput guarantee.
