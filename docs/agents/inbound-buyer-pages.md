# Inbound buyer pages

Approved service pages at `/services/OFFER` and the Spanish, French and
Portuguese equivalents include a scoped description, a workload calculator,
a share-by-email link and a quote enquiry. Existing canonical URLs,
language alternates and sitemap entries remain available. The calculator
uses the visitor's own estimated item count and time per item. Its result
can be negative and does not promise delivery times or savings. Values
stay in the browser and are never transmitted.

The quote email includes a bounded source marker such as
`[source:buyer-page:es:csv-cleanup]`. Sharing the page by email adds a
`#shared` fragment, which changes the marker to `buyer-share` when
JavaScript is available. The marker is a visitor-supplied attribution hint,
with no authority to contact, quote or accept an order. A visitor can edit
or remove it. No tracking cookies, external scripts or analytics requests
are added. The email opens the visitor's mail client for review and sending.
The private inbox and normal approval workflow handle incoming enquiries.

Run the browser checks with Node 22 using
`MAKO_BROWSER=1 pnpm exec vitest run src/__tests__/inbound-tools.test.ts`.
The test exercises Chromium and WebKit with the page's actual content
security policy.

## Inbox routing

The public page requires a published service and a working email destination.
The visitor sends the enquiry from their mail client. Discovery requires a
connected inbox, an enabled seller with the matching offer and an active
reply mandate. The first authenticated message in an original thread must
match the generated subject and localized request. A mailbox and offer
previously assigned to multiple Businesses cannot use this automatic route.
Edited requests may require ordinary inbox review. Source markers never
determine which Business receives a request. Existing suppression, contact
approval, order and settlement checks still apply.
