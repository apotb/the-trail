# Hosting Your Own Server

The Trail includes the server used for online play, so you can host a private game for friends.

Servers you host are unofficial. They are run by you, the host, and you are responsible for your server, its players, and the data it stores. Do not present an unofficial server as official. Players accept The Trail's [Online Terms of Service](https://docs.thetrailrpg.com/terms.html) and [Privacy Policy](https://docs.thetrailrpg.com/privacy.html) before connecting.

## Requirements

Install [Node.js](https://nodejs.org/) version 18 or newer on the computer that will host the server.

## Starting the server

**Windows:** Open the game folder and double-click `www/server/start-server.bat`.

**Linux:** Open the game folder and double-click `start-server.desktop`. If the file manager asks, choose Run or Trust and Launch. You can also run `./start-server.sh` in a terminal.

**Mac:** Double-click `start-server.command` next to `The Trail.app`. If macOS blocks it, right-click the file and choose Open.

Type `help` in the server window to see the available commands, and `stop` to shut the server down.

## Joining

The host can join from the Online menu with **Connect to IP** and the address `127.0.0.1`. Other players should enter the host's IP address. The default port is 8080, so players connecting over the internet need that port forwarded to the host's computer. To use a different port, include it in the address, like `192.168.1.20:9000`. Add `wss://` in front of the address if the server is behind an HTTPS proxy.

Everyone must be on the same version of the game.

## Settings

The first time the server starts, it creates `server.properties`. Edit that file and restart the server to change the port, player limit, or Steam verification. Guilds, leaderboards, and bans are saved in `server/data`, and daily backups are kept in `server/backup`.

**Windows and Linux:** These files are in `www/server`.

**Mac:** Right-click `The Trail.app` and choose Show Package Contents. The files are in `Contents/Resources/app.nw/server`.
