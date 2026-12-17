# Proxy Pool

Proxy Pool is an optional Dashboard-First subsystem for collecting public proxy endpoints, checking Minecraft reachability, and assigning healthy proxies to Bot Fleet sessions.

## Setup

1. Add one or more HTTPS GitHub repository URLs, GitHub raw-file URLs, or direct GitLab raw-file URLs containing /-/raw/.
2. Set the Minecraft host, port, and version to test.
3. Add that exact host and port to Dashboard Settings → Authorized servers.
4. Save the configuration, then use Pull repositories and Test all proxies.

Repository discovery is bounded: at most 20 source URLs, 24 candidate text/JSON/CSV files per GitHub repository, 2 MiB per file, and 10,000 unique endpoints overall. Downloaded proxy-list snapshots are cached under data/proxy-pool/sources/ using hash-based filenames; source URLs and cache metadata are recorded in state.json. Only public IP-literal proxy endpoints are accepted. HTTP, HTTPS, SOCKS4/4a, SOCKS5/5h tunnels are supported; proxy username/password authentication is not supported. Bare IP:port lines are accepted only from clearly named protocol feeds such as http.txt, socks4.txt or socks5.txt. Ambiguous all.txt/list.txt feeds must include explicit schemes, otherwise bare entries are ignored instead of being silently mislabeled as HTTP.

## Direct process configuration

For a bot started directly with `./start` rather than managed through Bot Fleet, set two different proxy URLs in the private `.env` file:

```dotenv
FILBOT_PROXY_WORKER_1_URL=socks5://PUBLIC_PROXY_1_IP:1080
FILBOT_PROXY_WORKER_2_URL=http://PUBLIC_PROXY_2_IP:8080
```

Both values are required together. Worker 1 owns the first connection attempt; after the connection ends, Worker 2 owns the next attempt, then the roles alternate. Only one Mineflayer session for the username is active at a time. The legacy `FILBOT_PROXY_URL` remains supported as single-proxy mode. Do not expect the worker switch to override a server-supplied retry-after or cooldown.

## Testing

Manual Test processes endpoints in batches of up to 1,000. The default runs 1,000 concurrent proxy tests per batch (the worker count can be reduced from the dashboard to any value from 1 to 1,000). High concurrency can trigger target-server throttling or create unstable measurements; use a lower value if the destination begins rejecting probes. Progress is persisted and displayed between batches. Each complete test run allocates collision-free player_#### usernames across every batch, so no two proxies in the same run share a probe username. Manual Test repeats the Minecraft Status handshake for each endpoint (3 samples by default, configurable from 1 to 7). Each sample uses the protocol Ping Request/Ping Response pair to measure RTT after receiving the Status JSON; it does not label Status JSON processing time as ping. It records median/average RTT, jitter, failed-sample rate and a 0–100 quality score, then ranks healthy endpoints by quality rather than a single ping. Endpoints that do not meet the minimum successful-sample ratio or exceed the configured median-ping ceiling are rejected. Login-stage probing is diagnostic only: a generated username rejected by a whitelist, anti-bot rule or offline-mode policy does not invalidate an otherwise reachable proxy tunnel. The status sampler estimates stability, not bulk bandwidth; it cannot prove that a proxy will sustain high-throughput gameplay.

Auto Setup does not repeat Login probes. It uses status pings only to avoid generating periodic login attempts. The active queue and reserve queue are monitored by independent asynchronous health loops at the configured interval. Three consecutive failures (or the configured threshold) quarantine a proxy. The active monitor promotes a healthy reserve endpoint and reapplies that group’s proxy selection.

## Assignments

Start assigns two distinct healthy proxies to every non-primary Bot Fleet session: Worker 1 and Worker 2. A proxy endpoint is unique across all workers and is never shared between bots. Each bot alternates these workers after its connection ends; only one Mineflayer session for that username is active at a time. The next worker is selected immediately, while the existing reconnect policy still honors any server-provided retry-after or cooldown. A worker swap changes the proxy used for the next permitted connection attempt; it does not bypass a server cooldown. Fleet processes restart when their assigned pair changes.

## Persistent data

- data/proxy-pool/state.json: sources, target, limits, proxy inventory, multi-sample quality measurements, active/reserve/quarantined queues, group assignments, Auto Setup preference, and persisted control state.

The dashboard can add a curated set of public, auto-updated source feeds. These are best-effort public lists, not dedicated Minecraft proxy providers. Their availability and endpoint quality change frequently. Use protocol-specific feeds where possible; mixed lists should contain explicit proxy URL schemes.

“Clear invalid” removes failed/quarantined entries while preserving healthy and untested endpoints. “Clear Proxy Pool” removes all inventory entries, stops active assignments and disables Auto Setup, but preserves the configured source URLs and source snapshots.
- data/dashboard-base/bots.json: Bot Fleet session definitions and assigned Worker 1 / Worker 2 proxy URLs. Live connection status is not restored as connected; processes relaunch and perform a fresh Minecraft connection after restart.
- data/dashboard-base/settings.json: dashboard settings and allowed server endpoints.

These files are runtime data and should be included in the operator’s persistent deployment volume and backups. They should not be committed to Git. Free proxy services are untrusted third parties; do not route passwords, payment information, or other sensitive traffic through them.


Proxy Pool has one configured Minecraft test destination. Start therefore verifies that every managed Bot Fleet session targets that same host and port before assigning proxies; a proxy is not assigned based on a test against some other destination.

If the reserve queue is empty after a worker proxy fails, the last complete pair is retained rather than silently dropping one worker or switching that bot to a direct connection. Use Stop / release only when an intentional direct connection is acceptable. Starting assignments now requires two unique active proxies per managed bot.
