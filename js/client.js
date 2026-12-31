// client.js
let socket;
let serverTimeOffset = 0;
let online = null; // { id, name, dev } once logged in
let steamTicket = null;

const OFFICIAL_HOST = "play.thetrailrpg.com";
const OFFICIAL_SERVER_URL = `wss://${OFFICIAL_HOST}`;
// Matches js/server.js --dev: loopback only, Steam verification off, port 8081.
const DEV_HOST = "127.0.0.1";
const DEV_PORT = 8081;
const DEV_SERVER_URL = `ws://${DEV_HOST}:${DEV_PORT}`;
// Increase this when docs/privacy.html or docs/terms.html changes to ask players to accept again.
const ONLINE_TERMS_VERSION = 1;
const PRIVACY_POLICY_URL = "https://docs.thetrailrpg.com/privacy.html";
const TERMS_OF_SERVICE_URL = "https://docs.thetrailrpg.com/terms.html";
const DEBUG_MAP_IDS = [1, 165]; // Developer Room, Tester Tower
const REQUEST_TIMEOUT = 5000;
const MAP_CHAT_LIMIT = 10;
const BATTLE_CHAT_LIMIT = 5;
const CHAT_TIME = 15 * 1000;
const CHAT_MESSAGE_LIMIT = 200;
const CHAT_HISTORY_LIMIT = 100;
const CHAT_COMMANDS = [
    { command: "/help", description: "Display all usable commands" },
    { command: "/guild", description: "Open guild menu" },
    { command: "/gc", description: "Toggle guild chat" },
    { command: "/pc", description: "Toggle party chat" },
    { command: "/ignore", description: "Hide a player's chat messages" },
    { command: "/unignore", description: "Show an ignored player's chat again" },
    { command: "/ignored", description: "List ignored players" }
];
const GLOBAL_CHAT_COLOR = "#c8c8c8";
const PARTY_CHAT_COLOR = "#6eb6ff";
const GUILD_CHAT_COLOR = "#6bcf7a";
const SYSTEM_CHAT_COLOR = "#ffffff";

let chatChannel = "global";
let guildState = { guild: null, invites: [] };
let guildTags = Object.create(null);
let nextRequestId = 0;
const pendingRequests = new Map();
const seenPlayers = new Map();
const ignoredPlayers = Object.create(null);

function isOnline() {
    return !!(online && socket && socket.readyState === WebSocket.OPEN);
}

function onlineId() {
    return online ? online.id : String(API_STEAM.userId());
}

function sendPacket(data) {
    if (!isOnline()) return false;
    socket.send(JSON.stringify(data));
    return true;
}

function isDebugSession() {
    return !!($gameTemp && $gameTemp.isPlaytest());
}

function usesDevServer() {
    if ($gameTemp) return $gameTemp.isPlaytest();
    return typeof Utils !== "undefined" && !!Utils.isOptionValid("test");
}

function defaultServer() {
    if (usesDevServer()) return { url: DEV_SERVER_URL, host: DEV_HOST, official: false };
    return { url: OFFICIAL_SERVER_URL, host: OFFICIAL_HOST, official: true };
}

function skipsOnlineRecords() {
    if (online && online.dev) return false;
    return isDebugSession() || (!!$gameMap && DEBUG_MAP_IDS.includes($gameMap.mapId()));
}

// Accepts host, host:port, or a wss:// address.
function parseServerAddress(input) {
    const value = String(input || "").trim();
    if (!value || /\s/.test(value)) return null;
    const secure = /^wss:\/\//i.test(value);
    if (/^[a-z]+:\/\//i.test(value) && !secure && !/^ws:\/\//i.test(value)) return null;
    let url;
    try {
        url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `ws://${value}`);
    } catch (e) {
        return null;
    }
    if (!url.hostname || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === OFFICIAL_HOST) return { url: OFFICIAL_SERVER_URL, host, official: true };
    if (!secure && !url.port) url.port = "8080";
    return { url: `${secure ? "wss" : "ws"}://${url.host}`, host, official: false };
}

ConfigManager.onlineTerms = null;

const _client_ConfigManager_makeData = ConfigManager.makeData;
ConfigManager.makeData = function() {
    const config = _client_ConfigManager_makeData.call(this);
    config.onlineTerms = this.onlineTerms;
    return config;
};

const _client_ConfigManager_applyData = ConfigManager.applyData;
ConfigManager.applyData = function(config) {
    _client_ConfigManager_applyData.call(this, config);
    const terms = config.onlineTerms;
    this.onlineTerms = terms && typeof terms.accepted === "boolean" && Number.isInteger(terms.version)
        ? { accepted: terms.accepted, version: terms.version }
        : null;
};

function hasAcceptedOnlineTerms() {
    const terms = ConfigManager.onlineTerms;
    return !!terms && terms.accepted && terms.version === ONLINE_TERMS_VERSION;
}

// A saved decline stays in place; only unanswered or outdated acceptances prompt automatically.
function needsOnlineTermsPrompt() {
    const terms = ConfigManager.onlineTerms;
    return !terms || (terms.accepted && terms.version !== ONLINE_TERMS_VERSION);
}

