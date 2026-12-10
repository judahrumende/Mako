# 16: Automatic ordinary email sending

**What to build:** Allow ordinary authorized Gmail sends without a separate owner approval for every message. Coordinate responsibility for active threads so simultaneous agents do not send duplicate or conflicting replies.

**Blocked by:** 02: Parallel worker execution; 15: Gmail reading and drafting.

**Status:** resolved

- [x] An authorized agent can send ordinary email through the shared Gmail account as part of its assigned work without additional per-message approval.
- [x] The system records the acting agent, associated work, actual send intent, sent-message outcome, and thread association.
- [x] An active email thread has one responsible agent at a time. Other authorized agents can read the mailbox but cannot issue conflicting replies on that active thread.
- [x] Independent email threads can progress concurrently. Coordination does not expose other Workers' internal identities or work records.
- [x] Repeated requests and interrupted or ambiguous sends are reconciled against actual message evidence before another attempt. No duplicate send is produced merely by retrying a request.
- [x] Connection failure, denied authority, competing thread responsibility, and uncertain send outcomes have meaningful recorded states.
- [x] Commercial sales messages, recipient qualification, opt-outs, paid report delivery, and applicable settlement checks retain all existing owner decision gates. Ambiguous action classifications use the applicable approval path.
- [x] Shared mail access does not alter existing Business revenue or expense attribution. Actual usage remains attributable to the acting agent where known.
- [x] Verify fixture sends, independent concurrent threads, simultaneous attempts against one thread, interrupted send recovery, and the absence of an ordinary approval requirement.
- [x] Run existing approved sales and paid-report delivery regression checks to prove those actions cannot use the ordinary sending exception.

## Comments

Integrated in `1e6d11a`. Ordinary sends require a clearly authorized routine purpose and exact recipient or thread. The shared durable send ledger prevents conflicting replies and ambiguous retries. Typecheck and the five integrated ordinary mail, sales, commercial work and report gate fixture tests passed.

Review correction `d6f552f` recognizes direct owner instructions in delegated chats and permits fresh owner-authorized work following a definitive rejection. Confirmed and unresolved sends retain their protections.
