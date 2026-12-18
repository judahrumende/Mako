# Customer portal pilot

The local pilot uses the isolated customer intake listener and the existing
verified buyer inbox invitation. The owner service action at
`POST /api/customer-intake/owner` supports `invite`, `review` and `revoke`.
The listener is available only when an intake delivery adapter is supplied.
The invitation expires after 15 minutes and its link and inbox code can be
used once. A new invitation revokes the earlier session for that order.

The buyer sees the order status, invoice instructions, validated uploads,
delivered reports and request history. Each report has its own revision.
Only verified, sent corrections are listed. Downloads recheck the order,
recipient and active settlement. The current delivered revision can be
accepted separately. Acceptance and requests survive a new invitation.
The owner can inspect the recorded acceptance through the review action.

Correction and repeat requests are requests for review. They create no
payment, invoice, new order or dispatch. A new order still needs fresh
agreement, approved files and the normal settlement gate. Original and
earlier delivered corrections remain available while payment is active.
A reversal or payment hold removes report access.

## Local verification

Use Node 22 and disposable homes. The customer intake test drives the
normal HTTP listener with a fixture inbox and checks two buyers, expiry,
revocation, restart, interrupted uploads, reversal, revision selection,
separate acceptance and repeat requests. Browser cases cover Chromium and
WebKit in light and dark themes at narrow width.

```sh
pnpm exec vitest run src/__tests__/customer-intake.test.ts src/__tests__/customer-records.test.ts src/__tests__/report-order-pay-gate.test.ts
pnpm typecheck
npm ci --legacy-peer-deps --prefix design-reference/library/react/checkout
pnpm build:workspace
```

The pilot provides no public hosting or live inbox delivery. Fixture
invitations and acceptance do not establish live identity or payment.
