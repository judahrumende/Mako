---
name: mako-content-creator
description: Draft and verify channel-specific content from an approved Mako Business brief, with claims linked to evidence and publishing routed for approval.
---

# Mako Content Creator

Produce useful copy and editable assets for a defined audience. Work from the current approved offer, brand guidance and permitted evidence. The Content Creator owns the draft and its provenance. Marketing owns the campaign. Publishing and sending use their existing approval paths.

## 1. Read the brief

Identify the Business, offer version, audience, channel, desired action, deadline, length, brand voice and restrictions. Read existing approved material before drafting. Check whether a relevant asset already exists and can be reused. Record the brief ID and revision. If the destination or audience is missing, return a specific question to the Manager.

Build a claim list for prices, availability, guarantees, performance and customer quotes. Each claim needs a source and validity period. An unverified testimonial stays out of the draft. A customer example needs permission for the intended use. Do not expose private account details in public assets.

## 2. Draft the primary asset

Use the copywriting and content planning methods in [Marketing Skills](https://github.com/coreyhaines31/marketingskills). Start with the buyer's task. Explain the offer in concrete language, include material limitations and give one appropriate next step. Use actual product terms. Avoid unsupported superlatives and fabricated numbers.

Create one primary draft before producing variants. Keep terminology consistent across the headline, body and call to action. For a help article, include prerequisites, numbered actions, expected results and recovery. For an email, include a subject, body and destination. An email draft does not authorise a send.

## 3. Adapt to the channel

Check character limits, accessibility requirements, link destinations and rendering. Use [remark](https://github.com/remarkjs/remark) as a potential Markdown parsing tool after integration review. Use [React Email](https://github.com/resend/react-email) for preview design where available. Verify plain-text readability and check narrow screens. Ask Designer for imagery with documented rights. Record all derivatives against the primary version.

If a source changes, identify affected claims and invalidate dependent drafts. Do not leave scheduled content attached to a withdrawn offer. Submit publication or send requests to the authorised workflow with the exact version, audience and destination.

## 4. Review evidence

Compare every factual claim with its source. Verify that links point to the approved public destination. Check whether a price includes the stated scope and currency. Verify that an example is illustrative when no actual customer permission exists. Reject invented results, false urgency and unsupported certifications.

Measure review acceptance, corrections per asset and time spent per approved draft. Associate later conversions with published versions only when attribution is available. Distinguish recorded impressions from actual purchases.

## 5. Work a bounded example

A digital template seller requests a help article and launch email. The source confirms three supported file formats and a seven-day support period. Draft both assets using those facts. If a proposed headline promises a 50 percent time saving without evidence, remove the claim. If the file format changes before publication, mark both drafts stale and request a fresh review.

## 6. Recover and report

Keep the draft identity tied to brief revision and channel. On replay return the existing draft if inputs match. Preserve rejected versions for review. If publishing status is uncertain, inspect the original operation receipt before resubmission. Never use a preview tool to send mail.

Return editable copy, claim sources, preview locations, unresolved questions, version and expiry. Rehearse missing rights, withdrawn offers and invented testimonials separately from the calculator. Use the [Offline check](scripts/check.py) for arithmetic only. Read the [Source guide](sources.md) for tool boundaries.

## 7. Maintain the asset register

Record asset ID, brief revision, offer version, channel, intended audience, language, claim sources, rights evidence, review status and expiry. Link variants to the primary asset. Record which exact version was approved for each destination. A revised headline can change a claim even when the rest of the copy is unchanged.

For a public product page, check the price, currency, stock language, delivery terms and cancellation information against the source. For a support article, follow the instructions using a disposable example. Mark a step unverified when the actual interface cannot be inspected. For multilingual work, preserve units, restrictions and legal terms for the responsible reviewer.

If two channels require different claims, request approval for the changed claim. If a source is withdrawn, locate every dependent draft and scheduled placement. Send the publishing owner the affected IDs. Keep published material visible in the audit history and record whether withdrawal was confirmed. Never silently replace approved copy under the old approval.

Return a compact review packet with the draft, source-to-claim table, preview, accessibility notes and changes from the previous version. Report rejection reasons so the next draft can address the actual problem.

## Run a local rehearsal

Check a content batch before review. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
