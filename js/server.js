// server.js
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const WebSocket = require('ws');
const readline = require('readline');
const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity');

// Setup profanity filter
const matcher = new RegExpMatcher({
    ...englishDataset.build(),
    ...englishRecommendedTransformers,
});

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
// Kept outside js/ so live server data is never bundled into a deployment.
const SERVER_DIR = path.join(ROOT_DIR, 'server');
const DEV_MODE = process.argv.includes('--dev');
// Set by tools/host/host.js, which drives the console over a pipe.
const HOSTED = process.argv.includes('--host');
const ENV_DIR = DEV_MODE ? path.join(SERVER_DIR, 'dev') : SERVER_DIR;
const STORE_DIR = path.join(ENV_DIR, 'data');
const BACKUP_DIR = path.join(ENV_DIR, 'backup');
const CONFIG_FILE = path.join(SERVER_DIR, 'server.properties');
const STEAM_APP_IDS = [3544920, 4481480];

const DEFAULT_CONFIG = `# The Trail server settings

# online-mode=true verifies every player with Steam before they can join.
# It requires a Steam publisher Web API key in steam-api-key (or the STEAM_API_KEY environment variable).
# Benefits: players must own the game on a real Steam account, nobody can pretend to be someone else,
# and bans, guilds, and leaderboard scores stay tied to each account.
# online-mode=false skips verification. Use this for private servers with friends.
online-mode=false

# Steam publisher Web API key. Keep this private and never share it.
steam-api-key=

# Port the server listens on.
server-port=8080

# Address the server listens on. Leave blank to listen on all addresses.
# Use 127.0.0.1 when the server is only reached through a tunnel on this computer.
server-ip=

# Maximum number of players online at once.
max-players=100
`;

function loadConfig() {
    if (!fs.existsSync(CONFIG_FILE) && !DEV_MODE) {
        fs.mkdirSync(SERVER_DIR, { recursive: true });
        fs.writeFileSync(CONFIG_FILE, DEFAULT_CONFIG, { mode: 0o600 });
        console.log(`! Created ${CONFIG_FILE}`);
    }
    const values = { 'online-mode': 'false', 'steam-api-key': '', 'server-port': '8080', 'server-ip': '', 'max-players': '100' };
    if (fs.existsSync(CONFIG_FILE)) {
        for (const raw of fs.readFileSync(CONFIG_FILE, 'utf8').split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith('#')) continue;
            const split = line.indexOf('=');
            if (split > 0) values[line.slice(0, split).trim()] = line.slice(split + 1).trim();
        }
    }
    const port = Number(values['server-port']);
    const maxPlayers = Number(values['max-players']);
    const config = {
        onlineMode: values['online-mode'].toLowerCase() === 'true',
        steamApiKey: process.env.STEAM_API_KEY || values['steam-api-key'],
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 8080,
        host: values['server-ip'] || undefined,
        maxPlayers: Number.isInteger(maxPlayers) && maxPlayers > 0 ? maxPlayers : 100
    };
    if (DEV_MODE) Object.assign(config, { onlineMode: false, port: 8081, host: '127.0.0.1' });
    if (config.onlineMode && !config.steamApiKey) {
        console.error(`! online-mode=true requires steam-api-key in ${CONFIG_FILE} or the STEAM_API_KEY environment variable.`);
        process.exit(1);
    }
    return config;
}

const CONFIG = loadConfig();
const LOOPBACK = ['127.0.0.1', '::1', 'localhost'].includes(CONFIG.host);
const MAX_PAYLOAD = 4 * 1024 * 1024;
const SMALL_PAYLOAD = 16 * 1024;
const MAX_CONNECTIONS_PER_IP = 10;
const AUTH_TIMEOUT = 20 * 1000;

const wss = new WebSocket.Server({ port: CONFIG.port, host: CONFIG.host, maxPayload: MAX_PAYLOAD });
wss.on('error', err => {
    console.error(`! Server error: ${err.message}`);
    process.exit(1);
});
const clients = new Map();

const VERSION_FILE = path.join(__dirname, '..', 'data', 'Version.json');

function versionRelease(version) {
    if (!version || typeof version !== "object") return null;
    const release = Number(version.release);
    return Number.isFinite(release) ? release : null;
}

function loadServerVersion() {
    if (!fs.existsSync(VERSION_FILE)) {
        console.error(`! Missing ${VERSION_FILE}`);
        process.exit(1);
    }

    let version;
    try {
        version = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
    } catch (err) {
        console.error(`! Could not read ${VERSION_FILE}: ${err.message}`);
        process.exit(1);
    }

    const release = versionRelease(version);
    if (release == null) {
        console.error(`! ${VERSION_FILE} is missing a release`);
        process.exit(1);
    }

    return {
        id: version.id || "",
        name: version.name || "",
        release
    };
}

const SERVER_VERSION = loadServerVersion();

console.log(`! Server running on ${CONFIG.host || '*'}:${CONFIG.port} (${SERVER_VERSION.name || SERVER_VERSION.id || "unknown"}, release ${SERVER_VERSION.release})`);
if (DEV_MODE) console.warn("! DEV MODE: Steam verification is off and debug submissions are allowed. Data is stored in server/dev/data.");
else if (!CONFIG.onlineMode) console.warn("! WARNING: online-mode=false. Players are not verified with Steam.");
else console.log("! online-mode=true: players are verified with Steam.");

// Validation helpers

function has(object, key) {
    return (typeof key === "string" || typeof key === "number") && Object.prototype.hasOwnProperty.call(object, key);
}

function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function int(value, min, max, fallback = null) {
    const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

function num(value, min, max, fallback = null) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE_CHARS = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb]/g;

// Chat keeps ordinary punctuation but loses control and invisible characters.
function cleanChat(value, max) {
    if (typeof value !== "string") return "";
    return value.slice(0, max * 4).replace(/[\r\n\t]+/g, " ").replace(CONTROL_CHARS, "").replace(INVISIBLE_CHARS, "").trim().slice(0, max).trim();
}

// Names and labels also lose backslashes, which the game treats as text commands.
function cleanText(value, max) {
    if (typeof value !== "string") return "";
    return cleanChat(value.replace(/\\/g, ""), max);
}

function cleanLog(value) {
    return String(value).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\r\n\t]+/g, " ").replace(CONTROL_CHARS, "").replace(INVISIBLE_CHARS, "");
}

const PLAYER_NAME_MAX = 32;

function cleanPlayerName(value) {
    return censorText(cleanText(value, PLAYER_NAME_MAX)) || "Player";
}

function validOfflineId(value) {
    const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
    return validId(id) ? id : null;
}

function validId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(value) && !(value in Object.prototype) && value !== "prototype";
}

// Game data

function loadGameData(name) {
    const file = path.join(DATA_DIR, `${name}.json`);
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        console.error(`! Could not read ${file}: ${err.message}`);
        process.exit(1);
    }
}

const GAME = {};
for (const name of ["System", "MapInfos", "Actors", "Skills", "Items", "Weapons", "Armors", "Enemies", "Troops"]) {
    GAME[name] = loadGameData(name);
}

const mapCache = new Map();

function mapInfo(mapId) {
    if (!Number.isInteger(mapId) || mapId <= 0 || !GAME.MapInfos[mapId]) return null;
    if (mapCache.has(mapId)) return mapCache.get(mapId);
    let info = null;
    try {
        const file = path.join(DATA_DIR, `Map${String(mapId).padStart(3, '0')}.json`);
        const map = JSON.parse(fs.readFileSync(file, 'utf8'));
        info = {
            name: cleanText(String(map.displayName || "").replace(/\\+[a-z]+(\[[^\]]*\])?/gi, ""), 60),
            width: map.width,
            height: map.height
        };
    } catch (err) {
        info = null;
    }
    mapCache.set(mapId, info);
    return info;
}

function imageSet(folder) {
    const dir = path.join(ROOT_DIR, 'img', folder);
    if (!fs.existsSync(dir)) return null;
    const names = new Set([""]);
    const walk = (current, prefix) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (entry.isDirectory()) walk(path.join(current, entry.name), `${prefix}${entry.name}/`);
            else names.add(prefix + entry.name.replace(/\.[^.]+$/, ""));
        }
    };
    walk(dir, "");
    return names;
}

const IMAGES = { characters: imageSet('characters'), sv_actors: imageSet('sv_actors') };

function imageName(folder, value) {
    if (typeof value !== "string" || value.length > 100) return null;
    if (IMAGES[folder]) return IMAGES[folder].has(value) ? value : null;
    return value === "" || (/^[\w $!%./'-]+$/.test(value) && !value.includes("..")) ? value : null;
}

function coordinate(value, limit) {
    return num(value, -16, (limit || 512) + 16);
}

function direction(value) {
    const d = int(value, 2, 8);
    return d === 2 || d === 4 || d === 6 || d === 8 ? d : null;
}

function playerAppearance(data) {
    const spriteName = imageName('characters', data.spriteName);
    const spriteIndex = int(data.spriteIndex, 0, 7);
    if (spriteName === null || spriteIndex === null) {
        const actor = GAME.Actors[1];
        return { spriteName: actor.characterName, spriteIndex: actor.characterIndex };
    }
    return { spriteName, spriteIndex };
}

// Storage

const pendingSaves = new Map();
let saveTimer = null;

function readStore(name, fallback) {
    const file = path.join(STORE_DIR, name);
    if (!fs.existsSync(file)) return fallback;
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        // Refuse to start rather than overwrite data that failed to load.
        console.error(`! Could not read ${file}: ${err.message}`);
        process.exit(1);
    }
}

function flushSaves() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    for (const [name, serialize] of pendingSaves) {
        const file = path.join(STORE_DIR, name);
        try {
            fs.mkdirSync(STORE_DIR, { recursive: true });
            const temp = `${file}.tmp`;
            fs.writeFileSync(temp, JSON.stringify(serialize(), null, 2));
            fs.renameSync(temp, file);
        } catch (err) {
            console.error(`! Could not save ${name}: ${err.message}`);
        }
    }
    pendingSaves.clear();
}

function queueSave(name, serialize) {
    pendingSaves.set(name, serialize);
    if (!saveTimer) saveTimer = setTimeout(flushSaves, 2000);
}

process.on('exit', flushSaves);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
        flushSaves();
        process.exit(0);
    });
}

const BACKUP_FILES = ["guilds.json", "leaderboards.json", "bans.json", "mutes.json"];
const BACKUP_DAYS = 7;

function backupDay() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function makeBackup(force) {
    const target = path.join(BACKUP_DIR, backupDay());
    if (!force && fs.existsSync(target)) return false;
    flushSaves();
    const files = BACKUP_FILES.filter(name => fs.existsSync(path.join(STORE_DIR, name)));
    if (!files.length) return false;
    fs.mkdirSync(target, { recursive: true });
    for (const name of files) fs.copyFileSync(path.join(STORE_DIR, name), path.join(target, name));
    const days = fs.readdirSync(BACKUP_DIR).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort().reverse();
    for (const old of days.slice(BACKUP_DAYS)) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
    return true;
}

try {
    makeBackup(false);
} catch (err) {
    console.error(`! Could not create backup: ${err.message}`);
}

// Rate limits

const limits = new Map();

// Allows `count` uses of `key` within `window` milliseconds.
function allow(owner, kind, count, window) {
    const key = `${owner}:${kind}`;
    const now = Date.now();
    let entry = limits.get(key);
    if (!entry || now >= entry.reset) {
        entry = { used: 0, reset: now + window };
        limits.set(key, entry);
    }
    if (entry.used >= count) return false;
    entry.used++;
    return true;
}

function pruneLimits() {
    const now = Date.now();
    for (const [key, entry] of limits) if (now >= entry.reset) limits.delete(key);
    for (const [key, until] of cooldowns) if (now >= until) cooldowns.delete(key);
    for (const [key, until] of usedTickets) if (now >= until) usedTickets.delete(key);
}

const cooldowns = new Map();

function onCooldown(key) {
    const until = cooldowns.get(key) || 0;
    return Math.max(0, until - Date.now());
}

function setCooldown(key, ms) {
    cooldowns.set(key, Date.now() + ms);
}

function clientIp(req) {
    const remote = req.socket.remoteAddress || "";
    if (LOOPBACK && typeof req.headers['cf-connecting-ip'] === "string") return req.headers['cf-connecting-ip'].slice(0, 64);
    return remote;
}

const ipCounts = new Map();

// Moderation

function loadPenalties(name) {
    const saved = readStore(name, {});
    return Object.assign(Object.create(null), isObject(saved) ? saved : {});
}

const bans = loadPenalties("bans.json");
const mutes = loadPenalties("mutes.json");

function savePenalties(table) {
    queueSave(table === bans ? "bans.json" : "mutes.json", () => table);
}

function pruneModeration() {
    for (const table of [bans, mutes]) {
        for (const id of Object.keys(table)) activePenalty(table, id);
    }
}

function activePenalty(table, id) {
    const entry = table[id];
    if (!entry) return null;
    if (entry.until && entry.until <= Date.now()) {
        delete table[id];
        savePenalties(table);
        return null;
    }
    return entry;
}

function describePenalty(entry) {
    const length = entry.until ? ` until ${new Date(entry.until).toUTCString()}` : "";
    return `${length}${entry.reason ? `: ${entry.reason}` : ""}`;
}

function parseDuration(value) {
    const match = /^(\d+)([smhdw])$/i.exec(value || "");
    if (!match) return null;
    const units = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
    const ms = Number(match[1]) * units[match[2].toLowerCase()];
    return ms > 0 && Number.isSafeInteger(ms) ? ms : null;
}

// Steam authentication

const usedTickets = new Map();

function steamGet(endpoint, params) {
    const query = new URLSearchParams({ key: CONFIG.steamApiKey, ...params });
    return new Promise((resolve, reject) => {
        const req = https.get(`https://partner.steam-api.com/${endpoint}/?${query}`, { timeout: 8000 }, res => {
            let body = "";
            res.setEncoding('utf8');
            res.on('data', chunk => {
                body += chunk;
                if (body.length > 1e6) req.destroy(new Error("Steam response too large"));
            });
            res.on('end', () => {
                if (res.statusCode !== 200) return reject(new Error(`Steam returned HTTP ${res.statusCode}`));
                try {
                    resolve(JSON.parse(body));
                } catch (err) {
                    reject(new Error("Steam returned an invalid response"));
                }
            });
        });
        req.on('timeout', () => req.destroy(new Error("Steam request timed out")));
        req.on('error', reject);
    });
}

