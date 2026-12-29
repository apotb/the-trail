// client.js
let socket;
let serverTimeOffset = 0;

const MAP_CHAT_LIMIT = 10;
const BATTLE_CHAT_LIMIT = 5;
const CHAT_TIME = 15 * 1000;
const CHAT_COMMANDS = [
    { command: "/help", description: "Display all usable commands" },
    { command: "/gc", description: "Switch to global chat" },
    { command: "/pc", description: "Switch to party chat" }
];
const GLOBAL_CHAT_COLOR = "#c8c8c8";
const PARTY_CHAT_COLOR = "#6eb6ff";
const SYSTEM_CHAT_COLOR = "#ffffff";

let chatChannel = "global";

function startMultiplayerConnection(playerName="Guest", ip="the-trail.apotb.com", port="8080") {
    if (socket && socket.readyState === WebSocket.OPEN) return; // prevent duplicates

    const url = `ws://${ip}:${port}`;
    console.log(`🔌 Attempting to connect to ${url}...`);
    socket = new WebSocket(url);

    socket.onopen = async () => {
        console.log("✅ Connected to server!");
        chatChannel = "global";
        await syncTimeWithServer();
        clearPlayers();
        sendPlayer();
        sendMessage(`${playerName} joined the game`);
    };

    socket.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);

            if (typeof data.type === "string" && data.type.startsWith("raid-")) {
                handleRaidMessage(data);
                return;
            }

            // Player data

            if (data.type === "player") {
                if (data.id === API_STEAM.userId()) return;
                if (data.mapId !== $gameMap.mapId()) return;

                let player = $gameTemp._players[data.id];
                if (!player) {
                    if (!(SceneManager._scene instanceof Scene_Map)) return;
                    Yanfly.SpawnEventTemplateAt('Player', data.x, data.y, true);
                    player = $gameMap.LastSpawnedEvent();
                }

                if (player) {
                    SceneManager._scene._spriteset.createBShadow(player.eventId(), player);
                    player.setImage(data.spriteName, data.spriteIndex);
                    player._mapId = data.mapId;
                    player.locate(data.x, data.y);
                    player.setDirection(data.direction);
                    if (player.hasStepAnime() !== data.stepAnime) player.setStepAnime(data.stepAnime);
                    player._shadow = data.shadow;
                    player.refresh();
                    setOtherPlayerName(player, data.name);
                    $gameTemp._players[data.id] = player;
                }
            }

            if (data.type === "move") {
                let player = $gameTemp._players[data.id];
                if (player) {
                    player.setMoveSpeed(data.speed);
                    player.moveToPoint(data.x, data.y);
                    player.x = data.x;
                    player.y = data.y;
                    player.setDirection(data.direction);
                }
            }

            if (data.type === "turn") {
                let player = $gameTemp._players[data.id];
                if (player) {
                    player.setDirection(data.direction);
                }
            }

            if (data.type === "transfer") {
                deletePlayer(data.id);
            }

            if (data.type === "jump") {
                let player = $gameTemp._players[data.id];
                if (player) {
                    player.jump(data.xPlus, data.yPlus);
                }
            }

            if (data.type === "vanity") {
                let player = $gameTemp._players[data.id];
                if (player) player.setImage(data.spriteName, data.spriteIndex);
            }

            // Messages

            if (["chat", "message"].includes(data.type)) addChat(data);

            // Internal

            if (data.type === "party-update" && $gameTemp._inParty) {
                $gameTemp._partyId = data.partyId;
                if (typeof updateLobbyParty === "function") updateLobbyParty(data.partyId);
            }

            if (data.type === "lobby-update" && typeof _lobbyMenu !== "undefined" && _lobbyMenu) {
                if (!data.lobbyId || data.lobbyId === _lobbyMenu._lobbyId) {
                    _lobbyMenu.loadLobbyData(_lobbyMenu._lobbyId);
                }
            }

            if (data.type === "party-ready-update" && typeof _lobbyMenu !== "undefined" && _lobbyMenu) {
                _lobbyMenu.updateMemberReady(data);
            }

            if (data.type === "disconnect") {
                if (typeof RaidBattle !== "undefined") RaidBattle.playerDisconnected(data.id);
                deletePlayer(data.id);
            }

        } catch (e) {
            console.error(e);
            console.log("📩 Raw:", event.data);
        }
    };

    socket.onerror = (err) => console.error("❌ WebSocket error:", err);
    socket.onclose = () => {
        console.warn("🔌 Disconnected.");
        if (typeof RaidBattle !== "undefined") RaidBattle.onDisconnected();
        chatChannel = "global";
        addChat({
            text: "Disconnected",
            time: getDate()
        });
        try {
            for (const playerId in $gameTemp._players) {
                deletePlayer(playerId.toString());
            }
        } catch (e) {
            console.error(e);
        }
    }
}

