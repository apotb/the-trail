# The Trail Server Host

The host runs the official game server and the Cloudflare tunnel together, restarts either one if it crashes, and serves a private dashboard.

## Setup

1. Copy `config.json.example` to `config.json` in this folder. Running `npm run host` once also creates it.
2. Set `password` to at least 8 characters.
3. Optionally add a Discord webhook to `discordWebhook`.
4. Stop any game server or `cloudflared` tunnel already running in a terminal.
5. Run `npm run host` from the project folder.
6. Open `http://127.0.0.1:8787` and log in.

`config.json` is ignored by git. Keep it private.

## Settings

| Setting | Purpose |
| --- | --- |
| `dashboardPort` | Port for the dashboard. Defaults to `8787`. |
| `password` | Dashboard login password. |
| `discordWebhook` | Discord webhook URL for alerts. Leave blank to turn alerts off. |
| `nodePath` | Node.js executable for the game server. Blank uses the one running the host. |
| `cloudflaredPath` | Path to `cloudflared.exe`. |
| `tunnelName` | Name of the Cloudflare tunnel. |
| `publicUrl` | Public WebSocket address checked every minute. Blank turns the check off. |
| `tailscaleAddress` | Tailscale IPv4 address to listen on. Blank detects it automatically. |

Restart the host after changing `config.json`.

## Remote access with Tailscale

The dashboard only listens on this PC and on its Tailscale address.

1. Install Tailscale on your phone or laptop and sign in with the same account as this PC.
2. Turn Tailscale on.
3. Open `http://<this PC's Tailscale IP>:8787`. The address is printed when the host starts.

If another device cannot connect, allow Node.js through Windows Firewall on private networks.

## Discord alerts

1. In Discord, open the server where you want alerts.
2. Open **Server Settings**, then **Integrations**, then **Webhooks**.
3. Create a webhook, choose the alert channel, and copy the webhook URL.
4. Paste that URL into `discordWebhook` in `config.json`.

Alerts are sent when the game server or tunnel crashes, when a restart fails, and when the public address stops responding. Successful restarts and recoveries are logged on the dashboard only.

The host cannot send an alert if the whole PC or home internet is down. For that, use an outside monitor such as UptimeRobot against `https://play.thetrailrpg.com`. The game server answers plain web requests with HTTP `426`, so configure the monitor to treat `426` as up.

## Auto-start

Run this once in PowerShell from the project folder:

```
powershell -ExecutionPolicy Bypass -File tools\host\install-autostart.ps1
```

This adds a scheduled task that starts the host in the background after you log in to Windows.

After you update the host or game server files, restart the task so it loads the new code:

```
powershell -ExecutionPolicy Bypass -File tools\host\restart-host.ps1
```

To remove auto-start and stop a host it started, run:

```
powershell -ExecutionPolicy Bypass -File tools\host\uninstall-autostart.ps1
```

To recover from a power outage, enable the BIOS option that turns the PC back on when power returns.

## Logs

Logs are shown on the dashboard and saved to `server/logs/host.log`.
