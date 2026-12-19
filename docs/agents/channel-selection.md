# Distribution recommendations

`channelSelectionFor(experimentId, now?)` in
`src/commerce/channel-selection.ts` reads the current validated offer and its
Business template. It returns no recommendation when validation is missing,
withdrawn, expired or no longer matches the approved offer. A returned
`selected` route supports private validation only. It grants no authority
to send, publish, spend, create accounts or release an order.

The comparison distinguishes the template's proposed marketplace from
observed buyer requests. Direct and partner routes require a current validated
request. A partner route additionally requires a recorded partner channel.
Marketplace editions retain the existing seller review, file checks and
Finance fee approval. Costs and payout timing remain unverified until checked
with the relevant provider. The fallback can be conditional on fresh partner
permission and written terms, as stated in `fallbackCondition`.

The Chief's offer review displays the current comparison. Manager assignments
receive the selected route and fallback. Consumers must recheck the contract
before acting and use the existing publication, spending and settlement
services for any separately authorized effect.