function saveOnlineTerms(accepted) {
    ConfigManager.onlineTerms = { accepted: !!accepted, version: ONLINE_TERMS_VERSION };
    ConfigManager.save();
}

function startMultiplayerConnection(address) {
    if (!hasAcceptedOnlineTerms()) return false;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return false; // prevent duplicates
    const server = address ? parseServerAddress(address) : defaultServer();
    if (!server) return false;

    console.log(`🔌 Attempting to connect to ${server.url}...`);
    let ws;
    try {
        ws = new WebSocket(server.url);
    } catch (e) {
        console.error("❌ Invalid server address:", e);
        return false;
    }
    socket = ws;
    online = null;

    ws.onopen = async () => {
        console.log("✅ Connected to server!");
        chatChannel = "global";
        const hello = await handshakeVersion(ws);
        if (!hello || socket !== ws) return closeSocket(ws);
        syncTimeWithServer(ws);
        const loggedIn = await loginToServer(ws, server, hello.auth);
        if (!loggedIn || socket !== ws) return closeSocket(ws);
        clearPlayers();
        sendPlayer();
    };

    ws.onmessage = (event) => {
        if (socket !== ws) return;
        let data;
        try {
            data = JSON.parse(event.data);
        } catch (e) {
            return;
        }
        if (!data || typeof data !== "object" || typeof data.type !== "string") return;
        try {
            handleServerMessage(ws, data);
        } catch (e) {
            console.error(e);
        }
    };

    ws.onerror = (err) => console.error("❌ WebSocket error:", err);
    ws.onclose = () => {
        console.warn("🔌 Disconnected.");
        if (socket !== ws) return;
        const wasOnline = !!online;
        online = null;
        cancelSteamTicket();
        cancelRequests("Disconnected from the server.");
        if (typeof RaidBattle !== "undefined" && wasOnline) RaidBattle.onDisconnected();
        chatChannel = "global";
        resetGuildState();
        if (wasOnline) addChat({ text: "Disconnected", time: getDate() });
        try {
            for (const playerId in $gameTemp._players) {
                deletePlayer(playerId.toString());
            }
            if ($gameSystem && $gameMap && $gameMap.mapId()) clearPlayers();
        } catch (e) {
            console.error(e);
        }
    };
    return true;
}

function closeSocket(ws) {
    try {
        if (ws && ws.readyState !== WebSocket.CLOSED) ws.close();
    } catch (e) {}
}

function blockAutoReconnect() {
    if (typeof $gameTemp !== "undefined" && $gameTemp) $gameTemp._forceDisconnect = true;
}

function rejectConnection(message, permanent) {
    addSystemChat(cleanLine(message, 300) || "The server closed the connection.");
    if (permanent) blockAutoReconnect();
}

function handleServerMessage(ws, data) {
    const type = data.type;

    if (type === "pong") {
        if (ws._pingAt && Number.isFinite(data.serverTime)) {
            const end = Date.now();
            serverTimeOffset = data.serverTime + (end - ws._pingAt) / 2 - end;
            ws._pingAt = 0;
        }
        return;
    }
    if (type === "rejected" || type === "auth-failed") {
        ws._rejected = true;
        rejectConnection(data.message, type === "rejected");
        return;
    }

    if (data.requestId && pendingRequests.has(data.requestId)) {
        const request = pendingRequests.get(data.requestId);
        if (request.type === type) {
            request.finish(data);
            return;
        }
    }
    if (!online) return;

    if (type.startsWith("raid-")) return handleRaidMessage(data);
    if (type.startsWith("guild-")) return handleGuildMessage(data);

    switch (type) {
        // Player data
        case "player": return receivePlayer(data);
        case "move": {
            const player = otherPlayer(data.id);
            if (!player || !isCoordinate(data.x) || !isCoordinate(data.y)) return;
            const speed = Number.isFinite(data.speed) ? Math.max(0, Math.min(20, data.speed)) : 4;
            player.setMoveSpeed(speed);
            player.moveToPoint(data.x, data.y);
            player.x = data.x;
            player.y = data.y;
            if (isDirection(data.direction)) player.setDirection(data.direction);
            return;
        }
        case "turn": {
            const player = otherPlayer(data.id);
            if (player && isDirection(data.direction)) player.setDirection(data.direction);
            return;
        }
        case "transfer":
            deletePlayer(data.id);
            return;
        case "jump": {
            const player = otherPlayer(data.id);
            if (player && Number.isInteger(data.xPlus) && Number.isInteger(data.yPlus) && Math.abs(data.xPlus) <= 64 && Math.abs(data.yPlus) <= 64) {
                player.jump(data.xPlus, data.yPlus);
            }
            return;
        }
        case "vanity": {
            const player = otherPlayer(data.id);
            if (player && isSprite(data.spriteName, data.spriteIndex)) player.setImage(data.spriteName, data.spriteIndex);
            return;
        }

        // Messages
        case "chat":
        case "message":
            return addChat(data);

        // Internal
        case "party-update":
            if ($gameTemp._inParty) {
                $gameTemp._partyId = data.partyId;
                if (typeof updateLobbyParty === "function") updateLobbyParty(data.partyId);
            }
            return;
        case "lobby-update":
            if (typeof _lobbyMenu !== "undefined" && _lobbyMenu) {
                if (!data.lobbyId || data.lobbyId === _lobbyMenu._lobbyId) {
                    _lobbyMenu.loadLobbyData(_lobbyMenu._lobbyId);
                }
            }
            return;
        case "party-ready-update":
            if (typeof _lobbyMenu !== "undefined" && _lobbyMenu) _lobbyMenu.updateMemberReady(data);
            return;
        case "disconnect":
            if (typeof RaidBattle !== "undefined") RaidBattle.playerDisconnected(data.id);
            deletePlayer(data.id);
            return;
    }
}

