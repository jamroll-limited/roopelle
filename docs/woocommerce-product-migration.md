# WooCommerce product migration

Executed on 2026-11-30 into the development database `roopelle_dev`, from `wc-product-export-30-11-2026-1796055817345.csv`.

## Result

| | Count |
|---|---|
| Source records | 1,877 (1,198 simple, 320 variable, 359 variations) |
| Products created | 1,517 (1,197 simple, 320 variable) |
| Products updated | 0 in the migration. 30 in a later test of "update existing" |
| Variations created | 359 |
| Categories created | 76 (82 in the file; the others existed) |
| Brands created | 186 (198 in the file; the others were matched) |
| Images in the file | 1,827 (1,697 different addresses) |
| Images attached to products | 1,827 |
| Images downloaded | 1,745 downloads for 1,697 addresses. Some shared images were fetched twice before the fix below; the other 82 attachments reused a stored copy |
| Files stored | 1,642, one per distinct image content, about 38 MB |
| Failed images | 0 remaining. 11 failed at first (see below) |
| Failed products | 1 (ID 8606: no name in the file) |
| Skipped records | 0 in the first batch; 15 in the full run, already imported by the batch |
| Duration | Small batch: 2 s. Full run: 38 s for products, 3 min 43 s including images |

Status follows the file: 1,107 active, 410 drafts (261 variable and 149 simple).

## Remaining points

| Record | What | Action |
|---|---|---|
| ID 8606 | No name | Give it a name in WooCommerce and export again, or ignore it |
| ID 8569 Simple Daily Skin Detox Purifying Gel Wash | Published but no price. Imported as a draft, not for sale | Add a price and activate it |
| Variations 3337 (JUMISO) and 3881 (BioCare Rosehip) | No price. Not for sale | Add a price |
| 1334, 2641, 2430, 2162, 1645, 1329, 1245, 1230, 8675, 1218 | The parent lists a size that has no variation in the file | Add the variation if it exists |
| Categories | Near-duplicates kept as they are: Facewash / Face Wash, Moisturiser / Moisturizer, Cotton Pad / Cotton Pads, Cleanser / Cleansing | Merge by hand if wanted |
| Brands | "Skincare", "Apple", "Palmer's OLD", "Purito" / "Purito Seoul", "Yardley" / "Yardley London" look unusual. Kept as they are | Review |

Not in the file, so not imported: slugs (made from the names, so old product addresses may differ and need redirects), stock quantities (all records say "in stock", so stock is not tracked), weights, dimensions, SEO titles and descriptions, variation images, sale dates. WooCommerce theme, Elementor and Yoast score columns have no equivalent and are ignored.

## Verification

1. A separate script compared every record with the CSV: name, type, status, SKU, prices, brand, categories, tags, attributes, description text, variation parent, variation attributes, stock state, image list and order, and that each stored file exists and is WebP. **0 differences** over 1,517 products, 359 variations and 1,827 images.
2. The same file imported again: 1,517 skipped, every table the same size.
3. No `WC-` or other invented SKU; 0 old-site addresses in product text or image URLs (the original address is kept only in `ProductImage.sourceUrl` and `MigrationImage`).
4. Live store in a browser: listing, categories, search, brand and sale filters, sorting, variation prices, gallery, cart and checkout lines. No request went to the old site. No order was placed.
5. Automated: 78 API tests, 47 browser tests, 10 unit tests.

Bugs found by verification and fixed: two products downloading the same image at once made one fail (the 11 images, then retried successfully); a retry dropped variations without a parent from the report; a bad price crashed the preview; a ZIP file name with a null byte left the job waiting; update imports took records over from the earlier report.

## How to use it

Admin → **Product migration** (`/product-migration`; `/imports` redirects there).

1. Upload the CSV (or XLSX). Up to 20,000 rows, 25 MB.
2. Choose: add new / update existing / both; status as in the file, draft or active; fields; a limit for a trial; images on or off.
3. **Check file** is the dry run. It shows counts, new categories and brands, problems, and a searchable preview.
4. **Start import.** Progress is live. Cancel, stop images, retry failed products or retry failed images at any time.
5. Download the report and the error report as CSV.
6. Optional: upload a ZIP of images, by `wp-content/uploads` folders or unique file names.

## Rules

| Topic | Rule |
|---|---|
| Identity | Source ID first (`ProductMigration`), then SKU. Variations: source ID, SKU, then attributes |
| SKU | Optional. Never invented |
| Parent | `id:123` or the parent's SKU |
| Existing data | Products not in the file are untouched. Variations added by staff are kept. A product deleted here is created again |
| Description | `Description`; if empty, the theme's "Product description" tab. HTML is cleaned |
| No price | Never for sale: draft, or inactive variation |
| Categories | "Uncategorized" is left out |
| Images | Downloaded by the worker (3 at a time, pause between), or from the ZIP. Real type checked, re-encoded to WebP, at most 1600 px, 10 MB in. Same address or same content is stored once and read back to verify |
| Image safety | Only http(s); private, local and cloud-metadata addresses refused at connection time, also after redirects; time and size limits; the download says `ProductImageImporter/1.0`; after 15 refusals in a row the server is left alone |
| ZIP safety | Only image files; names inside are never used as paths; limits on files, size and expansion; encrypted entries refused |
| Queue | BullMQ `import`, `import-images`, `import-zip`. One product per transaction, batches of 50, resumes after a crash |
| Disk | Stops storing images below 250 MB free (local storage) |

## Production

The migration ran on the development database only. For production: deploy, run `npx prisma migrate deploy`, set the storage driver **before** importing, then upload the same CSV. Run `pnpm design:home --remove` if sample content was loaded there.

Backup taken before the migration: `backups/roopelle_dev-before-migration.dump` (git-ignored). Restoring it removes the migration: `pg_restore --clean --if-exists -d roopelle_dev <file>`, then run `npx prisma migrate deploy`.
