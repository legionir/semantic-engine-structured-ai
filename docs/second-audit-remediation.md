# Second audit: console reliability and performance

The changes below build on `f95d8d1`. They do not change project permissions, webhook signature verification, or any workflow.

| Finding | Change and operating notes |
| --- | --- |
| R01 | Both console paths use the same terminal classifier and publish the exact tracked `run_id` and console `turn_id` when available. `planned` is a successful terminal Job status; budget stops and operator cancellation remain distinct. State, history, queues, and permissions still belong to the original holder. |
| R02 | The final session save reports `saved`, `disabled`, or `failed` separately from the model status. A failed final save leaves the prior disk checkpoint as-is if the write did not land, reports an explicit failure, and pauses automatic continuation without removing pending messages. Do not retry the original task solely to fix storage: its actions may already have happened. A failure can occur in either the document write or the separate index write, so disk history can lag or be partially updated. |
| R03 | Production (`NODE_ENV=production`) treats each server process as an asset generation. Restart the server when replacing its asset files. Development still checks file versions on requests. The optimization does not change HTML no-store, CSP or proxy base-path rewriting. |
| R04 | The tracker writes the same bounded v1 snapshot asynchronously in order. Admission waits for an atomic, fsynced file replacement; directory fsync remains best effort on platforms that support it. A failed admission is not accepted. The snapshot still scales with the number of retained Jobs; this is not a storage-format migration. |
| R05 | Opening a default-console conversation uses a bounded, rebuildable in-process day index scoped to the exact EventStore root. Cold or changed days are read asynchronously and yield in batches; warm unchanged days with no matching run are skipped. Legacy retention has not changed. Only matching events are collected, so a very large matching run still costs memory proportional to its replay. |
| R06 | Both request readers enforce their original limits using the same byte reader, with explicit abort handling. Schedule JSON and raw webhook bodies still have separate wrappers; signatures still verify the original bytes. |
| R07 | Per hub: one heartbeat, at most 256 streams, at most 24 per principal, 4 MiB of queued data per socket and 32 MiB in aggregate. At admission capacity new connections receive 429; stalled connections are disconnected and use the existing reconnect/resume behavior. Event JSON is reused in one fan-out only for an identical object returned by that client's authorization filter. Replay IDs remain per client. |

The old audit's A19, A21 and A22 and the legacy streaming timing test are separate. Local timings are fixture measurements, not production service-level claims.