function isCoordinate(value) {
    return typeof value === "number" && Number.isFinite(value) && value > -1024 && value < 4096;
}

function isDirection(value) {
    return value === 2 || value === 4 || value === 6 || value === 8;
}

function isPlayerId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id) && !(id in Object.prototype);
}

const imageIndex = {};

// Checks a sprite path against the local img folder before loading it.
function isImageName(folder, name) {
    if (typeof name !== "string" || name.length > 100 || name.includes("..") || /[\\:]/.test(name) || name.startsWith("/")) return false;
    if (name === "") return true;
    if (!(folder in imageIndex)) {
        imageIndex[folder] = null;
        try {
            const fs = require('fs');
            const path = require('path');
            let root = path.dirname(process.mainModule.filename);
            if (!fs.existsSync(path.join(root, 'img')) && fs.existsSync(path.join(root, 'www', 'img'))) root = path.join(root, 'www');
            const dir = path.join(root, 'img', folder);
            const names = new Set();
            const walk = (current, prefix) => {
                for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
                    if (entry.isDirectory()) walk(path.join(current, entry.name), `${prefix}${entry.name}/`);
                    else names.add(prefix + entry.name.replace(/\.[^.]+$/, ""));
                }
            };
            if (fs.existsSync(dir)) {
                walk(dir, "");
                imageIndex[folder] = names;
            }
        } catch (e) {
            imageIndex[folder] = null;
        }
    }
    return !imageIndex[folder] || imageIndex[folder].has(name);
}

function isSprite(name, index) {
    return isImageName('characters', name) && Number.isInteger(index) && index >= 0 && index <= 7;
}

function cleanLine(value, max) {
    if (typeof value !== "string") return "";
    return value.slice(0, max * 2).replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "").trim().slice(0, max);
}

function cleanName(value, max = 32) {
    return typeof value === "string" ? cleanLine(value.replace(/\\/g, ""), max) : "";
}

function cleanGuildTag(tag) {
    if (!tag || typeof tag !== "object") return null;
    const text = cleanName(tag.text, 8);
    if (!text) return null;
    const color = typeof tag.color === "string" && /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : GLOBAL_CHAT_COLOR;
    const brackets = typeof tag.brackets === "string" && tag.brackets.length === 2 ? tag.brackets : "[]";
    return { text, color, brackets };
}

function otherPlayer(id) {
    if (!isPlayerId(id) || !$gameTemp || !$gameTemp._players) return null;
    return Object.prototype.hasOwnProperty.call($gameTemp._players, id) ? $gameTemp._players[id] : null;
}

function rememberPlayer(id, name) {
    if (!isPlayerId(id) || !name || id === onlineId()) return;
    seenPlayers.delete(id);
    seenPlayers.set(id, name);
    if (seenPlayers.size > 200) seenPlayers.delete(seenPlayers.keys().next().value);
}

function receivePlayer(data) {
    if (!isPlayerId(data.id) || data.id === onlineId() || data.mapId !== $gameMap.mapId()) return;
    if (!isCoordinate(data.x) || !isCoordinate(data.y) || !isDirection(data.direction)) return;
    if (!isSprite(data.spriteName, data.spriteIndex)) return;
    const name = cleanName(data.name) || "Player";
    rememberPlayer(data.id, name);

    const scene = SceneManager._scene;
    let player = otherPlayer(data.id);
    if (!player) {
        if (!(scene instanceof Scene_Map) || !scene._spriteset) return;
        Yanfly.SpawnEventTemplateAt('Player', data.x, data.y, false);
        player = $gameMap.LastSpawnedEvent();
    }
    if (!player) return;
    if (scene && scene._spriteset && scene._spriteset.createBShadow) scene._spriteset.createBShadow(player.eventId(), player);
    player.setImage(data.spriteName, data.spriteIndex);
    player._mapId = data.mapId;
    player.locate(data.x, data.y);
    player.setDirection(data.direction);
    const stepAnime = data.stepAnime === true;
    if (player.hasStepAnime() !== stepAnime) player.setStepAnime(stepAnime);
    player._shadow = data.shadow !== false;
    player.refresh();
    player._guildTag = cleanGuildTag(data.guildTag);
    setOtherPlayerName(player, name);
    $gameTemp._players[data.id] = player;
}