async function verifySteam(ticket, appId) {
    if (typeof ticket !== "string" || !/^[0-9a-f]{16,4096}$/i.test(ticket) || !STEAM_APP_IDS.includes(appId)) {
        return { error: "Could not verify your Steam account." };
    }
    const hash = crypto.createHash('sha256').update(ticket.toLowerCase()).digest('hex');
    if (usedTickets.has(hash)) return { error: "Could not verify your Steam account." };
    usedTickets.set(hash, Date.now() + 24 * 60 * 60 * 1000);
    const auth = await steamGet("ISteamUserAuth/AuthenticateUserTicket/v1", { appid: String(appId), ticket });
    const params = auth && auth.response && auth.response.params;
    if (!params || params.result !== "OK" || !/^\d{17}$/.test(String(params.steamid))) {
        return { error: "Could not verify your Steam account." };
    }
    if (params.publisherbanned) return { error: "Your Steam account is banned from this game." };
    const id = String(params.steamid);
    const summary = await steamGet("ISteamUser/GetPlayerSummaries/v2", { steamids: id });
    const profile = summary && summary.response && Array.isArray(summary.response.players) ? summary.response.players[0] : null;
    return { id, owner: params.ownersteamid ? String(params.ownersteamid) : id, name: cleanPlayerName(profile && profile.personaname) };
}

const sessions = new Map();

function reject(ws, message) {
    sendTo(ws, { type: "rejected", message });
    setTimeout(() => ws.close(1008, "Rejected"), 50);
}

