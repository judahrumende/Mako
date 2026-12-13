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

Older receipts lack message and evidence fingerprints. For those receipts,
Sales blocks reuse of the exact source URL, mail received by the removal
time and replay in a removed thread from the same contact. It accepts
later enquiries in new threads. Older receipts for public leads group
addresses with different plus tags. They cannot distinguish those aliases.

Removal does not erase provider mail, independent exports, unlinked notes,
older backups or filesystem snapshots. Restrict access to those copies.

## Restore Sales records

Stop writes on the original fleet. Set `ARCHIPELAGO_HOME` to that fleet.
Both `restore-fleet` and `restore` check Sales databases before publishing
the destination, even if you renamed a single database backup. They reject
backups missing current removal receipts, replay fingerprints or opt-outs.

To prepare for disk loss, keep an independent Sales snapshot on protected
storage outside the fleet backup. While writes are stopped, run:

```sh
node scripts/backup-restore.mjs backup "$ARCHIPELAGO_HOME/sales.db" "$EVIDENCE"
shasum -a 256 "$EVIDENCE"
```

Record the digest with the fleet identity and date in a separate trusted
location. The snapshot contains private customer data. Refresh it and the
digest after every removal or opt-out. Use a new path each time.

After disk loss, use the latest independent snapshot and its recorded
digest only if you can confirm no later removals or opt-outs occurred:

```sh
node scripts/backup-restore.mjs restore-fleet "$BACKUP" "$NEW_HOME" --sales-evidence "$EVIDENCE" "$SHA256"
node scripts/backup-restore.mjs restore "$SALES_BACKUP" "$NEW_FILE" --sales-evidence "$EVIDENCE" "$SHA256"
```

Choose one command. The digest proves file integrity, not freshness or fleet
identity. Never derive it from the backup you want to restore. If you lack
current evidence, keep the backup offline. The commands do not transfer
dispatch authority or verify a host handover. Those checks belong to #132.
