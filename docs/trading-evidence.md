# Import signed trading evidence

In Billing, open **Payment settings** and choose **Signed trading evidence**.
Check the names, ABN, contact, GST treatment, source reference and observation
date. For a first register file, confirm the identity and register check
together. For an existing identity, recording a check does not replace the
Owner's details. Correct those separately and request fresh evidence.

Import the register file before the adviser file. A conflicting register check
or adviser concern holds supplier invoices. To resolve it, import a matching
register check or a new review from the adviser, respectively. Changing the
Owner's details does not clear either hold. Each observation expires 180 days
after its own date. A review applies only to its referenced register check.

## Source requirements

No register or adviser is connected by default. Arrange signed exports with
an independent register verifier and a qualified adviser. Confirm each source's
identity, authority and Ed25519 public key outside Archipelago. Configure the
dashboard process with their respective PEM public keys in
`ARCHIPELAGO_REGISTER_PUBLIC_KEY` and `ARCHIPELAGO_ADVISER_PUBLIC_KEY`.
Never accept keys supplied in the import or use your own signing key as proof.
The dashboard does not check professional credentials, register the business
or establish legal eligibility. Manual confirmation supplies no independent evidence.

Each file is a JSON object with two strings. `payload` contains the exact JSON
text signed by the source. `signature` is the base64 Ed25519 signature over the
UTF-8 bytes of that text. Limit the file to 16 KB and the payload to 8192
characters. The payload contains these fields:

| Field | Value |
| --- | --- |
| `kind` | `register` or `adviser` |
| `reference` | Unique source record identifier |
| `checkedAt` | Observation time in Unix milliseconds |
| `name`, `tradingName`, `abn`, `contact` | Legal name, trading name or null, 11-digit ABN string, invoice contact |
| `gst` | Proposed invoice treatment, `not-registered` or `registered-taxable` |
| `active`, `gstRegistered` | Register only. Boolean observations of active ABN and GST registration |
| `registerReference`, `outcome` | Adviser only. Latest matching register reference and `reviewed` or `concern` |

For existing identities, supply observations dated at or after the current
confirmation and the latest recorded check. Request a new reference for each
new observation. Supply only the fields above. The local finance database
retains the signed file as evidence.
