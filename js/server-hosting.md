# Hosting Your Own Server

The Trail includes the server used for online play, so you can host a private game for friends.

Servers you host are unofficial. They are run by you, the host, and you are responsible for your server, its players, and the data it stores. Do not present an unofficial server as official. Players accept The Trail's [Online Terms of Service](https://docs.thetrailrpg.com/terms.html) and [Privacy Policy](https://docs.thetrailrpg.com/privacy.html) before connecting.

## Requirements

Install [Node.js](https://nodejs.org/) version 18 or newer on the computer that will host the server.

## Starting the server

**Windows:** Open the game folder and double-click `www/js/start-server.bat`.

**Linux:** Open a terminal in the game folder and run:

```
node www/js/server.js
```

**Mac:** Right-click `The Trail.app` and choose Show Package Contents. The server is inside `Contents/Resources/app.nw`. Open a terminal there and run:

```
node js/server.js
```

Type `help` in the server window to see the available commands, and `stop` to shut the server down.

## Joining

The host can join from the Online menu with **Connect to IP** and the address `127.0.0.1`. Other players should enter the host's IP address. The default port is 8080, so players connecting over the internet need that port forwarded to the host's computer. To use a different port, include it in the address, like `192.168.1.20:9000`. Add `wss://` in front of the address if the server is behind an HTTPS proxy.

Everyone must be on the same version of the game.

## Settings

The first time the server starts, it creates `server/server.properties` next to the `js` folder. Edit that file and restart the server to change the port, player limit, or Steam verification. Guilds, leaderboards, and bans are saved in `server/data`, and daily backups are kept in `server/backup`.