function setOtherPlayerName(player, name) {
    if (!player || !name) return;
    player._onlineName = name;
    const spriteset = SceneManager._scene && SceneManager._scene._spriteset;
    if (!spriteset || !spriteset._characterSprites) return;
    for (const sprite of spriteset._characterSprites) {
        if (sprite && !sprite._isReflectionSprite && sprite._character === player && sprite._miniLabel) {
            if (sprite._miniLabel._text === name) sprite._miniLabel.refresh();
            else sprite._miniLabel.setText(name);
        }
    }
}

function deletePlayer(playerId) {
    const player = otherPlayer(playerId);
    if (player) {
        Yanfly.DespawnEvent(player);
        delete $gameTemp._players[playerId];
    }
}

function clientRelease() {
    if (!$dataVersion) return null;
    const release = Number($dataVersion.release);
    return Number.isFinite(release) ? release : null;
}

function helloPacket() {
    return {
        type: "hello",
        release: clientRelease(),
        id: $dataVersion ? $dataVersion.id : null,
        name: $dataVersion ? $dataVersion.name : null
    };
}

// Resolves with the next packet of one of the given types, or null on timeout or close.
function waitForPacket(ws, types, timeout) {
    return new Promise((resolve) => {
        const finish = (data) => {
            clearTimeout(timer);
            ws.removeEventListener("message", onMessage);
            ws.removeEventListener("close", onClose);
            resolve(data);
        };
        const onMessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data && types.includes(data.type)) finish(data);
            } catch (e) {}
        };
        const onClose = () => finish(null);
        const timer = setTimeout(() => finish(null), timeout);
        ws.addEventListener("message", onMessage);
        ws.addEventListener("close", onClose);
    });
}

async function handshakeVersion(ws) {
    const reply = waitForPacket(ws, ["hello-ok", "version-mismatch"], 10000);
    ws.send(JSON.stringify(helloPacket()));
    const data = await reply;
    if (data && data.type === "hello-ok") return data;
    if (socket !== ws || ws._rejected) return null;
    if (data) rejectConnection(data.message || "This server requires a different game version.", true);
    else if (ws.readyState === WebSocket.OPEN) rejectConnection("Could not verify the server version.", false);
    return null;
}

function steamApi() {
    const api = typeof OrangeGreenworks !== "undefined" ? OrangeGreenworks : null;
    return api && api.greenworks && api.isSteamRunning() ? api.greenworks : null;
}

function requestSteamTicket() {
    cancelSteamTicket();
    return new Promise((resolve) => {
        const api = steamApi();
        if (!api || typeof api.getAuthSessionTicket !== "function") return resolve(null);
        let done = false;
        const finish = (result) => {
            if (done) {
                if (result && result.handle) {
                    try { api.cancelAuthTicket(result.handle); } catch (e) {}
                }
                return;
            }
            done = true;
            clearTimeout(timer);
            if (!result || !result.ticket) return resolve(null);
            steamTicket = result.handle;
            let ticket = "";
            for (const byte of result.ticket) ticket += byte.toString(16).padStart(2, "0");
            resolve({ ticket, appId: api.getAppId() });
        };
        const timer = setTimeout(() => finish(null), 10000);
        try {
            api.getAuthSessionTicket(finish, () => finish(null));
        } catch (e) {
            finish(null);
        }
    });
}

function cancelSteamTicket() {
    if (steamTicket === null) return;
    const api = steamApi();
    try {
        if (api) api.cancelAuthTicket(steamTicket);
    } catch (e) {}
    steamTicket = null;
}

async function loginToServer(ws, server, mode) {
    const packet = { type: "auth", debug: isDebugSession() };
    if (mode === "steam") {
        if (!steamApi()) {
            rejectConnection("This server requires you to be signed in to Steam.", true);
            return false;
        }
        if (!server.official && !window.confirm(`${server.host} wants to verify your Steam account. Allow this server to see your Steam ID?`)) {
            rejectConnection("Connection canceled.", true);
            return false;
        }
        const session = await requestSteamTicket();
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return false;
        if (!session) {
            rejectConnection("Could not verify your Steam account.", true);
            return false;
        }
        Object.assign(packet, session);
    } else {
        packet.id = String(API_STEAM.userId());
        packet.name = API_STEAM.username() || "Player";
    }
    const reply = waitForPacket(ws, ["auth-ok", "rejected", "auth-failed"], 30000);
    ws.send(JSON.stringify(packet));
    const data = await reply;
    if (socket !== ws) return false;
    if (!data || data.type !== "auth-ok" || !isPlayerId(data.id)) {
        if (!ws._rejected && ws.readyState === WebSocket.OPEN) rejectConnection("Could not log in to the server.", false);
        return false;
    }
    online = { id: data.id, name: cleanName(data.name) || "Player", dev: data.dev === true };
    seenPlayers.clear();
    return true;
}

function syncTimeWithServer(ws = socket) {
    if (!ws || ws.readyState !== WebSocket.OPEN || ws._pingAt) return;
    ws._pingAt = Date.now();
    ws.send(JSON.stringify({ type: "ping" }));
}

