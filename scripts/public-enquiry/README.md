# Preview the supplier audit

Use Node 22 from the repository root. For an automatic check with no setup,
run `node --import tsx scripts/verify-public-enquiry.mjs`. It creates a
temporary fleet, submits test requests in Chromium, checks Sales and removes
the fixture. Set `PLAYWRIGHT_ENGINE=webkit` to repeat it in WebKit.

To open the site yourself, set `ARCHIPELAGO_HOME` to a disposable fleet
with a Chief and a confirmed test billing identity. Run
`node --import tsx scripts/preview-enquiries.mjs` and open the printed
loopback address. Use test details only. In that fleet’s separate dashboard,
open **Work → Sales** to see the request. Stop the preview with Ctrl+C.
Restart after changing the offer or billing identity.

The listener receives the USD example and public terms, not the business
identity. The private process checks each submission against the current
offer and records only a new, unqualified contact. Suppressed, removed and
duplicate contacts get the same response as new requests so the form cannot
confirm someone’s history. The preview accepts ten attempts per minute
across the listener and stores no visitor analytics. It does not verify
email ownership, send a quote, upload files or start work. Do not expose it
outside loopback.

The private Sales summary reports `webRequests`, the number of retained
requests that first entered Sales through the preview. It counts neither
form attempts nor sales. Removing the lead removes it from the count.
If the same recipient later writes to the business inbox, Sales uses the
sender and mailbox from that message for review. The form cannot change
an existing inbox conversation or grant permission to send mail.
