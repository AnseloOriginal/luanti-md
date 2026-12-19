# luanti-md

A lightweight web dashboard for managing Luanti servers on Linux. It runs on the server, listens on localhost by default, and can later be exposed through a Cloudflare Tunnel or accessed through SSH forwarding.

## Current capabilities

- Server status and systemd start / stop / restart
- Live logs, player management, broadcasts and registered-player list
- Luanti configuration editor with backup and concurrent-edit protection
- Cloudflare Tunnel setup, DNS routing, verified cloudflared installation and connector supervision (requires TOTP)
- Dashboard-first server registration and editing with discovery of common world, config and systemd locations
- SQLite-backed server registry and administrator credentials; existing `servers.json` and `users.json` are migrated automatically on first launch
- Manual and scheduled compressed world backups, history, download, retention and safe restore (requires the Luanti service to be stopped for restore; a safety backup is made first)\n- World and server-mod file manager: browse, upload files or complete folders (20 MB per file), edit text files (2 MB), create folders and delete files
- Hashed administrator passwords and encrypted TOTP secrets stored in SQLite, rate limiting, CSRF header checks, HttpOnly sessions and audit log

## Requirements

- Node.js 26 LTS or newer
- Luanti server managed by systemd for start / stop / restart
- Dashboard service account must have only the filesystem permissions it needs

## Install

```bash
git clone https://github.com/AnseloOriginal/luanti-md.git /opt/luanti-md
cd /opt/luanti-md
npm ci --omit=dev
npm start
```

On first launch, a random admin password is printed once in the application log. Change it after signing in. The dashboard starts on `127.0.0.1:8080`.

## First setup

Sign in, select **Discover installation**, and choose a detected world. If discovery cannot find it, enter the absolute world directory manually. A valid Luanti world contains `world.mt`. The server registry is stored in `data/dashboard.sqlite`; you do not need to edit JSON configuration files.

Legacy `data/servers.json` is imported automatically if the SQLite registry is empty, then renamed to `servers.json.migrated`. Existing `users.json` credentials are also migrated and the old file is renamed to `users.json.migrated`. Keep backups until you confirm the migration.

## File manager

The Files tab is restricted to the registered server's world directory, its sibling world-library directory (for uploading new world folders), and, when configured, its server mods directory. It rejects path traversal and symbolic links. It supports browsing, text editing, folder creation, file deletion, individual uploads up to 20 MB, and directory uploads (useful for complete mod folders and importing a world folder into the world library). It is not a general-purpose Ubuntu filesystem browser. ZIP world import is available from the World library view. ZIP uploads are limited to 20 MB, 1,000 entries and 256 MB uncompressed; symbolic links, traversal paths and existing destination folders are rejected. Imported worlds are not automatically registered or started.

The dashboard account needs read/write access to the world directory, its sibling world-library directory, and the configured mods directory for the operations you enable. Do not run the dashboard as root.

## Access

For local administration:

```bash
ssh -L 8080:127.0.0.1:8080 you@your-server
```

Then open `http://localhost:8080`. Enable two-factor authentication from the dashboard account menu before creating a public tunnel. The tunnel setup creates a remote Cloudflare Tunnel, configures the dashboard hostname and DNS CNAME, downloads a verified cloudflared binary, and supervises its connector alongside the dashboard process. The app creates `data/encryption.key` automatically; back it up securely alongside `data/dashboard.sqlite` because it protects authenticator and Cloudflare credentials. Keep the dashboard bound to localhost.

## Deployment

See `deploy/luanti-dashboard.service`. The service account should have least-privilege access to its data directory, selected worlds/configs/logs, and only the required systemd units.

## Not yet implemented

Mod catalog/ContentDB management, resource monitoring and dashboard self-update/rollback. Scheduled backups and world restore are implemented; online backups are best-effort snapshots and may not be transactionally consistent while Luanti is writing to its database. These require separate tested stages; they are not implied by the current setup wizard.