function setOtherPlayerName(player, name) {
    if (!player || !name) return;
    player._onlineName = name;
    const spriteset = SceneManager._scene && SceneManager._scene._spriteset;
    if (!spriteset || !spriteset._characterSprites) return;
    for (const sprite of spriteset._characterSprites) {
        if (sprite && !sprite._isReflectionSprite && sprite._character === player && sprite._miniLabel) {
            sprite._miniLabel.setText(name);
        }
    }
}

function deletePlayer(playerId) {
    const player = $gameTemp._players[playerId];
    if (player) {
        Yanfly.DespawnEvent(player);
        delete $gameTemp._players[playerId];
    }
}

function syncTimeWithServer() {
    return new Promise((resolve) => {
        const start = Date.now();
        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === "pong") {
                const end = Date.now();
                const roundTrip = end - start;
                serverTimeOffset = data.serverTime + roundTrip / 2 - end;
                socket.removeEventListener("message", listener);
                resolve();
            }
        };
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({ type: "ping" }));
    });
}

function addSystemChat(message, channel) {
    addChat({ type: "message", message, channel, time: getDate() });
}

function isInParty() {
    return !!($gameTemp && $gameTemp._inParty && $gameTemp._partyId);
}

function getChatChannel() {
    if (chatChannel === "party" && !isInParty()) chatChannel = "global";
    return chatChannel;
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
    if (command === "/gc") {
        chatChannel = "global";
        addSystemChat("Switched to global chat.", "global");
        return true;
    }
    if (command === "/pc") {
        if (!isInParty()) {
            addSystemChat("You must be in a party to use party chat.");
            return true;
        }
        chatChannel = "party";
        addSystemChat("Switched to party chat.", "party");
        return true;
    }

    addSystemChat("Unknown command. Type /help for a list of commands.");
    return true;
}

async function sendChat(message) {
    if (handleChatCommand(message)) return;

    if (chatChannel === "party" && !isInParty()) {
        chatChannel = "global";
        addSystemChat("You must be in a party to use party chat.");
        return;
    }

    const channel = getChatChannel();

    const chat = {
        type: "chat",
        channel,
        id: API_STEAM.userId(),
        name: API_STEAM.username(),
        message,
        time: getDate()
    }
    addChat(chat);
    if (!(socket && socket.readyState === WebSocket.OPEN)) return;
    await syncTimeWithServer();
    chat.time = getDate();
    socket.send(JSON.stringify(chat));
}

async function sendMessage(message) {
    await syncTimeWithServer();
    const chat = {
        type: "message",
        message,
        time: getDate()
    }
    addChat(chat);
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(chat));
}

function addChat(chat) {
    if (chat.type === "chat") chat.text = `${chat.name}: ${chat.message}`;

    if (chat.type === "message") chat.text = `${chat.message}`

    if (chat.text) {
        console.log(`💬 ${chat.text}`);
        $gameTemp._chat.push(chat);
        if (chat.type === "chat" && typeof showPlayerOverheadChat === "function") {
            showPlayerOverheadChat(chat);
        }
    }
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
    if (entry.channel === "global" || entry.type === "chat") return GLOBAL_CHAT_COLOR;
    return SYSTEM_CHAT_COLOR;
}

function getChatInputColor() {
    return SYSTEM_CHAT_COLOR;
}

function getDate() {
    return Date.now() + serverTimeOffset;
}

function sendPlayer(override={}) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        const spriteName = $gamePlayer.isInVehicle() ? $gamePlayer.vehicle().characterName() : representative().characterName();
        const spriteIndex = $gamePlayer.isInVehicle() ? $gamePlayer.vehicle().characterIndex() : representative().characterIndex();
        const shadow = $gamePlayer.isInVehicle() ? false : true;
        socket.send(JSON.stringify({
            type: "player",
            name: API_STEAM.username(),
            id: API_STEAM.userId(),
            mapId: $gameMap.mapId(),
            mapName: $gameMap.displayName(),
            x: $gamePlayer.x,
            y: $gamePlayer.y,
            direction: $gamePlayer.direction(),
            stepAnime: $gamePlayer.hasStepAnime(),
            spriteName, spriteIndex, shadow,
            ...override
        }));
    }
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
}

function sendMove(direction) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
            type: "move",
            id: API_STEAM.userId(),
            x: $gamePlayer.x,
            y: $gamePlayer.y,
            direction: direction,
            speed: $gamePlayer.realMoveSpeed()
        }));
    }
}

