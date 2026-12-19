# Private storefront designs

Open /storefront-designs from Settings to inspect the ten supplied designs in order. Each preview runs locally without sending enquiries or accepting payments. Interactive examples are fictional.

The design studies in design-reference/mako/taste record the research provenance. Reference screenshots are excluded. The original Doop-derived page studies use remote font and photo URLs with system fallback fonts. Photo publication rights require separate verification.

For private generation, reserve a canvas first, then call authorizedStorefront(businessId, slot). The renderer checks the current assignment, validated offer, accepted seller identity and supported direct channel. Supplied slots use their assigned index. Additional canvases use design 0. It returns HTML and makes no external writes. The allocator owns revision checks and private frame writes.

The isolated local /buyer/{businessId}/enquiry route prepares an email draft to the bound seller. The checkout route requires the private invoice capability from the existing service workflow. It checks the accepted proposal, seller, Business and expiry before showing an existing open Stripe checkout or approved bank invoice. It never creates a checkout or sends a message. Unknown routes and unconfirmed orders are unavailable. These routes are local preview routes. Public hosting and deployment remain separate, unimplemented actions for this ticket.

Run node --import tsx scripts/verify-private-storefront.mjs under Node 22 for the browser matrix. Run pnpm exec vitest run src/__tests__/private-storefront.test.ts src/__tests__/doop-allocation.test.ts --minWorkers=1 --maxWorkers=1 and pnpm typecheck for the binding and allocator tests.
