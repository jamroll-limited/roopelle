# 19: Adjustments with reasons, photo and approval

**What to build:** Store creates an Adjustment on a variant's Batch, plus or minus, with a reason from the list in App settings (damaged, expired, lost, sample or gift, count correction), a note and an optional photo. Adjustments created by a Manager or Admin apply at once; Store's wait for approval by a Manager or Admin, who can approve or decline with a note. Applying posts the Stock movement. The Adjustment report shows loss value (quantity × Batch cost) by reason per month.

**Blocked by:** 06

**Status:** done

- [x] A Manager or Admin Adjustment posts its movement immediately
- [x] A Store Adjustment stays pending and changes no stock until approved; declining keeps it with the note and changes nothing
- [x] A minus Adjustment larger than the Batch's on-hand is refused
- [x] The reason list is editable in App settings; a photo is optional and stored
- [x] The Adjustment report shows loss value by reason and month from Batch costs and exports to CSV

## Comments
- Backend: `Adjustment` model and migration `20261214190000_adjustments` (no existing data moved; the migration also inserts the default `adjustment.reasons` setting). Applying goes through `StockService.adjust` only. `apps/backend/test/adjustments.test.ts` covers every checkbox (18 tests).
- Admin: Stock menu (Adjustments, Waiting for approval, Adjustment report), "Adjust stock" on the stock card, and the reason list as a textarea in Store settings.
