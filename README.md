# luanti-md

A lightweight web dashboard for managing Luanti servers on Linux. It runs on the server, listens on localhost by default, and can later be exposed through a Cloudflare Tunnel or accessed through SSH forwarding.

## Current capabilities

- Server status and systemd start / stop / restart
- Live logs, player management, broadcasts and registered-player list; one-click install/update of the bundled dashboard_bridge mod
- Luanti configuration editor with backup and concurrent-edit protection
- Cloudflare Tunnel setup, DNS routing, verified cloudflared installation and connector supervision (requires TOTP)
- Owner-managed four-slot Playit UDP tunnel pool, world assignments, shared agent monitoring and per-world public endpoint/announcement controls
- Dashboard-first server registration and editing with discovery of common world, config and systemd locations; automatic per-world systemd unit provisioning on the configured Luanti worlds directory
- SQLite-backed server registry and administrator credentials; existing \`servers.json\` and \`users.json\` are migrated automatically on first launch
- Manual and scheduled compressed world backups, history, download, retention and safe restore (requires the Luanti service to be stopped for restore; a safety backup is made first)
- World and server-mod file manager: browse, upload files or complete folders (20 MB per file), edit text files (2 MB), create folders and delete files
- ContentDB mod search and installation, including recursive hard-dependency resolution and staged multi-package installation
- ContentDB release tracking in each installed mod's \`mod.conf\`, update checks and safe single-mod updates with rollback protection
- Mod removal with hard-dependent checks; removed mod folders are retained in a hidden recovery directory inside the configured mods directory
- Hashed account passwords and encrypted per-account TOTP secrets stored in SQLite, rate limiting, CSRF header checks, HttpOnly sessions and audit log

## Requirements

- Node.js 26 LTS or newer
- Luanti server managed by systemd for start / stop / restart
- Dashboard service account must have only the filesystem permissions it needs

## Install

\`\`\`bash
git clone https://github.com/AnseloOriginal/luanti-md.git /opt/luanti-md
cd /opt/luanti-md
npm ci --omit=dev
npm start
\`\`\`

On first launch, a random admin password is printed once in the application log. Change it after signing in. The dashboard starts on \`127.0.0.1:8080\`.

## First setup

Sign in, select **Discover installation**, and choose a detected world. If discovery cannot find it, enter the absolute world directory manually. A valid Luanti world contains \`world.mt\`. The server registry is stored in \`data/dashboard.sqlite\`; you do not need to edit JSON configuration files.

Legacy \`data/servers.json\` is imported automatically if the SQLite registry is empty, then renamed to \`servers.json.migrated\`. Existing \`users.json\` credentials are also migrated and the old file is renamed to \`users.json.migrated\`. Keep backups until you confirm the migration.

## Dashboard accounts and permissions

The first account is created as **Owner**. On an existing installation with accounts but no role metadata, the existing `admin` account (or the first existing account if there is no `admin`) is promoted to Owner automatically. Existing passwords and authenticator records are preserved.

Open **User management** from the account menu while signed in as Owner. Create separate accounts, set an initial password, choose a role, assign either all servers or specific server IDs, and grant additional permissions beyond the selected role's defaults. Accounts can be disabled, have their password reset, or be deleted. Disabling an account, changing its role or server scope, and resetting its password invalidates its active sessions. Each account can configure its own two-factor authentication.

| Role | Access |
| --- | --- |
| Owner | All servers, all dashboard functions, and account management |
| Administrator | Server registration/settings, service control, players, configuration, files, backups and mod management; can view Playit infrastructure but cannot manage the shared tunnel pool or account administration |
| Operator | View server status/logs and players; kick, ban, unban, broadcast, start, stop and restart; view backups |
| Mod Manager | View servers/logs and installed mods; install, update and remove mods through ContentDB |
| Viewer | Read-only server status, logs, players, configuration, files, backups and installed mods |

Server scopes are checked by the backend on every server-specific API request. The server list also hides servers outside the account's scope. UI visibility is not used as an authorization boundary. Additional permissions are additive to role defaults; they cannot grant account management or Cloudflare tunnel administration. Only an Owner can create or manage dashboard accounts and assign the Owner role. The last active Owner cannot be disabled, demoted or deleted, and an account cannot delete or demote itself.

## Playit networking and Luanti discoverability

Networking and Playit are global infrastructure sections in the dashboard sidebar, separate from individual worlds. Networking provides four fixed tunnel slots for the Playit Free UDP allowance. The Owner records each tunnel's name, public hostname, public IP, public port and **local/origin UDP port**, then assigns at most one tunnel to each registered world. The public port is the address players use; the local/origin port is where Playit forwards traffic on this machine. They do not need to be equal for direct connections. When a tunnel is assigned, the dashboard writes its local/origin port into that world's Luanti configuration. If the world is running, the dashboard restarts only that world; if it is stopped, the new port is used on its next start. A world can have at most one assigned tunnel. Existing per-world tunnel records are migrated into the pool where possible.

A world's Overview shows its assigned public hostname and UDP port, public IP when recorded, and whether Luanti server-list announcement is enabled. Only the Owner can change the shared tunnel pool, assignments or announcement settings. A world with public listing enabled cannot have its endpoint changed or tunnel unassigned until listing is disabled, preventing stale public announcements. Direct Playit connections do not require the public port to equal the local/origin port. Public server-list announcement is a separate feature: the dashboard currently blocks it when those ports differ because the listing configuration does not describe Playit's port mapping. DNS hostname validation also applies to public listing. Changes made in the per-world networking form require the **Save and restart** action; tunnel assignments apply the origin port automatically and restart an affected running world.

The Playit section shows the shared local agent's systemd/IPC status and all four saved tunnel slots with their world assignments. The verified local IPC interface currently confirms agent status only; it does not confirm individual tunnel reachability or read the origin port from Playit, so the Owner records that port in the dashboard. Tunnel creation and deletion remain in the Playit account dashboard, and the Luanti dashboard does not send unverified tunnel-management IPC commands.

This workflow uses Playit's free Custom UDP tunnel capability. Playit's published Free plan currently includes 4 UDP ports and 2 agents. The dashboard does not depend on Premium-only regional tunnels, custom domains, raw TCP or TCP+UDP tunnels. Free-plan quotas are enforced by Playit, not by this dashboard; if all UDP ports are in use, remove an unused tunnel in Playit before creating another.

Luanti's public server-list announcement is independent of direct Playit connectivity. Turning `server_announce` off leaves the Playit endpoint usable for direct connections. Player-name publication is separately controlled and defaults off in the dashboard. Luanti's announce implementation uses its local listening port; to avoid advertising a wrong port, the dashboard refuses to enable public listing when the Playit public port differs from the local UDP port. A DNS hostname is required for `server_address`.

## ContentDB and mod management

Open the ContentDB tab for a registered server. Search for a mod and install it; the dashboard resolves hard dependencies recursively, checks installed mods and modpack-provided names, stages all downloads, and refuses to overwrite existing mod folders. The server must be stopped for installation, updates and removal.

Mods installed through ContentDB have their package author, package name and release ID recorded in \`mod.conf\`, matching Luanti's ContentDB metadata convention. The dashboard checks those tracked packages for newer releases. Mods installed manually before this metadata was added remain visible and removable, but cannot be updated through ContentDB until reinstalled from ContentDB.

Removal is blocked when another installed mod declares the target as a hard dependency. A removed folder is moved to \`.luanti-md-removed\` under the configured mods directory instead of being permanently deleted. Keep in mind that this recovery folder is not a Luanti mod folder and is not automatically restored by the dashboard.


## Per-world systemd services (Ubuntu host)

When a new world under `/opt/luanti/luanti/worlds/` is registered, the dashboard provisions and enables a separate `luanti-<id>.service`. It does not start the world automatically; use that world's Start button. Each service has its own world path and log at `/var/log/luanti-<id>.log`. The existing manually configured `luanti.service` is left untouched, so an existing world such as `sbz` can continue using it.

This requires a one-time installation of two root-owned helpers. The provisioner only accepts validated IDs and real world directories inside `/opt/luanti/luanti/worlds`; it reads the game's ID from `world.mt` and writes a fixed service template. The control helper only permits start, stop, restart or status for a validated generated world ID. Neither helper grants the dashboard arbitrary root shell access.

For the current host (`ansel`, dashboard checkout `/opt/luanti/luanti-md`), run once:

```bash
cd /opt/luanti/luanti-md
sudo install -o root -g root -m 755 deploy/luanti-dashboard-provision /usr/local/sbin/luanti-dashboard-provision
sudo install -o root -g root -m 755 deploy/luanti-dashboard-service-control /usr/local/sbin/luanti-dashboard-service-control
sudo install -o root -g root -m 440 deploy/sudoers-world-services.example /etc/sudoers.d/luanti-dashboard-worlds
sudo visudo -cf /etc/sudoers.d/luanti-dashboard-worlds
sudo systemctl daemon-reload
```

The dashboard user must match the account in the sudoers example. If it is not `ansel`, edit that file before installing. For an already registered world whose generated unit is stale or missing, open its server settings and save it again; a generated `luanti-<id>.service` name is repaired automatically. The legacy `luanti.service` is intentionally preserved.

## dashboard_bridge mod

The Players tab reports whether the bundled `dashboard_bridge` mod is installed and enabled. Owners, Administrators and Mod Managers can install or update it directly from that tab. The server must be stopped first. The dashboard copies the version shipped with its checkout into the server's configured mods directory, enables it in `world.mt`, and moves an existing version into `.luanti-md-removed` before replacing it. No ContentDB download is needed. Start the world after installation; live player data appears after the mod starts writing its heartbeat.

## GitHub game management

The Owner can add public GitHub repositories from the Games page. Each source has a Luanti game folder ID, display name, repository URL and branch. The dashboard checks the branch commit, downloads the GitHub archive, rejects unsafe paths and symbolic links, and verifies that the archive contains a valid game.conf. The game is installed under /opt/luanti/luanti/games/<game-id>.

Before replacing a game, the dashboard checks registered worlds and refuses the update while any server using that game is running. Stop all worlds using the game first. The previous game folder is retained under /var/lib/luanti-md/game-backups (five most recent backups per game). World folders, maps, player data and server configuration are not modified. Removing a GitHub source only removes update tracking; it does not uninstall the game.

This requires a one-time root-owned installer helper and sudoers rule. For this host (ansel, dashboard data at /var/lib/luanti-md):

```bash
cd /opt/luanti/luanti-md
sudo install -o root -g root -m 755 deploy/luanti-dashboard-game-install /usr/local/sbin/luanti-dashboard-game-install
sudo install -o root -g root -m 440 deploy/sudoers-game-install.example /etc/sudoers.d/luanti-dashboard-games
sudo visudo -cf /etc/sudoers.d/luanti-dashboard-games
sudo mkdir -p /opt/luanti/luanti/games
sudo chown root:root /opt/luanti/luanti/games
sudo chmod 755 /opt/luanti/luanti/games
sudo systemctl edit luanti-dashboard.service
```

In the systemd override editor, preserve the existing ReadWritePaths entries and add these two lines:

```ini
[Service]
ReadWritePaths=/etc/systemd/system
ReadWritePaths=/opt/luanti/luanti/games
ReadWritePaths=/run/lock
```

The first path is the existing world-service provisioning exception; keep it if already configured. The final path allows the root-owned game installer to create its per-game lock file inside the dashboard's systemd sandbox. Then run:

```bash
sudo systemctl daemon-reload
sudo systemctl restart luanti-dashboard.service
```

The helper accepts only explicit install, list and rollback actions with validated game IDs, staging tokens or backup identifiers. It can only install into the configured Luanti games directory; it does not provide a general root shell. The game updater currently supports public GitHub repositories and does not run repository scripts or build steps.

## File manager

The Files tab is restricted to the registered server's world directory, its sibling world-library directory (for uploading new world folders), and, when configured, its server mods directory. It rejects path traversal and symbolic links. It supports browsing, text editing, folder creation, file deletion, individual uploads up to 20 MB, and directory uploads (useful for complete mod folders and importing a world folder into the world library). It is not a general-purpose Ubuntu filesystem browser. ZIP world import is available from the World library view. ZIP uploads are limited to 20 MB, 1,000 entries and 256 MB uncompressed; symbolic links, traversal paths and existing destination folders are rejected. Imported worlds are not automatically registered or started.

The dashboard account needs read/write access to the world directory, its sibling world-library directory, and the configured mods directory for the operations you enable. Do not run the dashboard as root.

## Access

For local administration:

\`\`\`bash
ssh -L 8080:127.0.0.1:8080 you@your-server
\`\`\`

Then open \`http://localhost:8080\`. Enable two-factor authentication from the dashboard account menu before creating a public tunnel. The tunnel setup creates a remote Cloudflare Tunnel, configures the dashboard hostname and DNS CNAME, downloads a verified cloudflared binary, and supervises its connector alongside the dashboard process. The app creates \`data/encryption.key\` automatically; back it up securely alongside \`data/dashboard.sqlite\` because it protects authenticator and Cloudflare credentials. Keep the dashboard bound to localhost.

## Deployment

See \`deploy/luanti-dashboard.service\`. The service account should have least-privilege access to its data directory, selected worlds/configs/logs, and only the required systemd units. System-level Luanti service actions use non-interactive \`sudo -n /usr/bin/systemctl\` automatically; user-level services use \`systemctl --user\`. Add a narrowly scoped NOPASSWD rule for the dashboard service account and each managed systemd unit. For this host, the rule is shown in \`deploy/sudoers.example\`; validate it with \`sudo visudo -cf /etc/sudoers.d/luanti-dashboard\`.

## Not yet implemented

Resource monitoring and dashboard self-update/rollback. Scheduled backups and world restore are implemented; online backups are best-effort snapshots and may not be transactionally consistent while Luanti is writing to its database. These require separate tested stages; they are not implied by the current setup wizard.


## Dashboard self-updater (Ubuntu deployment)

The dashboard includes an Owner-only **Updates** page. The one-time host setup installs a separate root-owned systemd updater; the dashboard process can only request that fixed unit through sudo. The updater fetches `main`, creates a timestamped backup of `/var/lib/luanti-md/dashboard.sqlite` and `encryption.key`, installs production dependencies, restarts `luanti-dashboard.service`, and checks `http://127.0.0.1:8080/api/session`. If the health check fails, it restores the previous Git commit and data backup.

