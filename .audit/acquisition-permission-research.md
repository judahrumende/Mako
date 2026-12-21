# Which Australian acquisition channels can run unattended?

[Wayfinder #53](https://github.com/judahrumende/Mako/issues/53) · 13 December 2026 · Research and proposed operating rules

**Start with buyers who ask the business to reply.** Route direct enquiries and partner referrals to the same named-business quote form or inbox. A future Owner mandate could cover answering that request and a reminder the buyer expressly requested. It cannot supply the buyer’s permission, approve platform actions on their behalf or turn silence into permission for a sequence. Keep the current Owner qualification and exact-send approvals until separately changed.

## Channel decisions

These are proposed defaults for Australian email and online acquisition. “Review” means hold the action; human approval cannot waive a prohibition. Research means classifying information obtained through a permitted route, not collecting addresses.

| Source | What can run unattended under a future mandate | Boundary and human step |
| --- | --- | --- |
| Business inbox or first-party quote form | Classify inbound, match the offer, draft and send the requested answer to the verified requester in the requested channel. If explicitly requested, send one reminder on the agreed date. | Save the request and scope. Hold mismatched reply addresses, ambiguous requests and nonstandard commitments. No unrelated promotions or automatic chase after a quote. [ACMA][acma], [AgentMail][mail] |
| Partner referral | Attribute a referral link without passing a contact list. Once the buyer submits the form or writes directly, apply the inbound rule. | A name, forwarded lead or CC alone fails. Have a human examine any claimed third-party permission for the actual buyer’s words, authority, named sender, purpose and channel. Without proof wait for buyer initiation; do not email asking permission. [ACMA][acma], [APPs 3–6][apps] |
| Upwork | Official MCP supports job search and drafting within granted permissions; use approved API automation only for the approved purpose. No background polling assumed. | Account holder connects and reviews. Confirm each proposal and approve messages; keep pre-contract communication on platform by default. No browser bots or emailing posters. Check submitted/pending status and Connects before resolving an uncertain submission. [MCP][mcp], [confirmation][confirm], [bots][bots], [contact rules][contact] |
| Freelancer.com | No automated access by default, including API access. | Obtain express written permission covering the use before integration. Otherwise a human uses the site; keep communication and payments there. No unsolicited messages or automatic bids. [User Agreement, “Using Freelancer” and “Access and Interference”][freelancer], [Code of Conduct][code] |
| Published government request: buy NSW | Use native opportunity alerts after supplier setup; triage delivered opportunity metadata locally. | An authorised person checks eligibility, invitations, closing time, amendments and submission terms. Use the designated Q&A and Respond process as directed. No documented authority established here for portal bots or automated declarations. An alert is not an invitation to email an official. [Opportunities Hub][nsw], [daily alerts][alerts] |
| Public RFQ on a buyer’s own site | Triage permitted feeds. Preserve the exact invitation, issuer, permitted respondents, subject, destination, method and closing date. | Human verifies provenance and terms before a first response. “Email quotes for X by Friday” supports only that submission, not marketing, reminders or another channel. Require direct buyer opt-in for unattended mail. A directory, generic contact address or expired notice fails. [Spam Act, Sch 2][act], [AgentMail][mail] |

## Why these limits apply

- **Australian link, not just recipient location.** Originating in Australia can suffice. Email and instant messaging accounts are covered; assess commercial purpose from content, presentation and linked material. Apply commercial controls to sales replies and quotes, including B2B. A genuinely factual message may meet the narrow designated-message test; do not use that exception for a pitch appended to a receipt. Sender identification still matters. [Spam Act ss 5–7, 16–18 and Sch 1 cl 2][act]
- **Consent precedes sending.** Express consent is preferred. Conduct and an ongoing relevant relationship can support inference; a single purchase is insufficient by itself. Publication alone fails. Schedule 2 cl 4 requires a qualifying person, office or role, conspicuous publication reasonably assumed authorised, no contrary statement and relevance to those duties. Do not automate that judgement. Exclude harvesting software and harvested lists. Even a legally arguable inference does not override a provider’s stricter rules. [Spam Act Part 3 and Sch 2 cls 2–4][act], [ACMA][acma]
- **Transport is a separate constraint.** AgentMail expressly supports requested quotes and conversational replies, rules out cold sequences and holds the account holder responsible for agent actions. Identify the AI assistant as a product default. Provide a visible opt-out even with provider headers; configure headers on custom domains. For bulk delivery to personal Gmail accounts also check authentication and one-click requirements for marketing/subscribed mail. [AgentMail terms §§4(e–f), 8][terms], [outreach guidance][mail], [Google sender guidelines][gmail]
- **Check privacy coverage at setup and as turnover or practices change.** The usual small-business threshold is AUD 3 million annual turnover or less, with exceptions including certain trading in personal information. Check paid lead exchanges and Commonwealth contracts before relying on an exemption. APP 7 yields only to the extent the Spam Act or other specified laws apply; it does not remove separate collection and handling obligations. [OAIC small-business checklist][small], [APP 7 guidance ¶¶7.48 onward][direct]
- **Apply APP safeguards by default.** Collect only necessary details fairly, directly where required. Assess unsolicited referral data promptly and destroy or de-identify inadmissible data where required. Give collection notice at or before collection or as soon as practicable afterwards, including source/circumstances, purpose, disclosures, overseas handling and privacy contact. Limit reuse, assess overseas model/mail disclosures, restrict access, support access/correction and retire unneeded records subject to retention duties. Keep minimal suppression evidence rather than a permanent prospect dossier. [APPs 3–6, 8, 11–13][apps]

## Evidence required before dispatch

1. **Record the buyer’s instruction.** Keep the original message ID and relevant excerpt or versioned form wording, affirmative action, timestamp, source, account holder or authorised delegate, verified destination, named business, permitted purpose, channel, frequency, expiry and withdrawals. Separate optional marketing consent from a quote request. Example: “Email me a quote for X from [business]” plus a separate unchecked “Send one reminder in seven days.” ACMA requires the sender to prove consent; this record format and reminder limit are product choices. [ACMA][acma]
2. **Check again immediately before sending.** Match the exact recipient, sender, thread, content, unused permission, current mandate, applicable Owner approval, platform terms and suppression status. Record the decision, evidence reference, message identity and provider outcome. Pause on stale inbox state, disconnection or uncertain delivery. Reconcile before retry; explicit Continue must not replay a consumed permission.
3. **Make stopping reliable.** Identify the authorising business accurately, with contact details valid for at least 30 days. Provide clear, working unsubscribe instructions for at least 30 days after each send, without fees beyond ordinary transmission, login or extra personal details. Honour withdrawal within five working days; suppress immediately as policy. Keep an independently available opt-out route while the local host is offline. [ACMA][acma], [AgentMail §4(f)][terms]
4. **Apply suppression across Teams and inboxes for the sender.** Process replies, links and other reported withdrawals before queued sends. Cancel reminders, retain time/source/scope, block re-import and stop on complaints or bounces. Mirror AgentMail organisation blocks and remove overriding allow entries. Hold ambiguous refusals for review; never switch accounts to continue. [AgentMail block precedence and events][mail]

## Verification and remaining decisions

Desk review of official sources, not a live integration test. Applying the rules: a requested quote consumes one reply; an unchecked reminder stays unsent; a partner spreadsheet produces zero messages; a stop received during downtime cancels a queued reminder before restart; an Upwork match stops at draft; a restricted tender alert cannot bypass eligibility. These are acceptance examples, not measured outcomes.

The Upwork legal centre and NSW portal restricted direct retrieval; the platform findings rely on official support material and indexed NSW guidance. Recheck current account terms, the actual solicitation and provider permissions before activation. No account, customer, purchase, demand or conversion was tested. Voice, SMS, overseas regimes and offer-specific regulation need separate review.

Open decisions: Which legal entity and sending domain will buyers authorise? Who maintains opt-outs during outages? Which data processors, countries and retention periods apply? Does the Owner mandate include a requested reminder, and are human-confirmed marketplaces worth operating alongside unattended inbound?

[act]: https://www.legislation.gov.au/C2004A01214/latest/text
[acma]: https://acma.gov.au/avoid-sending-spam
[apps]: https://www.oaic.gov.au/privacy/australian-privacy-principles/read-the-australian-privacy-principles
[small]: https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/small-business
[direct]: https://www.oaic.gov.au/privacy/australian-privacy-principles-guidelines/chapter-7-app-7-direct-marketing
[mail]: https://docs.agentmail.to/knowledge-base/cold-outreach
[terms]: https://agentmail.to/legal/terms
[gmail]: https://support.google.com/mail/answer/81126?hl=en
[mcp]: https://upwork.com/ai/mcp
[confirm]: https://support.upwork.com/hc/en-us/articles/55446516654611-How-to-use-Upwork-with-AI-agents-through-MCP
[bots]: https://support.upwork.com/hc/en-us/articles/43342677368467-Use-bots-and-other-automation-properly
[contact]: https://support.upwork.com/hc/en-us/articles/360051749534-How-to-keep-your-contact-information-safe-on-Upwork
[freelancer]: https://www.freelancer.com/about/terms
[code]: https://freelancer.com/info/codeofconduct
[nsw]: https://buy.nsw.gov.au/help/opportunities-hub
[alerts]: https://buy.nsw.gov.au/help/government-tendering