async function authenticate(ws, data) {
    if (ws.authStarted) return;
    ws.authStarted = true;
    if (!allow(`ip:${ws.ip}`, "auth", 20, 60000)) return reject(ws, "Too many connection attempts. Try again in a minute.");
    let identity;
    if (CONFIG.onlineMode) {
        try {
            identity = await verifySteam(data.ticket, data.appId);
        } catch (err) {
            log(`! Steam verification failed: ${err.message}`);
            sendTo(ws, { type: "auth-failed", message: "Could not reach Steam. Try again later." });
            setTimeout(() => ws.close(1011, "Steam unavailable"), 50);
            return;
        }
    } else {
        const id = validOfflineId(data.id);
        identity = id ? { id, owner: id, name: cleanPlayerName(data.name) } : { error: "Invalid player ID." };
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    if (identity.error) return reject(ws, identity.error);
    const ban = activePenalty(bans, identity.id) || activePenalty(bans, identity.owner);
    if (ban) return reject(ws, `You are banned from this server${describePenalty(ban)}.`);
    const previous = sessions.get(identity.id);
    if (!previous && sessions.size >= CONFIG.maxPlayers) {
        sendTo(ws, { type: "auth-failed", message: "This server is full." });
        setTimeout(() => ws.close(1013, "Server full"), 50);
        return;
    }
    if (previous && previous !== ws) {
        previous.onSessionEnd();
        reject(previous, "You connected from somewhere else.");
    }
    clearTimeout(ws.authTimer);
    ws.identity = { id: identity.id, name: identity.name, debug: !DEV_MODE && data.debug === true };
    sessions.set(identity.id, ws);
    sendTo(ws, { type: "auth-ok", id: identity.id, name: identity.name, dev: DEV_MODE });
}

// Lobbies and Parties
const lobbies = {
    "laeryidyean_ex": {
        name: "Laeryidyean EX",
        level: 35,
        troop: 53,
        parties: []
    },
    "baron_smirnoff_ex": {
        name: "Baron Smirnoff EX",
        level: 35,
        troop: 133,
        parties: []
    }
};

const parties = [];

function findPartyById(partyId) {
    return parties.find(p => p.id === partyId);
}

const MAX_PARTY_SIZE = 4;
const CHAT_MAX_LENGTH = 200;
const RAID_SELECT_TIME = 60 * 1000;
const RAID_TIMEOUT_GRACE = 3 * 1000;

function sendTo(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

const PARTY_TEXT_MAX = 32;

function cleanPartyText(value) {
    return cleanText(value, PARTY_TEXT_MAX);
}

function cleanPassword(value) {
    return cleanChat(value, PARTY_TEXT_MAX);
}

function censorText(text) {
    const value = String(text || "");
    if (!value || !matcher.hasMatch(value)) return value;
    return matcher.getAllMatches(value).reduce((result, match) => {
        const length = match.endIndex - match.startIndex + 1;
        return result.slice(0, match.startIndex) + "*".repeat(length) + result.slice(match.startIndex + length);
    }, value);
}

function censorPartyName(name) {
    return censorText(name);
}

function publicParty(party) {
    return {
        id: party.id,
        name: party.name,
        members: party.members,
        lobbyId: party.lobbyId,
        createdAt: party.createdAt,
        inRaid: !!party.inRaid,
        locked: !!party.password,
        customName: !!party.customName
    };
}

function publicLobby(lobby) {
    if (!lobby) return lobby;
    return {
        name: lobby.name,
        level: lobby.level,
        troop: lobby.troop,
        parties: (lobby.parties || []).map(publicParty)
    };
}

function leaderParty(player) {
    if (!player || !player.partyId) return null;
    const party = findPartyById(player.partyId);
    if (!party || party.id !== player.id || party.inRaid) return null;
    return party;
}

function partyChat(ws, message) {
    sendTo(ws, { type: "message", message: `[PARTY] ${message}`, time: Date.now() });
}

function sendPartyReadyUpdate(ws, party, player) {
    sendTo(ws, {
        type: "party-ready-update",
        partyId: party.id,
        playerId: player.id,
        ready: player.ready
    });
}

function addPlayerToParty(ws, player, party) {
    if (!player || !party) return false;
    if (party.members.includes(ws)) return false;
    if (party.members.length >= MAX_PARTY_SIZE || party.inRaid) return false;
    
    player.ready = false;
    player.partyId = party.id;
    clients.set(ws, player);
    party.members.push(ws);
    return true;
}

function removePlayerFromParty(ws, player, party) {
    party.members = party.members.filter(m => m !== ws);
    player.partyId = null;
    player.ready = false;
    if (party.members.length === 0) {
        const lobby = lobbies[party.lobbyId];
        if (lobby) lobby.parties = lobby.parties.filter(p => p !== party);
        const index = parties.indexOf(party);
        if (index !== -1) parties.splice(index, 1);
        return;
    }
    if (party.id !== player.id) return;
    const leader = clients.get(party.members[0]);
    party.id = leader.id;
    if (!party.customName) party.name = censorPartyName(`${leader.name}'s Party`);
    for (const memberWS of party.members) {
        const memberPlayer = clients.get(memberWS);
        if (memberPlayer) memberPlayer.partyId = party.id;
    }
    log(`! ${leader.name} is now the leader of "${party.name}"`);
}

function notifyPartyLeave(party, player, disconnected, leaderChanged) {
    const leader = leaderChanged && clients.get(party.members[0]);
    for (const memberWS of party.members) {
        partyChat(memberWS, `${player.name} left the party${disconnected ? " (disconnected)" : ""}`);
        if (leader) partyChat(memberWS, `${leader.name} is now the party leader.`);
    }
    sendPartyUpdate(party);
    notifyLobbyUpdate(party.lobbyId);
}

function sendPartyUpdate(party) {
    for (const memberWS of party.members) {
        sendTo(memberWS, { type: "party-update", partyId: party.id });
    }
}

function notifyLobbyUpdate(lobbyId) {
    if (!lobbyId) return;
    broadcast({ type: "lobby-update", lobbyId });
}

// Raids

const raids = new Map();
let nextRaidId = 1;

function raidPickCounts(size) {
    if (size === 2) return [2, 2];
    if (size === 3) return [2, 1, 1];
    return Array(size).fill(1);
}

function raidFor(ws) {
    const player = clients.get(ws);
    return player && player.raidId ? raids.get(player.raidId) : null;
}

function sendRaid(raid, data, exclude) {
    const payload = JSON.stringify(data);
    for (const member of raid.players) {
        if (member.connected && member.ws !== exclude && member.ws.readyState === WebSocket.OPEN) {
            member.ws.send(payload);
        }
    }
}

function connectedRaidPlayers(raid) {
    return raid.players.filter(member => member.connected);
}

function raidMember(raid, ws) {
    return raid.players.find(member => member.ws === ws);
}

function raidHost(raid) {
    return raid.players.find(member => member.id === raid.hostId);
}

function raidPreview(entry) {
    return entry ? entry.preview : null;
}

function raidSelectState(raid) {
    return raid.players.map(member => ({
        id: member.id,
        name: member.name,
        count: member.count,
        connected: member.connected,
        picks: member.picks.map(raidPreview),
        preview: member.preview
    }));
}

function sendRaidSelectUpdate(raid) {
    sendRaid(raid, { type: "raid-select-update", players: raidSelectState(raid) });
}

function startRaid(party) {
    const lobby = lobbies[party.lobbyId];
    const members = party.members.slice().sort((a, b) => {
        const aid = clients.get(a).id === party.id ? 0 : 1;
        const bid = clients.get(b).id === party.id ? 0 : 1;
        return aid - bid;
    });
    const counts = raidPickCounts(members.length);
    const raidId = nextRaidId++;
    const raid = {
        id: raidId,
        party,
        lobbyId: party.lobbyId,
        troop: lobby.troop,
        phase: "select",
        hostId: party.id,
        deadline: Date.now() + RAID_SELECT_TIME,
        timer: null,
        players: members.map((ws, i) => {
            const player = clients.get(ws);
            player.raidId = raidId;
            return {
                ws,
                id: player.id,
                name: player.name,
                count: counts[i],
                connected: true,
                roster: [],
                picks: [],
                preview: null,
                bag: {}
            };
        })
    };
    raids.set(raid.id, raid);
    party.inRaid = true;
    notifyLobbyUpdate(party.lobbyId);
    sendRaid(raid, {
        type: "raid-select-start",
        raidId: raid.id,
        lobbyId: raid.lobbyId,
        name: lobby.name,
        troop: raid.troop,
        hostId: raid.hostId,
        deadline: raid.deadline,
        players: raidSelectState(raid)
    });
    raid.timer = setTimeout(() => raidSelectTimeout(raid), RAID_SELECT_TIME);
}

function raidAutoPick(member) {
    for (const entry of member.roster) {
        if (member.picks.length >= member.count) break;
        if (!member.picks.some(pick => pick.actorId === entry.actorId)) member.picks.push(entry);
    }
    member.preview = null;
}

function raidMemberDone(member) {
    return member.picks.length >= member.count ||
        (!member.connected && member.roster.length === 0) ||
        (member.roster.length > 0 && member.picks.length >= member.roster.length);
}

function checkRaidSelectDone(raid) {
    if (raid.phase === "select" && raid.players.every(raidMemberDone)) startRaidBattle(raid);
}

function raidSelectTimeout(raid) {
    if (raid.phase !== "select") return;
    sendRaid(raid, { type: "raid-select-timeout" });
    raid.timer = setTimeout(() => {
        if (raid.phase !== "select") return;
        raid.players.forEach(raidAutoPick);
        startRaidBattle(raid);
    }, RAID_TIMEOUT_GRACE);
}

function startRaidBattle(raid) {
    clearTimeout(raid.timer);
    raid.players.forEach(raidAutoPick);
    const lineup = [];
    for (const member of raid.players) {
        for (const pick of member.picks) {
            lineup.push({ ownerId: member.id, actorId: pick.actorId, snapshot: pick.snapshot });
        }
    }
    if (lineup.length === 0) return endRaid(raid, "The raid could not start.");
    raid.phase = "battle";
    for (const member of connectedRaidPlayers(raid)) grantRaidCredit(member.id, raid);
    raid.lineup = lineup.map(slot => ({ ownerId: slot.ownerId, actorId: slot.actorId }));
    sendRaid(raid, {
        type: "raid-battle-start",
        raidId: raid.id,
        lobbyId: raid.lobbyId,
        troop: raid.troop,
        hostId: raid.hostId,
        seed: Math.floor(Math.random() * 0x7fffffff),
        players: raid.players.map(member => ({ id: member.id, name: member.name, connected: member.connected, bag: member.bag })),
        lineup
    });
    log(`! Raid ${raid.id} battle started with ${raid.players.length} players`);
}

function endRaid(raid, message) {
    clearTimeout(raid.timer);
    raids.delete(raid.id);
    // Victory rewards can arrive after the host ends the raid, so leave a short window.
    for (const member of raid.players) {
        const credit = raidCredits.get(member.id);
        if (credit && credit.raidId === raid.id) credit.until = Date.now() + (member.connected ? 2 * 60 * 1000 : 30 * 60 * 1000);
    }
    const party = raid.party;
    party.inRaid = false;
    notifyLobbyUpdate(party.lobbyId);
    for (const member of connectedRaidPlayers(raid)) {
        const player = clients.get(member.ws);
        if (player) {
            player.raidId = null;
            player.lastRaidEnd = Date.now();
            player.ready = false;
        }
    }
    for (const ws of party.members) {
        const player = clients.get(ws);
        if (player) player.ready = false;
    }
    for (const member of connectedRaidPlayers(raid)) {
        const player = clients.get(member.ws);
        sendTo(member.ws, {
            type: "raid-ended",
            partyId: player ? player.partyId || null : null,
            message: message || null
        });
        if (message) partyChat(member.ws, message);
    }
    log(`! Raid ${raid.id} ended`);
}

function leaveRaid(ws) {
    const raid = raidFor(ws);
    if (!raid) return;
    const member = raidMember(raid, ws);
    const player = clients.get(ws);
    if (player) {
        player.raidId = null;
        player.lastRaidEnd = Date.now();
    }
    if (!member || !member.connected) return;
    member.connected = false;
    const remaining = connectedRaidPlayers(raid);
    if (remaining.length === 0) return endRaid(raid);
    if (raid.phase === "select") {
        if (remaining.length < 2) return endRaid(raid, "Raid canceled. Not enough players remain.");
        if (raid.hostId === member.id) raid.hostId = remaining[0].id;
        raidAutoPick(member);
        sendRaid(raid, { type: "raid-player-left", id: member.id, hostId: raid.hostId });
        sendRaidSelectUpdate(raid);
        return checkRaidSelectDone(raid);
    }
    if (raid.hostId === member.id) raid.hostId = remaining[0].id;
    sendRaid(raid, { type: "raid-player-left", id: member.id, hostId: raid.hostId });
}

const RAID_SYNC_SWITCHES = [78, 79, 111];
const RAID_SYNC_VARIABLES = [6, 53];
const RAID_OWNER_SWITCHES = [61];
const RAID_OWNER_VARIABLES = [52];
const RAID_MAX_ACTOR_BYTES = 512 * 1024;
const raidCredits = new Map();

function grantRaidCredit(id, raid) {
    raidCredits.set(id, { raidId: raid.id, troop: raid.troop, until: Date.now() + 2 * 60 * 60 * 1000 });
}

function takeRaidCredit(id, troop) {
    const credit = raidCredits.get(id);
    if (!credit || credit.troop !== troop || credit.until < Date.now()) return false;
    raidCredits.delete(id);
    return true;
}

function gameEntry(table, id) {
    return Number.isInteger(id) && id > 0 && GAME[table][id] ? GAME[table][id] : null;
}

function raidVariable(value) {
    if (typeof value === "string") {
        // Kept untrimmed because the game sometimes stores a single space here.
        return value.slice(0, 80).replace(/[\\\r\n\t]/g, "").replace(CONTROL_CHARS, "").replace(INVISIBLE_CHARS, "").slice(0, 40);
    }
    return num(value, -1e9, 1e12, 0);
}

function raidValues(source, ids, convert) {
    const out = {};
    if (!isObject(source)) return out;
    for (const id of ids) if (has(source, id)) out[id] = convert(source[id]);
    return out;
}

const BAG_TABLES = { item: "Items", weapon: "Weapons", armor: "Armors" };

function raidBag(bag) {
    const out = {};
    if (!isObject(bag)) return out;
    for (const key of Object.keys(bag)) {
        const match = /^(item|weapon|armor):(\d+)$/.exec(key);
        if (!match || !gameEntry(BAG_TABLES[match[1]], Number(match[2]))) continue;
        const amount = int(bag[key], 1, 99999);
        if (amount) out[`${match[1]}:${Number(match[2])}`] = amount;
    }
    return out;
}

function raidBags(raid, bags) {
    const out = {};
    if (!isObject(bags)) return out;
    for (const member of raid.players) if (has(bags, member.id)) out[member.id] = raidBag(bags[member.id]);
    return out;
}

function raidProfile(profile) {
    profile = isObject(profile) ? profile : {};
    const statues = Array.isArray(profile.statues) ? profile.statues.slice(0, GAME.MapInfos.length).map(s => s ? true : null) : [];
    return {
        items: raidBag(profile.items),
        vars: raidValues(profile.vars, RAID_OWNER_VARIABLES, raidVariable),
        sws: raidValues(profile.sws, RAID_OWNER_SWITCHES, Boolean),
        statues,
        night: profile.night === true,
        pet: cleanText(profile.pet, 32)
    };
}

function raidPreviewOf(actorId, preview) {
    const actor = gameEntry("Actors", actorId);
    preview = isObject(preview) ? preview : {};
    let battler = imageName('sv_actors', preview.battler);
    let character = imageName('characters', preview.character);
    let index = int(preview.index, 0, 7);
    if (battler === null) battler = actor.battlerName;
    if (character === null || index === null) {
        character = actor.characterName;
        index = actor.characterIndex;
    }
    return {
        actorId,
        name: cleanText(preview.name, 32) || actor.name,
        level: int(preview.level, 1, actor.maxLevel, 1),
        battler,
        character,
        index
    };
}

function raidEquip(key, equip) {
    const match = /^(weapon|armor):(\d{1,6})$/.exec(key);
    if (!match || !isObject(equip)) return null;
    const base = gameEntry(BAG_TABLES[match[1]], equip.base);
    if (!base) return null;
    const params = Array.isArray(equip.params) && equip.params.length === 8 ? equip.params.map((p, i) => num(p, -9999, 99999, base.params[i])) : base.params.slice();
    const traits = Array.isArray(equip.traits) ? equip.traits.slice(0, 64).filter(isObject).map(t => ({
        code: int(t.code, 1, 100, 0), dataId: int(t.dataId, 0, 10000, 0), value: num(t.value, -10000, 10000, 0)
    })).filter(t => t.code > 0) : base.traits.slice();
    const amplify = {};
    if (isObject(equip.amplify)) {
        for (const id of Object.keys(equip.amplify)) {
            const element = int(id, 1, GAME.System.elements.length - 1);
            const rate = num(equip.amplify[id], -100, 100);
            if (element && rate !== null && String(element) === id) amplify[element] = rate;
        }
    }
    const upgrades = Array.isArray(equip.upgrades) ? equip.upgrades.slice(0, 64).filter(id => id === 0 || gameEntry("Items", id)) : [];
    return {
        base: base.id,
        params,
        traits,
        amplify,
        upgrades,
        weight: num(equip.weight, -10000, 10000, 0),
        name: cleanText(equip.name, 32),
        prefix: cleanText(equip.prefix, 32),
        icon: int(equip.icon, 0, 10000, base.iconIndex),
        boost: int(equip.boost, 0, 1000, 0)
    };
}

function raidRoster(roster) {
    const out = [];
    if (!Array.isArray(roster)) return out;
    for (const entry of roster.slice(0, 4)) {
        if (!isObject(entry) || !isObject(entry.snapshot)) continue;
        const actorId = int(entry.actorId, 1, 4);
        const snapshot = entry.snapshot;
        if (!actorId || !gameEntry("Actors", actorId) || out.some(e => e.actorId === actorId)) continue;
        if (typeof snapshot.actor !== "string" || snapshot.actor.length > RAID_MAX_ACTOR_BYTES) continue;
        const equips = {};
        if (isObject(snapshot.equips)) {
            for (const key of Object.keys(snapshot.equips).slice(0, 32)) {
                const equip = raidEquip(key, snapshot.equips[key]);
                if (equip) equips[key] = equip;
            }
        }
        const preview = raidPreviewOf(actorId, entry.preview);
        out.push({ actorId, preview, snapshot: { preview, actor: snapshot.actor, equips } });
    }
    return out;
}

function raidKey(value) {
    return typeof value === "string" && /^[ae]\d$/.test(value) ? value : null;
}

function raidKeys(value) {
    return Array.isArray(value) ? value.slice(0, 128).map(raidKey).filter(Boolean) : [];
}

// Copies plain JSON data with limits so relayed payloads stay small and predictable.
function plainCopy(value, depth = 0) {
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value === "string") return value.length <= 200 ? value : undefined;
    if (depth > 4 || typeof value !== "object") return undefined;
    if (Array.isArray(value)) {
        if (value.length > 1000) return undefined;
        return value.map(v => {
            const copy = plainCopy(v, depth + 1);
            return copy === undefined ? null : copy;
        });
    }
    const keys = Object.keys(value);
    if (keys.length > 1000) return undefined;
    const out = {};
    for (const key of keys) {
        if (key === "__proto__" || key === "constructor" || key === "prototype" || key.length > 64) continue;
        const copy = plainCopy(value[key], depth + 1);
        if (copy !== undefined) out[key] = copy;
    }
    return out;
}

function plainFields(value) {
    const out = {};
    if (!isObject(value)) return out;
    for (const key of Object.keys(value).slice(0, 500)) {
        if (!/^_?[A-Za-z0-9_$]{1,64}$/.test(key) || key === "__proto__" || key === "constructor" || key === "prototype") continue;
        const copy = plainCopy(value[key], 0);
        if (copy !== undefined) out[key] = copy;
    }
    return out;
}

function raidActionInfo(info) {
    if (!isObject(info) || (info.cls !== "skill" && info.cls !== "item")) return null;
    const entry = gameEntry(info.cls === "skill" ? "Skills" : "Items", info.id);
    if (!entry || (entry.occasion !== 0 && entry.occasion !== 1)) return null;
    const source = isObject(info.data) ? info.data : {};
    const data = {
        _targetIndex: int(source._targetIndex, -1, 9, -1),
        _selectedTargetType: ["ALL ENEMIES", "ALL ALLIES"].includes(source._selectedTargetType) ? source._selectedTargetType : "",
        _forcedSelectedUnit: ["party", "troop"].includes(source._forcedSelectedUnit) ? source._forcedSelectedUnit : false
    };
    return {
        subject: raidKey(info.subject),
        cls: info.cls,
        id: info.id,
        localId: int(info.localId, 1, 1e6, info.id),
        data,
        stored: int(info.stored, 0, 99, 0),
        used: int(info.used, 0, 99, 0)
    };
}

// YEP_BaseTroopEvents appends this troop's pages to every other troop.
const RAID_BASE_TROOP = 48;

function raidPageCount(raid) {
    const troop = gameEntry("Troops", raid.troop);
    const base = gameEntry("Troops", RAID_BASE_TROOP);
    if (!troop) return 0;
    return troop.pages.length + (base && base !== troop ? base.pages.length : 0);
}

const RAID_PHASES = ["start", "turn", "turnEnd"];

// Mirrors BATTLER_FIELDS in js/plugins/RaidBattle.js.
const RAID_BATTLER_FIELDS = new Set([
    "_hp", "_mp", "_tp", "_speed", "_lastTargetIndex", "_selfTurnCount", "_storedBP", "_useBP", "_turnUsedBP",
    "_otbTimesActedThisTurn", "_currentBreakShield", "_permBarrier", "_trueDarkness", "_preMP", "_confirmHp",
    "_assistCount", "_battleCount", "_deathCount", "_killCount", "_totalDamageDealt", "_totalDamageTaken",
    "_totalHealingDealt", "_totalHealingTaken", "_totalMpUsed", "_moveSpeedTerrainTag", "_flashbangUses",
    "_flashbang", "_offensiveStance", "_watchfulGaze", "_intBooks", "_kinetic", "_storms", "_toxicCounter",
    "_adrenaline", "_bide", "_hidden", "_immortalState", "_barrierAltered", "_counterAttack", "_flinched",
    "_analyzed", "_cometCharm", "_buffs", "_buffTurns", "_paramPlus", "_paramLimitMax", "_paramLimitMin",
    "_xparamPlus", "_sparamPlus", "_stateTurns", "_stateCounter", "_stateSteps", "_states", "_freeStateTurn",
    "_rodEquipped", "_baitEquipped", "_svBattlerName", "_lightBreak", "_phase", "_deathTurn",
    "_showWeaknessDisplay", "_noHpGauge", "_plural", "_alteredScreenX", "_alteredScreenY", "_lastStruckSkill",
    "_uncloaked", "_forceFloating", "_forceCollapse", "_crystal", "_noCollapse", "_spriteCanMove", "_hideHpGauge",
    "_struckElements", "_struckItems", "_struckSType", "_struckSkills", "_struckStates", "_title", "_actionMastery",
    "_stateOrigin", "_turnBarrier", "_lastActionHitType", "_battlerDirection", "_motionOverride",
    "_overrideAttackAnimationId", "overrideArmorWeaknesses", "_destroyWeapon", "_battlerName", "_letter",
    "_lastStruckActor", "_lastStruckId", "_svWeaponImageId", "_svAttackMotion", "_svAttackAnimationId",
    "_svIdleMotion", "_equipment"
]);

function raidBattler(fields) {
    const out = {};
    for (const [key, value] of Object.entries(plainFields(fields))) {
        if (RAID_BATTLER_FIELDS.has(key)) out[key] = value;
    }
    return out;
}

function raidSnapshot(raid, snap) {
    if (!isObject(snap) || !Array.isArray(snap.battlers) || !RAID_PHASES.includes(snap.phase)) return null;
    const flags = {};
    if (isObject(snap.flags)) {
        const pages = raidPageCount(raid);
        for (let i = 0; i < pages; i++) {
            if (snap.flags[i] === true) flags[i] = true;
        }
    }
    const forced = Array.isArray(snap.forced) ? snap.forced.slice(0, 32).filter(cmd => isObject(cmd) && cmd.code === 339 && Array.isArray(cmd.parameters) && cmd.parameters.length === 4 && cmd.parameters.every(Number.isInteger))
        .map(cmd => ({ code: 339, indent: 0, parameters: cmd.parameters.slice() })) : null;
    const out = {
        battlers: snap.battlers.slice(0, 12).filter(pair => Array.isArray(pair) && raidKey(pair[0]) && isObject(pair[1])).map(pair => [pair[0], raidBattler(pair[1])]),
        order: raidKeys(snap.order),
        next: raidKeys(snap.next),
        created: !!snap.created,
        subject: raidKey(snap.subject),
        phase: snap.phase,
        entered: !!snap.entered,
        turn: int(snap.turn, 0, 100000, 0),
        flags,
        limit: Array.isArray(snap.limit) ? [num(snap.limit[0], 0, 1e6, 0), num(snap.limit[1], 0, 1e6, 0)] : [0, 0],
        sws: raidValues(snap.sws, RAID_SYNC_SWITCHES, Boolean),
        vars: raidValues(snap.vars, RAID_SYNC_VARIABLES, raidVariable),
        bags: raidBags(raid, snap.bags),
        common: int(snap.common, 0, 10000, 0),
        forced: forced && forced.length ? forced : null
    };
    if (typeof snap.bonus === "string" && (snap.bonus === "" || /^(EXP|Gold|JP) x\d{1,4}$/.test(snap.bonus))) out.bonus = snap.bonus;
    return out;
}

function raidState(raid, data) {
    const epoch = int(data.epoch, 0, 100);
    const seq = int(data.seq, 1, 1e7);
    if (epoch === null || seq === null) return null;
    if (data.kind === "check") {
        const snap = raidSnapshot(raid, data.snap);
        if (!snap) return null;
        let choice = null;
        if (isObject(data.choice)) {
            const page = int(data.choice.page, 0, raidPageCount(raid) - 1);
            if (page !== null) choice = { page };
            else if (data.choice.common === true) choice = { common: true };
        }
        return { type: "raid-state", epoch, seq, kind: "check", snap, choice };
    }
    if (data.kind === "commit") {
        const subject = raidKey(data.subject);
        if (!subject) return null;
        const state = { type: "raid-state", epoch, seq, kind: "commit", subject, info: raidActionInfo(data.info), bags: raidBags(raid, data.bags) };
        if (Array.isArray(data.targets)) {
            state.targets = raidKeys(data.targets);
            state.after = int(data.after, -0x80000000, 0xffffffff, 0);
        }
        return state;
    }
    return null;
}

function handleRaidMessage(ws, player, data) {
    const raid = raidFor(ws);
    if (!raid) return;
    const member = raidMember(raid, ws);
    if (!member || !member.connected) return;
    const host = raidHost(raid);
    const isHost = raid.hostId === member.id;

    switch (data.type) {
        case "raid-roster":
            if (raid.phase !== "select" || member.hasRoster) return;
            member.hasRoster = true;
            member.roster = raidRoster(data.roster);
            member.bag = raidProfile(data.bag);
            if (member.roster.length === 0) member.count = 0;
            checkRaidSelectDone(raid);
            break;
        case "raid-preview":
            if (raid.phase !== "select" || member.picks.length >= member.count) return;
            const preview = raidPreview(member.roster.find(entry => entry.actorId === data.actorId));
            if (preview === member.preview) return;
            member.preview = preview;
            sendRaid(raid, { type: "raid-select-update", players: raidSelectState(raid) }, ws);
            break;
        case "raid-pick": {
            if (raid.phase !== "select" || member.picks.length >= member.count) return;
            const entry = member.roster.find(e => e.actorId === data.actorId);
            if (!entry || member.picks.includes(entry)) return;
            member.picks.push(entry);
            member.preview = null;
            sendRaidSelectUpdate(raid);
            checkRaidSelectDone(raid);
            break;
        }
        case "raid-unpick":
            if (raid.phase !== "select" || member.picks.length === 0) return;
            member.picks.pop();
            sendRaidSelectUpdate(raid);
            break;
        case "raid-select-timeout":
            if (raid.phase !== "select") return;
            raidAutoPick(member);
            sendRaidSelectUpdate(raid);
            checkRaidSelectDone(raid);
            break;
        case "raid-action": {
            if (raid.phase !== "battle" || !host) return;
            const index = int(data.slot, 0, raid.lineup.length - 1);
            const slot = index === null || index !== data.slot ? null : raid.lineup[index];
            const epoch = int(data.epoch, 0, 100);
            const seq = int(data.seq, 1, 1e7);
            if (!slot || slot.ownerId !== member.id || epoch === null || seq === null || isHost) return;
            const info = raidActionInfo(data) || { cls: "skill", id: 0, localId: 0, data: {}, stored: 0, used: 0 };
            // Invalid actions are still forwarded empty so the host can skip the turn instead of waiting forever.
            sendTo(host.ws, { type: "raid-action", ...info, subject: `a${index}`, epoch, seq, slot: index, bag: raidBag(data.bag), from: member.id });
            break;
        }
        case "raid-state": {
            if (raid.phase !== "battle" || !isHost) return;
            const state = raidState(raid, data);
            if (state) sendRaid(raid, state, ws);
            break;
        }
        case "raid-event-ack": {
            if (raid.phase !== "battle" || !host || isHost) return;
            const epoch = int(data.epoch, 0, 100);
            const seq = int(data.seq, 1, 1e7);
            if (epoch === null || seq === null) return;
            sendTo(host.ws, { type: "raid-event-ack", epoch, seq, from: member.id });
            break;
        }
        case "raid-battle-end":
            if (raid.phase !== "battle" || !isHost) return;
            endRaid(raid);
            break;
    }
}

// Guilds

const GUILD_DATA_FILE = path.join(STORE_DIR, 'guilds.json');
const MAX_GUILD_SIZE = 10;
const GUILD_NAME_MAX = 24;
const GUILD_TAG_MAX = 6;
const GUILD_TAG_LEVEL = 5;
const GUILD_MOTD_LEVEL = 3;
const GUILD_MOTD_MAX = 80;
const GUILD_DESC_LEVEL = 2;
const GUILD_DESC_MAX = 80;
const GUILD_OVERHEAD_LEVEL = 8;
const GUILD_BRACKET_LEVEL = 12;
const GUILD_KICK_COOLDOWN = 10 * 60 * 1000;
const GUILD_PARTY_BONUS = 0.1;
const GUILD_PARTY_BONUS_MAX = 0.3;
const GUILD_PARTY_UPGRADE_LEVEL = 16;
const GUILD_PARTY_UPGRADE = 0.05;
const GUILD_OFFICER_SLOTS = { 4: 2, 9: 1, 13: 1, 17: 1 };
const GUILD_BIT_RATES = { 6: 2, 11: 2, 14: 2, 19: 4 };
const GUILD_TAG_BRACKETS = {
    square: "[]",
    angle: "<>",
    curly: "{}",
    round: "()",
    pipe: "||"
};
const GUILD_DEFAULT_ICON = 163;
const GUILD_ICON_COUNT = 2320;
const GUILD_RENOWN = [
    0, 10000, 30000, 70000, 140000,
    250000, 400000, 600000, 900000, 1300000,
    1850000, 2600000, 3600000, 5000000, 7000000,
    9800000, 13500000, 18500000, 25000000, 34000000
];
const GUILD_TAG_COLORS = {
    gray: { level: 5, color: "#c8c8c8" },
    white: { level: 7, color: "#ffffff" },
    yellow: { level: 7, color: "#ffe34d" },
    teal: { level: 10, color: "#2ec4b6" },
    brown: { level: 10, color: "#a86b3c" },
    blue: { level: 15, color: "#4d8dff" },
    red: { level: 15, color: "#ff4d4d" },
    green: { level: 15, color: "#3dcc5a" },
    orange: { level: 18, color: "#ff9a2e" },
    purple: { level: 18, color: "#b266ff" },
    black: { level: 20, color: "#000000" }
};

let guilds = [];
let guildInvites = [];
let nextGuildId = 1;

function loadGuilds() {
    if (!fs.existsSync(GUILD_DATA_FILE)) return;
    try {
        const saved = JSON.parse(fs.readFileSync(GUILD_DATA_FILE, 'utf8'));
        guilds = Array.isArray(saved.guilds) ? saved.guilds : [];
        // Invites only last while the invited player is on the map they were invited on.
        guildInvites = [];
        nextGuildId = guilds.reduce((max, g) => Math.max(max, Number(g.id) + 1 || 1), Number(saved.nextGuildId) || 1);
        guilds.forEach(guild => {
            normalizeGuildTagColor(guild);
            guild.contributions = Object.assign(Object.create(null), guild.contributions);
            for (const member of guild.members) {
                if (member.contribution) guild.contributions[member.id] = member.contribution;
            }
        });
        console.log(`! Loaded ${guilds.length} guild${guilds.length === 1 ? "" : "s"}`);
    } catch (err) {
        // Refuse to start rather than overwrite data that failed to load.
        console.error(`! Could not read ${GUILD_DATA_FILE}: ${err.message}`);
        process.exit(1);
    }
}

function saveGuilds() {
    queueSave('guilds.json', () => ({ nextGuildId, guilds }));
}

function guildKey(id) {
    return typeof id === "string" || typeof id === "number" ? String(id) : "";
}

function guildLevel(renown) {
    let level = 1;
    for (let i = 1; i < GUILD_RENOWN.length; i++) {
        if (renown >= GUILD_RENOWN[i]) level = i + 1;
    }
    return level;
}

function guildPartyBonus(guild, player) {
    const party = player.partyId != null && findPartyById(player.partyId);
    if (!party) return 0;
    const key = guildKey(player.id);
    const mates = new Set();
    for (const memberWS of party.members) {
        const other = clients.get(memberWS);
        const otherKey = other ? guildKey(other.id) : "";
        if (otherKey && otherKey !== key && guild.members.some(m => m.id === otherKey)) mates.add(otherKey);
    }
    const upgraded = guildLevel(guild.renown) >= GUILD_PARTY_UPGRADE_LEVEL;
    const bonus = GUILD_PARTY_BONUS + (upgraded ? GUILD_PARTY_UPGRADE : 0);
    const max = GUILD_PARTY_BONUS_MAX * (bonus / GUILD_PARTY_BONUS);
    return Math.min(max, mates.size * bonus);
}

function guildUnlockTotal(table, level) {
    return Object.keys(table).reduce((sum, at) => sum + (level >= Number(at) ? table[at] : 0), 0);
}

function guildOfficerLimit(guild) {
    return guildUnlockTotal(GUILD_OFFICER_SLOTS, guildLevel(guild.renown));
}

function guildTagBrackets(guild) {
    return guildLevel(guild.renown) >= GUILD_BRACKET_LEVEL && Object.prototype.hasOwnProperty.call(GUILD_TAG_BRACKETS, guild.tagBrackets)
        ? guild.tagBrackets : "square";
}

function guildMemberLocation(playerId) {
    const player = findOnlinePlayer(playerId);
    if (!player || typeof player.mapName !== "string") return "";
    return player.mapName.replace(/\\+[a-z]+(\[[^\]]*\])?/gi, "").trim().slice(0, 60);
}

