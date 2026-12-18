# Keep business credentials available across authorized devices

Use an encrypted cloud vault for API keys, OAuth tokens, website logins and other business credentials so authorized devices and hosted operations can use them without repeated entry. Exclude personal banking passwords and card details. The Chief can delegate permitted uses within the Operating mandate while preserving [individual account ownership](0004-agent-account-ownership.md) and keeping credentials out of Subagent hands.

## Key custody and visibility

Mako manages encryption keys separately from the workspace database so approved operations can continue while the Owner is offline. This gives authorized Mako infrastructure the ability to decrypt operational credentials. Isolate access by Workspace, restrict each use and audit it without recording secret values.

The Owner can add, assign, rotate and revoke credentials, manage recovery methods and OAuth connections, and review agent registrations, recent use and failed sign-ins. Mask values by default and require fresh authentication to reveal or copy eligible passwords and API keys. Keep OAuth refresh tokens, payment provider secrets and infrastructure credentials out of the reveal interface.

## Personal connections

Use dedicated business identities by default. Agents may use a personal account only when the Owner explicitly connects it and grants the specific permissions needed. Saving a credential alone conveys no authority. Personal banking passwords and card details remain excluded.

## External accounts

Permanent agents may register for free and paid services within the Operating mandate, existing approval rules and spending limits. Use each agent's dedicated inbox, generate a unique password where needed and save the credential in the vault. Escalate identity checks, unsupported verification and terms beyond delegated authority to the Owner.
