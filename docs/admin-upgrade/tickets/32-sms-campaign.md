# 32: SMS campaigns to filtered Customers

**What to build:** A Manager writes a promotional SMS, picks Customers by tag, area or last order date, previews the count and estimated cost, and sends. Sending runs in queued chunks through the Muthofun service, logs each number in the SMS log under the campaign, and skips numbers that opted out.

**Blocked by:** 02, 04

**Status:** done

- [x] The preview count equals the number of Customers the filter selects
- [x] Sending queues the messages in chunks, and a failure on one number does not stop the rest
- [x] Every message appears in the SMS log linked to the campaign
- [x] Staff can mark a Customer opted out of promotional SMS, and opted-out Customers are skipped (order SMS still go out)
- [x] Campaigns need their own Permission and a confirm step before sending

## Comments

- Backend: `SmsCampaign` model and `SmsLog.campaignId` (migration `20261214320000_sms_campaigns`), `User.smsOptOut`, `sms.campaign` Permission (Manager and Admin), routes under `/admin/sms-campaigns`. Preview and send share `smsCampaignSchema` and one `campaignWhere`, so the confirmed count is the sent count (tested).
- Sending queues `sms-campaign` chunks of 50. Each chunk logs through `SmsService.send(..., 'CAMPAIGN', campaignId)`; one failing number is logged `FAILED` and the rest continue. A re-run chunk skips numbers already logged. Opt-outs are checked again when the chunk runs.
- Parts rule (`smsParts` in shared): GSM 160/153, Unicode 70/67. Price is the `sms.pricePerPart` setting (BDT per part, in Store settings), copied onto the campaign at send time.
- Admin: SMS campaigns under Marketing (list, new with live part count and confirm dialog, detail with progress polling), SMS log campaign filter and link, Customer detail opt-out toggle.
- Browser check (admin on 1280 and 390, memory SMS driver): saved the price in Store settings; New campaign Preview showed 6 matched, 1 skipped, 5 to receive, ৳0.35 per part, ৳1.75 estimate; the confirm dialog sent it; the detail page showed Completed, 5 sent, 0 failed, ৳1.75 cost, each number `Accepted`; `/sms-log?campaignId=` listed the same 5 as `CAMPAIGN`; the Customer detail toggle switched between Stop and Allow SMS campaigns. No horizontal overflow at 390 on list, new, dialog or detail.
- Not done: no cancel or pause for a running campaign, and no scheduled send; neither was in the ticket. A gateway balance check is not made.
