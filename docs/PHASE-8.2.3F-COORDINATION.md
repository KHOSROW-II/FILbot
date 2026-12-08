# Phase 8.2.3F — coordination work in progress

**Incomplete; not a quota or safe-cleanup implementation.** The coordinator is
used only by `logs:recover --apply` to serialize other participating admin
recovery invocations. Application startup recovery does not acquire that lease;
existing per-segment claims continue to be required. No storage budget is
made available by this change. Configured budgets still fail closed and cleanup
apply remains disabled. Do not use coordinator totals as a disk usage figure.

## Participant matrix

| Participant / operation | Current coordination | 8.2.3F coverage / required work |
| --- | --- | --- |
| Structured engine active writes, standalone session and movement adapters | Owner record, per-stream in-process queue | Not integrated; register each writer and active segment, reserve before writing. Adapters share engine or construct their own engine. |
| Rotation, metadata and publication | Per-stream serialization, exclusive create / links | Not integrated; leases for segment identity, durable staging reservations, fencing. |
| Compression and archive publication / source retirement | In-process bounded archiver, segment claims and no-clobber publication | Not integrated; reserve temporary overhead and coordinate archive jobs and identity; path unlink still has TOCTOU. |
| Startup active/sealed/tail recovery and quarantine | Owner liveness, independent recovery claims, verification/journals | Not integrated; shared recovery and segment fencing; preserve ambiguous files. |
| Admin recover apply | Same recovery implementation / segment claims | **Partially integrated**: a root-scoped `admin_recovery` lease serializes cooperating admin applies, not startup recovery. |
| Retention and cleanup | Automatic historical deletion disabled; cleanup apply refuses | Not integrated; no deletion until safe identity and complete participant coordination. |
| Inventory, status, verify, range, follow | Bounded read-only discovery; inventory not an atomic snapshot | Not integrated; inventory categorizes coordinator artifacts, but readers cannot claim a consistent view. |
| Timeline external merge | Private temporary directory outside log root, restrictive file modes, best-effort removal | Not integrated or budgeted; root-independent temporary overhead and crash debris need a safe ownership/accounting design. |
| Degraded logger | No persistence | No storage participant while degraded; ensure future transitions register before enabling persistence. |
| Legacy historical logs | Read-only discovery; excluded from automatic retention | Must stay read-only; do not classify as safely reclaimable. |

## Current primitive and limits

Per root, a private `.storage-coordinator/state.sqlite` stores a canonical path,
device/inode identity, schema version, configured reservation capacity, owner
registrations, leases and reservations. SQLite `BEGIN IMMEDIATE` transactions
serialize independent worker threads and processes; the API uses bounded async
RPC, and SQLite runs on a worker rather than the application event loop.
Reservations are token-owned and permit reserved → started → completed →
committed, or reserved → released. Failed/interrupted work retains its full
reservation. Replayed commits are idempotent if the actual size matches. Lease
release requires the registered owner. A coordinator must use the same capacity
as the existing root; it is a capacity for **its own reservation rows**, not
an enforcement mechanism for all root files. There is no batching yet.

Linux reconciliation uses hostname, boot ID, PID and `/proc` start ticks as
conservative evidence; it marks definitely interrupted owner/reservation rows,
but reclaims neither leases nor bytes. Unknown identity, another host, unknown
schema, errors and ambiguous artifacts require inspection. Closed actors and
finished reservations are not pruned; bounded tables eventually fail closed.
Crash-abandoned admin leases block later admin applies until manual inspection;
no automatic stale lock removal is claimed. There is no repair/admin workflow.
No conditional inode unlink exists here and no protection is claimed against
malicious same-UID processes, root, unsupported filesystems or power loss.
The SQLite API is experimental in Node 22. This prototype relies on SQLite's
local filesystem locking and durability; network filesystems are unvalidated.
The worker database and journal themselves are not reserved, and disk-full,
I/O faults and schema/row corruption handling need fuller qualification.

## Completion blockers

All omitted participants need coordinated lifecycles and fault-injection tests;
startup recovery, compression, sealing and maintenance must share compatible
segment fences before claims of cross-participant exclusion. Whole-root and
external temporary overhead must be accounted, batching measured and bounded,
and all untrusted persistent records validated. There is no verified
reconciliation of physical artifacts or stale lease resolution. Measurements
below are only microbenchmarks of the current partial implementation, not a
production throughput guarantee.

## Measurement and validation (sandbox)

Single local run, Node 22.22.3, temporary local filesystem, concurrent with
other test suites: registration/initialization 163.6 ms; 100 sequential
reserve/release pairs (200 durable transactions) 247.8 ms total; two worker
clients doing 50 concurrent reserve pairs and 50 concurrent release pairs
(200 transactions) 497.7 ms total; reconciliation with two live owners 0.66
ms. These are single observations, not percentiles, cross-process filesystem
benchmarks, batching measurements, or representative production workloads.
Batching does not exist. Reservation overhead and SQLite journal bytes are not
part of the reported capacity.

Tests cover same-process and separate-process contention, persisted lifecycle,
owner checks, unknown schema, capacity mismatch, root symlink rejection,
process kill and preservation of ambiguous leases/reservations, and admin
lease participation. They do not establish power-loss behavior, complete
fault injection, correct handling of every corrupt row, or production-wide
fencing.