function isGuildFull(guild) {
    return guild.members.length >= MAX_GUILD_SIZE;
}

function guildTagColorInfo(name) {
    return has(GUILD_TAG_COLORS, name) ? GUILD_TAG_COLORS[name] : null;
}

function isValidGuildIcon(icon) {
    return Number.isInteger(icon) && icon > 0 && icon < GUILD_ICON_COUNT;
}

function normalizeGuildTagColor(guild) {
    const info = guildTagColorInfo(guild.tagColor);
    if (!info || guildLevel(guild.renown) < info.level) guild.tagColor = "gray";
}

function findGuildById(guildId) {
    return guilds.find(g => g.id === guildId) || null;
}

function guildOf(playerId) {
    const key = guildKey(playerId);
    if (!key) return null;
    return guilds.find(g => g.members.some(m => m.id === key)) || null;
}

function guildSockets(playerId) {
    const key = guildKey(playerId);
    const sockets = [];
    for (const [ws, player] of clients.entries()) {
        if (guildKey(player.id) === key && ws.readyState === WebSocket.OPEN) sockets.push(ws);
    }
    return sockets;
}

function findOnlinePlayer(playerId) {
    const key = guildKey(playerId);
    for (const [ws, player] of clients.entries()) {
        if (guildKey(player.id) === key && ws.readyState === WebSocket.OPEN) return player;
    }
    return null;
}

function sendToPlayerId(playerId, data) {
    for (const ws of guildSockets(playerId)) sendTo(ws, data);
}

function sendToGuild(guild, data, exclude = []) {
    if (!guild) return;
    const members = new Set(guild.members.map(m => m.id));
    const payload = JSON.stringify(data);
    for (const [ws, player] of clients.entries()) {
        if (members.has(guildKey(player.id)) && ws.readyState === WebSocket.OPEN && !exclude.includes(ws)) {
            ws.send(payload);
        }
    }
}

function activeGuildTag(guild) {
    if (!guild || !guild.tag || guildLevel(guild.renown) < GUILD_TAG_LEVEL) return null;
    const info = guildTagColorInfo(guild.tagColor);
    const color = info && guildLevel(guild.renown) >= info.level ? info.color : GUILD_TAG_COLORS.gray.color;
    return { text: guild.tag, color, brackets: GUILD_TAG_BRACKETS[guildTagBrackets(guild)] };
}

function memberGuildTag(guild, playerId) {
    const tag = activeGuildTag(guild);
    if (!tag) return null;
    const key = guildKey(playerId);
    const member = guild.members.find(m => m.id === key);
    return member && !member.hideTag ? tag : null;
}

function overheadGuildTag(playerId) {
    const guild = guildOf(playerId);
    if (!guild || guildLevel(guild.renown) < GUILD_OVERHEAD_LEVEL) return null;
    return memberGuildTag(guild, playerId);
}

function syncOverheadGuildTag(playerId) {
    for (const ws of guildSockets(playerId)) {
        const player = clients.get(ws);
        const tag = overheadGuildTag(playerId);
        if (JSON.stringify(player.guildTag || null) === JSON.stringify(tag)) continue;
        player.guildTag = tag;
        broadcast({ type: "guild-overhead", id: player.id, tag }, [ws]);
    }
}

function guildSummary(guild) {
    return {
        id: guild.id,
        name: guild.name,
        icon: isValidGuildIcon(guild.icon) ? guild.icon : GUILD_DEFAULT_ICON,
        private: !!guild.private,
        level: guildLevel(guild.renown),
        renown: guild.renown,
        memberCount: guild.members.length,
        maxMembers: MAX_GUILD_SIZE,
        tag: activeGuildTag(guild),
        description: guildLevel(guild.renown) >= GUILD_DESC_LEVEL ? guild.description || "" : ""
    };
}

function guildRenownUnlocks(level) {
    const unlocks = [];
    const percent = rate => Math.round(rate * 100);
    if (level === 1) unlocks.push({ text: `+${percent(GUILD_PARTY_BONUS)}% Renown per Guild Member in Raid Party` });
    if (level === GUILD_DESC_LEVEL) unlocks.push({ text: "Guild Description" });
    if (level === GUILD_MOTD_LEVEL) unlocks.push({ text: "Guild MOTD" });
    if (GUILD_OFFICER_SLOTS[level]) {
        const slots = GUILD_OFFICER_SLOTS[level];
        unlocks.push({ text: `+${slots} Officer Slot${slots === 1 ? "" : "s"}` });
    }
    if (level === GUILD_TAG_LEVEL) unlocks.push({ text: "Guild Tags" });
    if (GUILD_BIT_RATES[level]) unlocks.push({ text: `+${GUILD_BIT_RATES[level]}% Bit Rate` });
    if (level === GUILD_OVERHEAD_LEVEL) unlocks.push({ text: "Overhead Tag" });
    if (level === GUILD_BRACKET_LEVEL) unlocks.push({ text: "Tag Brackets" });
    if (level === GUILD_PARTY_UPGRADE_LEVEL) unlocks.push({ text: `+${percent(GUILD_PARTY_UPGRADE)}% Renown per Guild Member in Raid Party` });
    const colors = Object.keys(GUILD_TAG_COLORS).filter(name => GUILD_TAG_COLORS[name].level === level);
    if (colors.length) {
        const names = colors.map(name => ({ text: name.charAt(0).toUpperCase() + name.slice(1), color: GUILD_TAG_COLORS[name].color }));
        if (level !== GUILD_TAG_LEVEL) unlocks.push({ text: `Tag Color${colors.length === 1 ? "" : "s"}: `, colors: names });
    }
    return unlocks;
}

const GUILD_RENOWN_PATH = GUILD_RENOWN.map((renown, i) => ({ level: i + 1, renown, unlocks: guildRenownUnlocks(i + 1) }));