The updater is deliberately scoped to the dashboard. It does not stop or restart Luanti world services or the Playit agent. Backups are retained under `/var/backups/luanti-dashboard/`; copy them off-host periodically.

For the current Ubuntu installation (`ansel`, `/opt/luanti/luanti-md`):

```bash
cd /opt/luanti/luanti-md
sudo install -o root -g root -m 755 deploy/update-dashboard.sh /usr/local/sbin/luanti-dashboard-updater
sudo install -o root -g root -m 644 deploy/luanti-dashboard-updater.service /etc/systemd/system/luanti-dashboard-updater.service
sudo install -o root -g root -m 440 deploy/sudoers-updater.example /etc/sudoers.d/luanti-dashboard-updater
sudo visudo -cf /etc/sudoers.d/luanti-dashboard-updater
sudo systemctl daemon-reload
sudo systemctl start luanti-dashboard-updater.service --no-block
```

The final command above is an optional one-time smoke test; it runs the updater immediately and may update the checkout to the latest `main`. The dashboard's **Updates** page becomes usable after the unit and sudoers rule are installed. The dashboard account must remain `ansel`, the checkout `/opt/luanti/luanti-md`, and the data directory `/var/lib/luanti-md`; adjust the constants in the updater script and unit together if the host layout changes. Review `journalctl -u luanti-dashboard-updater.service` for update and rollback logs.