function serverRequest(type, payload = {}, timeout = REQUEST_TIMEOUT) {
    return new Promise((resolve) => {
        if (!isOnline()) {
            resolve({ success: false, message: "You are not connected to a server." });
            return;
        }
        const requestId = nextRequestId = nextRequestId % 999999999 + 1;
        const timer = setTimeout(() => finish({ success: false, message: "The server did not respond." }), timeout);
        const finish = (data) => {
            clearTimeout(timer);
            pendingRequests.delete(requestId);
            resolve(data);
        };
        pendingRequests.set(requestId, { type, finish });
        sendPacket({ ...payload, type, requestId });
    });
}

function cancelRequests(message) {
    for (const request of Array.from(pendingRequests.values())) request.finish({ success: false, message });
}

// Ignored players

function ignoredPlayersFile() {
    const path = require('path');
    return path.join(path.dirname(StorageManager.localFileDirectoryPath()), 'ignored-players.json');
}

let ignoredLoaded = false;

function ignoredList() {
    if (!ignoredLoaded) {
        ignoredLoaded = true;
        try {
            const saved = JSON.parse(require('fs').readFileSync(ignoredPlayersFile(), 'utf8'));
            for (const id of Object.keys(saved || {})) {
                if (isPlayerId(id)) ignoredPlayers[id] = cleanName(saved[id]) || id;
            }
        } catch (e) {}
    }
    return ignoredPlayers;
}

function saveIgnoredPlayers() {
    try {
        require('fs').writeFileSync(ignoredPlayersFile(), JSON.stringify(ignoredPlayers, null, 2));
    } catch (e) {
        console.error("Could not save ignored players:", e);
    }
}

function isIgnored(id) {
    return !!id && !!ignoredList()[id];
}

function ignorePlayer(name) {
    if (!name) return addSystemChat("Usage: /ignore <player>");
    const wanted = name.toLowerCase();
    const candidates = new Map(seenPlayers);
    if (guildState.guild) for (const member of guildState.guild.members || []) candidates.set(member.id, member.name);
    candidates.delete(onlineId());
    const entries = Array.from(candidates.entries()).reverse();
    let match = entries.find(([id, n]) => String(n).toLowerCase() === wanted || id === name);
    if (!match) {
        const partial = entries.filter(([, n]) => String(n).toLowerCase().startsWith(wanted));
        if (partial.length === 1) match = partial[0];
    }
    if (!match) return addSystemChat(`No player named "${cleanName(name)}" has been seen. They must chat or be nearby first.`);
    ignoredList()[match[0]] = match[1];
    saveIgnoredPlayers();
    const character = otherPlayer(match[0]);
    if (character) character._overheadChat = '';
    if ($gameTemp && $gameTemp._chat) $gameTemp._chat = $gameTemp._chat.filter(chat => !(chat.type === "chat" && chat.id === match[0]));
    addSystemChat(`You are now ignoring ${match[1]}.`);
}

function unignorePlayer(name) {
    if (!name) return addSystemChat("Usage: /unignore <player>");
    const list = ignoredList();
    const wanted = name.toLowerCase();
    const id = Object.keys(list).find(key => list[key].toLowerCase() === wanted || key === name);
    if (!id) return addSystemChat(`You are not ignoring "${cleanName(name)}".`);
    const shown = list[id];
    delete list[id];
    saveIgnoredPlayers();
    addSystemChat(`You are no longer ignoring ${shown}.`);
}

function showIgnoredPlayers() {
    const names = Object.values(ignoredList());
    addSystemChat(names.length ? `Ignored players: ${names.join(", ")}` : "You are not ignoring anyone.");
}

function addSystemChat(message, channel) {
    addChat({ type: "message", message, channel, time: getDate() });
}

function isInParty() {
    return !!($gameTemp && $gameTemp._inParty && $gameTemp._partyId);
}

function isInGuild() {
    return !!guildState.guild;
}

function getChatChannel() {
    if (chatChannel === "party" && !isInParty()) chatChannel = "global";
    if (chatChannel === "guild" && !isInGuild()) chatChannel = "global";
    return chatChannel;
}

function toggleChatChannel(channel, allowed) {
    if (!allowed) {
        getChatChannel();
        addSystemChat(`You must be in a ${channel} to use ${channel} chat.`);
        return;
    }
    chatChannel = getChatChannel() === channel ? "global" : channel;
    addSystemChat(`Switched to ${chatChannel} chat.`, chatChannel);
}

function handleChatCommand(message) {
    if (!message.startsWith("/")) return false;

    const command = message.split(/\s+/)[0].toLowerCase();
    if (command === "/help") {
        addSystemChat("Help: page 1 of 1");
        for (const entry of CHAT_COMMANDS) {
            addSystemChat(`${entry.command} - ${entry.description}`);
        }
        return true;
    }
    if (command === "/guild") {
        if (typeof openGuildMenu !== "function" || !openGuildMenu()) {
            addSystemChat("You cannot open the guild menu right now.");
        }
        return true;
    }
    if (command === "/gc") {
        toggleChatChannel("guild", isInGuild());
        return true;
    }
    if (command === "/pc") {
        toggleChatChannel("party", isInParty());
        return true;
    }
    const target = message.slice(command.length).trim();
    if (command === "/ignore") {
        ignorePlayer(target);
        return true;
    }
    if (command === "/unignore") {
        unignorePlayer(target);
        return true;
    }
    if (command === "/ignored") {
        showIgnoredPlayers();
        return true;
    }

    addSystemChat("Unknown command. Type /help for a list of commands.");
    return true;
}