function guildDetail(guild) {
    if (!guild) return null;
    const level = guildLevel(guild.renown);
    return {
        ...guildSummary(guild),
        leaderId: guild.leaderId,
        createdAt: guild.createdAt,
        levelStart: GUILD_RENOWN[level - 1],
        levelEnd: level < GUILD_RENOWN.length ? GUILD_RENOWN[level] : null,
        renownPath: GUILD_RENOWN_PATH,
        descLevel: GUILD_DESC_LEVEL,
        officerLimit: guildUnlockTotal(GUILD_OFFICER_SLOTS, level),
        bitRate: guildUnlockTotal(GUILD_BIT_RATES, level),
        bracketLevel: GUILD_BRACKET_LEVEL,
        tagBrackets: guildTagBrackets(guild),
        bracketStyles: Object.keys(GUILD_TAG_BRACKETS).map(name => ({ name, brackets: GUILD_TAG_BRACKETS[name] })),
        motdLevel: GUILD_MOTD_LEVEL,
        motd: guild.motd || "",
        tagLevel: GUILD_TAG_LEVEL,
        tagText: guild.tag || "",
        tagColor: guild.tagColor || "gray",
        allTagColors: Object.keys(GUILD_TAG_COLORS)
            .map(name => ({ name, color: GUILD_TAG_COLORS[name].color, level: GUILD_TAG_COLORS[name].level })),
        tagColors: Object.keys(GUILD_TAG_COLORS)
            .filter(name => level >= GUILD_TAG_COLORS[name].level)
            .map(name => ({ name, color: GUILD_TAG_COLORS[name].color })),
        members: guild.members.map(m => ({
            id: m.id,
            name: m.name,
            contribution: m.contribution || 0,
            hideTag: !!m.hideTag,
            lastSeen: m.lastSeen || null,
            location: guildMemberLocation(m.id),
            online: guildSockets(m.id).length > 0,
            leader: m.id === guild.leaderId,
            officer: !!m.officer && m.id !== guild.leaderId
        })).sort((a, b) => b.contribution - a.contribution)
    };
}

function invitesFor(playerId) {
    const key = guildKey(playerId);
    return guildInvites
        .filter(invite => invite.targetId === key && findGuildById(invite.guildId))
        .map(invite => ({ ...guildSummary(findGuildById(invite.guildId)), from: invite.fromName }));
}

function guildState(playerId) {
    return { type: "guild-update", guild: guildDetail(guildOf(playerId)), invites: invitesFor(playerId) };
}

function sendGuildState(playerId) {
    const sockets = guildSockets(playerId);
    if (sockets.length === 0) return;
    const state = guildState(playerId);
    for (const ws of sockets) sendTo(ws, state);
    syncOverheadGuildTag(playerId);
}

function sendGuildUpdate(guild) {
    for (const member of guild.members) sendGuildState(member.id);
}

function guildNotice(message) {
    return { type: "message", channel: "guild", message: `[GUILD] ${message}`, time: Date.now() };
}

function notifyGuild(guild, message, exclude) {
    sendToGuild(guild, guildNotice(message), exclude);
}

function dropGuildInvites(playerId) {
    const key = guildKey(playerId);
    const before = guildInvites.length;
    guildInvites = guildInvites.filter(invite => invite.targetId !== key);
    return guildInvites.length !== before;
}

function expireGuildInvites(player) {
    const key = guildKey(player.id);
    const before = guildInvites.length;
    guildInvites = guildInvites.filter(invite => invite.targetId !== key || invite.mapId === player.mapId);
    if (guildInvites.length !== before) sendGuildState(key);
}

function guildKickCooldown(guild, playerId) {
    if (!guild.kicked) return 0;
    const now = Date.now();
    for (const id of Object.keys(guild.kicked)) {
        if (guild.kicked[id] <= now) delete guild.kicked[id];
    }
    const until = guild.kicked[guildKey(playerId)] || 0;
    if (Object.keys(guild.kicked).length === 0) delete guild.kicked;
    return Math.max(0, until - now);
}

function guildCooldownText(ms) {
    const minutes = Math.ceil(ms / 60000);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function validateGuildName(value, guild) {
    const name = censorText(cleanText(value, GUILD_NAME_MAX)).trim();
    if (!name) return { error: "Guild name cannot be empty." };
    if (guilds.some(g => g !== guild && g.name.toLowerCase() === name.toLowerCase())) {
        return { error: "That guild name is already taken." };
    }
    return { name };
}

function validateGuildTag(value, guild) {
    const tag = censorText(cleanText(typeof value === "string" ? value.slice(0, 100).replace(/[\[\]<>{}()|]/g, "") : "", GUILD_TAG_MAX)).trim();
    if (!tag) return { error: "Guild tag cannot be empty." };
    if (guilds.some(g => g !== guild && g.tag && g.tag.toLowerCase() === tag.toLowerCase())) {
        return { error: "That guild tag is already taken." };
    }
    return { tag };
}

function newGuildMember(player) {
    const now = Date.now();
    return { id: guildKey(player.id), name: String(player.name || "Unknown"), contribution: 0, joinedAt: now, lastSeen: now };
}

function guildContributions(guild) {
    if (!guild.contributions) guild.contributions = Object.create(null);
    return guild.contributions;
}

function addGuildMember(guild, player) {
    const member = newGuildMember(player);
    member.contribution = guildContributions(guild)[member.id] || 0;
    guild.members.push(member);
    if (guild.kicked) delete guild.kicked[guildKey(player.id)];
    dropGuildInvites(player.id);
    saveGuilds();
    sendGuildUpdate(guild);
    notifyGuild(guild, `${player.name} joined the guild.`);
    log(`+ ${player.name} joined guild "${guild.name}"`);
}

function removeGuildMember(guild, memberId) {
    guild.members = guild.members.filter(m => m.id !== memberId);
    saveGuilds();
    sendGuildUpdate(guild);
    sendGuildState(memberId);
}

function registerGuildPlayer(ws, player, isNew) {
    const key = guildKey(player.id);
    if (!key) return;
    const guild = guildOf(key);
    if (guild) {
        const member = guild.members.find(m => m.id === key);
        const name = String(player.name || "");
        const renamed = !!name && member.name !== name;
        if (renamed) member.name = name;
        if (isNew) member.lastSeen = Date.now();
        if (renamed || isNew) saveGuilds();
    }
    const location = guild ? guildMemberLocation(key) : "";
    const moved = ws._guildLocation !== location;
    ws._guildLocation = location;
    if (!isNew) {
        expireGuildInvites(player);
        if (guild && moved) sendGuildUpdate(guild);
        return;
    }
    if (guild) {
        sendGuildUpdate(guild);
        if (guild.motd && guildLevel(guild.renown) >= GUILD_MOTD_LEVEL) sendTo(ws, guildNotice(guild.motd));
    } else sendTo(ws, guildState(key));
}

const DEBUG_MAPS = [1, 165]; // Developer Room, Tester Tower
const RELIC_WOODS_ARENA = 177;
const MAX_EXR = 3;
const RENOWN_INTERVAL = 1500;
const GUILD_CREATE_COOLDOWN = 10 * 60 * 1000;
const GUILD_REINVITE_COOLDOWN = 2 * 60 * 1000;

function debugPlayer(ws, player) {
    return !DEV_MODE && (ws.identity.debug || DEBUG_MAPS.includes(player.mapId));
}

const renownStrikes = new Map();

function rejectRenown(player, reason) {
    const now = Date.now();
    let strike = renownStrikes.get(player.id);
    if (!strike || now - strike.since > 10 * 60 * 1000) {
        strike = { count: 0, since: now };
        renownStrikes.set(player.id, strike);
    }
    strike.count++;
    if (strike.count === 3 || strike.count % 10 === 0) {
        log(`[RENOWN] Rejected ${strike.count} Renown submissions from ${player.name} (${player.id}). Latest: ${reason}`);
    }
    return 0;
}

function computeRenown(ws, player, data) {
    if (debugPlayer(ws, player)) return 0;
    const troop = gameEntry("Troops", data.troop);
    if (!troop || !Array.isArray(data.enemies) || data.enemies.length === 0 || data.enemies.length > troop.members.length) {
        return rejectRenown(player, "invalid troop or enemy list");
    }
    const remaining = troop.members.map(m => m.enemyId);
    let exp = 0;
    for (const id of data.enemies) {
        const index = remaining.indexOf(id);
        const enemy = gameEntry("Enemies", id);
        if (index < 0 || !enemy) return rejectRenown(player, `enemy ${id} is not in troop ${troop.id}`);
        remaining.splice(index, 1);
        exp += Math.max(0, Number(enemy.exp) || 0);
    }
    const exr = num(data.exr, 0, 1e9);
    if (exr === null) return rejectRenown(player, "invalid EXR");
    if (exr > MAX_EXR) rejectRenown(player, `EXR ${exr.toFixed(2)} above ${MAX_EXR.toFixed(2)}`);
    const amount = Math.round(exp * Math.min(exr, MAX_EXR));
    if (amount <= 0) return 0;
    const cooldown = `renown:${player.id}`;
    if (onCooldown(cooldown)) return rejectRenown(player, "submitted too quickly");
    const isRaid = Object.values(lobbies).some(lobby => lobby.troop === troop.id);
    if (isRaid && !takeRaidCredit(player.id, troop.id)) {
        const soloArena = troop.id === lobbies.laeryidyean_ex.troop && player.mapId === RELIC_WOODS_ARENA;
        if (!soloArena) return rejectRenown(player, `no raid participation for troop ${troop.id}`);
    }
    setCooldown(cooldown, RENOWN_INTERVAL);
    return amount;
}

function disbandGuild(guild) {
    guilds = guilds.filter(g => g !== guild);
    const invited = guildInvites.filter(i => i.guildId === guild.id).map(i => i.targetId);
    guildInvites = guildInvites.filter(i => i.guildId !== guild.id);
    saveGuilds();
    for (const member of guild.members) {
        sendGuildState(member.id);
        sendToPlayerId(member.id, guildNotice(`${guild.name} has been disbanded.`));
    }
    invited.forEach(sendGuildState);
}

function handleGuildMessage(ws, player, data) {
    const requestId = int(data.requestId, 0, 1e9, 0);
    const reply = (success, extra) => sendTo(ws, { type: data.type, requestId, success, ...extra });
    const fail = message => reply(false, { message });

    if (data.type === "guild-tags") {
        if (!player && !allow(`ip:${ws.ip}`, "lookup", 30, 60000)) return fail("Too many requests. Try again shortly.");
        const ids = Array.isArray(data.ids) ? data.ids.slice(0, 500) : [];
        const tags = Object.create(null);
        for (const id of ids) {
            if (!validId(id)) continue;
            const tag = memberGuildTag(guildOf(id), id);
            if (tag) tags[id] = tag;
        }
        return reply(true, { tags });
    }

    const key = player ? guildKey(player.id) : "";
    if (!key) return fail("You are not connected.");
    if (data.type !== "guild-renown" && !allow(key, "guild", 30, 10000)) return fail("You're doing that too quickly. Try again shortly.");

    const guild = guildOf(key);
    const isLeader = !!guild && guild.leaderId === key;

    switch (data.type) {
        case "guild-get":
            sendTo(ws, guildState(key));
            return reply(true);

        case "guild-list":
            return reply(true, {
                guilds: guilds.filter(g => !g.private).map(guildSummary)
            });

        case "guild-leaderboard": {
            const ranked = guilds.slice().sort((a, b) =>
                (b.renown - a.renown) || ((a.renownAt || a.createdAt) - (b.renownAt || b.createdAt)) || (a.id - b.id));
            return reply(true, { guilds: ranked.map(guildSummary) });
        }

        case "guild-check-name": {
            if (guild) return fail("You are already in a guild.");
            const wait = onCooldown(`create:${key}`);
            if (wait) return fail(`You recently created a guild. Try again in ${guildCooldownText(wait)}.`);
            const result = validateGuildName(data.name, null);
            if (result.error) return fail(result.error);
            return reply(true, { name: result.name });
        }

        case "guild-create": {
            if (guild) return fail("You are already in a guild.");
            const wait = onCooldown(`create:${key}`);
            if (wait) return fail(`You recently created a guild. Try again in ${guildCooldownText(wait)}.`);
            const result = validateGuildName(data.name, null);
            if (result.error) return fail(result.error);
            setCooldown(`create:${key}`, GUILD_CREATE_COOLDOWN);
            const now = Date.now();
            const created = {
                id: nextGuildId++,
                name: result.name,
                icon: GUILD_DEFAULT_ICON,
                leaderId: key,
                private: data.private === true,
                tag: "",
                tagColor: "gray",
                renown: 0,
                renownAt: now,
                createdAt: now,
                members: [newGuildMember(player)],
                contributions: Object.create(null)
            };
            guilds.push(created);
            dropGuildInvites(key);
            saveGuilds();
            sendGuildUpdate(created);
            log(`+ ${player.name} created guild "${created.name}"`);
            return reply(true);
        }

        case "guild-join": {
            if (guild) return fail("You are already in a guild.");
            const target = findGuildById(data.guildId);
            if (!target) return fail("That guild no longer exists.");
            if (target.private) return fail("That guild is invite-only.");
            const cooldown = guildKickCooldown(target, key);
            if (cooldown) return fail(`You were recently kicked from that guild. Try again in ${guildCooldownText(cooldown)}.`);
            if (isGuildFull(target)) return fail("That guild is full.");
            addGuildMember(target, player);
            return reply(true);
        }

        case "guild-invite-accept": {
            if (guild) return fail("You are already in a guild.");
            const invite = guildInvites.find(i => i.targetId === key && i.guildId === data.guildId);
            const target = invite && findGuildById(invite.guildId);
            if (!target) return fail("That invite is no longer available.");
            if (isGuildFull(target)) return fail("That guild is full.");
            addGuildMember(target, player);
            return reply(true);
        }

        case "guild-invite-decline":
            if (guildInvites.some(i => i.targetId === key && i.guildId === data.guildId)) {
                setCooldown(`reinvite:${data.guildId}:${key}`, GUILD_REINVITE_COOLDOWN);
            }
            guildInvites = guildInvites.filter(i => !(i.targetId === key && i.guildId === data.guildId));
            sendGuildState(key);
            return reply(true);

        case "guild-renown": {
            if (!guild) return;
            let amount = computeRenown(ws, player, data);
            if (!Number.isFinite(amount) || amount <= 0) return;
            amount = Math.round(amount * (1 + guildPartyBonus(guild, player)));
            if (amount > Number.MAX_SAFE_INTEGER - guild.renown) return;
            const before = guildLevel(guild.renown);
            const member = guild.members.find(m => m.id === key);
            member.contribution = (member.contribution || 0) + amount;
            guildContributions(guild)[key] = member.contribution;
            member.lastSeen = Date.now();
            guild.renown += amount;
            guild.renownAt = Date.now();
            normalizeGuildTagColor(guild);
            saveGuilds();
            const after = guildLevel(guild.renown);
            if (after > before) {
                let notice = `${guild.name} reached Renown ${after}!`;
                const crossed = level => level > before && level <= after;
                const unlocked = [];
                for (let level = before + 1; level <= after; level++) {
                    for (const unlock of guildRenownUnlocks(level)) {
                        unlocked.push(unlock.text + (unlock.colors || []).map(c => c.text).join(", "));
                    }
                }
                if (unlocked.length) notice += ` Unlocked: ${unlocked.join("; ")}!`;
                notifyGuild(guild, notice);
            }
            sendGuildUpdate(guild);
            return;
        }
    }

    if (!guild) return fail("You are not in a guild.");

    switch (data.type) {
        case "guild-invite-candidates": {
            const seen = new Set();
            const candidates = [];
            for (const [otherWS, other] of clients.entries()) {
                const otherKey = guildKey(other.id);
                if (otherWS === ws || !otherKey || otherKey === key || seen.has(otherKey)) continue;
                if (other.mapId !== player.mapId || guildOf(otherKey)) continue;
                seen.add(otherKey);
                candidates.push({
                    id: otherKey,
                    name: String(other.name || "Unknown"),
                    invited: guildInvites.some(i => i.targetId === otherKey && i.guildId === guild.id)
                });
            }
            return reply(true, { players: candidates });
        }

        case "guild-invite": {
            const targetKey = guildKey(data.playerId);
            if (guildOf(targetKey)) return fail("That player is already in a guild.");
            const target = findOnlinePlayer(targetKey);
            if (!target || target.mapId !== player.mapId) return fail("That player is no longer on this map.");
            if (isGuildFull(guild)) return fail("Your guild is full.");
            if (guildInvites.some(i => i.targetId === targetKey && i.guildId === guild.id)) {
                return fail("That player has already been invited.");
            }
            const cooldown = isLeader ? 0 : guildKickCooldown(guild, targetKey);
            if (cooldown) return fail(`That player was recently kicked. You can invite them in ${guildCooldownText(cooldown)}.`);
            const declined = onCooldown(`reinvite:${guild.id}:${targetKey}`);
            if (declined) return fail(`That player recently declined an invite. Try again in ${guildCooldownText(declined)}.`);
            if (!allow(key, "invite", 5, 60000)) return fail("You're sending invites too quickly. Try again in a minute.");
            guildInvites.push({ guildId: guild.id, targetId: targetKey, fromId: key, fromName: String(player.name), mapId: target.mapId, createdAt: Date.now() });
            sendGuildState(targetKey);
            sendToPlayerId(targetKey, {
                type: "message",
                message: `[GUILD] ${player.name} invited you to join ${guild.name}. Use /guild to respond.`,
                time: Date.now()
            });
            return reply(true, { message: `Invited ${target.name}.` });
        }

        case "guild-tag-visibility": {
            if (guildLevel(guild.renown) < GUILD_TAG_LEVEL) return fail(`Guild tags unlock at Renown ${GUILD_TAG_LEVEL}.`);
            const member = guild.members.find(m => m.id === key);
            member.hideTag = !data.visible;
            saveGuilds();
            sendGuildState(key);
            return reply(true);
        }

        case "guild-leave": {
            if (isLeader) {
                return fail(guild.members.length > 1
                    ? "Transfer leadership to another member before leaving."
                    : "You are the only member. Disband the guild to leave it.");
            }
            removeGuildMember(guild, key);
            notifyGuild(guild, `${player.name} left the guild.`);
            log(`- ${player.name} left guild "${guild.name}"`);
            return reply(true, { message: `You left ${guild.name}.` });
        }
    }

    const self = guild.members.find(m => m.id === key);
    const isOfficer = !!self.officer;
    if (!isLeader && !isOfficer) return fail("Only the guild leader can do that.");

    switch (data.type) {
        case "guild-motd":
            if (guildLevel(guild.renown) < GUILD_MOTD_LEVEL) return fail(`Guild MOTD unlocks at Renown ${GUILD_MOTD_LEVEL}.`);
            guild.motd = censorText(cleanText(data.motd, GUILD_MOTD_MAX)).trim();
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-description":
            if (guildLevel(guild.renown) < GUILD_DESC_LEVEL) return fail(`Guild descriptions unlock at Renown ${GUILD_DESC_LEVEL}.`);
            guild.description = censorText(cleanText(data.description, GUILD_DESC_MAX)).trim();
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-kick": {
            const target = guild.members.find(m => m.id === guildKey(data.playerId));
            if (!target || target.id === key) return fail("Choose another guild member.");
            if (!isLeader && (target.id === guild.leaderId || target.officer)) return fail("Officers can only kick regular members.");
            guildKickCooldown(guild, target.id);
            if (!guild.kicked) guild.kicked = {};
            guild.kicked[target.id] = Date.now() + GUILD_KICK_COOLDOWN;
            removeGuildMember(guild, target.id);
            sendToPlayerId(target.id, guildNotice(`You were kicked from ${guild.name}.`));
            notifyGuild(guild, `${target.name} was kicked from the guild.`);
            log(`- ${target.name} was kicked from guild "${guild.name}"`);
            return reply(true);
        }
    }

    if (!isLeader) return fail("Only the guild leader can do that.");

    switch (data.type) {
        case "guild-rename": {
            const result = validateGuildName(data.name, guild);
            if (result.error) return fail(result.error);
            if (!allow(key, "rename", 5, 60000)) return fail("You're renaming things too quickly. Try again in a minute.");
            guild.name = result.name;
            saveGuilds();
            sendGuildUpdate(guild);
            notifyGuild(guild, `Guild renamed to ${guild.name}.`);
            return reply(true);
        }

        case "guild-icon":
            if (!isValidGuildIcon(data.icon)) return fail("That item has no icon that can be used.");
            guild.icon = data.icon;
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-officer": {
            const target = guild.members.find(m => m.id === guildKey(data.playerId));
            if (!target || target.id === key) return fail("Choose another guild member.");
            const promote = !!data.officer;
            if (promote === !!target.officer) return fail(promote ? "That member is already an officer." : "That member is not an officer.");
            if (promote && guild.members.filter(m => m.officer).length >= guildOfficerLimit(guild)) return fail("No officer slots are available.");
            if (promote) target.officer = true;
            else delete target.officer;
            saveGuilds();
            sendGuildUpdate(guild);
            notifyGuild(guild, promote ? `${target.name} is now an officer.` : `${target.name} is no longer an officer.`);
            return reply(true);
        }

        case "guild-privacy":
            guild.private = !!data.private;
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-tag": {
            if (guildLevel(guild.renown) < GUILD_TAG_LEVEL) return fail(`Guild tags unlock at Renown ${GUILD_TAG_LEVEL}.`);
            const result = validateGuildTag(data.tag, guild);
            if (result.error) return fail(result.error);
            if (!allow(key, "rename", 5, 60000)) return fail("You're renaming things too quickly. Try again in a minute.");
            guild.tag = result.tag;
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);
        }

        case "guild-tag-color": {
            const info = guildTagColorInfo(data.color);
            if (!info || guildLevel(guild.renown) < info.level) return fail("That tag color is not unlocked.");
            guild.tagColor = data.color;
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);
        }

        case "guild-tag-brackets":
            if (guildLevel(guild.renown) < GUILD_BRACKET_LEVEL) return fail(`Tag brackets unlock at Renown ${GUILD_BRACKET_LEVEL}.`);
            if (!has(GUILD_TAG_BRACKETS, data.brackets)) return fail("That bracket style is not available.");
            guild.tagBrackets = data.brackets;
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-transfer": {
            const target = guild.members.find(m => m.id === guildKey(data.playerId));
            if (!target || target.id === key) return fail("Choose another guild member.");
            guild.leaderId = target.id;
            delete target.officer;
            saveGuilds();
            sendGuildUpdate(guild);
            notifyGuild(guild, `${target.name} is now the guild leader.`);
            return reply(true);
        }

        case "guild-disband": {
            disbandGuild(guild);
            log(`- ${player.name} disbanded guild "${guild.name}"`);
            return reply(true);
        }
    }

    fail("Unknown guild action.");
}

