# Preview and remove closed Sales records

Use the private Owner dashboard's `POST /api/sales` service. Do not include
message text, credentials or customer addresses in either request.

1. Submit `{"action":"preview-retention","id":"<lead ID>"}`. Check the
   selected lead in Sales and review the counts. Preview does not remove data.
2. Stop if the status is `blocked`. `active` protects open leads. `order`
   protects all orders, including buyer acceptance, accounting evidence,
   reports and corrections. `mail` protects sent or uncertain mail.
   `linked-records` protects shared organizations, attributed Jobs and
   Chief tool history that cannot be removed independently.
   `ambiguous-source` means a search result or an unlinked observation
   shares the lead's URL. The URL alone cannot establish ownership.
3. Only after the Owner confirms an `eligible` preview, submit
   `{"action":"remove-records","id":"<same lead ID>","revision":"<preview revision>","approved":true}`.
   If the records changed, review a new preview. If the Chief is working,
   wait for the Job to finish.
4. Repeat the preview to verify the `removed` receipt. It reports the revision,
   removal time and counts. Repeating the identical confirmation returns
   that receipt without deleting anything else.

Removal covers the declined lead, unsent quote drafts, replies, enquiries,
linked demand observations and linked opportunity history when present.
SQLite secure deletion applies to the current Sales database. The service
keeps opt-outs and opaque identifiers and hashes to prevent replay and keep
commercial mail private. A new message from the same sender or new evidence
at the same URL can start a separate lead. Removal does not grant permission
to contact anyone. Treat the receipt and identifiers as private.

Removal does not erase provider mail, independent exports, unlinked notes,
older backups or filesystem snapshots. Restrict access to those copies.

Stop writes on the original fleet. Point `ARCHIPELAGO_HOME` at that fleet
when running `restore-fleet`. For a Sales backup, the command requires the
current Sales database. It rejects snapshots missing current removal receipts,
replay fingerprints or opt-outs before publishing the destination. It cannot
verify which fleet is authoritative. If the original is unavailable, keep
the backup offline. Do not substitute another snapshot as the current fleet.
This check does not transfer dispatch authority or verify a host handover.
Those recovery checks belong to #132.
