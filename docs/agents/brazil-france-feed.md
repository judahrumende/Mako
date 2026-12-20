# Brazil and France public procurement

The shared discovery index reads two additional public sources while a funded,
active Finder has an approved discovery scope.

- [Brazil PNCP](https://www.gov.br/pncp/pt-br/pncp/manuais/ManualPNCPAPIConsultasVerso1.0.pdf) provides published procurements. The adapter samples four modalities, validates the CNPJ against the control number and retains current proposal windows. Timestamps are interpreted in Brasília time. Requests are paced and bounded.
- [France BOAMP](https://www.boamp.fr/pages/donnees-ouvertes-et-api/) provides national notices through its public OpenDataSoft API. The adapter selects initial FNS and MAPA calls, excluding JOUE notices to reduce overlap with TED. The source fields do not establish a stable buyer registration number. Name-derived IDs are provisional and require independent identity verification.

These are bounded samples, not complete national inventories. The sources may
return amendments after collection. A successful refresh replaces that feed's
sample, and a failed refresh leaves the previous sample until its normal
expiry. A source timeout or rate limit does not clear other feeds. Notices
remain unverified until the Manager establishes fit, identity and eligibility.
No contact or bidding authority follows from a notice.

Run the focused tests with Node 22.

```sh
pnpm exec vitest run src/__tests__/brazil-france-feed.test.ts
```