loadGuilds();

// Leaderboards

const LEADERBOARDS = ["Bits Collected", "Damage Dealt", "Enemies Defeated", "Playtime", "Fish Caught", "Potatoes Peeled"];
const LEADERBOARD_SIZE = 50;
// Increases above this between two of a player's submissions are logged for review.
const LEADERBOARD_JUMPS = {
    "Bits Collected": 1000000,
    "Damage Dealt": 10000000,
    "Enemies Defeated": 5000,
    "Playtime": 24 * 60 * 60,
    "Fish Caught": 2000,
    "Potatoes Peeled": 1e12
};
const leaderboards = {};
{
    const saved = readStore("leaderboards.json", {});
    for (const board of LEADERBOARDS) {
        leaderboards[board] = Object.assign(Object.create(null), isObject(saved[board]) ? saved[board] : {});
    }
}

function saveLeaderboards() {
    queueSave("leaderboards.json", () => leaderboards);
}

function publicLeaderboards() {
    const boards = {};
    const tags = Object.create(null);
    for (const board of LEADERBOARDS) {
        boards[board] = Object.keys(leaderboards[board])
            .filter(id => !bans[id] || (bans[id].until && bans[id].until <= Date.now()))
            .map(id => [id, leaderboards[board][id].name, leaderboards[board][id].value])
            .sort((a, b) => b[2] - a[2])
            .slice(0, LEADERBOARD_SIZE);
        for (const [id] of boards[board]) {
            if (tags[id]) continue;
            const tag = memberGuildTag(guildOf(id), id);
            if (tag) tags[id] = tag;
        }
    }
    return { boards, tags };
}

function submitLeaderboards(ws, player, scores) {
    if (debugPlayer(ws, player) || !isObject(scores)) return 0;
    let updated = 0;
    for (const board of LEADERBOARDS) {
        if (!has(scores, board)) continue;
        const value = scores[board];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
        const current = leaderboards[board][player.id];
        if (current && value <= current.value) {
            if (current.name !== player.name) {
                current.name = player.name;
                updated++;
            }
            continue;
        }
        if (value === 0) continue;
        if (current && value - current.value > LEADERBOARD_JUMPS[board]) {
            log(`[LEADERBOARD] Large jump on ${board} by ${player.name} (${player.id}): ${current.value} -> ${value}`);
        }
        leaderboards[board][player.id] = { name: player.name, value, at: Date.now() };
        updated++;
    }
    if (updated) saveLeaderboards();
    return updated;
}

function handleLeaderboardMessage(ws, player, data) {
    const requestId = int(data.requestId, 0, 1e9, 0);
    const reply = (success, extra) => sendTo(ws, { type: data.type, requestId, success, ...extra });
    if (data.type === "leaderboard-get") {
        const owner = player ? player.id : `ip:${ws.ip}`;
        if (!allow(owner, player ? "leaderboard-get" : "lookup", 30, 60000)) return reply(false, { message: "Too many requests. Try again shortly." });
        return reply(true, publicLeaderboards());
    }
    if (data.type === "leaderboard-submit") {
        if (!player) return reply(false, { message: "You are not connected." });
        if (!allow(player.id, "leaderboard-submit", 6, 60000)) return reply(false, { message: "Leaderboard submissions are limited. Try again shortly." });
        submitLeaderboards(ws, player, data.scores);
        return reply(true);
    }
}

// Ping interval, prevents idle timeouts
const pingInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 30 * 1000); // Ping every 30 seconds

pruneModeration();
const maintenanceInterval = setInterval(() => {
    pruneLimits();
    pruneModeration();
    const now = Date.now();
    for (const [id, credit] of raidCredits) if (credit.until < now) raidCredits.delete(id);
    for (const [id, strike] of renownStrikes) if (now - strike.since > 10 * 60 * 1000) renownStrikes.delete(id);
    try {
        if (makeBackup(false)) log(`! Created daily backup in ${path.join(BACKUP_DIR, backupDay())}`);
    } catch (err) {
        log(`! Could not create backup: ${err.message}`);
    }
}, 5 * 60 * 1000);

wss.on('close', () => {
    clearInterval(pingInterval);
    clearInterval(maintenanceInterval);
});

if (HOSTED) {
    const startedAt = Date.now();
    const statusFile = path.join(STORE_DIR, 'status.json');
    const writeStatus = () => {
        const now = Date.now();
        const status = {
            pid: process.pid,
            version: SERVER_VERSION,
            onlineMode: CONFIG.onlineMode,
            players: clients.size,
            maxPlayers: CONFIG.maxPlayers,
            online: [...clients.values()].map(player => ({
                id: player.id,
                name: player.name,
                map: player.mapName || `Map ${player.mapId}`,
                party: player.partyId ? findPartyById(player.partyId)?.name || "Unknown" : ""
            })),
            lobbies: Object.values(lobbies).map(lobby => ({
                name: lobby.name,
                parties: lobby.parties.map(party => ({
                    name: party.name,
                    members: party.members.map(ws => clients.get(ws)).filter(Boolean).map(member => ({ name: member.name, ready: !!member.ready }))
                }))
            })),
            guilds: guilds.map(guild => ({
                id: guild.id,
                name: guild.name,
                level: guildLevel(guild.renown),
                renown: guild.renown,
                members: guild.members.length,
                maxMembers: MAX_GUILD_SIZE,
                private: !!guild.private,
                tag: guild.tag || "",
                description: guild.description || "",
                motd: guild.motd || "",
                roster: guild.members.map(member => ({ id: member.id, name: member.name, leader: member.id === guild.leaderId }))
            })),
            leaderboards: LEADERBOARDS.map(board => {
                const entries = Object.entries(leaderboards[board]).map(([id, entry]) => ({
                    id, name: entry.name, value: entry.value, banned: !!bans[id] && (!bans[id].until || bans[id].until > now)
                })).sort((a, b) => b.value - a.value);
                return { name: board, total: entries.length, entries: entries.slice(0, LEADERBOARD_SIZE) };
            }),
            startedAt,
            uptime: Math.floor((now - startedAt) / 1000),
            updatedAt: now
        };
        try {
            fs.mkdirSync(STORE_DIR, { recursive: true });
            fs.writeFileSync(`${statusFile}.tmp`, JSON.stringify(status, null, 2));
            fs.renameSync(`${statusFile}.tmp`, statusFile);
        } catch (err) {
            if (allow("server", "status-error", 1, 60000)) console.error(`! Could not write status: ${err.message}`);
        }
    };
    const startStatus = () => {
        writeStatus();
        setInterval(writeStatus, 3000).unref();
    };
    if (wss.address()) startStatus();
    else wss.once('listening', startStatus);
    process.on('exit', () => {
        try { fs.rmSync(statusFile, { force: true }); } catch {}
    });
}