function sendChat(message) {
    message = String(message || "").trim();
    if (!message || handleChatCommand(message)) return;

    if (chatChannel === "party" && !isInParty()) {
        chatChannel = "global";
        addSystemChat("You must be in a party to use party chat.");
        return;
    }

    if (chatChannel === "guild" && !isInGuild()) {
        chatChannel = "global";
        addSystemChat("You must be in a guild to use guild chat.");
        return;
    }

    const channel = getChatChannel();
    const chat = {
        type: "chat",
        channel,
        id: onlineId(),
        name: online ? online.name : API_STEAM.username(),
        message,
        time: getDate()
    };
    const ownTag = guildState.guild && guildState.guild.tag;
    if (ownTag && !guildState.guild.members.some(m => m.id === chat.id && m.hideTag)) chat.guildTag = ownTag;
    addChat(chat);
    if (!isOnline()) return;
    syncTimeWithServer();
    sendPacket({ type: "chat", channel, message });
}

function formatGuildTag(tag, text) {
    const brackets = tag && typeof tag.brackets === "string" && tag.brackets.length === 2 ? tag.brackets : "[]";
    return `${brackets[0]}${text != null ? text : tag.text}${brackets[1]}`;
}

function addChat(chat) {
    if (!chat || typeof chat !== "object" || typeof $gameTemp === "undefined" || !$gameTemp) return;
    const time = Number.isFinite(chat.time) ? chat.time : getDate();
    const channel = ["global", "party", "guild"].includes(chat.channel) ? chat.channel : undefined;
    let entry;
    if (chat.type === "chat") {
        const id = String(chat.id || "");
        if (isIgnored(id)) return;
        const name = cleanName(chat.name) || "Player";
        const message = cleanLine(chat.message, CHAT_MESSAGE_LIMIT);
        if (!message) return;
        rememberPlayer(id, name);
        const guildTag = cleanGuildTag(chat.guildTag);
        const tag = guildTag ? ` ${formatGuildTag(guildTag)}` : "";
        entry = { type: "chat", id, name, message, channel, guildTag, time, text: `${name}${tag}: ${message}` };
    } else if (chat.type === "message") {
        const message = cleanLine(chat.message, 400);
        entry = { type: "message", message, channel, time, text: message };
    } else {
        entry = { time, text: cleanLine(chat.text, 400) };
    }
    if (!entry.text) return;
    console.log(`💬 ${entry.text}`);
    $gameTemp._chat.push(entry);
    if ($gameTemp._chat.length > CHAT_HISTORY_LIMIT) $gameTemp._chat.splice(0, $gameTemp._chat.length - CHAT_HISTORY_LIMIT);
    if (entry.type === "chat" && typeof showPlayerOverheadChat === "function") showPlayerOverheadChat(entry);
}

function getChatLimit() {
    return $gameParty.inBattle() ? BATTLE_CHAT_LIMIT : MAP_CHAT_LIMIT;
}

function getVisibleChat() {
    const chat = ($gameTemp && $gameTemp._chat) || [];
    const showAll = typeof isChatInputOpen === 'function' && isChatInputOpen();
    const visible = showAll ? chat : chat.filter(entry => getDate() - entry.time < CHAT_TIME);
    return visible.slice(-getChatLimit()).reverse();
}

function getChat() {
    const limit = getChatLimit();
    const lines = getVisibleChat().map(entry => entry.text);
    while (lines.length < limit) lines.push('');
    return lines;
}

function getChatLineColor(index) {
    const entry = getVisibleChat()[index];
    if (!entry) return null;
    if (entry.channel === "party") return PARTY_CHAT_COLOR;
    if (entry.channel === "guild") return GUILD_CHAT_COLOR;
    if (entry.channel === "global" || entry.type === "chat") return GLOBAL_CHAT_COLOR;
    return SYSTEM_CHAT_COLOR;
}

function getChatLineSegments(index) {
    const entry = getVisibleChat()[index];
    if (!entry || entry.type !== "chat" || !entry.guildTag || !entry.guildTag.text) return null;
    const color = getChatLineColor(index);
    return [
        { text: `${entry.name} `, color },
        { text: formatGuildTag(entry.guildTag), color: entry.guildTag.color || GLOBAL_CHAT_COLOR },
        { text: `: ${entry.message}`, color }
    ];
}

