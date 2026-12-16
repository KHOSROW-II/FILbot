# Proxy Pool

Proxy Pool is an optional Dashboard-First subsystem for collecting public proxy endpoints, checking Minecraft reachability, and assigning healthy proxies to Bot Fleet sessions.

## Setup

1. Add one or more HTTPS GitHub repository URLs, GitHub raw-file URLs, or direct GitLab raw-file URLs containing /-/raw/.
2. Set the Minecraft host, port, and version to test.
3. Add that exact host and port to Dashboard Settings → Authorized servers.
4. Save the configuration, then use Pull repositories and Test all proxies.

Repository discovery is bounded: at most 20 source URLs, 24 candidate text/JSON/CSV files per GitHub repository, 2 MiB per file, and 5,000 unique endpoints overall. Downloaded proxy-list snapshots are cached under data/proxy-pool/sources/ using hash-based filenames; source URLs and cache metadata are recorded in state.json. Only public IP-literal proxy endpoints are accepted. HTTP, HTTPS, SOCKS4/4a, SOCKS5/5h tunnels are supported; proxy username/password authentication is not supported.

## Testing

Manual Test processes endpoints in batches of 50. The default runs 50 concurrent proxy tests per batch (the concurrent worker count can be reduced from the dashboard, up to 50). Progress is persisted and displayed between batches. Each complete test run allocates collision-free player_#### usernames across every batch, so no two proxies in the same run share a probe username. Manual Test first performs a Minecraft Status handshake and measures tunnel establishment time and status-response latency. Proxies over the configured status-ping ceiling are rejected. Maximum status ping defaults to 150 ms and accepts values from 1 to 150 ms. This is separate from Proxy connection timeout (minimum 500 ms), which only limits how long a tunnel attempt may take; it is not a minimum ping. A second short Login-stage probe uses a random player_0 through player_9999 username. An offline-mode Login Success is accepted; an online-mode Encryption Request is classified as reachable but unauthenticated, because a random probe name has no Mojang session credentials.

Auto Setup does not repeat Login probes. It uses status pings only to avoid generating periodic login attempts. The active queue and reserve queue are monitored by independent asynchronous health loops at the configured interval. Three consecutive failures (or the configured threshold) quarantine a proxy. The active monitor promotes a healthy reserve endpoint and reapplies that group’s proxy selection.

## Assignments

Start groups non-primary Bot Fleet sessions in batches of five. Every group receives one distinct active proxy; a proxy is not assigned to more than one group. Group membership is keyed by username plus server host and port, not by the temporary probe username. Fleet connections are restarted when their assigned proxy changes.

## Persistent data

- data/proxy-pool/state.json: sources, target, limits, proxy inventory, test measurements, active/reserve/quarantined queues, group assignments, Auto Setup preference, and persisted control state.
- data/dashboard-base/bots.json: Bot Fleet session definitions and assigned proxy URL. Live connection status is not restored as connected; processes relaunch and perform a fresh Minecraft connection after restart.
- data/dashboard-base/settings.json: dashboard settings and allowed server endpoints.

These files are runtime data and should be included in the operator’s persistent deployment volume and backups. They should not be committed to Git. Free proxy services are untrusted third parties; do not route passwords, payment information, or other sensitive traffic through them.


Proxy Pool has one configured Minecraft test destination. Start therefore verifies that every managed Bot Fleet session targets that same host and port before assigning proxies; a proxy is not assigned based on a test against some other destination.

If the reserve queue is empty, the current proxy association is retained for affected groups. The pool does not silently switch those bots to a direct connection; use Stop / release only when an intentional direct connection is acceptable.
