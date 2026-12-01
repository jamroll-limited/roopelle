# Implementation plan and progress

| Phases | State |
|---|---|
| 1 Research | Done, limited (see reference-audit §0) |
| 2–4 Architecture, database, monorepo | Done |
| 5 Docker | Files written, never run |
| 6–22 Backend, auth, catalogue, storefront, cart, checkout, orders, accounts, tracking | Done |
| 23 Shipping | Done |
| 24 Payments | COD done; SSLCommerz unverified |
| 25–27 Admin, import, content | Done |
| 28 Email | SMTP unverified |
| 29–32 SEO, security, performance, testing | Done, gaps listed in each document |
| 33 Visual comparison | **Blocked**: needs owner approval or screenshots |
| 34 Deployment | **Blocked**: needs hosting |
| 35 Final QA | After 33 and 34 |

## Next, in order
1. ~~Import the real WooCommerce export~~ done in development; repeat in production. Redirects for old product addresses.
2. PayStation documentation and credentials; SSLCommerz sandbox credentials → end-to-end payment test.
3. Real SMTP and a real S3 bucket (both are coded; credentials needed).
4. Grid switcher, load more. Apply the Home v2 look to the remaining pages once designed.
5. Run Docker and CI; load test on real hosting; measure INP.
6. OpenAPI document; staff two-factor login.
