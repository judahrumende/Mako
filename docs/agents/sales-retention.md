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
3. Only after the Owner confirms an `eligible` preview, submit
   `{"action":"remove-records","id":"<same lead ID>","revision":"<preview revision>","approved":true}`.
   If the records changed, review a new preview. If the Chief is working,
   wait for the Job to finish.
4. Repeat the preview to verify the `removed` receipt. It reports the revision,
   removal time and counts. Repeating the identical confirmation returns
   that receipt without deleting anything else.

Removal covers the declined lead, unsent quote drafts, replies, enquiries,
linked demand observations, and copies of the same public source in Sales.
SQLite secure deletion applies to the current Sales database. The service
keeps opt-outs and opaque identifiers and hashes to prevent replay and keep
commercial mail private. Treat the receipt and these identifiers as private.

Removal does not erase provider mail, independent exports, unlinked notes,
older backups or filesystem snapshots. Restrict access to those copies.
Before resuming a restored fleet, reconcile removals against the latest
receipts. If scope or exposure is uncertain, pause affected work and
review the source and copies with the Owner before taking further action.