function drawTextSegments(bitmap, segments, x, y, maxWidth, lineHeight, align) {
    const context = bitmap._context;
    const alpha = context.globalAlpha;
    const originalColor = bitmap.textColor;
    const originalOutline = bitmap.outlineColor;
    maxWidth = maxWidth || 0xffffffff;
    const ty = y + lineHeight - (lineHeight - bitmap.fontSize * 0.7) / 2;
    context.save();
    context.font = bitmap._makeFontNameText();
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    const widths = segments.map(s => context.measureText(s.text).width);
    const total = widths.reduce((a, b) => a + b, 0);
    const scale = total > maxWidth ? maxWidth / total : 1;
    const drawn = total * scale;
    let start = x;
    if (align === "center") start += (maxWidth - drawn) / 2;
    if (align === "right") start += maxWidth - drawn;
    context.translate(Math.floor(start), 0);
    context.scale(scale, 1);
    let offset = 0;
    context.globalAlpha = 1;
    segments.forEach((s, i) => {
        bitmap.outlineColor = s.color === "#000000" ? "rgba(255, 255, 255, 0.6)" : originalOutline;
        bitmap._drawTextOutline(s.text, Math.floor(offset), ty);
        offset += widths[i];
    });
    offset = 0;
    context.globalAlpha = alpha;
    segments.forEach((s, i) => {
        bitmap.textColor = s.color;
        bitmap._drawTextBody(s.text, Math.floor(offset), ty);
        offset += widths[i];
    });
    context.restore();
    bitmap.textColor = originalColor;
    bitmap.outlineColor = originalOutline;
    bitmap._setDirty();
}

function getChatInputColor() {
    return SYSTEM_CHAT_COLOR;
}

function getDate() {
    return Date.now() + serverTimeOffset;
}

function sendPlayer(override={}) {
    if (!isOnline() || !$gameMap || !$gamePlayer) return;
    const vehicle = $gamePlayer.isInVehicle();
    const character = vehicle ? $gamePlayer.vehicle() : representative();
    sendPacket({
        type: "player",
        mapId: $gameMap.mapId(),
        x: $gamePlayer.x,
        y: $gamePlayer.y,
        direction: $gamePlayer.direction(),
        stepAnime: !!$gamePlayer.hasStepAnime(),
        spriteName: character.characterName(),
        spriteIndex: Number(character.characterIndex()) || 0,
        shadow: !vehicle,
        ...override,
        ...(override.spriteIndex !== undefined ? { spriteIndex: Number(override.spriteIndex) || 0 } : {})
    });
}

function clearPlayers(mapId=undefined) {
    mapId = mapId ?? $gameMap.mapId();
    var data = $gameSystem.getMapSpawnedEventData(mapId);
    var length = data.length;
    for (var i = 1; i < length; ++i) {
        var eventData = data[i];
        if (!eventData) continue;
        if (!eventData.isOtherPlayer()) continue;
        var eventId = eventData.eventId();
        if (mapId === $gameMap.mapId()) {
            Yanfly.DespawnEventID(eventId);
        } else {
            data[eventId - Yanfly.Param.EventSpawnerID] = null;
        }
    }
    if (mapId === $gameMap.mapId() && $gameTemp) $gameTemp._players = {};
}

function sendMove(direction) {
    if (!isOnline()) return;
    sendPacket({
        type: "move",
        x: $gamePlayer.x,
        y: $gamePlayer.y,
        direction: direction,
        speed: $gamePlayer.realMoveSpeed()
    });
}

function sendTurn(direction) {
    sendPacket({ type: "turn", direction: direction });
}

function sendTransfer(currentMapId, mapId, x, y, direction) {
    if (!isOnline()) return;
    if (currentMapId !== mapId) {
        Yanfly.ClearSpawnedEvents(currentMapId);
        $gameTemp._players = {};
    };
    sendPacket({ type: "transfer", mapId, x, y, direction });
}

function sendJump(xPlus, yPlus) {
    sendPacket({ type: "jump", xPlus, yPlus });
}

function sendVanity(spriteName=undefined, spriteIndex=undefined) {
    if (!isOnline()) return;
    spriteName = spriteName ?? representative().characterName();
    spriteIndex = Number(spriteIndex ?? representative().characterIndex()) || 0;
    sendPacket({ type: "vanity", spriteName, spriteIndex });
}

// Lobbies and Parties

function fetchLobby(lobbyId) {
    return serverRequest("lobby", { lobbyId }).then(data => {
        if (data && data.lobby && !Array.isArray(data.lobby.parties)) return { success: false, lobby: null };
        return data;
    });
}

function createParty(lobbyId) {
    return serverRequest("party-create", { lobbyId });
}

function joinParty(lobbyId, partyId, password="") {
    return serverRequest("party-join", { lobbyId, partyId, password });
}

function renameParty(name) {
    return serverRequest("party-rename", { name });
}

function setPartyPassword(password) {
    return serverRequest("party-password", { password });
}

function leaveParty() {
    return serverRequest("party-leave");
}

function partyReady() {
    return serverRequest("party-ready");
}

function partyUnready() {
    return serverRequest("party-unready");
}

function partyStart() {
    return serverRequest("party-start");
}

// Guilds

