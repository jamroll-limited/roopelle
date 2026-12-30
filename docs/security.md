# Security

| Area | Implementation | Tested |
|---|---|---|
| Passwords | argon2id; constant-time path for unknown emails | yes |
| Sessions | Random 256-bit token, only its SHA-256 is stored; HttpOnly, SameSite=Lax, Secure in production (the API refuses to start otherwise) | yes |
| CSRF | Origin allow-list on every state-changing request; payment callbacks are exempt and verified with the provider | yes |
| Authorisation | Permission checked in the backend for every admin endpoint; unit costs need `product.cost`; sales reports need `report.view` except area sales and its CSV, which also accept `report.area`; order export needs `order.edit` | yes |
| Order privacy | Owner, or holder of a one-time random token; others get 404. Tracking needs matching contact and returns no address | yes |
| Prices, stock, totals, coupons | Computed by the backend under row locks | yes, with concurrent buyers |
| Payments | Paid only after SSLCommerz or PayStation itself confirms the transaction, amount and currency. No card data stored | refusal tested; PayStation sandbox paid end to end; **live gateways not** |
| Injection / XSS | Parameterised SQL; HTML sanitised on save; JSON-LD escaped | yes |
| Uploads | Type read from content, re-encoded, SVG refused, 10 MB; customer uploads visible to staff only | partly |
| Coupon limits | Counted by account, email and phone under a row lock | yes |
| Tracking links | Only http and https are accepted; email text is escaped | yes |
| Image ZIPs | Entry names never used as paths; limits on entries, size and expansion; encrypted entries refused | yes |
| Reports (CSV) | Cells starting with = + - @ are defused | yes |
| Import URLs | Address checked when connecting, so DNS rebinding and redirects cannot reach internal hosts | yes |
| Rate limits | Redis, on login, register, reset, checkout, tracking, forms | **off during tests, not tested** |
| Headers | CSP, HSTS (API), nosniff, frame-ancestors none, Referrer-Policy | header presence |
| Audit | Admin changes with actor and IP | partly |

Dependencies: `pnpm audit --prod` reports no known vulnerabilities (two transitive packages are overridden in `package.json`).

## Known gaps
- CSP allows inline scripts, which Next.js needs without per-request nonces.
- No two-factor login for staff. No session rotation.
- Rate limits trust `X-Forwarded-For` from `TRUST_PROXY` hops (default 1): set it to match your proxies, and do not expose the API directly.
- `robots.txt` on the current live site blocks AI agents; this build does not copy that policy. Decide what you want in `apps/storefront/src/app/robots.ts`.
- No independent penetration test.
