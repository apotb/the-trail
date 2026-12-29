// server.js
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const readline = require('readline');
const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity');

// Setup profanity filter
const matcher = new RegExpMatcher({
    ...englishDataset.build(),
    ...englishRecommendedTransformers,
});

const wss = new WebSocket.Server({ port: 8080 });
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

console.log(`! Server running on port 8080 (${SERVER_VERSION.name || SERVER_VERSION.id || "unknown"}, release ${SERVER_VERSION.release})`);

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
    return String(value || "").trim().slice(0, PARTY_TEXT_MAX);
}

function censorText(text) {
    const value = String(text || "");
    if (!matcher.hasMatch(value)) return value;
    return matcher.getAllMatches(value).reduce((result, match) => {
        return result.slice(0, match.startIndex) + "*".repeat(match.endIndex - match.startIndex) + result.slice(match.endIndex);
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
    const party = raid.party;
    party.inRaid = false;
    notifyLobbyUpdate(party.lobbyId);
    for (const member of connectedRaidPlayers(raid)) {
        const player = clients.get(member.ws);
        if (player) {
            player.raidId = null;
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
    if (player) player.raidId = null;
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

function handleRaidMessage(ws, player, data) {
    const raid = raidFor(ws);
    if (!raid) return;
    const member = raidMember(raid, ws);
    if (!member || !member.connected) return;
    const host = raidHost(raid);
    const isHost = raid.hostId === member.id;

    switch (data.type) {
        case "raid-roster":
            if (raid.phase !== "select") return;
            member.roster = Array.isArray(data.roster) ? data.roster : [];
            member.bag = data.bag || {};
            member.picks = member.picks.filter(pick => member.roster.some(entry => entry.actorId === pick.actorId));
            if (member.roster.length === 0) member.count = 0;
            checkRaidSelectDone(raid);
            break;
        case "raid-preview":
            if (raid.phase !== "select" || member.picks.length >= member.count) return;
            member.preview = raidPreview(member.roster.find(entry => entry.actorId === data.actorId));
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
            const slot = raid.lineup[data.slot];
            if (!slot || slot.ownerId !== member.id) return;
            sendTo(host.ws, { ...data, from: member.id });
            break;
        }
        case "raid-state":
            if (raid.phase !== "battle" || !isHost) return;
            sendRaid(raid, data, ws);
            break;
        case "raid-event-ack":
            if (raid.phase !== "battle" || !host || isHost) return;
            sendTo(host.ws, { ...data, from: member.id });
            break;
        case "raid-battle-end":
            if (raid.phase !== "battle" || !isHost) return;
            endRaid(raid, data.message);
            break;
    }
}

// Guilds

// Kept outside js/ so live guild data is never bundled into a deployment.
const GUILD_DATA_DIR = path.join(__dirname, '..', 'server', 'data');
const GUILD_DATA_FILE = path.join(GUILD_DATA_DIR, 'guilds.json');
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
    try {
        fs.mkdirSync(GUILD_DATA_DIR, { recursive: true });
        const temp = `${GUILD_DATA_FILE}.tmp`;
        fs.writeFileSync(temp, JSON.stringify({ nextGuildId, guilds }, null, 2));
        fs.renameSync(temp, GUILD_DATA_FILE);
    } catch (err) {
        console.error(`! Could not save guilds: ${err.message}`);
    }
}

function guildKey(id) {
    return id == null ? "" : String(id);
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
    return Object.prototype.hasOwnProperty.call(GUILD_TAG_COLORS, name) ? GUILD_TAG_COLORS[name] : null;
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
    const name = censorText(String(value || "").trim().slice(0, GUILD_NAME_MAX)).trim();
    if (!name) return { error: "Guild name cannot be empty." };
    if (guilds.some(g => g !== guild && g.name.toLowerCase() === name.toLowerCase())) {
        return { error: "That guild name is already taken." };
    }
    return { name };
}

function validateGuildTag(value, guild) {
    const tag = censorText(String(value || "").replace(/[\[\]<>{}()|]/g, "").trim().slice(0, GUILD_TAG_MAX)).trim();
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

function handleGuildMessage(ws, player, data) {
    const reply = (success, extra) => sendTo(ws, { type: data.type, requestId: data.requestId, success, ...extra });
    const fail = message => reply(false, { message });

    if (data.type === "guild-tags") {
        const ids = Array.isArray(data.ids) ? data.ids.slice(0, 500) : [];
        const tags = {};
        for (const id of ids) {
            const tag = memberGuildTag(guildOf(id), id);
            if (tag) tags[guildKey(id)] = tag;
        }
        return reply(true, { tags });
    }

    const key = player ? guildKey(player.id) : "";
    if (!key) return fail("You are not connected.");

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
            const result = validateGuildName(data.name, null);
            if (result.error) return fail(result.error);
            return reply(true, { name: result.name });
        }

        case "guild-create": {
            if (guild) return fail("You are already in a guild.");
            const result = validateGuildName(data.name, null);
            if (result.error) return fail(result.error);
            const now = Date.now();
            const created = {
                id: nextGuildId++,
                name: result.name,
                icon: GUILD_DEFAULT_ICON,
                leaderId: key,
                private: !!data.private,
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
            guildInvites = guildInvites.filter(i => !(i.targetId === key && i.guildId === data.guildId));
            sendGuildState(key);
            return reply(true);

        case "guild-renown": {
            let amount = Math.floor(Number(data.amount));
            if (!guild || !Number.isFinite(amount) || amount <= 0) return;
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
            guild.motd = censorText(String(data.motd || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, GUILD_MOTD_MAX)).trim();
            saveGuilds();
            sendGuildUpdate(guild);
            return reply(true);

        case "guild-description":
            if (guildLevel(guild.renown) < GUILD_DESC_LEVEL) return fail(`Guild descriptions unlock at Renown ${GUILD_DESC_LEVEL}.`);
            guild.description = censorText(String(data.description || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, GUILD_DESC_MAX)).trim();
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
            if (!Object.prototype.hasOwnProperty.call(GUILD_TAG_BRACKETS, data.brackets)) return fail("That bracket style is not available.");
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
            guilds = guilds.filter(g => g !== guild);
            const invited = guildInvites.filter(i => i.guildId === guild.id).map(i => i.targetId);
            guildInvites = guildInvites.filter(i => i.guildId !== guild.id);
            saveGuilds();
            for (const member of guild.members) {
                sendGuildState(member.id);
                sendToPlayerId(member.id, guildNotice(`${guild.name} has been disbanded.`));
            }
            invited.forEach(sendGuildState);
            log(`- ${player.name} disbanded guild "${guild.name}"`);
            return reply(true);
        }
    }

    fail("Unknown guild action.");
}

loadGuilds();

// Ping interval, prevents idle timeouts
const pingInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 30 * 1000); // Ping every 30 seconds

wss.on('close', () => {
    clearInterval(pingInterval);
});

// Setup command interface
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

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
    console.log(message); // Print the message
    rl.prompt(true); // Re-show prompt on new line
}

// Command handler
rl.on('line', (input) => {
    const args = input.trim().split(' ');
    const command = args.shift();

    if (command === 'players') {
        console.log(`Players connected: ${clients.size}`);
        for (const [_, player] of clients.entries()) {
            const partyName = player.partyId ? findPartyById(player.partyId)?.name || "Unknown" : "No Party";
            console.log(` - ${player.name} | ${player.id} | ${partyName} | ${player.mapName}`);
        }
    } else if (command === 'lobbies') {
        console.log(`Lobbies: ${Object.keys(lobbies).length}`);
        for (const [_, lobby] of Object.entries(lobbies)) {
            console.log(` - ${lobby.name} | Parties: ${lobby.parties.length}`);
            for (const party of lobby.parties) {
                const memberNames = party.members.map(ws => {
                    const client = clients.get(ws);
                    const ready = client?.ready ? '✓' : '✗';
                    return `${client?.name} ${ready}`;
                }).join(', ');
                console.log(`   ~ ${party.name}: ${memberNames}`);
            }
        }
    } else if (command === 'guilds') {
        console.log(`Guilds: ${guilds.length}`);
        for (const guild of guilds) {
            console.log(` - ${guild.name} | Lv ${guildLevel(guild.renown)} | ${guild.renown} Renown | ${guild.members.length}/${MAX_GUILD_SIZE} | ${guild.private ? "Private" : "Public"}`);
        }
    } else if (command === 'say') {
        const message = `[SERVER] ${args.join(' ')}`;
        broadcast({
            type: 'message',
            message,
            time: Date.now()
        });
        log(message);
    } else if (command === 'kick') {
        const targetId = args.join(' ').toLowerCase();
        let kicked = false;
        for (const [ws, player] of clients.entries()) {
            if (player.id === targetId) {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({
                        type: "message",
                        message: "You were kicked from the server",
                        time: Date.now()
                    }));

                    setTimeout(() => {
                        ws.close();
                    }, 10);
                } else {
                    ws.close();
                }
                kicked = true;
                console.log(`! Kicked ${player.name}`);
                break;
            }
        }
        if (!kicked) console.log(`No player named "${targetId}" found.`);
    } else if (command === 'stop') {
        console.log("! Shutting down server...");
        broadcast({
            type: "message",
            message: "[SERVER] Server is shutting down.",
            time: Date.now()
        });

        for (const client of clients.keys()) {
            client.close();
        }

        wss.close(() => {
            log("! Server stopped.");
            process.exit(0);
        });
    } else if (command === 'help') {
        console.log(`\nAvailable commands:
  players               List all connected players
  lobbies               List all lobbies and parties
  guilds                List all guilds
  say <message>         Broadcast a message to all players
  kick <id>             Kick a player by ID
  stop                  Stops the server
  help                  Show this help message
        `);
    } else {
        console.log(`Unknown command: ${command}. Type 'help' for list of commands.`);
    }

    rl.prompt();
});

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.versionOk = false;

    ws.on('pong', () => {
        ws.isAlive = true;
    });

    ws.on('message', (raw) => {
        try {
            const data = JSON.parse(raw.toString());
            let exclude = [ws];
            let player = clients.get(ws);

            if (data.type === "hello") {
                const clientRelease = versionRelease(data);
                if (clientRelease !== SERVER_VERSION.release) {
                    const clientLabel = data.name || data.id || "unknown";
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
                sendTo(ws, {
                    type: "hello-ok",
                    release: SERVER_VERSION.release,
                    id: SERVER_VERSION.id,
                    name: SERVER_VERSION.name
                });
                return;
            }

            if (data.type === "ping") {
                return ws.send(JSON.stringify({
                    type: "pong",
                    serverTime: Date.now()
                }));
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
            if (typeof data.type === "string" && data.type.startsWith("raid-")) {
                if (player) handleRaidMessage(ws, player, data);
                return;
            }
            if (typeof data.type === "string" && data.type.startsWith("guild-")) {
                handleGuildMessage(ws, player, data);
                return;
            }
            if (data.type === "chat") {
                data.message = censorText(String(data.message || "").trim().slice(0, CHAT_MAX_LENGTH));
                if (!data.message) return;
                data.channel = data.channel === "party" || data.channel === "guild" ? data.channel : "global";
                delete data.text;
                delete data.guildTag;
                const chatGuild = player ? guildOf(player.id) : null;
                const guildTag = chatGuild ? memberGuildTag(chatGuild, player.id) : null;
                if (guildTag) data.guildTag = guildTag;
                if (data.channel === "guild") {
                    if (!chatGuild) {
                        sendTo(ws, {
                            type: "message",
                            message: "You must be in a guild to use guild chat.",
                            time: Date.now()
                        });
                        return;
                    }
                    log(`[GUILD:${chatGuild.name}] ${data.name}: ${data.message}`);
                    sendToGuild(chatGuild, data, exclude);
                    return;
                }
                if (data.channel === "party") {
                    const party = player && player.partyId ? findPartyById(player.partyId) : null;
                    if (!party) {
                        sendTo(ws, {
                            type: "message",
                            message: "You must be in a party to use party chat.",
                            time: Date.now()
                        });
                        return;
                    }
                    log(`[PARTY] ${data.name}: ${data.message}`);
                    sendToParty(party, data, exclude);
                    return;
                }
                log(`${data.name}: ${data.message}`);
            } else if (data.type === "message") {
                if (data.channel === "guild") delete data.channel;
                log(data.message);
            } else if (data.type === "player") {
                // Merge new player data with existing, preserving party info
                let player = clients.get(ws) || {};
                const previousId = player.id;
                const partyId = player.partyId; // Preserve existing partyId
                const raidId = player.raidId;
                player = {
                    ...player,
                    ...data,
                    partyId: partyId, // Restore partyId
                    raidId
                };
                player.guildTag = data.guildTag = overheadGuildTag(player.id);
                clients.set(ws, player);

                const otherPlayers = Array.from(clients.entries())
                    .map(([_, pdata]) => pdata)
                    .filter((pdata) => pdata.id !== data.id);

                for (const p of otherPlayers) {
                    ws.send(JSON.stringify({
                        type: "player",
                        ...p
                    }));
                }
                registerGuildPlayer(ws, player, previousId !== player.id);
            } else if (data.type === "move") {
                if (!player) return;
                player.x = data.x;
                player.y = data.y;
                player.direction = data.direction;
                clients.set(ws, player);
            } else if (data.type === "turn") {
                if (!player) return;
                player.direction = data.direction;
                clients.set(ws, player);
            } else if (data.type === "transfer") {
                if (!player) return;
                player.mapId = data.mapId;
                player.x = data.x;
                player.y = data.y;
                player.direction = data.direction;
                clients.set(ws, player);
                expireGuildInvites(player);
                exclude.concat(...(Array.from(clients.entries())
                    .map(([_, pdata]) => pdata)
                    .filter((pdata) => pdata.mapId !== data.mapId)));
            } else if (data.type === "jump") {
                if (!player) return;
                player.x += data.xPlus;
                player.y += data.yPlus;
                clients.set(ws, player);
            } else if (data.type === "vanity") {
                // Empty
            } 

            // Lobbies and Parties
            else if (data.type === "lobby") {
                ws.send(JSON.stringify({
                    type: "lobby",
                    lobby: publicLobby(lobbies[data.lobbyId])
                }, (key, value) => {
                    // Replace WebSocket with player data
                    if (value instanceof WebSocket) return clients.get(value) || null;
                    return value;
                }));
            } else if (data.type === "party-create") {
                const lobby = lobbies[data.lobbyId];
                if (lobby && player) {
                    // Check if player is already in a party
                    if (player.partyId) {
                        ws.send(JSON.stringify({
                            type: "party-create",
                            success: false,
                            message: "You are already in a party. Leave your current party first."
                        }));
                        return;
                    }

                    const party = {
                        id: player.id, // Party ID is just party leader's Steam ID
                        name: censorPartyName(`${player.name}'s Party`),
                        members: [],
                        lobbyId: data.lobbyId,
                        createdAt: Date.now(),
                        password: "",
                        customName: false
                    };

                    parties.push(party);
                    lobby.parties.push(party);

                    // Add the creator to their own party
                    if (addPlayerToParty(ws, player, party)) {
                        ws.send(JSON.stringify({
                            type: "party-create",
                            success: true,
                            partyId: party.id
                        }));
                        ws.send(JSON.stringify({
                            type: "message",
                            message: `[PARTY] You created a party: ${party.name}`,
                            time: Date.now()
                        }));
                        notifyLobbyUpdate(party.lobbyId);
                        log(`+ Party created in ${lobby.name} by ${player.name}`);
                    }
                }
            } else if (data.type === "party-join") {
                const lobby = lobbies[data.lobbyId];
                if (lobby && player) {
                    // Check if player is already in a party
                    if (player.partyId) {
                        ws.send(JSON.stringify({
                            type: "party-join",
                            success: false,
                            message: "You are already in a party. Leave your current party first."
                        }));
                        return;
                    }

                    const party = findPartyById(data.partyId);
                    if (party && party.password && cleanPartyText(data.password) !== party.password) {
                        ws.send(JSON.stringify({
                            type: "party-join",
                            success: false,
                            message: "Incorrect password."
                        }));
                        return;
                    }
                    if (party && party.lobbyId === data.lobbyId && addPlayerToParty(ws, player, party)) {
                        ws.send(JSON.stringify({
                            type: "party-join",
                            success: true,
                            partyId: party.id
                        }));
                        // Send to all party members
                        for (const memberWS of party.members) {
                            if (memberWS.readyState === WebSocket.OPEN) {
                                memberWS.send(JSON.stringify({
                                    type: "message",
                                    message: `[PARTY] ${player.name} joined ${party.name}`,
                                    time: Date.now()
                                }));
                            }
                        }
                        sendPartyUpdate(party);
                        notifyLobbyUpdate(party.lobbyId);
                        log(`+ ${player.name} joined ${party.name} in ${lobbies[party.lobbyId].name}`);
                    } else {
                        ws.send(JSON.stringify({
                            type: "party-join",
                            success: false,
                            message: "Could not join party."
                        }));
                    }
                }
            } else if (data.type === "party-rename") {
                const party = leaderParty(player);
                const name = censorPartyName(cleanPartyText(data.name));
                if (!party || !name) {
                    ws.send(JSON.stringify({
                        type: "party-rename",
                        success: false,
                        message: party ? "Party name cannot be empty." : "Only the party leader can rename the party."
                    }));
                    return;
                }
                party.name = name;
                party.customName = true;
                sendPartyUpdate(party);
                notifyLobbyUpdate(party.lobbyId);
                for (const memberWS of party.members) {
                    partyChat(memberWS, `Party renamed to ${party.name}.`);
                }
                ws.send(JSON.stringify({ type: "party-rename", success: true, name: party.name }));
                log(`! ${player.name} renamed party to "${party.name}"`);
            } else if (data.type === "party-password") {
                const party = leaderParty(player);
                if (!party) {
                    ws.send(JSON.stringify({
                        type: "party-password",
                        success: false,
                        message: "Only the party leader can set the password."
                    }));
                    return;
                }
                party.password = cleanPartyText(data.password);
                sendPartyUpdate(party);
                notifyLobbyUpdate(party.lobbyId);
                const locked = !!party.password;
                for (const memberWS of party.members) {
                    partyChat(memberWS, locked ? "Party password updated." : "Party password cleared.");
                }
                ws.send(JSON.stringify({ type: "party-password", success: true, locked }));
                log(`! ${player.name} ${locked ? "set" : "cleared"} the password for "${party.name}"`);
            } else if (data.type === "party-leave") {
                try {
                    if (!player || !player.partyId) {
                        // Always respond, even if not in a party
                        ws.send(JSON.stringify({
                            type: "party-leave",
                            success: false,
                            message: "Not in a party"
                        }));
                        return;
                    }
                    const party = findPartyById(player.partyId);
                    if (party && party.inRaid) {
                        ws.send(JSON.stringify({
                            type: "party-leave",
                            success: false,
                            message: "Cannot leave during a raid."
                        }));
                        return;
                    }
                    if (party) {
                        const wasLeader = party.id === player.id;
                        log(`- ${player.name} left party "${party.name}"`);
                        removePlayerFromParty(ws, player, party);
                        notifyPartyLeave(party, player, false, wasLeader);
                        partyChat(ws, "You left the party.");
                        ws.send(JSON.stringify({
                            type: "party-leave",
                            success: true
                        }));
                    } else {
                        // Party not found but player has partyId
                        player.partyId = null;
                        clients.set(ws, player);
                        ws.send(JSON.stringify({
                            type: "party-leave",
                            success: false,
                            message: "Party not found"
                        }));
                    }
                } catch (err) {
                    console.error("Error handling party-leave:", err);
                    ws.send(JSON.stringify({
                        type: "party-leave",
                        success: false,
                        message: "Server error"
                    }));
                }
            } else if (data.type === "party-ready") {
                if (!player || raidFor(ws)) return;
                player.ready = true;
                clients.set(ws, player);
                const party = findPartyById(player.partyId);
                // Send to all party members
                for (const memberWS of party?.members || []) {
                    if (memberWS.readyState === WebSocket.OPEN) {
                        memberWS.send(JSON.stringify({
                            type: "message",
                            message: `[PARTY] ${player.name} is ready!`,
                            time: Date.now()
                        }));
                        sendPartyReadyUpdate(memberWS, party, player);
                    }
                }
                if (party) notifyLobbyUpdate(party.lobbyId);
                log(`✓ ${player.name} of ${party?.name} has readied up!`);
            } else if (data.type === "party-unready") {
                if (!player || raidFor(ws)) return;
                player.ready = false;
                clients.set(ws, player);
                const party = findPartyById(player.partyId);
                // Send to all party members
                for (const memberWS of party?.members || []) {
                    if (memberWS.readyState === WebSocket.OPEN) {
                        memberWS.send(JSON.stringify({
                            type: "message",
                            message: `[PARTY] ${player.name} is not ready.`,
                            time: Date.now()
                        }));
                        sendPartyReadyUpdate(memberWS, party, player);
                    }
                }
                if (party) notifyLobbyUpdate(party.lobbyId);
                log(`✗ ${player.name} of ${party?.name} has unreadied.`);
            } else if (data.type === "party-start") {
                if (!player) return;
                const party = findPartyById(player?.partyId);
                if (!party || party.id !== player.id || party.inRaid) {
                    ws.send(JSON.stringify({
                        type: "party-start",
                        success: false,
                        message: "Cannot start the raid."
                    }));
                    return;
                }
                if (party) {
                    if (party.members.length < 2) {
                        ws.send(JSON.stringify({
                            type: "party-start",
                            success: false,
                            message: "Party needs at least 2 members to start."
                        }));
                        log(`! ${party.name} cannot start, need at least 2 members.`);
                    } else if (party.members.every(m => {
                        const memberPlayer = clients.get(m);
                        return memberPlayer?.ready;
                    })) {
                        sendTo(ws, { type: "party-start", success: true });
                        // Notify all party members
                        for (const memberWS of party.members) {
                            if (memberWS.readyState === WebSocket.OPEN) {
                                memberWS.send(JSON.stringify({
                                    type: "message",
                                    message: `[PARTY] ${party.name} is starting the battle!`,
                                    time: Date.now()
                                }));
                            }
                        }
                        log(`! ${party.name} is starting: ${lobbies[party.lobbyId].name}!`);
                        startRaid(party);
                    } else {
                        ws.send(JSON.stringify({
                            type: "party-start",
                            success: false,
                            message: "Not all party members are ready."
                        }));
                        log(`! ${party.name} cannot start, not all members are ready.`);
                    }
                }
            } 

            if (data.type === "lobby" || String(data.type).startsWith("party-")) return;
            broadcast(data, exclude);
        } catch (err) {
            console.warn("❌ Invalid message:", String(raw).slice(0, 200), err.message);
        }
    });

    ws.on('close', () => {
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
        if (guildSockets(player.id).length === 0) dropGuildInvites(player.id);
        const guild = guildOf(player.id);
        if (guild) {
            const member = guild.members.find(m => m.id === guildKey(player.id));
            member.lastSeen = Date.now();
            saveGuilds();
            sendGuildUpdate(guild);
        }
        broadcast({
            type: "message",
            message: `${player.name} left the game`,
            time: Date.now()
        });
        broadcast({
            type: "disconnect",
            name: player.name,
            id: player.id
        });
    });
});