function cleanGuildSummary(guild) {
    if (!guild || typeof guild !== "object") return null;
    guild.name = cleanName(guild.name, 32) || "Guild";
    guild.tag = cleanGuildTag(guild.tag);
    guild.description = cleanName(guild.description, 100);
    if (guild.from !== undefined) guild.from = cleanName(guild.from);
    return guild;
}

function cleanGuildDetail(guild) {
    if (!cleanGuildSummary(guild)) return null;
    guild.motd = cleanName(guild.motd, 100);
    guild.tagText = cleanName(guild.tagText, 8);
    guild.members = (Array.isArray(guild.members) ? guild.members : []).filter(m => m && typeof m === "object").map(m => {
        m.name = cleanName(m.name) || "Player";
        m.location = cleanName(m.location, 60);
        return m;
    });
    return guild;
}

function handleGuildMessage(data) {
    if (data.type === "guild-overhead") {
        const player = otherPlayer(data.id);
        if (player) {
            player._guildTag = cleanGuildTag(data.tag);
            setOtherPlayerName(player, player._onlineName);
        }
        return;
    }
    if (data.type === "guild-update") {
        const invites = (Array.isArray(data.invites) ? data.invites : []).map(cleanGuildSummary).filter(Boolean);
        guildState = { guild: cleanGuildDetail(data.guild), invites };
        getChatChannel();
        if (typeof onGuildStateChanged === "function") onGuildStateChanged();
    }
}

function resetGuildState() {
    guildState = { guild: null, invites: [] };
    if (typeof onGuildStateChanged === "function") onGuildStateChanged();
}

function guildRequest(type, payload={}) {
    return serverRequest(type, payload).then(result => {
        if (Array.isArray(result.guilds)) result.guilds = result.guilds.map(cleanGuildSummary).filter(Boolean);
        if (Array.isArray(result.players)) {
            result.players = result.players.filter(p => p && typeof p === "object").map(p => Object.assign(p, { name: cleanName(p.name) || "Player" }));
        }
        return result;
    });
}

function sendGuildRenown(troop, enemies, exr) {
    if (!isInGuild() || !enemies.length || skipsOnlineRecords()) return;
    sendPacket({ type: "guild-renown", troop, enemies, exr });
}

// A lookup-only connection to the default server that never logs in.
function lookupRequest(type, payload={}) {
    return new Promise((resolve) => {
        let lookup = null;
        let done = false;
        const finish = (data) => {
            if (done) return;
            done = true;
            clearTimeout(timeout);
            closeSocket(lookup);
            resolve(data || { success: false, message: "Could not reach the server." });
        };
        const timeout = setTimeout(() => finish(null), 8000);
        try {
            lookup = new WebSocket(defaultServer().url);
        } catch (e) {
            finish(null);
            return;
        }
        lookup.onopen = () => lookup.send(JSON.stringify(helloPacket()));
        lookup.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === "hello-ok") lookup.send(JSON.stringify({ ...payload, type, requestId: 1 }));
                else if (data.type === type) finish(data);
                else if (data.type === "version-mismatch" || data.type === "auth-failed") finish({ success: false, message: data.message });
            } catch (e) {
                finish(null);
            }
        };
        lookup.onerror = () => finish(null);
        lookup.onclose = () => finish(null);
    });
}

function setGuildTags(tags) {
    guildTags = Object.create(null);
    if (!tags || typeof tags !== "object") return;
    for (const id of Object.keys(tags)) {
        const tag = cleanGuildTag(tags[id]);
        if (tag) guildTags[id] = tag;
    }
}

function guildTagFor(id) {
    return id == null ? null : guildTags[String(id)] || null;
}

// Raids

function sendRaid(type, payload={}) {
    return sendPacket({ ...payload, type });
}

function handleRaidMessage(data) {
    if (typeof RaidBattle === "undefined") return;
    RaidBattle.handleMessage(data);
}

function sendRaidRoster(roster, bag) {
    return sendRaid("raid-roster", { roster, bag });
}

function sendRaidPreview(actorId) {
    return sendRaid("raid-preview", { actorId });
}

function sendRaidPick(actorId) {
    return sendRaid("raid-pick", { actorId });
}

function sendRaidUnpick() {
    return sendRaid("raid-unpick");
}

function sendRaidSelectTimeout() {
    return sendRaid("raid-select-timeout");
}

function sendRaidAction(action) {
    return sendRaid("raid-action", action);
}

function sendRaidState(state) {
    return sendRaid("raid-state", state);
}

function sendRaidEventAck(epoch, seq) {
    return sendRaid("raid-event-ack", { epoch, seq });
}

function sendRaidBattleEnd() {
    return sendRaid("raid-battle-end");
}

function representative() {
    return $gameActors.actor($gameVariables.value(87) + 1);
};

function disconnectFromServer() {
    chatChannel = "global";
    if (typeof closeChatInput === 'function') closeChatInput();
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        if (socket.readyState === WebSocket.OPEN && $gameSystem && $gameMap) clearPlayers();
        socket.close(1000, "Client closed connection"); // Normal close code
        console.log("🔌 Disconnected from server.");
    } else {
        console.warn("⚠️ No active connection to disconnect.");
    }
}
