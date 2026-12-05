# MAD 3.0 Roadmap

## Foundation (this prototype)

- [x] Draft the linked product and architecture specifications.
- [x] Establish monorepo, module contracts, migration rules and validation CI.
- [x] Demonstrate independently registered event handlers, idempotent repeats, and isolated failure.
- [ ] Owner approves product scope, identity/privacy model, and visual direction.

## Next, after approval

1. Resolve product questions in PRODUCT.md; record decisions as ADRs.
2. Confirm access patterns and D1 limits; decide durable event/outbox and retry semantics.
3. Approve first module contract and owned data model.
4. Implement one approved vertical slice with contract, migration, tests, and UI.
5. Review local/staging operations and migration rollback/forward policy.

## Later

Add modules only when approved; evaluate extraction from the monolith only against measured deployment, scaling, or ownership constraints. CI remains non-deploying unless separately authorized.
