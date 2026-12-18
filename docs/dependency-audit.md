# Dependency audit triage

The root pnpm audit on 2026-12-18 reproduced 51 severity findings from CI run 50262063203 (6 critical, 21 high, 22 moderate and 2 low). A baseline audit using the manifests and lockfile from 111b8916 returned 47 numeric advisory records and 44 distinct GitHub advisory IDs. The severity totals count vulnerable versions within those records. Exposure describes the dependency path, without establishing exploitability.

The four additional version findings are one each for ws GHSA-58qx-3vcg-4xpx, ws GHSA-96hv-2xvq-fx4p, ws GHSA-37g9-w4hg-h9qr (each found at 8.18.3 and 8.17.1), and uuid GHSA-w5hq-g745-h8pq (8.3.2 and 11.1.0). The ws high advisories also have separate numeric records for 7.5.10. Vitest and its mocker share GHSA-82fw-gwwq-j7x9 across two records. Thus the 47 records contain 44 distinct GHSA IDs, and their version findings total 51.

| Package | Exposure in the original lockfile | Advisories |
| --- | --- | --- |
| esbuild | Build tooling and development | moderate [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99), low [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) |
| rollup | Development | high [GHSA-mw96-cpmx-2vgc](https://github.com/advisories/GHSA-mw96-cpmx-2vgc) |
| yaml | Runtime | moderate [GHSA-48c2-rrv3-qjmp](https://github.com/advisories/GHSA-48c2-rrv3-qjmp) |
| vite | Development | moderate [GHSA-4w7w-66w2-5vf9](https://github.com/advisories/GHSA-4w7w-66w2-5vf9), moderate [GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3), moderate [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv), moderate [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw), high [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm), low [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw), moderate [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22), moderate [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff), critical [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) |
| simple-git | Unused runtime dependency | high [GHSA-jcxm-m3jx-f287](https://github.com/advisories/GHSA-jcxm-m3jx-f287), critical [GHSA-r275-fr43-pm7q](https://github.com/advisories/GHSA-r275-fr43-pm7q), high [GHSA-hffm-xvc3-vprc](https://github.com/advisories/GHSA-hffm-xvc3-vprc), critical [GHSA-x6jw-m9v5-85vh](https://github.com/advisories/GHSA-x6jw-m9v5-85vh), high [GHSA-g4wm-2vf7-vfgr](https://github.com/advisories/GHSA-g4wm-2vf7-vfgr), high [GHSA-858h-whjf-mvg5](https://github.com/advisories/GHSA-858h-whjf-mvg5) |
| postcss | Development | moderate [GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93), high [GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q), moderate [GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp), high [GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849) |
| ws | Runtime transitive | moderate [GHSA-58qx-3vcg-4xpx](https://github.com/advisories/GHSA-58qx-3vcg-4xpx), high [GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), high [GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), high [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), high [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) |
| uuid | Unused Solana dependency | moderate [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) |
| js-yaml | Runtime via gray-matter | moderate [GHSA-h67p-54hq-rp68](https://github.com/advisories/GHSA-h67p-54hq-rp68), high [GHSA-52cp-r559-cp3m](https://github.com/advisories/GHSA-52cp-r559-cp3m), high [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj), high [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) |
| nanoid | Development | high [GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv), high [GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8), high [GHSA-xwg4-73v4-xw9w](https://github.com/advisories/GHSA-xwg4-73v4-xw9w) |
| vitest | Development | critical [GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp), moderate [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9) |
| stream-json | Unused Solana dependency | moderate [GHSA-528h-pc64-c93x](https://github.com/advisories/GHSA-528h-pc64-c93x), moderate [GHSA-hqr4-qq8f-hg3x](https://github.com/advisories/GHSA-hqr4-qq8f-hg3x), moderate [GHSA-mjw6-4jj6-33hc](https://github.com/advisories/GHSA-mjw6-4jj6-33hc) |
| @vitest/mocker | Development | moderate [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9), moderate [GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8) |
| source-map-js | Development | high [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) |
| tinypool | Development | critical [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3), critical [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) |
| semver | Install-time tooling | moderate [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) |

## Resolution

- Removed the unused direct Solana and simple-git dependencies after checking tracked source and scripts for imports. This removes their transitive advisories, including the Jayson stream parser. An attempted stream-json major override broke Jayson imports, so no incompatible override is retained.
- Updated YAML, esbuild, tsx, Vitest and Vite. Vite remains on the patched 6.x line. The explicit Vite dependency ensures Vitest resolves the intended peer. Updated CI worker flags for Vitest 4.
- Constrained js-yaml, ws and PostCSS to patched compatible releases where transitive ranges could retain vulnerable versions. The direct ws dependency supplies the OpenAI SDK's optional WebSocket peer.
- The separate checkout and agent-mail npm lockfiles each reported zero findings. CI now checks both alongside the full root audit, including development dependencies, and fails on high or critical findings. Lower severities remain visible in audit output.

## Verification and remaining findings

Under Node 22, the full root audit reported zero findings after remediation. Both npm audits reported zero findings. A frozen install, checkout and agent-mail installs, typecheck, build, CI contract tests, targeted serial database and finance tests, and the dedicated WebKit acceptance command passed. Audit results reflect the registry advisory data available at verification time and can change on subsequent runs.

Run the following commands to refresh the assessment.

    pnpm audit
    npm audit --prefix design-reference/library/react/checkout
    npm audit --prefix infrastructure/agent-mail

Review any new findings by dependency path and update this record when exceptions are needed.
