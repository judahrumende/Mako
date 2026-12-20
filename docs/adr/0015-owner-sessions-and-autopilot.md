# Keep Owner sessions separate from Autopilot

Restrict access to the sole Owner account and disable public registration. Use email and password for sign-in and require multi-factor authentication before storing sensitive credentials or enabling financial operations. Require fresh verification for sensitive account changes. Separating the Owner's session from fleet authority allows approved work to continue after ordinary sign-out.

Offer sign-out on this device, sign-out everywhere, and an emergency sign-out that activates [Emergency lockdown](0019-emergency-lockdown.md) and also ends the initiating session. Preserve the status of work already underway and support review of devices and credentials.

## New devices and recovery

Require MFA on new devices when enrolled and email verification otherwise. Record new devices, notify existing devices and let the Owner inspect and revoke sessions. Show device name, operating system, approximate location when available, last activity, current session and execution status.

Issue one-time recovery codes during MFA setup. If all factors and codes are lost, require a separate verified recovery process with notifications and temporary restrictions on sensitive actions. Email access alone cannot remove enrolled MFA or unlock vault credentials.

## Account deletion

Offer a full data export before deletion. On deletion, disable ordinary access, stop operations, revoke connections and cancel managed hosting. Explain outstanding obligations, external accounts and required retention. Allow 30 days for account recovery before permanent deletion of eligible data.
