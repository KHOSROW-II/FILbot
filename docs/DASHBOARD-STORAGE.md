# Dashboard storage and deployment persistence

The dashboard uses the project-local `data/` directory for mutable state. Do not rely on the deployment checkout itself as persistent storage: many hosting platforms replace the application filesystem on each deploy.

## What is stored

- `data/dashboard-base/bots.json`: saved Bot Fleet definitions. The dashboard reads this file at startup and relaunches saved child Bot sessions.
- `data/dashboard-base/settings.json`: allowed server targets and defaults for new Bot sessions.
- `data/fleet/<identity>/`: per-Bot auth state, structured logs, AI Context settings and Tool enabled/access settings. The dashboard file browser and downloadable backup deliberately exclude `auth-data.json` and other sensitive files.
- `data/proxy-pool/`: Proxy Pool sources, cached snapshots, inventory, queues and configuration.
- `data/ai/`: legacy shared AI Context and Tool settings. Legacy AI Context settings are imported into a Bot-specific file when that Bot is next started.

A restored Bot is a fresh process and must establish a new Minecraft connection. A saved definition does not mean that its previous network connection remains active.

## Required hosting configuration

Attach a persistent disk/volume to the running container and mount it at the exact `data/` directory under the FILbot project root. The absolute path is printed on startup and shown in **Data & files → Persistent data**. The mount must remain attached across deployments and container replacements.

If the hosting provider deploys to an ephemeral filesystem and no persistent volume is mounted, the contents of `data/` are lost when that environment is replaced. No application-level JSON file can survive deletion of the underlying storage. After configuring the volume, deploy/restart once and verify that the startup log reports the expected data path and that the Bot definitions file is marked as saved.

## Data & files and backups

The Data & files page lists approved runtime files from `data/` and structured logs. It blocks sensitive paths such as `.env`, `auth-data.json`, credential files and private keys.

The backup action creates a downloadable `tar.gz` archive. Select one or more categories before creating it:

- Dashboard and AI settings
- Bot definitions and per-Bot preferences
- Proxy Pool inventory
- Structured logs
- Offline chat logs
- AI usage and agent memory
- Encrypted player and social profiles

Sensitive authentication files, environment files, private keys and credential files are excluded from both browsing/download and backup. Store downloaded archives outside the application container. The dashboard currently creates export archives; it does not yet provide an in-dashboard restore/import operation.
