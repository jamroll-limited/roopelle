# 01: Roles, permission matrix, login history and instant deactivation

**What to build:** An Admin manages who can do what. Permission keys become module × action pairs (for example order.confirm, adjustment.approve, ledger.receive) and the six PRD Roles (Admin, Manager, Order team, Store, Accounts, Delivery man) are seeded from the PRD role matrix. An Admin ticks Permissions per Role on a matrix screen and can add new Roles. Every sign-in attempt, successful or not, is kept as login history with time, IP address and browser, shown on the Employee's page beside their action log. Deactivating an Employee signs them out everywhere at once. The admin menu and buttons show only what the signed-in Role allows. The old 20 keys are mapped onto the new ones in one migration and then removed.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The six PRD Roles exist after migration with Permissions matching the PRD role matrix; Admin holds every Permission
- [ ] An Admin can create a Role, tick or untick Permissions on the matrix, and the change takes effect on the Employee's next request
- [ ] An API call without the required Permission returns 403, and the admin hides the matching menu item and button
- [ ] Every Employee who held an old Role keeps equivalent access after the migration; no old permission key remains in code or data
- [ ] Successful and failed sign-ins are recorded with time, IP address and browser and listed on the Employee's page; failed attempts on unknown emails are recorded without creating Employees
- [ ] The Employee page lists that Employee's audit-log actions
- [ ] Deactivating an Employee revokes all their sessions; their next request returns 401
- [ ] An Admin cannot deactivate themselves or remove the last Admin