// Setup command interface
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    ...(HOSTED ? { terminal: false } : {})
});

if (HOSTED) {
    rl.prompt = () => {};
    rl.on('close', () => runCommand('stop', []));
}
rl.setPrompt('> ');
rl.prompt();

// Broadcast to all clients except those excluded
function broadcast(data, exclude = []) {
    const payload = JSON.stringify(data);
    for (const client of clients.keys()) {
        if (client.readyState === WebSocket.OPEN && !exclude.includes(client)) {
            client.send(payload);
        }
    }
}

function broadcastMap(mapId, data, exclude) {
    const payload = JSON.stringify(data);
    for (const [client, other] of clients) {
        if (other.mapId === mapId && client !== exclude && client.readyState === WebSocket.OPEN) client.send(payload);
    }
}

function sendToParty(party, data, exclude = []) {
    if (!party) return;
    const payload = JSON.stringify(data);
    for (const memberWS of party.members) {
        if (memberWS.readyState === WebSocket.OPEN && !exclude.includes(memberWS)) {
            memberWS.send(payload);
        }
    }
}

function log(message) {
    readline.clearLine(process.stdout, 0); // Clear current input line
    readline.cursorTo(process.stdout, 0); // Move cursor to start
    console.log(cleanLog(message)); // Print the message
    rl.prompt(true); // Re-show prompt on new line
}

function say(message) {
    console.log(cleanLog(message));
}

function commandTarget(target) {
    if (!target) return null;
    if (sessions.has(target)) return target;
    const lower = target.toLowerCase();
    for (const player of clients.values()) {
        if (player.name.toLowerCase() === lower) return player.id;
    }
    return validId(target) ? target : null;
}

function knownName(id) {
    const ws = sessions.get(id);
    if (ws && ws.identity) return ws.identity.name;
    const guild = guildOf(id);
    const member = guild && guild.members.find(m => m.id === id);
    if (member) return member.name;
    for (const board of LEADERBOARDS) if (leaderboards[board][id]) return leaderboards[board][id].name;
    return id;
}

function penalize(table, label, args) {
    const id = commandTarget(args[0]);
    if (!id) {
        console.log(`Usage: ${label} <id> [duration like 30m, 12h, 7d] [reason]`);
        return null;
    }
    const duration = parseDuration(args[1]);
    const reason = cleanText(args.slice(duration ? 2 : 1).join(' '), 120);
    const entry = { name: knownName(id), until: duration ? Date.now() + duration : 0, reason, at: Date.now() };
    table[id] = entry;
    savePenalties(table);
    return { id, entry };
}

function guildCommand(args) {
    const [action, rawId, field, ...rest] = args;
    const guild = findGuildById(Number(rawId));
    const usage = "Usage: guild reset <guildId> <name|tag|description|motd|renown> [renown amount] | guild disband <guildId>";
    if (!['reset', 'disband'].includes(action) || !rawId) return console.log(usage);
    if (!guild) return console.log(`No guild with ID ${rawId}. Type 'guilds' to see guild IDs.`);
    if (action === 'disband') {
        disbandGuild(guild);
        return say(`! Disbanded guild "${guild.name}"`);
    }
    switch (field) {
        case 'name': guild.name = `Guild ${guild.id}`; break;
        case 'tag': guild.tag = ""; break;
        case 'description': guild.description = ""; break;
        case 'motd': guild.motd = ""; break;
        case 'renown': {
            const amount = rest.length ? Number(rest[0]) : 0;
            if (!Number.isSafeInteger(amount) || amount < 0) return console.log("Renown must be a whole number of 0 or more.");
            guild.renown = amount;
            guild.renownAt = Date.now();
            normalizeGuildTagColor(guild);
            break;
        }
        default: return console.log(usage);
    }
    saveGuilds();
    sendGuildUpdate(guild);
    say(`! Reset ${field} for guild ${guild.id} ("${guild.name}")`);
}

function leaderboardCommand(args) {
    const [action, id, ...rest] = args;
    if (action !== 'clear' || !id) return console.log(`Usage: leaderboard clear <id> [${LEADERBOARDS.join(' | ')}]`);
    const name = rest.join(' ').toLowerCase();
    const boards = name ? LEADERBOARDS.filter(board => board.toLowerCase() === name || board.toLowerCase().split(' ')[0] === name) : LEADERBOARDS;
    if (!boards.length) return console.log(`Unknown leaderboard. Choose from: ${LEADERBOARDS.join(', ')}`);
    let cleared = 0;
    for (const board of boards) {
        if (leaderboards[board][id]) {
            delete leaderboards[board][id];
            cleared++;
        }
    }
    if (cleared) saveLeaderboards();
    console.log(`! Cleared ${cleared} leaderboard entr${cleared === 1 ? "y" : "ies"} for ${id}`);
}

// Command handler
rl.on('line', (input) => {
    const args = input.trim().split(/\s+/);
    const command = args.shift();
    try {
        runCommand(command, args);
    } catch (err) {
        console.log(`! Command failed: ${err.message}`);
    }
    rl.prompt();
});

function runCommand(command, args) {
    switch (command) {
        case '':
            return;
        case 'players':
            console.log(`Players connected: ${clients.size}/${CONFIG.maxPlayers}`);
            for (const player of clients.values()) {
                const partyName = player.partyId ? findPartyById(player.partyId)?.name || "Unknown" : "No Party";
                say(` - ${player.name} | ${player.id} | ${partyName} | ${player.mapName || `Map ${player.mapId}`}`);
            }
            return;
        case 'lobbies':
            console.log(`Lobbies: ${Object.keys(lobbies).length}`);
            for (const lobby of Object.values(lobbies)) {
                console.log(` - ${lobby.name} | Parties: ${lobby.parties.length}`);
                for (const party of lobby.parties) {
                    const memberNames = party.members.map(ws => {
                        const client = clients.get(ws);
                        return `${client?.name} ${client?.ready ? '✓' : '✗'}`;
                    }).join(', ');
                    say(`   ~ ${party.name}: ${memberNames}`);
                }
            }
            return;
        case 'guilds':
            console.log(`Guilds: ${guilds.length}`);
            for (const guild of guilds) {
                say(` - #${guild.id} ${guild.name} | Lv ${guildLevel(guild.renown)} | ${guild.renown} Renown | ${guild.members.length}/${MAX_GUILD_SIZE} | ${guild.private ? "Private" : "Public"}`);
            }
            return;
        case 'guild':
            return guildCommand(args);
        case 'say': {
            const message = `[SERVER] ${args.join(' ')}`;
            broadcast({ type: 'message', message, time: Date.now() });
            return say(message);
        }
        case 'kick': {
            const id = commandTarget(args.join(' '));
            const ws = id && sessions.get(id);
            if (!ws) return console.log(`No online player "${args.join(' ')}" found.`);
            reject(ws, "You were kicked from the server.");
            return say(`! Kicked ${knownName(id)}`);
        }
        case 'ban': {
            const result = penalize(bans, 'ban', args);
            if (!result) return;
            const ws = sessions.get(result.id);
            if (ws) reject(ws, `You are banned from this server${describePenalty(result.entry)}.`);
            return say(`! Banned ${result.entry.name} (${result.id})${describePenalty(result.entry)}`);
        }
        case 'unban': {
            const id = args[0];
            if (!id || !bans[id]) return console.log(`No ban found for "${id || ""}".`);
            say(`! Unbanned ${bans[id].name} (${id})`);
            delete bans[id];
            return savePenalties(bans);
        }
        case 'mute': {
            const result = penalize(mutes, 'mute', args);
            if (!result) return;
            sendToPlayerId(result.id, { type: "message", message: `You have been muted${describePenalty(result.entry)}.`, time: Date.now() });
            return say(`! Muted ${result.entry.name} (${result.id})${describePenalty(result.entry)}`);
        }
        case 'unmute': {
            const id = commandTarget(args[0]);
            if (!id || !mutes[id]) return console.log(`No mute found for "${args[0] || ""}".`);
            say(`! Unmuted ${mutes[id].name} (${id})`);
            delete mutes[id];
            savePenalties(mutes);
            return sendToPlayerId(id, { type: "message", message: "You are no longer muted.", time: Date.now() });
        }
        case 'leaderboard':
            return leaderboardCommand(args);
        case 'backup':
            return console.log(makeBackup(true) ? `! Saved backup to ${path.join(BACKUP_DIR, backupDay())}` : "No server data to back up yet.");
        case 'stop':
            console.log("! Shutting down server...");
            broadcast({ type: "message", message: "[SERVER] Server is shutting down.", time: Date.now() });
            for (const client of wss.clients) client.close();
            wss.close(() => {
                flushSaves();
                console.log("! Server stopped.");
                process.exit(0);
            });
            setTimeout(() => process.exit(0), 3000).unref();
            return;
        case 'help':
            console.log(`
Available commands:
  players                              List all connected players
  lobbies                              List all lobbies and parties
  guilds                               List all guilds and their IDs
  guild reset <guildId> <field> [n]    Reset a guild's name, tag, description, motd, or renown
  guild disband <guildId>              Disband a guild
  say <message>                        Broadcast a message to all players
  kick <id>                            Kick a player
  ban <id> [duration] [reason]         Ban a player (duration like 30m, 12h, 7d, 2w)
  unban <id>                           Remove a ban
  mute <id> [duration] [reason]        Stop a player from chatting
  unmute <id>                          Remove a mute
  leaderboard clear <id> [board]       Clear a player's leaderboard scores
  backup                               Save a backup of server data now
  stop                                 Stop the server
  help                                 Show this help message
`);
            return;
        default:
            console.log(`Unknown command: ${command}. Type 'help' for list of commands.`);
    }
}

function publicPlayer(player) {
    return {
        type: "player",
        id: player.id,
        name: player.name,
        mapId: player.mapId,
        mapName: player.mapName,
        x: player.x,
        y: player.y,
        direction: player.direction,
        stepAnime: player.stepAnime,
        spriteName: player.spriteName,
        spriteIndex: player.spriteIndex,
        shadow: player.shadow,
        guildTag: player.guildTag
    };
}

function publicPartyMember(ws) {
    const player = clients.get(ws);
    if (!player) return null;
    return { ...publicPlayer(player), ready: !!player.ready, partyId: player.partyId };
}

function systemMessage(ws, message) {
    sendTo(ws, { type: "message", message, time: Date.now() });
}

function handleChat(ws, player, data) {
    let message = cleanChat(data.message, CHAT_MAX_LENGTH);
    if (!message) return;
    const mute = activePenalty(mutes, player.id);
    if (mute) return systemMessage(ws, `You are muted${describePenalty(mute)}.`);
    if (!allow(player.id, "chat", 8, 10000)) return systemMessage(ws, "You're sending messages too quickly.");
    message = censorText(message);
    const channel = data.channel === "party" || data.channel === "guild" ? data.channel : "global";
    const chat = { type: "chat", channel, id: player.id, name: player.name, message, time: Date.now() };
    const chatGuild = guildOf(player.id);
    const guildTag = chatGuild ? memberGuildTag(chatGuild, player.id) : null;
    if (guildTag) chat.guildTag = guildTag;
    if (channel === "guild") {
        if (!chatGuild) return systemMessage(ws, "You must be in a guild to use guild chat.");
        log(`[GUILD:${chatGuild.name}] ${player.name}: ${message}`);
        return sendToGuild(chatGuild, chat, [ws]);
    }
    if (channel === "party") {
        const party = player.partyId ? findPartyById(player.partyId) : null;
        if (!party) return systemMessage(ws, "You must be in a party to use party chat.");
        log(`[PARTY] ${player.name}: ${message}`);
        return sendToParty(party, chat, [ws]);
    }
    log(`${player.name}: ${message}`);
    broadcast(chat, [ws]);
}

function handlePlayer(ws, data) {
    const mapId = int(data.mapId, 1, GAME.MapInfos.length - 1);
    const map = mapInfo(mapId);
    if (!map) return;
    const x = coordinate(data.x, map.width);
    const y = coordinate(data.y, map.height);
    const facing = direction(data.direction);
    if (x === null || y === null || facing === null) return;
    let player = clients.get(ws);
    const isNew = !player;
    if (isNew) {
        player = { id: ws.identity.id, name: ws.identity.name, partyId: null, raidId: null, ready: false };
        clients.set(ws, player);
    } else if (player.mapId !== mapId) {
        broadcastMap(player.mapId, { type: "transfer", id: player.id }, ws);
    }
    Object.assign(player, playerAppearance(data), {
        mapId,
        mapName: map.name,
        x,
        y,
        direction: facing,
        stepAnime: data.stepAnime === true,
        shadow: data.shadow !== false,
        guildTag: overheadGuildTag(player.id)
    });
    for (const other of clients.values()) {
        if (other !== player && other.mapId === mapId) sendTo(ws, publicPlayer(other));
    }
    broadcastMap(mapId, publicPlayer(player), ws);
    if (isNew) {
        log(`${player.name} (${player.id}) joined the game`);
        broadcast({ type: "message", message: `${player.name} joined the game`, time: Date.now() });
    }
    registerGuildPlayer(ws, player, isNew);
}

