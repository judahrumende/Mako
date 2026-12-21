# Sellbird discovery

Mako's optional adapter reads company snapshots from an owner-provisioned local
Sellbird installation using its documented `sellbird mcp` stdio server. The
Sellbird dashboard must be running against the same home. Mako calls only
`companies_list`. It does not start discovery runs, spend, send messages,
or import contact permission. The adapter does not install Sellbird.

Provision a separate Sellbird home per Business, following Sellbird's setup
instructions. Check the source terms and permissions in that installation.
After approving research access, save the following JSON array as
`sellbird-discovery.json` in the private Archipelago home (default
`~/.archipelago`). Replace all example values with the actual binding.
Set file permissions to 600. Keep it outside backups and source control.

```json
[
  {
    "businessId": "actual-business-id",
    "executable": "/absolute/path/to/sellbird",
    "home": "/absolute/path/to/dedicated/sellbird-home",
    "offerId": "csv-cleanup",
    "revision": "1",
    "approvedAt": 1760000000000,
    "enabled": true
  }
]
```

Use the current approval time in Unix milliseconds. The executable must be
the trusted installed Sellbird executable. No shell arguments are accepted.
An enabled Business must have an active Finder and an approved offer.
Duplicate Business or home bindings are rejected. Disable a binding by
setting `enabled` to false. Change the revision when approving a changed
scope. The scheduler rechecks the binding before and after reads.

Company descriptions are unverified research leads. They remain on watch
until supported offer-specific evidence is collected through the existing
qualification workflow. An address or a Sellbird fit score cannot grant
contact permission. The list is a snapshot of the companies already in
Sellbird, which must be populated separately under its own authority.
The upstream list tool has no pagination arguments and its dashboard endpoint
returns at most 2,000 companies. Mako pages its local
snapshot in groups of 500 and caches it briefly during reads. It cannot
guarantee 100,000 new relevant companies or live source throughput.

Home paths are resolved and checked by device and inode. Aliases to the same
home are rejected. Replacing a home directory invalidates the binding until
the private configuration is rewritten. The private configuration supports
up to 16 MiB and must be owned by the current user with mode 600.
