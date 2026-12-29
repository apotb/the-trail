// server.js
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

console.log("! Server running on port 8080");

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

    ws.on('pong', () => {
        ws.isAlive = true;
    });

    ws.on('message', (raw) => {
        try {
            const data = JSON.parse(raw.toString());
            let exclude = [ws];
            let player = clients.get(ws);
            if (typeof data.type === "string" && data.type.startsWith("raid-")) {
                if (player) handleRaidMessage(ws, player, data);
                return;
            }
            if (data.type === "chat") {
                data.message = censorText(data.message);
                data.channel = data.channel === "party" ? "party" : "global";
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
                log(data.message);
            } else if (data.type === "player") {
                // Merge new player data with existing, preserving party info
                let player = clients.get(ws) || {};
                const partyId = player.partyId; // Preserve existing partyId
                const raidId = player.raidId;
                player = {
                    ...player,
                    ...data,
                    partyId: partyId, // Restore partyId
                    raidId
                };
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

            // Other
            else if (data.type === "ping") {
                return ws.send(JSON.stringify({
                    type: "pong",
                    serverTime: Date.now()
                }));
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
