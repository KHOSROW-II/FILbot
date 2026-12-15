# Offline packet handoff simulator

The worker handoff simulator models a five-worker warm-standby pool without opening network connections. It is intentionally separate from CustomPacketSender and cannot send protocol packets or contact a Minecraft server.

## Run

    node tools/packet-handoff-sim.js
    node tools/packet-handoff-sim.js --workers 5 --handoffs 30 --lease-ms 750 --latency-ms 180 --jitter-ms 70 --producer-pps 40 --packets-per-lease 20 --seed 42

Use --help to list all inputs. The latency and jitter values describe a synthetic profile; this offline command does not measure the host's actual internet connection. Feed measured, consented connection timings into a future adapter rather than treating this simulation as a live measurement.

## Model

- AdaptiveLatencyEstimator keeps a rolling sample window, EWMA, p95 and mean absolute deviation. Its recommended pre-warm lead grows when latency or jitter grows.
- Up to five virtual workers move through IDLE, PREPARING, READY, ACTIVE and DRAINING states.
- Standby workers are prepared in parallel before a modeled lease expiry. When the current owner disconnects, one ready worker receives the next monotonically increasing epoch.
- The previous owner returns to PREPARING to refill the standby pool.
- A monotonically increasing sequence cursor models queued work across downtime. Work generated during a modeled gap is buffered and acknowledged by the new owner in order.

The report includes handoff gaps, total downtime, latency estimates, per-worker state, event history, queued work, and sequence-continuity checks. networkConnectionsOpened and networkPacketsSent are always zero by design.
