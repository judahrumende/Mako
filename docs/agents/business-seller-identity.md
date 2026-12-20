# Business seller identity and support

A saved Business copy owns its immutable brand and template. Its assigned
demand trial identifies the original service quotes and orders. An inbox binding
belongs to the copy and is retained across restarts. The Owner can select a
connected mailbox from the Business disclosure in Commercial operations.
An approved first send can also establish the binding. Subsequent sends must
use that mailbox. A new enquiry uses the exact `[Brand] Service enquiry`
subject and the bound receiving mailbox. Existing replies follow their original
mailbox and thread. A shared provider mailbox may carry multiple branded
routes. Separate provider accounts require connected, supported mailboxes.
No sender alias is invented.

The local Owner panel shows the catalogue, mailbox, order references and
support event metadata. It does not return customer message bodies or support
evidence. The scoped `businessSellerView` interface returns those records to
the Chief and the Manager assigned to that Business. Support outcomes are
recorded against an order in the same Business with an idempotent request
identity. Recording an outcome grants no authority to send, refund or release
a file. Existing settlement and delivery checks remain in force.

The demand trial may have a synthetic Manager identity while it is a
validation trial. A funded Team has a separate identity and funding record.
The #256 owner binding must establish the actual Team-to-service-trial link
before a funded Manager is granted access. Never infer that link from a
matching service name or brand. Retain historical access restrictions after
retirement.

## Website integration

For #261, allocate the private Doop canvas against the validated Business
copy ID and its assigned trial, retaining the provider mapping and revision
separately. The seller identity and inbox are available from
`businessSellerView` for the Chief. A canvas allocation conveys no publishing
or payment authority.

For #268, use the same copy and trial identity to render the private branded
catalogue and enquiry subject. The buyer route must use the bound inbox and
retain the original quote and order identity. Show only public offer fields
and approved seller details in the buyer surface. Keep support messages, order
records, provider credentials and editor privileges private. Preparation
does not grant publication, purchase or live send authority.

The isolated tests exercise routing and denial with fixture mailboxes and
local SQLite. They do not establish live mailbox delivery or independent
legal seller registrations. The existing finance identity remains the legal
seller on invoices; the Business brand appears alongside it.
