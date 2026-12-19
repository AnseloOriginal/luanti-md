# luanti-md

A web dashboard for managing one or more Luanti servers on Ubuntu. It runs on the same machine as the servers, binds to `127.0.0.1`, and you reach it through an SSH tunnel.

## Features

- Server status, uptime, port, version, lag, and start / stop / restart through systemd
- Live log viewer with text and level filters
- Online players, kick, ban and unban, chat broadcast, and the list of all registered players
- Settings editor for the server config file, with an automatic backup on every save and protection against overwriting changes made elsewhere
- Several servers in one dashboard, sign-in with hashed passwords, an audit log of every action

## Requirements

- Node.js 22.13 or newer (Ubuntu's packaged Node is older; use NodeSource or nvm)
- Luanti servers run as systemd services (other launchers are on the roadmap)

## Install

```bash
git clone https://github.com/AnseloOriginal/luanti-md.git /opt/luanti-md
cd /opt/luanti-md
npm ci --omit=dev
cp servers.example.json data/servers.json   # then edit it
npm start
```

On the first start the dashboard creates the user `admin` and prints a random password in the log. Reset or add users with `npm run user -- <name> [password]`.

Open it from your computer through a tunnel:

```bash
ssh -L 8080:localhost:8080 you@your-server
# then browse to http://localhost:8080
```

To run it permanently, copy `deploy/luanti-dashboard.service` to `/etc/systemd/system/`, adjust the paths and user, then `systemctl enable --now luanti-dashboard`.

## Configure servers

`data/servers.json` is re-read automatically when it changes.

| Field | Meaning |
| --- | --- |
| `id` | Short name used in URLs: lowercase letters, digits, dashes |
| `name` | Display name |
| `unit` | systemd unit that runs the server. Leave out if not managed by systemd |
| `systemd` | `system` (default) or `user` |
| `sudo` | `true` if the dashboard user needs sudo to control the unit, see `deploy/sudoers.example` |
| `worldDir` | World folder (contains `world.mt`) |
| `configFile` | The `minetest.conf` / `luanti.conf` this server uses |
| `logFile` | Log file, usually `debug.txt` |

Start the server with `--logfile` pointing at `logFile` so the log viewer has something to read (see `deploy/luanti-server.service.example`).

## Live player data: the bridge mod

Luanti has no remote-control interface, so a small mod reports who is online and carries out kick, ban and chat commands.

1. Copy `mod/dashboard_bridge` into the world: `<worldDir>/worldmods/dashboard_bridge`
2. Restart the server

The mod writes `dashboard_status.json` every 5 seconds and reads `dashboard_commands.txt` every 2 seconds, both inside the world folder. It opens no network port and needs no insecure environment. Tested on Luanti 5.6.

Notes: Luanti bans by IP address, so a player must be online to be banned. The all-players list reads `auth.sqlite` or `auth.txt` and never reads password data.

## Security

- Listens on `127.0.0.1` only. If you expose it, put HTTPS in front (Caddy or nginx), set `TRUST_PROXY=1`, and keep it behind sign-in.
- Passwords are stored as scrypt hashes in `data/users.json` (mode 600). Sessions use HttpOnly, SameSite=Strict cookies, state-changing requests need a custom header, and login attempts are rate limited.
- The dashboard user needs write access to each config file and to the world folder, nothing more. Do not run it as root.
- `data/` holds users, the audit log and config backups. It is excluded from git.

## Environment

`HOST` (default 127.0.0.1), `PORT` (8080), `DASHBOARD_DATA` (./data), `TRUST_PROXY` (1 behind a reverse proxy), `DASHBOARD_ADMIN_PASSWORD` (first-run password), `LOG_LEVEL`.

## Roadmap

Scheduled backups and restore, mod and ContentDB management, disk / CPU / RAM stats, self-update from GitHub releases, restart countdowns with in-game warnings, tmux and Docker control backends, and a remote agent for servers on other machines.
