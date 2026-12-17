# Proxy Pool

Proxy Pool is an optional Dashboard-First subsystem for collecting public proxy endpoints, checking Minecraft reachability, and assigning healthy proxies to Bot Fleet sessions.

## Setup

1. Add one or more HTTPS GitHub repository URLs, GitHub raw-file URLs, or direct GitLab raw-file URLs containing /-/raw/.
2. Set the Minecraft host, port, and version to test.
3. Add that exact host and port to Dashboard Settings → Authorized servers.
4. Save the configuration, then use Pull repositories and Test all proxies.

Repository discovery is bounded: at most 20 source URLs, 24 candidate text/JSON/CSV files per GitHub repository, 2 MiB per file, and 10,000 unique endpoints overall. Downloaded proxy-list snapshots are cached under data/proxy-pool/sources/ using hash-based filenames; source URLs and cache metadata are recorded in state.json. Only public IP-literal proxy endpoints are accepted. HTTP, HTTPS, SOCKS4/4a, SOCKS5/5h tunnels are supported; proxy username/password authentication is not supported. Bare IP:port lines are accepted only from clearly named protocol feeds such as http.txt, socks4.txt or socks5.txt. Ambiguous all.txt/list.txt feeds must include explicit schemes, otherwise bare entries are ignored instead of being silently mislabeled as HTTP.

Bot Fleet worker proxies are provisioned exclusively by Proxy Pool. Bot Editor does not accept proxy URLs; it shows the currently assigned pair for diagnostics only. When **Start assignments** is off, Bot Fleet sessions connect directly. When assignments are active, a session without its complete pair stays in `waiting` and does not attempt a direct Minecraft connection. Starting assignments switches the session to its two assigned Pool proxies; stopping assignments clears the pair and returns the session to a direct connection. Manually supplied proxy URLs are always ignored. Do not set `FILBOT_PROXY_WORKER_1_URL` or `FILBOT_PROXY_WORKER_2_URL` manually in `.env`.

## Testing

Manual Test processes endpoints in batches of up to 1,000. The default runs 1,000 concurrent proxy tests per batch (the worker count can be reduced from the dashboard to any value from 1 to 1,000). High concurrency can trigger target-server throttling or create unstable measurements; use a lower value if the destination begins rejecting probes. Progress is persisted and displayed between batches. Each complete test run allocates collision-free player_#### usernames across every batch, so no two proxies in the same run share a probe username. Manual Test repeats the Minecraft Status handshake for each endpoint (3 samples by default, configurable from 1 to 7). Each sample uses the protocol Ping Request/Ping Response pair to measure RTT after receiving the Status JSON; it does not label Status JSON processing time as ping. It records median/average RTT, jitter, failed-sample rate and a 0–100 quality score, then ranks healthy endpoints by quality rather than a single ping. Endpoints that do not meet the minimum successful-sample ratio or exceed the configured median-ping ceiling are rejected. Login-stage probing is diagnostic only: a generated username rejected by a whitelist, anti-bot rule or offline-mode policy does not invalidate an otherwise reachable proxy tunnel. The status sampler estimates stability, not bulk bandwidth; it cannot prove that a proxy will sustain high-throughput gameplay.

Auto Setup does not repeat Login probes. It uses status pings only to avoid generating periodic login attempts. The active queue and reserve queue are monitored by independent asynchronous health loops at the configured interval. Three consecutive failures (or the configured threshold) quarantine a proxy. The active monitor promotes a healthy reserve endpoint and reapplies that group’s proxy selection.

## Assignments

Start assigns two distinct healthy proxies to every non-primary Bot Fleet session from the tested Active queue: Worker 1 and Worker 2. A proxy endpoint is unique across all workers and is never shared between bots. Each bot alternates workers after its connection ends; only one Mineflayer session for that username is active at a time. When the server reports a temporary login rate limit, the affected worker's proxy is placed in its own cooldown and the other worker may be tried after the normal fast-retry window. If both proxies receive a limit, FILbot waits until the earliest worker cooldown expires instead of repeatedly retrying either route. This can help only with per-IP/per-route limits; account-wide or server-wide restrictions still apply. Fleet processes restart when their assigned pair changes.

## Persistent data

- data/proxy-pool/state.json: sources, target, limits, proxy inventory, multi-sample quality measurements, active/reserve/quarantined queues, group assignments, Auto Setup preference, and persisted control state.

The dashboard can add a curated set of public, auto-updated source feeds. These are best-effort public lists, not dedicated Minecraft proxy providers. Their availability and endpoint quality change frequently. Use protocol-specific feeds where possible; mixed lists should contain explicit proxy URL schemes.

“Clear invalid” removes failed/quarantined entries while preserving healthy and untested endpoints. “Clear Proxy Pool” removes all inventory entries, stops active assignments and disables Auto Setup, but preserves the configured source URLs and source snapshots.
- data/dashboard-base/bots.json: Bot Fleet session identity and agent settings only. Proxy URLs are not duplicated here.
- data/proxy-pool/state.json: the only persisted source for Worker 1 / Worker 2 proxy assignments and proxy endpoint inventory. On restart, active saved assignments are validated before the Fleet processes start; if assignments are inactive or fail validation, sessions connect directly.
- data/dashboard-base/settings.json: dashboard settings and allowed server endpoints.

These files are runtime data and should be included in the operator’s persistent deployment volume and backups. They should not be committed to Git. Free proxy services are untrusted third parties; do not route passwords, payment information, or other sensitive traffic through them.


Proxy Pool has one configured Minecraft test destination. Start therefore verifies that every managed Bot Fleet session targets that same host and port before assigning proxies; a proxy is not assigned based on a test against some other destination.

If the reserve queue is empty after a worker proxy fails, the last complete pair is retained rather than silently dropping one worker while assignments remain active. Stop / release clears assignments and returns Bot Fleet sessions to direct connections. Starting assignments requires two unique active proxies per managed bot.
