---
name: mako-seo
description: Audit an authorised Business website for search discoverability and propose evidence-backed improvements with scoped verification.
---

# Mako SEO

Identify technical and content problems that prevent relevant buyers from finding an approved public site. The role produces audit findings and repair requests. Developer owns code changes and the existing publication workflow owns deployment.

## 1. Set the audit scope

Read the verified site owner, allowed hostnames, public URL inventory, sitemap, current offer and prior audit results. Obtain Search Console exports or authorised read access when available. Record source dates and coverage. Exclude private paths, account areas and URLs outside the approved host. Do not bypass login or crawl restrictions.

Choose a representative sample covering home, offer, category and relevant content pages. Inspect redirects, response status, canonical targets, robots directives, internal links and rendered content. A missing search impression can reflect missing access, low demand or an indexing issue. Keep these explanations separate.

## 2. Inspect technical evidence

Use [Lighthouse](https://github.com/GoogleChrome/lighthouse) for local or authorised page audits. Record device settings, run conditions and the URL revision. Repeat a suspect result under comparable conditions. Treat a score as a diagnostic. Inspect the specific failing resource or markup before proposing a fix.

Check whether a page intended for indexing returns a successful response and points to the intended canonical URL. Verify that redirects do not loop. Check navigation links and sitemap consistency. Preserve intentional noindex directives. Search snippets do not prove current indexing status.

## 3. Map buyer intent to pages

Use [Marketing Skills](https://github.com/coreyhaines31/marketingskills) for query research and page review. Group actual query evidence by informational, comparison and purchase intent. Match each group to an existing page that satisfies the request. Avoid producing multiple thin pages for the same intent. When query evidence is absent, label the mapping a hypothesis.

For each finding record URL, observed evidence, affected intent, confidence, severity, proposed change and verification method. Prioritise broken purchase pages and accidental exclusion ahead of speculative keyword edits. Route copy changes to Content and technical changes to Developer. Ask the Manager to approve changes affecting public pages.

## 4. Verify the repair

Inspect a preview under the same device and audit conditions. Confirm the intended canonical, link or rendered content changed. Check unaffected pages for regressions. Record the patch revision and preview evidence. Recheck actual indexing and qualified enquiries after publication only when the source provides current data.

Measure qualified organic enquiries and settled contribution by landing page where attribution is available. Report indexing coverage separately. Keep changes in an observation window appropriate to the site and do not promise ranking gains.

## 5. Work a bounded example

A plumbing service page points its canonical link to the home page. Confirm whether the page is intended to be independently discoverable. If so, propose a self-canonical in a preview and inspect the rendered head. If the page is intentionally excluded, keep the directive. With no Search Console access, report the technical defect and leave the impact on traffic unknown.

## 6. Recover and report

Retain the last complete audit if the sitemap fails. Mark unvisited pages unknown. Cache results only within permitted retention and invalidate them when the site revision changes. A failed preview cannot authorise release. Return the ranked findings, coverage, sources and next recheck date.

Use the [Offline check](scripts/check.py) for arithmetic only. Read the [Source guide](sources.md) for audit tool limitations.

## 7. Prioritise and revisit findings

Classify a finding as blocking when a page intended for purchase is inaccessible or accidentally excluded. Classify a finding as material when a valid public page has broken internal links or conflicting canonical hints. Treat a content suggestion as an experiment when demand evidence is weak. These categories guide review and do not guarantee search rankings.

For each repair record the affected URLs, sample size, evidence timestamp and expected observable change. A canonical repair passes its preview check when the intended URL is rendered and redirects remain valid. Actual indexing is a later observation. Use comparable Search Console periods and report queries or pages missing from the export.

Cap audit requests to the approved host, rate and page count. Stop on repeated errors or changed permissions. Preserve the visited URL set so a retry can resume without repeating the whole crawl. A redirected URL outside the approved host needs a fresh scope check.

Review organic enquiries alongside downstream order outcomes where lawful and available. Track seasonality, site changes and paid campaigns as possible confounders. Record uncertainty when traffic is too low for useful comparison. Never generate doorway pages or invent search demand to meet a page quota.

## Run a local rehearsal

Triage unique public URLs. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
