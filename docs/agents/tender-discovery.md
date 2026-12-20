# Tender discovery

The Customer Finder imports Owner-authorised public notice snapshots from the issuing
organisation or an official AusTender Approach to Market notice. The RSS feed returned
HTTP 403 during the source evaluation. Historical contract releases cannot establish
open demand. Use the official notification or issuer notice as a permitted fallback
and verify the closing time, eligibility and amendments before importing.

In Settings → Commercial operations → Customer Finders, open Review handoffs and
Tender notices. Enter the source URL, permission reference and attribution, then
load or paste a JSON array. Each original record needs a noticeId, issuer,
issuerUrl, approved serviceId, observedAt and deadline in Unix milliseconds,
revision 0, status, eligibility, eligibilityEvidence and text. For an amendment,
use the same source URL and noticeId, increment the revision by one and supply
the changed fields and a later observedAt. Omitted fields carry forward. Replaying
an identical revision is safe. Conflicting or out-of-order revisions are rejected.

Only open, current, eligible notices matching an approved service enter the
Manager's evidence. The scheduler uses bounded local pages with zero marginal
read cost. An amendment supersedes prior evidence immediately, and the next
scheduled read supplies the revised evidence. Withdrawn, expired and incompatible
notices do not grant contact authority. There is no automatic bidding, registration,
contact, publication or payment.