function handleMovement(ws, player, data) {
    const map = mapInfo(player.mapId);
    if (!map) return;
    switch (data.type) {
        case "move": {
            const x = coordinate(data.x, map.width);
            const y = coordinate(data.y, map.height);
            const facing = direction(data.direction);
            const speed = num(data.speed, 0, 20);
            if (x === null || y === null || facing === null || speed === null) return;
            Object.assign(player, { x, y, direction: facing });
            return broadcastMap(player.mapId, { type: "move", id: player.id, x, y, direction: facing, speed }, ws);
        }
        case "turn": {
            const facing = direction(data.direction);
            if (facing === null) return;
            player.direction = facing;
            return broadcastMap(player.mapId, { type: "turn", id: player.id, direction: facing }, ws);
        }
        case "transfer": {
            const mapId = int(data.mapId, 1, GAME.MapInfos.length - 1);
            const next = mapInfo(mapId);
            if (!next) return;
            const x = coordinate(data.x, next.width);
            const y = coordinate(data.y, next.height);
            const facing = direction(data.direction);
            if (x === null || y === null || facing === null) return;
            const moved = mapId !== player.mapId;
            if (moved) broadcastMap(player.mapId, { type: "transfer", id: player.id }, ws);
            Object.assign(player, { mapId, mapName: next.name, x, y, direction: facing });
            if (!moved) broadcastMap(mapId, publicPlayer(player), ws);
            registerGuildPlayer(ws, player, false);
            return;
        }
        case "jump": {
            const xPlus = int(data.xPlus, -64, 64);
            const yPlus = int(data.yPlus, -64, 64);
            if (xPlus === null || yPlus === null) return;
            const x = coordinate(player.x + xPlus, map.width);
            const y = coordinate(player.y + yPlus, map.height);
            if (x === null || y === null) return;
            Object.assign(player, { x, y });
            return broadcastMap(player.mapId, { type: "jump", id: player.id, xPlus, yPlus }, ws);
        }
        case "vanity": {
            const appearance = playerAppearance(data);
            Object.assign(player, appearance);
            return broadcastMap(player.mapId, { type: "vanity", id: player.id, ...appearance }, ws);
        }
    }
}

function findLobby(id) {
    return typeof id === "string" && has(lobbies, id) ? lobbies[id] : null;
}

function handlePartyMessage(ws, player, data) {
    const requestId = int(data.requestId, 0, 1e9, 0);
    const reply = (success, extra) => sendTo(ws, { type: data.type, requestId, success, ...extra });
    const fail = message => reply(false, { message });
    if (data.type !== "lobby" && !allow(player.id, "party", 20, 10000)) return fail("You're doing that too quickly. Try again shortly.");

    switch (data.type) {
        case "lobby": {
            const lobby = findLobby(data.lobbyId);
            if (!lobby) return reply(false, { lobby: null });
            const out = publicLobby(lobby);
            for (const party of out.parties) party.members = party.members.map(publicPartyMember).filter(Boolean);
            return reply(true, { lobby: out });
        }
        case "party-create": {
            const lobby = findLobby(data.lobbyId);
            if (!lobby) return fail("That lobby does not exist.");
            if (player.partyId) return fail("You are already in a party. Leave your current party first.");
            const party = {
                id: player.id, // Party ID is just party leader's Steam ID
                name: censorPartyName(`${player.name}'s Party`),
                members: [],
                lobbyId: data.lobbyId,
                createdAt: Date.now(),
                password: "",
                customName: false
            };
            if (!addPlayerToParty(ws, player, party)) return fail("Could not create party.");
            parties.push(party);
            lobby.parties.push(party);
            reply(true, { partyId: party.id });
            partyChat(ws, `You created a party: ${party.name}`);
            notifyLobbyUpdate(party.lobbyId);
            log(`+ Party created in ${lobby.name} by ${player.name}`);
            return;
        }
        case "party-join": {
            const lobby = findLobby(data.lobbyId);
            if (!lobby) return fail("That lobby does not exist.");
            if (player.partyId) return fail("You are already in a party. Leave your current party first.");
            const party = findPartyById(data.partyId);
            if (!party || party.lobbyId !== data.lobbyId) return fail("Could not join party.");
            if (party.password) {
                const attempts = `pw:${player.id}:${party.id}`;
                if (onCooldown(`${attempts}:lock`)) return fail("Too many password attempts. Try again in a minute.");
                if (cleanPassword(data.password) !== party.password) {
                    if (!allow(attempts, "fail", 4, 60000)) setCooldown(`${attempts}:lock`, 60000);
                    return fail("Incorrect password.");
                }
            }
            if (!addPlayerToParty(ws, player, party)) return fail("Could not join party.");
            reply(true, { partyId: party.id });
            for (const memberWS of party.members) partyChat(memberWS, `${player.name} joined ${party.name}`);
            sendPartyUpdate(party);
            notifyLobbyUpdate(party.lobbyId);
            log(`+ ${player.name} joined ${party.name} in ${lobby.name}`);
            return;
        }
        case "party-rename": {
            const party = leaderParty(player);
            if (!party) return fail("Only the party leader can rename the party.");
            const name = censorPartyName(cleanPartyText(data.name));
            if (!name) return fail("Party name cannot be empty.");
            if (!allow(player.id, "rename", 5, 60000)) return fail("You're renaming things too quickly. Try again in a minute.");
            party.name = name;
            party.customName = true;
            sendPartyUpdate(party);
            notifyLobbyUpdate(party.lobbyId);
            for (const memberWS of party.members) partyChat(memberWS, `Party renamed to ${party.name}.`);
            reply(true, { name: party.name });
            log(`! ${player.name} renamed party to "${party.name}"`);
            return;
        }
        case "party-password": {
            const party = leaderParty(player);
            if (!party) return fail("Only the party leader can set the password.");
            party.password = cleanPassword(data.password);
            sendPartyUpdate(party);
            notifyLobbyUpdate(party.lobbyId);
            const locked = !!party.password;
            for (const memberWS of party.members) partyChat(memberWS, locked ? "Party password updated." : "Party password cleared.");
            reply(true, { locked });
            log(`! ${player.name} ${locked ? "set" : "cleared"} the password for "${party.name}"`);
            return;
        }
        case "party-leave": {
            if (!player.partyId) return fail("Not in a party");
            const party = findPartyById(player.partyId);
            if (party && party.inRaid) return fail("Cannot leave during a raid.");
            if (!party) {
                player.partyId = null;
                return fail("Party not found");
            }
            const wasLeader = party.id === player.id;
            log(`- ${player.name} left party "${party.name}"`);
            removePlayerFromParty(ws, player, party);
            notifyPartyLeave(party, player, false, wasLeader);
            partyChat(ws, "You left the party.");
            return reply(true);
        }
        case "party-ready":
        case "party-unready": {
            const party = player.partyId ? findPartyById(player.partyId) : null;
            if (!party) return fail("You are not in a party.");
            if (party.inRaid || raidFor(ws)) return fail("A raid is already in progress.");
            const ready = data.type === "party-ready";
            if (!!player.ready === ready) return reply(true);
            player.ready = ready;
            for (const memberWS of party.members) {
                partyChat(memberWS, `${player.name} is ${ready ? "ready!" : "not ready."}`);
                sendPartyReadyUpdate(memberWS, party, player);
            }
            notifyLobbyUpdate(party.lobbyId);
            log(`${ready ? "✓" : "✗"} ${player.name} of ${party.name} ${ready ? "has readied up!" : "has unreadied."}`);
            return reply(true);
        }
        case "party-start": {
            const party = player.partyId ? findPartyById(player.partyId) : null;
            if (!party || party.id !== player.id || party.inRaid) return fail("Cannot start the raid.");
            if (party.members.length < 2) {
                log(`! ${party.name} cannot start, need at least 2 members.`);
                return fail("Party needs at least 2 members to start.");
            }
            if (!party.members.every(m => clients.get(m)?.ready)) {
                log(`! ${party.name} cannot start, not all members are ready.`);
                return fail("Not all party members are ready.");
            }
            reply(true);
            for (const memberWS of party.members) partyChat(memberWS, `${party.name} is starting the battle!`);
            log(`! ${party.name} is starting: ${lobbies[party.lobbyId].name}!`);
            startRaid(party);
            return;
        }
    }
}

const MOVEMENT_TYPES = new Set(["move", "turn", "transfer", "jump", "vanity"]);
const PARTY_TYPES = new Set(["lobby", "party-create", "party-join", "party-rename", "party-password", "party-leave", "party-ready", "party-unready", "party-start"]);

function endSession(ws) {
    if (ws.identity && sessions.get(ws.identity.id) === ws) sessions.delete(ws.identity.id);
    ws.identity = null;
    ws.ended = true;
    const player = clients.get(ws);
    if (!player) return;

    // Handle party removal/disbanding
    if (player.partyId) {
        const party = findPartyById(player.partyId);
        if (party) {
            const wasLeader = party.id === player.id;
            log(`- ${player.name} removed from party "${party.name}" (disconnected)`);
            removePlayerFromParty(ws, player, party);
            if (party.inRaid) {
                if (wasLeader) sendPartyUpdate(party);
            } else {
                notifyPartyLeave(party, player, true, wasLeader);
            }
        }
    }

    log(`${player.name} left the game`);
    leaveRaid(ws);
    clients.delete(ws);
    dropGuildInvites(player.id);
    const guild = guildOf(player.id);
    if (guild) {
        const member = guild.members.find(m => m.id === guildKey(player.id));
        member.lastSeen = Date.now();
        saveGuilds();
        sendGuildUpdate(guild);
    }
    broadcast({ type: "message", message: `${player.name} left the game`, time: Date.now() });
    broadcast({ type: "disconnect", name: player.name, id: player.id });
}

function armAuthTimer(ws, ms) {
    clearTimeout(ws.authTimer);
    ws.authTimer = setTimeout(() => {
        if (!ws.identity) ws.close(1008, "Login timed out");
    }, ms);
}

wss.on('connection', (ws, req) => {
    ws.on('error', err => {
        if (allow("server", "socket-error", 10, 60000)) log(`! Socket error from ${ws.ip}: ${err.message}`);
    });
    ws.ip = clientIp(req);
    ws.isAlive = true;
    ws.versionOk = false;
    ws.identity = null;
    ws.onSessionEnd = () => endSession(ws);

    const count = ipCounts.get(ws.ip) || 0;
    if (count >= MAX_CONNECTIONS_PER_IP || wss.clients.size > CONFIG.maxPlayers + 50) {
        ws.ended = true;
        sendTo(ws, { type: "auth-failed", message: "Too many connections. Try again later." });
        ws.close(1013, "Too many connections");
        return;
    }
    ipCounts.set(ws.ip, count + 1);
    armAuthTimer(ws, AUTH_TIMEOUT);

    let windowStart = Date.now();
    let messages = 0;

    ws.on('pong', () => {
        ws.isAlive = true;
    });

    ws.on('message', (raw, isBinary) => {
        if (ws.ended || ws.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        if (now - windowStart >= 1000) {
            windowStart = now;
            messages = 0;
        }
        messages++;
        if (messages > 300) {
            log(`! Disconnected ${ws.identity ? ws.identity.name : ws.ip} for flooding the server`);
            endSession(ws);
            return reject(ws, "Disconnected for sending too many messages.");
        }
        if (isBinary) return;
        try {
            const player = clients.get(ws);
            // Only players in a raid send large payloads.
            if (raw.length > SMALL_PAYLOAD && !(player && player.raidId)) {
                // A raid packet can still be in flight right after the raid ends.
                if (player && player.lastRaidEnd && now - player.lastRaidEnd < 30 * 1000) return;
                ws.close(1009, "Message too large");
                return;
            }
            const data = JSON.parse(raw.toString());
            if (!isObject(data) || typeof data.type !== "string" || data.type.length > 32) return;
            const type = data.type;
            if (raw.length > SMALL_PAYLOAD && !type.startsWith("raid-")) return;

            if (messages > 120 && type !== "raid-state" && type !== "raid-action") return;

            if (type === "hello") {
                if (ws.helloSeen) return;
                ws.helloSeen = true;
                const clientRelease = typeof data.release === "number" ? versionRelease(data) : null;
                if (clientRelease !== SERVER_VERSION.release) {
                    const clientLabel = cleanText(data.name, 32) || cleanText(data.id, 32) || "unknown";
                    const serverLabel = SERVER_VERSION.name || SERVER_VERSION.id || "unknown";
                    sendTo(ws, {
                        type: "version-mismatch",
                        message: `This server requires ${serverLabel} (release ${SERVER_VERSION.release}). Your game is ${clientLabel} (release ${clientRelease ?? "unknown"}).`,
                        serverRelease: SERVER_VERSION.release,
                        clientRelease
                    });
                    log(`! Rejected client with release ${clientRelease ?? "unknown"}`);
                    ws.close(1008, "Version mismatch");
                    return;
                }
                ws.versionOk = true;
                // Custom servers wait for the player to approve sharing a Steam ticket.
                armAuthTimer(ws, CONFIG.onlineMode ? 90 * 1000 : AUTH_TIMEOUT);
                sendTo(ws, {
                    type: "hello-ok",
                    release: SERVER_VERSION.release,
                    id: SERVER_VERSION.id,
                    name: SERVER_VERSION.name,
                    auth: CONFIG.onlineMode ? "steam" : "none"
                });
                return;
            }

            if (type === "ping") {
                return sendTo(ws, { type: "pong", serverTime: Date.now() });
            }

            if (!ws.versionOk) {
                sendTo(ws, {
                    type: "version-mismatch",
                    message: `This server requires ${SERVER_VERSION.name || SERVER_VERSION.id || "a matching version"} (release ${SERVER_VERSION.release}).`,
                    serverRelease: SERVER_VERSION.release
                });
                ws.close(1008, "Version mismatch");
                return;
            }

            if (!ws.identity) {
                if (type === "auth") authenticate(ws, data).catch(err => {
                    log(`! Login error: ${err.message}`);
                    ws.close(1011, "Login error");
                });
                else if (type === "guild-tags") handleGuildMessage(ws, null, data);
                else if (type === "leaderboard-get") handleLeaderboardMessage(ws, null, data);
                return;
            }

            if (type === "player") {
                if (!allow(ws.identity.id, "player", 20, 5000)) return;
                return handlePlayer(ws, data);
            }
            if (type.startsWith("leaderboard-")) return handleLeaderboardMessage(ws, player, data);
            if (type.startsWith("guild-")) return handleGuildMessage(ws, player, data);
            if (!player) return;
            if (MOVEMENT_TYPES.has(type)) return handleMovement(ws, player, data);
            if (type === "chat") return handleChat(ws, player, data);
            if (type.startsWith("raid-")) return handleRaidMessage(ws, player, data);
            if (PARTY_TYPES.has(type)) return handlePartyMessage(ws, player, data);
        } catch (err) {
            if (err instanceof SyntaxError) {
                if (allow(`ip:${ws.ip}`, "bad-json", 3, 60000)) log(`! Invalid message from ${ws.ip}: ${String(raw).slice(0, 200)}`);
                return;
            }
            log(`! Error handling message: ${err.stack || err.message}`);
        }
    });

    ws.on('close', () => {
        clearTimeout(ws.authTimer);
        const left = (ipCounts.get(ws.ip) || 1) - 1;
        if (left > 0) ipCounts.set(ws.ip, left);
        else ipCounts.delete(ws.ip);
        endSession(ws);
    });
});
