# 02: SMS log, test driver and customer OTP for registration and password reset

**What to build:** Every SMS the system sends goes through the Muthofun SMS service and is written to an SMS log (number, purpose, message, gateway result, time, OTP codes masked), which staff with permission can search. Tests use a memory SMS driver that records messages instead of calling Muthofun. A Customer registering on the storefront verifies their phone with an OTP, and a Customer who forgot their password resets it by OTP. OTP codes are stored hashed, expire after a few minutes and are rate-limited per phone and per IP address.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Sending any SMS writes one SMS log row with purpose, normalised number, message, gateway result and time; OTP codes appear masked in the log
- [x] A gateway error is recorded in the log as failed and does not raise an error to the caller of a non-OTP send
- [x] Under tests the memory driver captures messages and Muthofun is never called
- [x] Registration cannot finish until the OTP sent to that phone is entered; a wrong or expired code is refused
- [x] Password reset by OTP changes the password and signs out the Customer's other sessions
- [x] Repeated OTP requests for one phone or IP address over the limit are refused with a clear message
- [x] The SMS log screen filters by number, purpose, result and date, behind its own Permission
- [x] The existing Muthofun driver tests still pass

## Comments

- Data: migration `20261214020000_sms_otp` adds `User.phoneVerifiedAt`, `SmsLog` and `OtpChallenge` (schema only; no data moved). Permission `sms.view` (`P.SMS_VIEW`) and the `/sms-log` nav link were already in the base commit.
- `SmsService.send(to, message, purpose)` writes one `SmsLog` row per send (OTP digits masked as `*`, gateway reply never stored). Non-OTP gateway failures are logged FAILED and swallowed; OTP failures raise 503. `SMS_DRIVER=memory|muthofun` (memory is the default under `NODE_ENV=test`). With `muthofun` and no key, non-production prints the message to the API log (ADR 0007) and production refuses.
- OTP: six digits, argon2-hashed, 5 minutes, 5 wrong attempts then dead; limits 3 requests per phone and 10 per IP per 900 s in Redis, so they hold with `RATE_LIMIT_ENABLED=false`. Endpoints `POST /auth/request-otp`, `POST /auth/register` (now needs `phone` + `code`), `POST /auth/reset-password-otp` (revokes every session and email reset token). The email reset flow is unchanged and sits under "Reset by email instead".
- Out of scope, left alone: phone as the unique Customer identity and guest-checkout Customers (ticket 04), so a reset by phone refuses a number that does not match exactly one account.
- Browser check on dev servers (4102/4202/4302): storefront register and forgot-password at 390 px, admin `/sms-log` at 1280 px and 390 px with filters, no horizontal overflow.
- Playwright specs `shop.spec.ts` and `product-edit.spec.ts` now register through `e2e/tests/register.ts` (reads the code from the e2e API log). They were not run: the e2e stack shares one `roopelle_e2e` database and ports 4100/3100/3101.