function sendTurn(direction) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
            type: "turn",
            id: API_STEAM.userId(),
            direction: direction
        }));
    }
}

function sendTransfer(currentMapId, mapId, x, y, direction) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        if (currentMapId !== mapId) {
            Yanfly.ClearSpawnedEvents(currentMapId);
            $gameTemp._players = {};
        };
        socket.send(JSON.stringify({
            type: "transfer",
            id: API_STEAM.userId(),
            mapId, x, y, direction
        }));
    }
}

function sendJump(xPlus, yPlus) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
            type: "jump",
            id: API_STEAM.userId(),
            xPlus, yPlus
        }));
    }
};

function sendVanity(spriteName=undefined, spriteIndex=undefined) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        spriteName = spriteName ?? representative().characterName();
        spriteIndex = spriteIndex ?? representative().characterIndex();
        socket.send(JSON.stringify({
            type: "vanity",
            id: API_STEAM.userId(),
            spriteName, spriteIndex
        }));
    }
};

// Lobbies and Parties

function fetchLobby(lobbyId) {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve(null);
            return;
        }
        
        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === "lobby") {
                socket.removeEventListener("message", listener);
                resolve(data);
            }
        };
        
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({
            type: "lobby",
            lobbyId
        }));
    });
}

function createParty(lobbyId) {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }
        
        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === "party-create") {
                socket.removeEventListener("message", listener);
                resolve(data);
            }
        };
        
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({
            type: "party-create",
            lobbyId
        }));
    });
}

function joinParty(lobbyId, partyId, password="") {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }
        
        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === "party-join") {
                socket.removeEventListener("message", listener);
                resolve(data);
            }
        };
        
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({
            type: "party-join",
            lobbyId, partyId, password
        }));
    });
}

function partyRequest(type, payload={}) {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }

        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === type) {
                socket.removeEventListener("message", listener);
                resolve(data);
            }
        };

        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({ type, ...payload }));
    });
}

function renameParty(name) {
    return partyRequest("party-rename", { name });
}

function setPartyPassword(password) {
    return partyRequest("party-password", { password });
}

function leaveParty() {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            console.warn("Socket not connected when leaving party");
            resolve({ success: false });
            return;
        }
        
        let resolved = false;
        const timeout = setTimeout(() => {
            if (!resolved) {
                resolved = true;
                socket.removeEventListener("message", listener);
                console.error("Leave party request timed out after 5 seconds");
                resolve({ success: false });
            }
        }, 5 * 1000); // 5 second timeout
        
        const listener = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === "party-leave") {
                    if (!resolved) {
                        resolved = true;
                        clearTimeout(timeout);
                        socket.removeEventListener("message", listener);
                        console.log("Party leave response:", data);
                        resolve(data);
                    }
                }
            } catch (e) {
                console.error("Error parsing party-leave response:", e);
            }
        };
        
        socket.addEventListener("message", listener);
        try {
            console.log("Sending party-leave request");
            socket.send(JSON.stringify({
                type: "party-leave"
            }));
        } catch (e) {
            if (!resolved) {
                resolved = true;
                clearTimeout(timeout);
                socket.removeEventListener("message", listener);
                console.error("Failed to send party-leave message:", e);
                resolve({ success: false });
            }
        }
    });
}

function partyReady() {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }
        
        socket.send(JSON.stringify({
            type: "party-ready",
        }));
        resolve({ success: true });
    });
}

function partyUnready() {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }
        
        socket.send(JSON.stringify({
            type: "party-unready",
        }));
        resolve({ success: true });
    });
}

function partyStart() {
    return new Promise((resolve) => {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            resolve({ success: false });
            return;
        }
        
        const listener = (event) => {
            const data = JSON.parse(event.data);
            if (data.type === "party-start") {
                socket.removeEventListener("message", listener);
                resolve(data);
            }
        };
        
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({
            type: "party-start",
        }));
    });
}

// Raids

function sendRaid(type, payload={}) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ ...payload, type }));
    return true;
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

function sendRaidBattleEnd(message) {
    return sendRaid("raid-battle-end", { message });
}

function representative() {
    return $gameActors.actor($gameVariables.value(87) + 1);
};

function disconnectFromServer() {
    chatChannel = "global";
    if (typeof closeChatInput === 'function') closeChatInput();
    if (socket && socket.readyState === WebSocket.OPEN) {
        clearPlayers();
        socket.close(1000, "Client closed connection"); // Normal close code
        console.log("🔌 Disconnected from server.");
    } else {
        console.warn("⚠️ No active connection to disconnect.");
    }
}