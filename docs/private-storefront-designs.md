# Private storefront designs

Open /storefront-designs from Settings to inspect the ten supplied designs in order. Each preview runs locally without sending enquiries or accepting payments. Interactive examples are fictional.

The design studies in design-reference/mako/taste record the research provenance. Reference screenshots are excluded. The original Doop-derived page studies use remote font and photo URLs with system fallback fonts. Photo publication rights require separate verification.

For private generation, authorizedStorefront(businessId, slot, routes) resolves the current validated offer, accepted seller and supported direct channel. It returns HTML and makes no external writes. Supply scoped /buyer/ enquiry and checkout paths and reviewed terms, FAQ and support. The caller must obtain these from the corresponding authorised buyer service. The allocator owns revision checks and private frame writes. This renderer provides no publishing or domain purchase capability. The pure renderPrivateStorefront adapter is for presentation tests and must not be treated as an authority check.

Run node --import tsx scripts/verify-private-storefront.mjs under Node 22 for the browser matrix. Run pnpm exec vitest run src/__tests__/private-storefront.test.ts --minWorkers=1 --maxWorkers=1 and pnpm typecheck for the binding tests.
