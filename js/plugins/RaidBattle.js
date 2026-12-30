/*:
 * @plugindesc Multiplayer raid battles. Place after Online.
 * @author The Trail
 *
 * @help
 * Runs lobby raids: a shared party-select screen followed by a synced
 * battle where each player controls only the members they brought.
 */

var RaidBattle = {};

(function() {

const RAIDS = {
    laeryidyean_ex: {
        troop: 53,
        setup: ["battle_apocalypse_1", "Victory2", "Battle3", false, true, true],
        battleback: ["Meadow", "Forest"]
    },
    baron_smirnoff_ex: {
        troop: 133,
        setup: ["battle_smirnoff", "Victory2", "Battle3", false, true, true]
    }
};

const CLONE_BASE = 1001;
const EVENT_ACK_TIMEOUT = 45 * 1000;
const MIGRATION_TIMEOUT = 10 * 1000;
const SYNC_SWITCHES = [78, 79, 111];
const SYNC_VARIABLES = [6, 53];
const OWNER_SWITCHES = [61];
const OWNER_VARIABLES = [52];
const TP_SKILLS = { 1: 22, 2: 23, 3: 24, 4: 25 };
const MAX_QUEUED_PACKETS = 64;
const BATTLE_PHASES = ['start', 'turn', 'turnEnd'];

RaidBattle.session = null;

function alias(obj, name, fn) {
    const original = obj[name];
    obj[name] = function() {
        return fn.call(this, original, arguments);
    };
    Object.defineProperty(obj[name], 'length', { value: original.length });
    return original;
}

function call(original, self, args) {
    return original.apply(self, args);
}

function me() {
    const s = RaidBattle.session;
    return s && s.meId ? s.meId : onlineId();
}

function S() {
    return RaidBattle.session;
}

RaidBattle.isActive = function() {
    return !!S();
};

RaidBattle.inBattle = function() {
    const s = S();
    return !!s && s.inBattle;
};

RaidBattle.isHost = function() {
    const s = S();
    return !!s && s.hostId === me();
};

function playerById(id) {
    const s = S();
    return s ? s.players.find(p => p.id === id) : null;
}

//=============================================================================
// Packets
//=============================================================================

function own(object, key) {
    return !!object && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);
}

function isNum(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function dbEntry(db, id) {
    return Number.isInteger(id) && id > 0 && db[id] ? db[id] : null;
}

function intIn(value, min, max, fallback = 0) {
    return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function index8(value) {
    const index = typeof value === 'string' && value !== '' ? Number(value) : value;
    return Number.isInteger(index) && index >= 0 && index <= 7 ? index : -1;
}

function cleanPreview(preview) {
    if (!preview || typeof preview !== 'object') return null;
    const actorId = intIn(preview.actorId, 1, 4);
    const actor = dbEntry($dataActors, actorId);
    if (!actor) return null;
    let character = preview.character;
    let index = index8(preview.index);
    if (!isImageName('characters', character) || index < 0) {
        character = actor.characterName;
        index = actor.characterIndex;
    }
    return {
        actorId,
        name: cleanName(preview.name) || actor.name,
        level: intIn(preview.level, 1, actor.maxLevel, actor.initialLevel),
        battler: isImageName('sv_actors', preview.battler) ? preview.battler : actor.battlerName,
        character,
        index
    };
}

function cleanSelectPlayers(players) {
    if (!Array.isArray(players)) return [];
    return players.slice(0, 4).filter(p => p && isPlayerId(p.id)).map(p => ({
        id: p.id,
        name: cleanName(p.name) || 'Player',
        count: intIn(p.count, 0, 4),
        connected: p.connected !== false,
        picks: Array.isArray(p.picks) ? p.picks.slice(0, 4).map(cleanPreview).filter(Boolean) : [],
        preview: cleanPreview(p.preview)
    }));
}

function isQueued(data) {
    return Number.isInteger(data.epoch) && Number.isInteger(data.seq) && data.seq >= 0;
}

RaidBattle.handleMessage = function(data) {
    const s = S();
    switch (data.type) {
        case "raid-select-start": {
            const config = typeof data.lobbyId === 'string' && own(RAIDS, data.lobbyId) ? RAIDS[data.lobbyId] : null;
            const players = cleanSelectPlayers(data.players);
            if (!config || !players.some(p => p.id === onlineId()) || !players.some(p => p.id === data.hostId)) return;
            RaidBattle.beginSelect(Object.assign({}, data, {
                name: cleanName(data.name, 48),
                troop: config.troop,
                deadline: isNum(data.deadline) ? data.deadline : getDate() + 60000,
                players
            }));
            break;
        }
        case "raid-select-update":
            if (s && s.phase === 'select') RaidBattle.updateSelect(cleanSelectPlayers(data.players));
            break;
        case "raid-select-timeout":
            if (s && s.phase === 'select') RaidBattle.autoPick();
            break;
        case "raid-battle-start": {
            if (!s || s.phase !== 'select' || !Array.isArray(data.lineup) || !Array.isArray(data.players) || !playerById(data.hostId)) return;
            const seen = new Set();
            const lineup = [];
            for (const entry of data.lineup.slice(0, 4)) {
                if (!entry || !playerById(entry.ownerId) || !entry.snapshot) return;
                const actorId = intIn(entry.actorId, 1, 4);
                const preview = cleanPreview(entry.snapshot.preview);
                if (!actorId || !preview || seen.has(entry.ownerId + ':' + actorId)) return;
                seen.add(entry.ownerId + ':' + actorId);
                if (entry.ownerId === me() && !$gameActors._data[actorId]) return;
                lineup.push({ ownerId: entry.ownerId, actorId, snapshot: Object.assign({}, entry.snapshot, { preview }) });
            }
            if (!lineup.length) return;
            RaidBattle.queueBattle(Object.assign({}, data, { lineup, seed: intIn(data.seed, 1, 0x7fffffff, 1) }));
            break;
        }
        case "raid-player-left":
            if (s && playerById(data.id) && playerById(data.hostId)) RaidBattle.playerLeft(data.id, data.hostId);
            break;
        case "raid-action":
            if (s && isQueued(data) && data.from !== me() && playerById(data.from)) RaidBattle.receiveAction(data);
            break;
        case "raid-state":
            if (s && isQueued(data) && (data.kind === 'check' || data.kind === 'commit')) RaidBattle.receiveState(data);
            break;
        case "raid-event-ack":
            if (s && isQueued(data) && playerById(data.from)) RaidBattle.receiveAck(data);
            break;
        case "raid-ended":
            RaidBattle.serverEnded(data);
            break;
    }
};

RaidBattle.beginSelect = function(data) {
    if (S() && S().inBattle) return;
    const session = {
        meId: onlineId(),
        raidId: data.raidId,
        lobbyId: data.lobbyId,
        name: data.name,
        troop: data.troop,
        hostId: data.hostId,
        deadline: data.deadline,
        phase: 'select',
        players: data.players.map(p => Object.assign({}, p, { connected: p.connected !== false })),
        inBattle: false,
        entered: false,
        timedOut: false,
        pendingBattle: null,
        inbox: [],
        acks: {},
        actions: [],
        epoch: 0,
        seq: 0
    };
    RaidBattle.session = session;
    closeLobbyMenuForRaid();
    session.localPicks = [];
    const roster = RaidBattle.livingMembers().map(actor => ({
        actorId: actor.actorId(),
        preview: RaidBattle.previewOf(actor),
        snapshot: RaidBattle.serializeActor(actor)
    }));
    sendRaidRoster(roster, RaidBattle.localProfile());
    RaidBattle.tryEnterSelect();
};

RaidBattle.tryEnterSelect = function() {
    const s = S();
    if (!s || s.entered || s.phase !== 'select') return;
    const scene = SceneManager._scene;
    if (!scene || SceneManager.isSceneChanging()) return;
    if (scene instanceof Scene_Map) {
        closeLobbyMenuForRaid();
        s.entered = true;
        SceneManager.push(Scene_RaidSelect);
    } else if (SceneManager._preserved instanceof Scene_Map && !(scene instanceof Scene_Battle)) {
        SceneManager._stack = [Scene_Map];
        s.entered = true;
        SceneManager.goto(Scene_RaidSelect);
    }
};

RaidBattle.updateSelect = function(players) {
    const s = S();
    for (const update of players) {
        const p = playerById(update.id);
        if (!p) continue;
        p.connected = update.connected;
        p.count = update.count;
        if (p.id === me()) {
            if (s.timedOut) {
                p.picks = update.picks;
                p.preview = null;
                s.localPicks = update.picks.map(pick => pick.actorId);
            }
            continue;
        }
        p.picks = update.picks;
        p.preview = update.preview;
    }
    s.selectDirty = true;
};

RaidBattle.localPlayer = function() {
    return playerById(me());
};

RaidBattle.livingMembers = function() {
    const battle = $gameParty.battleMembers();
    const rest = $gameParty.allMembers().filter(a => a && !battle.contains(a));
    return battle.concat(rest).filter(a => a && a.actorId() >= 1 && a.actorId() <= 4 && a.isAlive());
};

RaidBattle.previewOf = function(actor) {
    return {
        actorId: actor.actorId(),
        name: actor.name(),
        level: actor.level,
        battler: actor.battlerName(),
        character: actor.characterName(),
        index: actor.characterIndex()
    };
};

RaidBattle.setLocalPreview = function(actor) {
    const s = S();
    const p = RaidBattle.localPlayer();
    if (!s || !p || s.timedOut || p.picks.length >= p.count) return;
    const id = actor ? actor.actorId() : null;
    const current = p.preview ? p.preview.actorId : null;
    if (id === current) return;
    p.preview = actor ? RaidBattle.previewOf(actor) : null;
    sendRaidPreview(id);
    s.selectDirty = true;
};

RaidBattle.pickLocal = function(actor) {
    const s = S();
    const p = RaidBattle.localPlayer();
    if (!actor || !p || s.timedOut || p.picks.length >= p.count) return false;
    const id = actor.actorId();
    if (s.localPicks.contains(id)) return false;
    s.localPicks.push(id);
    p.picks.push(RaidBattle.previewOf(actor));
    p.preview = null;
    sendRaidPick(id);
    s.selectDirty = true;
    return true;
};

RaidBattle.unpickLocal = function() {
    const s = S();
    const p = RaidBattle.localPlayer();
    if (!s || !p || s.timedOut || s.pendingBattle || p.picks.length === 0) return false;
    s.localPicks.pop();
    p.picks.pop();
    p.preview = null;
    sendRaidUnpick();
    s.selectDirty = true;
    return true;
};

RaidBattle.autoPick = function() {
    const s = S();
    const p = RaidBattle.localPlayer();
    if (!s || !p || s.timedOut || s.phase !== 'select') return;
    s.timedOut = true;
    for (const actor of RaidBattle.livingMembers()) {
        if (p.picks.length >= p.count) break;
        if (s.localPicks.contains(actor.actorId())) continue;
        s.localPicks.push(actor.actorId());
        p.picks.push(RaidBattle.previewOf(actor));
        sendRaidPick(actor.actorId());
    }
    p.preview = null;
    s.selectDirty = true;
    sendRaidSelectTimeout();
};

RaidBattle.queueBattle = function(data) {
    const s = S();
    s.pendingBattle = data;
    s.hostId = data.hostId;
};

RaidBattle.serverEnded = function(data) {
    const s = S();
    $gameTemp._isReady = false;
    if (data.partyId !== undefined) {
        $gameTemp._partyId = data.partyId;
        $gameTemp._inParty = !!data.partyId;
    }
    if (!s) return;
    s.serverDone = true;
    s.partyId = data.partyId;
    if (!s.inBattle) {
        s.cancelled = true;
        if (!s.entered) RaidBattle.finish();
        return;
    }
    if (!s.ended) {
        if (!RaidBattle.isHost() && s.inbox.length > 0) s.takeOverPending = true;
        else RaidBattle.takeOverLocally();
    }
};

function checkRaidConnection() {
    const s = S();
    if (s && !s.offline && !s.ended && (!socket || socket.readyState === WebSocket.CLOSED)) RaidBattle.onDisconnected();
}

RaidBattle.onDisconnected = function() {
    const s = S();
    if (!s || s.offline) return;
    s.serverDone = true;
    s.offline = true;
    if (!s.inBattle) {
        s.cancelled = true;
        if (!s.entered) RaidBattle.finish();
        return;
    }
    if (!s.ended) RaidBattle.takeOverLocally();
};

function finishPendingTakeOver() {
    const s = S();
    if (!s.takeOverPending) return false;
    if (s.inbox.some(d => d.seq > s.seq || (d.seq === s.seq && d.kind === 'commit'))) return false;
    s.takeOverPending = false;
    RaidBattle.takeOverLocally();
    return true;
}

RaidBattle.takeOverLocally = function() {
    const s = S();
    for (const p of s.players) {
        if (p.id !== me()) p.connected = false;
    }
    s.takeOverPending = false;
    if (s.hostId !== me()) RaidBattle.migrateHost(me());
};

RaidBattle.finish = function() {
    const s = S();
    if (!s) return;
    if (s.inBattle || s.saved) RaidBattle.restoreParty();
    RaidBattle.session = null;
    finishRaidLobby(s.offline ? null : (s.partyId !== undefined ? s.partyId : undefined));
};

//=============================================================================
// Selection scene
//=============================================================================

function Scene_RaidSelect() {
    this.initialize.apply(this, arguments);
}
window.Scene_RaidSelect = Scene_RaidSelect;
Scene_RaidSelect.prototype = Object.create(Scene_MenuBase.prototype);
Scene_RaidSelect.prototype.constructor = Scene_RaidSelect;

Scene_RaidSelect.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
};

Scene_RaidSelect.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    this.setBackgroundOpacity(96);
    this.createHeader();
    this.createSlots();
    this.createMemberList();
    const height = this._members.y + this._members.height - this._header.y;
    const offset = Math.floor((Graphics.boxHeight - height) / 2) - this._header.y;
    for (const item of [this._header, ...this._slots, ...this._slotSprites, this._members]) item.y += offset;
    this.refreshSlots();
    this.startFadeIn(12, false);
};

Scene_RaidSelect.prototype.createHeader = function() {
    this._header = new Window_RaidHeader(40, 16, Graphics.boxWidth - 80);
    this.addWindow(this._header);
};

Scene_RaidSelect.prototype.createSlots = function() {
    this._slots = [];
    this._slotSprites = [];
    const s = S();
    const width = 280;
    const gap = 16;
    const total = width * 4 + gap * 3;
    const startX = Math.floor((Graphics.boxWidth - total) / 2);
    const y = this._header.y + this._header.height + 8;
    const height = 300;
    let index = 0;
    this._spriteLayer = new Sprite();
    for (const player of s.players) {
        for (let i = 0; i < player.count && index < 4; i++, index++) {
            const slot = new Window_RaidSlot(startX + index * (width + gap), y, width, height, player.id, i);
            this._slots.push(slot);
            this.addWindow(slot);
            const sprite = new Sprite_RaidPreview();
            sprite.x = slot.x + width / 2;
            sprite.y = y + height - 64;
            this._slotSprites.push(sprite);
            this._spriteLayer.addChild(sprite);
        }
    }
    this.addChild(this._spriteLayer);
    this._slotsBottom = y + height;
};

Scene_RaidSelect.prototype.createMemberList = function() {
    const y = this._slotsBottom + 8;
    this._members = new Window_RaidMemberList(40, y, Graphics.boxWidth - 80);
    this._members.setHandler('ok', this.onMemberOk.bind(this));
    this._members.setHandler('cancel', this.onMemberCancel.bind(this));
    this.addWindow(this._members);
    this._members.select(this._members.firstAvailable());
    this._members.activate();
    this.updatePreview();
};

Scene_RaidSelect.prototype.update = function() {
    Scene_MenuBase.prototype.update.call(this);
    const s = S();
    if (!s) {
        if (!SceneManager.isSceneChanging()) SceneManager.pop();
        return;
    }
    if (s.cancelled) {
        if (!SceneManager.isSceneChanging()) {
            RaidBattle.finish();
            SceneManager.pop();
        }
        return;
    }
    const remaining = Math.max(0, Math.ceil((s.deadline - getDate()) / 1000));
    if (!s.timedOut && !s.pendingBattle && remaining <= 0) RaidBattle.autoPick();
    this._header.setStatus(remaining, this.statusText());
    if (s.timedOut || s.pendingBattle) {
        if (this._members.active) this._members.deactivate();
    }
    this.updatePreview();
    if (s.selectDirty) this.refreshSlots();
    if (s.pendingBattle && !s.launching) {
        s.launching = true;
        this._launchWait = 45;
        this._members.deactivate();
        this.showLineup(s.pendingBattle);
    }
    if (s.launching && !SceneManager.isSceneChanging() && --this._launchWait <= 0) {
        RaidBattle.launchBattle();
    }
};

Scene_RaidSelect.prototype.statusText = function() {
    const s = S();
    const p = RaidBattle.localPlayer();
    if (s.pendingBattle) return "Starting raid...";
    if (s.timedOut || (p && p.picks.length >= p.count)) return "Waiting for other players...";
    const count = p ? p.count : 0;
    return `Choose ${count} party member${count === 1 ? '' : 's'}`;
};

Scene_RaidSelect.prototype.showLineup = function(data) {
    const s = S();
    for (const p of s.players) p.picks = [];
    for (const entry of data.lineup) {
        const p = playerById(entry.ownerId);
        if (p) p.picks.push(entry.snapshot.preview);
        if (p) p.preview = null;
    }
    const local = RaidBattle.localPlayer();
    if (local) s.localPicks = local.picks.map(pick => pick.actorId);
    this.refreshSlots();
};

Scene_RaidSelect.prototype.updatePreview = function() {
    const s = S();
    if (!s || s.timedOut || s.pendingBattle) return;
    const actor = this._members.item();
    if (actor && !s.localPicks.contains(actor.actorId())) RaidBattle.setLocalPreview(actor);
    else RaidBattle.setLocalPreview(null);
};

Scene_RaidSelect.prototype.refreshSlots = function() {
    const s = S();
    s.selectDirty = false;
    this._slots.forEach((slot, i) => {
        const p = playerById(slot._ownerId);
        const pick = p.picks[slot._position] || null;
        const preview = !pick && slot._position === p.picks.length ? p.preview : null;
        slot.setContent(pick || preview, !pick);
        this._slotSprites[i].setPreview(pick || preview, !pick);
    });
    this._members.refresh();
};

Scene_RaidSelect.prototype.onMemberOk = function() {
    const actor = this._members.item();
    RaidBattle.pickLocal(actor);
    const next = this._members.firstAvailable();
    const p = RaidBattle.localPlayer();
    if (p && p.picks.length < p.count && next >= 0) this._members.select(next);
    this._members.activate();
};

Scene_RaidSelect.prototype.onMemberCancel = function() {
    if (RaidBattle.unpickLocal()) SoundManager.playCancel();
    this._members.activate();
};

function Window_RaidHeader() {
    this.initialize.apply(this, arguments);
}
Window_RaidHeader.prototype = Object.create(Window_Base.prototype);
Window_RaidHeader.prototype.constructor = Window_RaidHeader;

Window_RaidHeader.prototype.initialize = function(x, y, width) {
    Window_Base.prototype.initialize.call(this, x, y, width, this.fittingHeight(1));
    this._time = -1;
    this._status = '';
};

Window_RaidHeader.prototype.standardPadding = function() {
    return 12;
};

Window_RaidHeader.prototype.setStatus = function(time, status) {
    if (time === this._time && status === this._status) return;
    this._time = time;
    this._status = status;
    this.contents.clear();
    const w = this.contentsWidth();
    const s = S();
    this.changeTextColor(this.systemColor());
    this.drawText((s && s.name) || 'Raid', 0, 0, w / 3, 'left');
    this.resetTextColor();
    const statusWidth = w / 2 - 50;
    this.drawText(status, w - statusWidth, 0, statusWidth, 'right');
    if (time <= 10) this.changeTextColor(this.crisisColor());
    this.drawText(time + 's', w / 2 - 50, 0, 100, 'center');
    this.resetTextColor();
};

function Window_RaidSlot() {
    this.initialize.apply(this, arguments);
}
Window_RaidSlot.prototype = Object.create(Window_Base.prototype);
Window_RaidSlot.prototype.constructor = Window_RaidSlot;

Window_RaidSlot.prototype.initialize = function(x, y, width, height, ownerId, position) {
    this._ownerId = ownerId;
    this._position = position;
    Window_Base.prototype.initialize.call(this, x, y, width, height);
    this.setContent(null, true);
};

Window_RaidSlot.prototype.standardPadding = function() {
    return 12;
};

Window_RaidSlot.prototype.setContent = function(entry, preview) {
    const p = playerById(this._ownerId);
    const key = [entry ? entry.actorId + entry.name + entry.level : '', preview, p && p.connected].join('|');
    if (key === this._key) return;
    this._key = key;
    this.contents.clear();
    const w = this.contentsWidth();
    const h = this.contentsHeight();
    const owner = (p && p.name) || 'Player';
    this.contents.fontSize = 20;
    this.changeTextColor(this._ownerId === me() ? this.textColor(3) : this.systemColor());
    this.drawText(p && p.connected === false ? owner + ' (offline)' : owner, 0, 0, w, 'center');
    this.resetFontSettings();
    if (!entry) return;
    this.changePaintOpacity(!preview);
    this.drawText(`${entry.name}  Lv ${entry.level}`, 0, h - this.lineHeight(), w, 'center');
    this.changePaintOpacity(true);
};

function Sprite_RaidPreview() {
    this.initialize.apply(this, arguments);
}
Sprite_RaidPreview.prototype = Object.create(Sprite.prototype);
Sprite_RaidPreview.prototype.constructor = Sprite_RaidPreview;

Sprite_RaidPreview.prototype.initialize = function() {
    Sprite.prototype.initialize.call(this);
    this.anchor.x = 0.5;
    this.anchor.y = 1;
    this._tick = 0;
    this.visible = false;
};

Sprite_RaidPreview.prototype.setPreview = function(entry, preview) {
    if (!entry || !entry.battler) {
        this.visible = false;
        this._name = null;
        return;
    }
    this.visible = true;
    if (this._name !== entry.battler) {
        this._name = entry.battler;
        this.bitmap = ImageManager.loadSvActor(entry.battler);
    }
    if (preview) {
        this.setColorTone([0, 0, 0, 255]);
        this.setBlendColor([110, 110, 110, 110]);
        this.opacity = 190;
    } else {
        this.setColorTone([0, 0, 0, 0]);
        this.setBlendColor([0, 0, 0, 0]);
        this.opacity = 255;
    }
    this.updateFrame();
};

Sprite_RaidPreview.prototype.update = function() {
    Sprite.prototype.update.call(this);
    if (!this.visible || !this.bitmap) return;
    this._tick++;
    this.updateFrame();
};

Sprite_RaidPreview.prototype.updateFrame = function() {
    const bitmap = this.bitmap;
    if (!bitmap || !bitmap.isReady() || bitmap.width === 0) {
        this.setFrame(0, 0, 0, 0);
        return;
    }
    const cw = bitmap.width / 9;
    const ch = bitmap.height / 6;
    const pattern = [0, 1, 2, 1][Math.floor(this._tick / 12) % 4];
    this.setFrame(pattern * cw, 0, cw, ch);
    const scale = Math.min(3, 170 / ch);
    this.scale.set(scale, scale);
};

function Window_RaidMemberList() {
    this.initialize.apply(this, arguments);
}
Window_RaidMemberList.prototype = Object.create(Window_Selectable.prototype);
Window_RaidMemberList.prototype.constructor = Window_RaidMemberList;

Window_RaidMemberList.prototype.initialize = function(x, y, width) {
    this._data = RaidBattle.livingMembers().sort((a, b) => a.actorId() - b.actorId());
    const height = this.itemHeight() + this.standardPadding() * 2;
    Window_Selectable.prototype.initialize.call(this, x, y, width, height);
    this._hoverX = TouchInput._mouseOverX;
    this._hoverY = TouchInput._mouseOverY;
    this.refresh();
};

Window_RaidMemberList.prototype.maxCols = function() {
    return 4;
};

Window_RaidMemberList.prototype.itemHeight = function() {
    return this.lineHeight() * 2 + 8;
};

Window_RaidMemberList.prototype.maxItems = function() {
    return this._data ? this._data.length : 0;
};

Window_RaidMemberList.prototype.item = function() {
    return this._data[this.index()] || null;
};

Window_RaidMemberList.prototype.isPicked = function(actor) {
    const s = S();
    return !!s && s.localPicks.contains(actor.actorId());
};

Window_RaidMemberList.prototype.isCurrentItemEnabled = function() {
    const actor = this.item();
    const p = RaidBattle.localPlayer();
    return !!actor && !!p && !this.isPicked(actor) && p.picks.length < p.count;
};

Window_RaidMemberList.prototype.firstAvailable = function() {
    return this._data.findIndex(actor => !this.isPicked(actor));
};

Window_RaidMemberList.prototype.processCancel = function() {
    if (this.isCancelEnabled()) this.callCancelHandler();
};

Window_RaidMemberList.prototype.update = function() {
    Window_Selectable.prototype.update.call(this);
    const x = TouchInput._mouseOverX;
    const y = TouchInput._mouseOverY;
    if (x === this._hoverX && y === this._hoverY) return;
    this._hoverX = x;
    this._hoverY = y;
    if (!this.isOpenAndActive() || x === undefined) return;
    const index = this.hitTest(this.canvasToLocalX(x), this.canvasToLocalY(y));
    if (index >= 0 && index !== this.index()) {
        this.select(index);
        SoundManager.playCursor();
    }
};

Window_RaidMemberList.prototype.drawItem = function(index) {
    const actor = this._data[index];
    if (!actor) return;
    const rect = this.itemRectForText(index);
    const picked = this.isPicked(actor);
    const p = RaidBattle.localPlayer();
    this.changePaintOpacity(!picked && p && p.picks.length < p.count);
    this.drawActorCharacter(actor, rect.x + 24, rect.y + rect.height - 8);
    const x = rect.x + 56;
    const w = rect.width - 56;
    this.drawActorName(actor, x, rect.y + 4, w);
    if (picked) {
        this.changeTextColor(this.textColor(3));
        this.drawText('Selected', x, rect.y + 4 + this.lineHeight(), w);
        this.resetTextColor();
    } else {
        this.drawActorHp(actor, x, rect.y + 4 + this.lineHeight(), w);
    }
    this.changePaintOpacity(true);
};

//=============================================================================
// Serialization and clone party
//=============================================================================

function dbFor(dataClass) {
    if (dataClass === 'skill') return $dataSkills;
    if (dataClass === 'item') return $dataItems;
    if (dataClass === 'weapon') return $dataWeapons;
    if (dataClass === 'armor') return $dataArmors;
    return null;
}

function classOf(item) {
    if (DataManager.isSkill(item)) return 'skill';
    if (DataManager.isItem(item)) return 'item';
    if (DataManager.isWeapon(item)) return 'weapon';
    if (DataManager.isArmor(item)) return 'armor';
    return '';
}

function baseId(item) {
    return item.baseItemId || item.id;
}

function bagKey(item) {
    return classOf(item) + ':' + baseId(item);
}

function isBaseEntry(db, id) {
    const entry = dbEntry(db, id);
    if (!entry || entry.baseItemId) return null;
    return db === $dataSkills || id <= Yanfly.Param.ItemStartingId ? entry : null;
}

function baseEntries(db) {
    const out = [];
    const end = db === $dataSkills ? db.length : Math.min(db.length, Yanfly.Param.ItemStartingId + 1);
    for (let id = 1; id < end; id++) {
        if (db[id] && !db[id].baseItemId) out.push(db[id]);
    }
    return out;
}

RaidBattle.serializeActor = function(actor) {
    const equips = {};
    for (const slot of actor._equips || []) {
        const item = slot && slot.object();
        if (!item || !item.baseItemId || !slot.isEquipItem()) continue;
        const upgrades = (item.slotsApplied || []).map(entry => {
            if (!Array.isArray(entry) || !entry[1]) return 0;
            return entry[1].baseItemId || entry[1].id || 0;
        });
        equips[slot._dataClass + ':' + item.id] = {
            base: item.baseItemId,
            params: item.params.slice(),
            traits: item.traits.map(t => ({ code: t.code, dataId: t.dataId, value: t.value })),
            amplify: Object.assign({}, item.elementAmplify),
            upgrades,
            weight: item._weight || 0,
            name: item.priorityName || '',
            prefix: (item.namePrefix || '').trim(),
            icon: item.iconIndex,
            boost: item.boostCount || 0
        };
    }
    return {
        preview: RaidBattle.previewOf(actor),
        actor: serializeActorData(actor),
        equips
    };
};

function serializeActorData(actor) {
    const shell = Object.assign(Object.create(Game_Actor.prototype), actor);
    for (const key of Object.keys(shell)) {
        if (CACHE_FIELDS.has(key) || /cache|gauge|sprite|refresh|Texture|Opacity/i.test(key)) delete shell[key];
    }
    shell._actions = [];
    shell._result = new Game_ActionResult();
    shell._damagePopup = [];
    shell._animations = [];
    return JsonEx.stringify(shell);
}

let upgradeCatalog = null;

function upgradeTraitKey(line) {
    const trait = /code:\s*(\d+),\s*dataId:\s*(\d+),\s*value:\s*(-?[\d.]+)/.exec(line);
    return trait ? [Number(trait[1]), Number(trait[2]), Number(trait[3])].join(':') : null;
}

function traitKey(trait) {
    return [trait.code, trait.dataId, trait.value].join(':');
}

function getUpgradeCatalog() {
    if (upgradeCatalog) return upgradeCatalog;
    const catalog = { prefixes: new Set(), icons: new Set() };
    for (const item of baseEntries($dataItems)) {
        for (const line of item.upgradeEffect || []) {
            const prefix = /PREFIX:[ ](.*)/i.exec(line);
            if (prefix) catalog.prefixes.add(prefix[1].trim());
            const icon = /ICON:[ ](\d+)/i.exec(line);
            if (icon) catalog.icons.add(Number(icon[1]));
        }
    }
    upgradeCatalog = catalog;
    return catalog;
}

function addTempItem(dataClass, data) {
    const s = S();
    const db = dataClass === 'weapon' || dataClass === 'armor' ? dbFor(dataClass) : null;
    const base = db && data && typeof data === 'object' ? isBaseEntry(db, data.base) : null;
    if (!base || !DataManager.isIndependent(base)) return 0;
    const catalog = getUpgradeCatalog();
    const item = JsonEx.makeDeepCopy(base);
    item.id = db.length;
    ItemManager.setNewIndependentItem(base, item);
    ItemManager.onCreationEval(base, item);
    if (DataManager.initRarity) DataManager.initRarity(item);

    item.slotsApplied = [];
    let cost = 0;
    const granted = new Map();
    for (const id of Array.isArray(data.upgrades) ? data.upgrades.slice(0, 64) : []) {
        if (id === 0) {
            item.slotsApplied.push('---');
            continue;
        }
        const effect = isBaseEntry($dataItems, id);
        if (!effect || !effect.upgradeEffect || !effect.upgradeEffect.length) continue;
        ItemManager.addIUSLine(item, effect);
        cost += effect.upgradeSlotCost || 0;
        for (const line of effect.upgradeEffect) {
            const key = upgradeTraitKey(line);
            if (key) granted.set(key, (granted.get(key) || 0) + 1);
        }
    }
    item.upgradeSlots = Math.max(0, (base.upgradeSlots || 0) - cost);

    if (Array.isArray(data.params) && data.params.length === 8) {
        item.params = data.params.map((p, i) => isNum(p) ? Math.max(-9999, Math.min(99999, p)) : base.params[i]);
    }
    if (Array.isArray(data.traits)) {
        const remaining = item.traits.map(traitKey);
        for (const trait of data.traits.slice(0, 80)) {
            if (!trait || !isNum(trait.code) || !isNum(trait.dataId) || !isNum(trait.value)) continue;
            const key = traitKey(trait);
            const index = remaining.indexOf(key);
            if (index >= 0) {
                remaining.splice(index, 1);
                continue;
            }
            if (!(granted.get(key) > 0)) continue;
            granted.set(key, granted.get(key) - 1);
            item.traits.push({ code: trait.code, dataId: trait.dataId, value: trait.value });
        }
    }
    if (data.amplify && typeof data.amplify === 'object') {
        const amplify = Object.assign({}, item.elementAmplify);
        for (const key of Object.keys(data.amplify)) {
            const element = intIn(Number(key), 1, $dataSystem.elements.length - 1);
            const rate = data.amplify[key];
            if (element && isNum(rate)) amplify[element] = Math.max(-10, Math.min(10, rate));
        }
        item.elementAmplify = amplify;
    }
    if (isNum(data.weight) && data.weight) item._weight = Math.max(-10000, Math.min(10000, data.weight));
    item.boostCount = intIn(data.boost, 0, 1000);
    const name = cleanName(data.name, Yanfly.Param.ItemRenameMaxLength || 32);
    if (name && !base.setPriorityName) ItemManager.setPriorityName(item, name);
    const prefix = typeof data.prefix === 'string' ? data.prefix.trim() : '';
    if (catalog.prefixes.has(prefix)) ItemManager.setNamePrefix(item, prefix);
    if (catalog.icons.has(data.icon)) item.iconIndex = data.icon;
    else if (/item\.iconIndex/.test(String(base.onCreationEval || '')) && intIn(data.icon, 0, 4095, -1) >= 0) item.iconIndex = data.icon;
    ItemManager.updateItemName(item);

    db.push(item);
    s.tempItems.push({ dataClass, id: item.id, item });
    return item.id;
}

const ACTOR_CLASSES = { Game_Actor, Game_Item, Game_Action, Game_ActionResult };
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Decodes JsonEx output while only creating the classes an actor is made of.
function decodeActor(json) {
    if (typeof json !== 'string' || json.length > 512 * 1024) return null;
    let raw;
    try {
        raw = JSON.parse(json);
    } catch (e) {
        return null;
    }
    if (!raw || typeof raw !== 'object' || raw['@'] !== 'Game_Actor') return null;
    let budget = 20000;
    const decode = (value, depth) => {
        if (value === null || typeof value !== 'object') return value;
        if (depth > 10 || --budget < 0) throw new Error('Actor data is too large');
        if (own(value, '@r')) return null;
        const body = Array.isArray(value) ? value : value['@a'];
        if (Array.isArray(body)) {
            if (body.length > 3000) throw new Error('Actor data is too large');
            return body.map(entry => decode(entry, depth + 1));
        }
        const cls = value['@'];
        if (cls !== undefined && (typeof cls !== 'string' || !own(ACTOR_CLASSES, cls))) return null;
        const out = cls ? Object.create(ACTOR_CLASSES[cls].prototype) : {};
        for (const key of Object.keys(value)) {
            if (key[0] === '@' || UNSAFE_KEYS.has(key)) continue;
            out[key] = decode(value[key], depth + 1);
        }
        return out;
    };
    try {
        return decode(raw, 0);
    } catch (e) {
        console.warn('Rejected raid actor:', e.message);
        return null;
    }
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function keyId(key) {
    const id = Number(key);
    return Number.isInteger(id) && id >= 0 && String(id) === key ? id : -1;
}

function numMap(value, accept, max = 1e9) {
    if (!isPlainObject(value)) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
        const id = keyId(key);
        const n = value[key];
        if (id >= 0 && accept(id) && isNum(n)) out[id] = Math.max(-max, Math.min(max, n));
    }
    return out;
}

function createActorShell(entry) {
    const actor = Object.create(Game_Actor.prototype);
    actor.initEquips = function() {
        this._equips = this.currentClass().equipSlots.map(() => new Game_Item());
    };
    actor.initIndependentEquips = function() {};
    actor._raidId = entry.raidId;
    actor._raidOwner = entry.ownerId;
    actor._raidLocal = false;
    Game_Actor.prototype.initialize.call(actor, entry.actorId);
    delete actor.initEquips;
    delete actor.initIndependentEquips;
    return actor;
}

function buildRemoteActor(entry, raidId) {
    const data = $dataActors[entry.actorId];
    const actor = createActorShell({ actorId: entry.actorId, ownerId: entry.ownerId, raidId });
    const source = decodeActor(entry.snapshot.actor);
    if (!source || source._actorId !== entry.actorId) return actor;

    actor._name = cleanName(source._name) || data.name;
    actor._level = intIn(source._level, 1, data.maxLevel, data.initialLevel);
    const exp = isPlainObject(source._exp) ? source._exp[actor._classId] : undefined;
    const minExp = actor.expForLevel(actor._level);
    const maxExp = Math.max(minExp, actor.expForLevel(actor._level + 1) - 1);
    actor._exp = { [actor._classId]: isNum(exp) ? Math.max(minExp, Math.min(maxExp, exp)) : minExp };
    const character = index8(source._characterIndex);
    if (isImageName('characters', source._characterName) && character >= 0) actor.setCharacterImage(source._characterName, character);
    const face = index8(source._faceIndex);
    if (isImageName('faces', source._faceName) && face >= 0) actor.setFaceImage(source._faceName, face);
    if (isImageName('sv_actors', source._battlerName)) actor.setBattlerImage(source._battlerName);
    if (Array.isArray(source._skills)) actor._skills = idList(source._skills, $dataSkills) || [];
    const skillKey = id => !!dbEntry($dataSkills, id);
    actor._skillMasteryLevels = {};
    const levels = numMap(source._skillMasteryLevels, skillKey) || {};
    for (const id of Object.keys(levels)) {
        actor._skillMasteryLevels[id] = Math.max(0, Math.min($dataSkills[id].masteryMaxLevel || 0, Math.floor(levels[id])));
    }
    actor._skillMasteryUsageMax = numMap(source._skillMasteryUsageMax, skillKey) || {};
    actor._skillMasteryUses = numMap(source._skillMasteryUses, skillKey) || {};

    for (const key of Object.keys(source)) {
        if (key === '_battlerName' || !own(BATTLER_FIELDS, key)) continue;
        const value = cleanBattlerField(actor, key, source[key]);
        if (value !== undefined) actor[key] = value;
    }
    actor._hidden = false;

    const remoteEquips = entry.snapshot.equips && typeof entry.snapshot.equips === 'object' ? entry.snapshot.equips : {};
    const mapping = Object.create(null);
    const slots = Array.isArray(source._equips) ? source._equips : [];
    actor._equips = actor.currentClass().equipSlots.map((_, i) => {
        const slot = new Game_Item();
        const remote = slots[i];
        if (!(remote instanceof Game_Item) || (remote._dataClass !== 'weapon' && remote._dataClass !== 'armor')) return slot;
        const db = dbFor(remote._dataClass);
        if (!Number.isInteger(remote._itemId) || remote._itemId <= 0) return slot;
        if (remote._itemId <= Yanfly.Param.ItemStartingId) {
            if (isBaseEntry(db, remote._itemId)) slot.setObject(db[remote._itemId]);
            return slot;
        }
        const key = remote._dataClass + ':' + remote._itemId;
        if (mapping[key] === undefined) mapping[key] = own(remoteEquips, key) ? addTempItem(remote._dataClass, remoteEquips[key]) : 0;
        if (mapping[key]) {
            slot.setObject(db[mapping[key]]);
            mapping[key] = 0;
        }
        return slot;
    });
    return actor;
}

function removeTempItems() {
    const s = S();
    for (const entry of s.tempItems || []) {
        const db = dbFor(entry.dataClass);
        if (db[entry.id] === entry.item) db[entry.id] = null;
    }
    for (const dataClass of ['item', 'weapon', 'armor']) {
        const db = dbFor(dataClass);
        while (db.length > Yanfly.Param.ItemStartingId + 1 && db[db.length - 1] === null) db.pop();
    }
    s.tempItems = [];
}

RaidBattle.localBag = function() {
    const bag = {};
    for (const item of $gameParty.allItems()) {
        if (!item) continue;
        const key = bagKey(item);
        bag[key] = (bag[key] || 0) + $gameParty.numItems(item);
    }
    return bag;
};

RaidBattle.localProfile = function() {
    const vars = {};
    const sws = {};
    for (const id of OWNER_VARIABLES) vars[id] = $gameVariables.value(id);
    for (const id of OWNER_SWITCHES) sws[id] = $gameSwitches.value(id);
    return {
        items: RaidBattle.localBag(),
        vars,
        sws,
        statues: ($gameSystem._statues || []).slice(),
        night: $gameSwitches.value(69),
        pet: $gameParty.pet().name()
    };
};

function cleanBag(bag) {
    const out = {};
    if (!bag || typeof bag !== 'object') return out;
    for (const key of Object.keys(bag)) {
        const match = /^(item|weapon|armor):(\d{1,4})$/.exec(key);
        if (!match) continue;
        const id = Number(match[2]);
        const amount = intIn(bag[key], 1, 99999);
        if (amount && isBaseEntry(dbFor(match[1]), id)) out[match[1] + ':' + id] = amount;
    }
    return out;
}

function cleanVariable(value) {
    if (typeof value === 'string') {
        return value.slice(0, 80).replace(/[\\\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').slice(0, 40);
    }
    return isNum(value) && value >= -1e9 && value <= 1e12 ? value : undefined;
}

function cleanProfile(profile) {
    profile = profile && typeof profile === 'object' ? profile : {};
    const vars = {};
    const sws = {};
    for (const id of OWNER_VARIABLES) {
        if (!own(profile.vars, id)) continue;
        const value = cleanVariable(profile.vars[id]);
        if (value !== undefined) vars[id] = value;
    }
    for (const id of OWNER_SWITCHES) if (own(profile.sws, id)) sws[id] = profile.sws[id] === true;
    const statues = [];
    if (Array.isArray(profile.statues)) {
        profile.statues.slice(0, $dataMapInfos.length).forEach((value, i) => { if (value) statues[i] = true; });
    }
    return {
        items: cleanBag(profile.items),
        vars,
        sws,
        statues,
        night: profile.night === true,
        pet: cleanName(profile.pet)
    };
}

function applyBags(bags) {
    if (!bags || typeof bags !== 'object') return;
    for (const p of S().players) {
        if (p.id !== me() && p.profile && own(bags, p.id)) p.profile.items = cleanBag(bags[p.id]);
    }
}

function remoteBag(actor) {
    const p = playerById(actor._raidOwner);
    return p && p.profile ? p.profile.items : {};
}

function isRaidActor(battler) {
    return !!battler && !!battler._raidId && RaidBattle.inBattle();
}

function isRemoteActor(battler) {
    return isRaidActor(battler) && !battler._raidLocal;
}

function cloneFor(actorId) {
    const s = S();
    return s.clones.find(a => a.actorId() === actorId) || null;
}

RaidBattle.launchBattle = function() {
    const s = S();
    const data = s.pendingBattle;
    s.pendingBattle = null;
    s.phase = 'battle';
    s.seed = data.seed || 1;
    s.config = RAIDS[s.lobbyId] || { troop: s.troop };
    for (const update of data.players) {
        const p = update && playerById(update.id);
        if (p) p.profile = cleanProfile(update.bag);
    }
    const host = playerById(s.hostId);
    s.hostProfile = host && host.profile ? host.profile : RaidBattle.localProfile();
    RaidBattle.buildParty(data.lineup);

    $gameTemp.initRetry();
    if (s.config.setup) $gameSystem.battleSetup.apply($gameSystem, s.config.setup);
    $gameSwitches.setValue(111, false);
    window.$droppeditems = [];
    $gameTemp._trBatDropLock = false;
    BattleManager.setup(s.troop || s.config.troop, false, true);
    s.enemyIds = $gameTroop.members().map(enemy => enemy.enemyId());
    BattleManager._forceAdvantage = 'NEUTRAL';
    BattleManager._canEscape = false;
    BattleManager._canLose = true;
    BattleManager.setEventCallback(null);
    $gameTemp.initRetry();
    s.needSync = true;
    BattleManager.saveBgmAndBgs();
    if (!AudioManager.isCurrentBgm($gameSystem.battleBgm())) AudioManager.stopBgm();
    AudioManager.stopBgs();
    AudioManager.stopMe();
    AudioManager.stopSe();
    SoundManager.playBattleStart();
    if (SceneManager._preserved && SceneManager._preserved._mapNameWindow) {
        SceneManager._preserved._mapNameWindow.hide();
    }
    SceneManager.goto(Scene_Battle);
};

RaidBattle.buildParty = function(lineup) {
    const s = S();
    const sys = $gameSystem;
    s.saved = {
        actors: $gameParty._actors,
        actorsDataLength: $gameActors._data.length,
        gameActors: $gameActors,
        items: $gameParty._items,
        weapons: $gameParty._weapons,
        armors: $gameParty._armors,
        partyLimit: $gameParty._partyLimit,
        battleBgm: sys._battleBgm,
        victoryMe: sys._victoryMe,
        battleSe: [sys.customBattleSE, sys.customBattleSEPan, sys.customBattleSEPitch, sys.customBattleSEVolume],
        showPartyLimitGauge: sys._showPartyLimitGauge,
        skipVictoryMusic: sys._skipVictoryMusic,
        switches: [75, 78, 79, 111, 146].map(id => [id, $gameSwitches.value(id)]),
        variables: SYNC_VARIABLES.map(id => [id, $gameVariables.value(id)]),
        branch: Object.assign({}, $gameMap._interpreter._branch),
        quests: Object.keys(sys).filter(k => k.startsWith('_quests')).map(k => [k, JsonEx.makeDeepCopy(sys[k])]),
        tpSkills: Object.keys(TP_SKILLS).map(id => {
            const actor = $gameActors._data[id];
            return [Number(id), actor ? actor._skills.contains(TP_SKILLS[id]) : false];
        })
    };
    s.tempItems = [];
    s.clones = [];
    s.inBattle = true;
    lineup.forEach((entry, i) => {
        const id = CLONE_BASE + i;
        const local = entry.ownerId === me();
        const clone = local ? JsonEx.makeDeepCopy($gameActors._data[entry.actorId]) : buildRemoteActor(entry, id);
        clone._raidId = id;
        clone._raidSlot = i;
        clone._raidOwner = entry.ownerId;
        clone._raidLocal = local;
        clone._actions = [];
        clone._passiveStatesRaw = undefined;
        $gameActors._data[id] = clone;
        s.clones.push(clone);
    });
    $gameParty._actors = s.clones.map(c => c._raidId);
    for (const clone of s.clones) clone.refresh();
};

function writeBackClone(clone) {
    const real = $gameActors._data[clone.actorId()];
    if (!real || clone._raidWritten) return;
    clone._raidWritten = true;
    const skip = {
        _raidId: 1, _raidSlot: 1, _raidOwner: 1, _raidLocal: 1, _raidWritten: 1, _actions: 1, _result: 1
    };
    const after = JsonEx.makeDeepCopy(clone);
    for (const key of Object.keys(real)) {
        if (!skip[key] && !(key in after)) delete real[key];
    }
    for (const key of Object.keys(after)) {
        if (!skip[key]) real[key] = after[key];
    }
    real._actions = [];
    real._passiveStatesRaw = undefined;
    real._selected = false;
    if (real._stateOrigin) {
        for (const id of Object.keys(real._stateOrigin)) {
            const origin = real._stateOrigin[id];
            if (origin && origin[0] === 0 && origin[1] >= CLONE_BASE) real._stateOrigin[id] = undefined;
        }
    }
    if (real._hp === 0 && !$gameParty.inBattle()) real._hp = 1;
}

// JsonEx drops undefined keys, so keys missing on the clone are removed from the real actor.
RaidBattle.restoreParty = function() {
    const s = S();
    if (!s || !s.saved) return;
    const saved = s.saved;
    s.inBattle = false;
    $gameParty._actors = saved.actors;
    for (const clone of s.clones) {
        if (clone._raidLocal && !clone._raidWritten) writeBackClone(clone);
    }
    $gameParty._items = saved.items;
    $gameParty._weapons = saved.weapons;
    $gameParty._armors = saved.armors;
    for (const clone of s.clones) delete $gameActors._data[clone._raidId];
    if ($gameActors === saved.gameActors) {
        let length = $gameActors._data.length;
        while (length > saved.actorsDataLength && !$gameActors._data[length - 1]) length--;
        $gameActors._data.length = length;
    }
    removeTempItems();

    const sys = $gameSystem;
    sys._battleBgm = saved.battleBgm;
    sys._victoryMe = saved.victoryMe;
    sys.setBattleSe.apply(sys, saved.battleSe);
    sys._showPartyLimitGauge = saved.showPartyLimitGauge;
    sys._skipVictoryMusic = saved.skipVictoryMusic;
    for (const [key, value] of saved.quests) sys[key] = value;
    $gameParty._partyLimit = saved.partyLimit;
    for (const [id, value] of saved.switches) $gameSwitches.setValue(id, value);
    for (const [id, value] of saved.variables) $gameVariables.setValue(id, value);
    for (const [id, known] of saved.tpSkills) {
        const actor = $gameActors._data[id];
        if (!actor) continue;
        const skill = TP_SKILLS[id];
        if (known && !actor._skills.contains(skill)) actor._skills.push(skill);
        if (!known && actor._skills.contains(skill)) actor._skills.splice(actor._skills.indexOf(skill), 1);
        actor._passiveStatesRaw = undefined;
    }
    $gameTemp.initRetry();
    BattleManager._registeredSprites = {};
    BattleManager._tempActors = undefined;
    BattleManager._subject = null;
    BattleManager._action = null;
    BattleManager._actionBattlers = [];
    BattleManager._nextTurnActionBattlers = [];
    const branch = $gameMap._interpreter._branch;
    for (const key of Object.keys(branch)) delete branch[key];
    Object.assign(branch, saved.branch);
    s.saved = null;
    for (const actor of $gameParty.allMembers()) {
        actor.clearVictoryData();
        actor.clearXParamPlus();
        if (actor._hp <= 0 && s.clones.some(c => c._raidLocal && c.actorId() === actor.actorId())) actor.setHp(1);
        actor.refresh();
    }
    $gamePlayer.refresh();
}

//=============================================================================
// Actor identity
//=============================================================================

let contextActor = null;

alias(Game_Actors.prototype, 'actor', function(orig, args) {
    const id = args[0];
    const s = S();
    if (s && s.clones && s.saved) {
        if (id >= CLONE_BASE && this._data[id]) return this._data[id];
        if (contextActor && id === contextActor._actorId && this === $gameActors) return contextActor;
    }
    return call(orig, this, args);
});

alias(Game_Action.prototype, 'setSubject', function(orig, args) {
    call(orig, this, args);
    const subject = args[0];
    if (subject._raidId) this._subjectActorId = subject._raidId;
});

for (const name of ['registerSprite', 'getSprite']) {
    const orig = BattleManager[name];
    BattleManager[name] = function(battler, sprite) {
        if (battler && battler._raidId) {
            if (!this._registeredSprites) this._registeredSprites = {};
            const id = 100000 + battler._raidId;
            if (name === 'getSprite') return this._registeredSprites[id];
            this._registeredSprites[id] = sprite;
            return;
        }
        return orig.apply(this, arguments);
    };
}

if (Game_BattlerBase.prototype.otbInstanceName) {
    alias(Game_BattlerBase.prototype, 'otbInstanceName', function(orig, args) {
        if (this._raidId) return "Actor " + this._raidId;
        return call(orig, this, args);
    });
}

alias(Game_BattlerBase.prototype, 'setStateOrigin', function(orig, args) {
    call(orig, this, args);
    const battler = args[1] || BattleManager._subject;
    if ($gameParty.inBattle() && battler && battler._raidId) this._stateOrigin[args[0]] = [0, battler._raidId];
});

alias(Game_Enemy.prototype, 'markLastStruckActor', function(orig, args) {
    const subject = args[0];
    if (subject && subject._raidId) {
        this._lastStruckActor = subject._raidId;
        return;
    }
    return call(orig, this, args);
});

alias(Game_Interpreter.prototype, 'iterateActorId', function(orig, args) {
    const [param, callback] = args;
    if (param !== 0 && RaidBattle.inBattle() && this !== $gameMap._interpreter) {
        if (param >= CLONE_BASE) {
            const actor = $gameActors.actor(param);
            if (actor) callback(actor);
            return;
        }
        for (const actor of S().clones) {
            if (actor.actorId() === param) callback(actor);
        }
        return;
    }
    return call(orig, this, args);
});

alias(Game_Interpreter.prototype, 'command339', function(orig, args) {
    const [side, param] = this._params;
    if (side !== 0 && param !== 0 && RaidBattle.inBattle()) {
        let actor = param >= CLONE_BASE ? $gameActors.actor(param) :
            S().clones.find(a => a.actorId() === param && !a.isDeathStateAffected());
        if (!actor && param < CLONE_BASE) {
            actor = S().clones.find(a => !a.isDeathStateAffected() && a.canMove()) ||
                S().clones.find(a => !a.isDeathStateAffected());
        }
        if (actor && !actor.isDeathStateAffected()) {
            actor.forceAction(this._params[2], this._params[3]);
            BattleManager.forceAction(actor);
            this.setWaitMode('action');
        }
        return true;
    }
    return call(orig, this, args);
});

alias(BattleManager, 'queueForceAction', function(orig, args) {
    const [user, skillId, target] = args;
    if (user && user._raidId) {
        const targetIndex = target === undefined ? 0 : typeof target === 'number' ? target : target.index();
        $gameTemp.forceActionQueue({ code: 339, indent: 0, parameters: [1, user._raidId, skillId, targetIndex] });
        this.clearResults();
        return;
    }
    return call(orig, this, args);
});

alias(BattleManager, 'makeActionTargets', function(orig, args) {
    const string = args[0];
    if (RaidBattle.inBattle() && /(?:CHAR|CHARA|CHARACTER)[ ](\d+)/i.test(string)) {
        const actor = cloneFor(parseInt(RegExp.$1));
        return actor ? [actor] : [];
    }
    return call(orig, this, args);
});

alias(Game_Troop.prototype, 'meetsConditions', function(orig, args) {
    const c = args[0].conditions;
    if (!RaidBattle.inBattle() || !c.actorValid) return call(orig, this, args);
    const actor = cloneFor(c.actorId);
    if (!actor || actor.hp * 100 / actor.mhp > c.actorHp) return false;
    c.actorValid = false;
    try {
        return call(orig, this, args);
    } finally {
        c.actorValid = true;
    }
});

alias(Game_System.prototype, 'tpSkills', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    for (const actor of S().clones) {
        const skill = TP_SKILLS[actor.actorId()];
        if (!skill) continue;
        if (args[0]) actor.learnSkill(skill);
        else actor.forgetSkill(skill);
    }
});

alias(Game_Actor.prototype, 'tradeItemWithParty', function(orig, args) {
    if (isRemoteActor(this)) return true;
    return call(orig, this, args);
});

alias(Game_Actor.prototype, 'releaseUnequippableItems', function(orig, args) {
    if (isRemoteActor(this)) return orig.call(this, true);
    return call(orig, this, args);
});

alias(Game_Party.prototype, 'isAnyMemberEquipped', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    return withRealParty(() => call(orig, this, args));
});

alias(Game_Actor.prototype, 'refresh', function(orig, args) {
    if (!isRemoteActor(this)) return call(orig, this, args);
    const setStat = OrangeGreenworks.setStat;
    OrangeGreenworks.setStat = function() {};
    try {
        return withOwnerContext(this, () => call(orig, this, args));
    } finally {
        OrangeGreenworks.setStat = setStat;
    }
});

alias(DataManager, 'saveGameWithoutRescue', function(orig, args) {
    if (RaidBattle.inBattle()) return false;
    return call(orig, this, args);
});

function withOwnerContext(actor, fn) {
    if (contextActor === actor || !actor || !actor._raidId || !RaidBattle.inBattle()) return fn();
    const previous = contextActor;
    contextActor = actor;
    try {
        return fn();
    } finally {
        contextActor = previous;
    }
}

alias(Game_Actor.prototype, 'passiveStatesRaw', function(orig, args) {
    if (!this._raidId || this._passiveStatesRaw !== undefined || !RaidBattle.inBattle()) return call(orig, this, args);
    return withOwnerContext(this, () => call(orig, this, args));
});

alias(Game_System.prototype, 'statue', function(orig, args) {
    if (contextActor && !contextActor._raidLocal) {
        const p = playerById(contextActor._raidOwner);
        if (p && p.profile) return (p.profile.statues || [])[args[0]];
    }
    return call(orig, this, args);
});

alias(Game_Variables.prototype, 'value', function(orig, args) {
    const id = args[0];
    if (contextActor && !contextActor._raidLocal && OWNER_VARIABLES.includes(id)) {
        const p = playerById(contextActor._raidOwner);
        if (p && p.profile && p.profile.vars[id] !== undefined) return p.profile.vars[id];
    }
    return call(orig, this, args);
});

alias(Game_Switches.prototype, 'value', function(orig, args) {
    const id = args[0];
    if (id === 69 && RaidBattle.inBattle()) return !!S().hostProfile.night;
    if (contextActor && !contextActor._raidLocal && OWNER_SWITCHES.includes(id)) {
        const p = playerById(contextActor._raidOwner);
        if (p && p.profile && p.profile.sws[id] !== undefined) return p.profile.sws[id];
    }
    return call(orig, this, args);
});

alias(Game_Party.prototype, 'pet', function(orig, args) {
    const pet = call(orig, this, args);
    if (!RaidBattle.inBattle()) return pet;
    const name = S().hostProfile.pet || '';
    const raidPet = Object.create(pet);
    raidPet.name = () => name;
    return raidPet;
});

alias(Game_Map.prototype, 'inRelicWoods', function(orig, args) {
    if (RaidBattle.inBattle() && S().lobbyId === 'laeryidyean_ex') return true;
    return call(orig, this, args);
});

for (const i of [1, 2]) {
    alias(Game_Map.prototype, 'battleback' + i + 'Name', function(orig, args) {
        if (RaidBattle.inBattle() && S().config.battleback) return S().config.battleback[i - 1];
        return call(orig, this, args);
    });
}

alias(BattleManager, 'clover', function(orig, args) {
    if (RaidBattle.inBattle()) return;
    return call(orig, this, args);
});

function withRealParty(fn) {
    const s = S();
    const raid = $gameParty._actors;
    const wasIn = s.inBattle;
    $gameParty._actors = s.saved.actors;
    s.inBattle = false;
    s.realParty = true;
    try {
        return fn();
    } finally {
        $gameParty._actors = raid;
        s.inBattle = wasIn;
        s.realParty = false;
    }
}

//=============================================================================
// Battle sync: transport
//=============================================================================

RaidBattle.receiveState = function(data) {
    const s = S();
    if (data.epoch !== s.epoch || RaidBattle.isHost() || s.ended) return;
    if (data.seq < s.seq || (data.kind === 'check' && data.seq === s.seq)) return;
    if (s.inbox.length >= MAX_QUEUED_PACKETS || s.inbox.some(d => d.kind === data.kind && d.seq === data.seq)) return;
    s.inbox.push(data);
};

function takeState(kind, seq) {
    const s = S();
    const index = s.inbox.findIndex(d => d.kind === kind && d.seq === seq);
    if (index < 0) return null;
    const data = s.inbox[index];
    s.inbox = s.inbox.filter(d => d !== data && d.seq >= seq);
    return data;
}

function sendState(data) {
    const s = S();
    if (s.serverDone || s.offline) return;
    data.epoch = s.epoch;
    sendRaidState(data);
}

RaidBattle.receiveAck = function(data) {
    const s = S();
    if (data.epoch !== s.epoch || !RaidBattle.isHost()) return;
    s.acks[data.from] = Math.max(s.acks[data.from] || 0, Math.min(data.seq, s.seq + 1));
};

RaidBattle.receiveAction = function(data) {
    const s = S();
    if (data.epoch !== s.epoch || !RaidBattle.isHost() || data.seq < s.seq) return;
    const p = playerById(data.from);
    if (!p) return;
    if (p.profile && data.bag) p.profile.items = cleanBag(data.bag);
    s.actions = s.actions.filter(a => a.seq >= s.seq);
    if (s.actions.length >= MAX_QUEUED_PACKETS || s.actions.some(a => a.from === data.from && a.seq === data.seq)) return;
    s.actions.push(data);
};

function remotePlayers() {
    return S().players.filter(p => p.connected && p.id !== me());
}

function allAcked(seq) {
    const s = S();
    return remotePlayers().every(p => (s.acks[p.id] || 0) >= seq);
}

RaidBattle.playerDisconnected = function(id) {
    const s = S();
    const p = s && s.saved && !s.ended ? playerById(id) : null;
    if (!p || !p.connected || id === me()) return;
    const remaining = s.players.filter(pl => pl.connected && pl.id !== id);
    RaidBattle.playerLeft(id, s.hostId === id && remaining[0] ? remaining[0].id : s.hostId);
};

RaidBattle.playerLeft = function(id, hostId) {
    const s = S();
    const p = playerById(id);
    const alreadyLeft = !!p && !p.connected;
    if (alreadyLeft && (!hostId || hostId === s.hostId)) return;
    if (p) p.connected = false;
    s.selectDirty = true;
    if (s.inBattle && p && !alreadyLeft) {
        addChat({ type: "message", message: `[PARTY] ${p.name || 'A player'} left. Their members will fight automatically.`, time: getDate() });
    }
    if (hostId && hostId !== s.hostId) {
        if (s.inBattle && !s.ended) RaidBattle.migrateHost(hostId);
        else s.hostId = hostId;
    }
};

RaidBattle.migrateHost = function(hostId) {
    const s = S();
    closeTurnInput();
    s.hostId = hostId;
    s.epoch++;
    s.seq = 0;
    s.inbox = [];
    s.actions = [];
    s.acks = {};
    s.acked = 0;
    s.turn = null;
    s.commit = null;
    s.eventChoice = undefined;
    s.needSync = true;
    s.migrating = true;
    s.waitSince = 0;
    s.eventRan = false;
    if (BattleManager._phase === 'input') {
        BattleManager.clearActor();
        BattleManager._phase = 'turn';
    }
};

//=============================================================================
// Battle sync: snapshots
//=============================================================================

function battlerKey(b) {
    if (!b) return null;
    return b.isActor() ? 'a' + b._raidSlot : 'e' + b.index();
}

function battlerOf(key) {
    if (typeof key !== 'string' || !/^[ae]\d$/.test(key)) return null;
    const list = key[0] === 'a' ? S().clones || [] : $gameTroop.members();
    return list[Number(key[1])] || null;
}

function keyList(keys) {
    return Array.isArray(keys) ? keys.slice(0, 128).filter(key => battlerOf(key)) : [];
}

const FIELD_LIMIT = 1e9;

function numField(value) {
    return isNum(value) ? Math.max(-FIELD_LIMIT, Math.min(FIELD_LIMIT, value)) : undefined;
}

function boolField(value) {
    return typeof value === 'boolean' ? value : undefined;
}

function numList(length) {
    return value => Array.isArray(value) && value.length === length && Array.from(value).every(isNum) ? Array.from(value, numField) : undefined;
}

function idList(value, db) {
    if (!Array.isArray(value)) return undefined;
    return Array.from(new Set(value.filter(id => dbEntry(db, id))));
}

function oneOf(options) {
    return value => options.includes(value) ? value : undefined;
}

function motionField(value) {
    return typeof value === 'string' && own(Sprite_Actor.MOTIONS, value) ? value : undefined;
}

function animationField(value) {
    return value === 0 || dbEntry($dataAnimations, value) ? value : undefined;
}

const stateKey = id => !!dbEntry($dataStates, id);
const anyKey = id => id <= 1e6;

function stateOrigins(value, b, initial) {
    if (!isPlainObject(value)) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
        const id = keyId(key);
        const origin = value[key];
        if (id < 0 || !stateKey(id) || !Array.isArray(origin) || origin.length !== 2) continue;
        const [side, ref] = origin;
        if (!Number.isInteger(ref)) continue;
        if (side === 0) {
            if (initial || !$gameActors._data[ref]) continue;
            if (ref < CLONE_BASE && (ref < 1 || ref > 4)) continue;
        } else if (side === 1) {
            if (initial || ref < 0 || ref >= $gameTroop.members().length) continue;
        } else continue;
        out[id] = [side, ref];
    }
    return out;
}

const BATTLER_FIELDS = {};
const ENEMY_FIELDS = new Set();
const CORE_FIELDS = new Set(['_hp', '_mp', '_tp', '_hidden', '_states', '_stateTurns', '_buffs', '_buffTurns', '_paramPlus', '_speed', '_lastTargetIndex']);

function addFields(names, check, enemyOnly) {
    for (const name of names.split(' ')) {
        BATTLER_FIELDS[name] = check;
        if (enemyOnly) ENEMY_FIELDS.add(name);
    }
}

addFields('_hp _mp _tp _speed _lastTargetIndex _selfTurnCount _storedBP _useBP _turnUsedBP _otbTimesActedThisTurn _currentBreakShield _permBarrier _trueDarkness _preMP _confirmHp ' +
    '_assistCount _battleCount _deathCount _killCount _totalDamageDealt _totalDamageTaken _totalHealingDealt _totalHealingTaken _totalMpUsed ' +
    '_moveSpeedTerrainTag _flashbangUses _flashbang _offensiveStance _watchfulGaze _intBooks _kinetic _storms _toxicCounter _adrenaline _bide', numField);
addFields('_hidden _immortalState _barrierAltered _counterAttack _flinched _analyzed _cometCharm', boolField);
BATTLER_FIELDS._title = value => Number.isInteger(value) && value >= 0 && value <= 11 ? value : undefined;
addFields('_buffs _buffTurns _paramPlus _paramLimitMax _paramLimitMin', numList(8));
addFields('_xparamPlus _sparamPlus', numList(10));
addFields('_stateTurns _stateCounter _stateSteps', value => numMap(value, stateKey));
addFields('_states _freeStateTurn', value => idList(value, $dataStates));
addFields('_rodEquipped _baitEquipped', value => value === null || isBaseEntry($dataItems, value) ? value : undefined);
addFields('_svBattlerName', value => isImageName('sv_actors', value) ? value : undefined);
BATTLER_FIELDS._actionMastery = value => Array.isArray(value) && value.length <= 256 ? value.filter(id => dbEntry($dataSkills, id)) : undefined;
BATTLER_FIELDS._stateOrigin = stateOrigins;
BATTLER_FIELDS._turnBarrier = value => Array.isArray(value) && value.length <= 256 ? Array.from(value, v => isNum(v) ? Math.max(0, numField(v)) : 0) : undefined;
BATTLER_FIELDS._lastActionHitType = oneOf(['physical', 'magical', 'certain', 'none']);
BATTLER_FIELDS._battlerDirection = oneOf(['down', 'left', 'right', 'up']);
BATTLER_FIELDS._motionOverride = motionField;
BATTLER_FIELDS._overrideAttackAnimationId = animationField;
BATTLER_FIELDS.overrideArmorWeaknesses = value => Array.isArray(value) && value.length <= 16 && value.every(v => typeof v === 'string' && /^[A-Za-z ]{1,24}$/.test(v)) ? value.slice() : undefined;
BATTLER_FIELDS._destroyWeapon = value => value === null || value === false ? value : undefined;
BATTLER_FIELDS._battlerName = (value, b) => {
    if (b.isActor()) return isImageName('sv_actors', value) ? value : undefined;
    const name = b.enemy().battlerName;
    if (value === name) return value;
    return typeof value === 'string' && value.length <= 100 && value.endsWith(name) && /^(?:Heated )+$/.test(value.slice(0, -name.length || value.length)) ? value : undefined;
};

addFields('_lightBreak _phase _deathTurn _showWeaknessDisplay', numField, true);
addFields('_noHpGauge _plural _alteredScreenX _alteredScreenY _lastStruckSkill _uncloaked _forceFloating _forceCollapse _crystal _noCollapse _spriteCanMove _hideHpGauge', boolField, true);
addFields('_struckElements _struckItems _struckSType _struckSkills _struckStates', value => numMap(value, anyKey), true);
BATTLER_FIELDS._letter = value => value === '' || $gameTroop.letterTable().includes(value) ? value : undefined;
BATTLER_FIELDS._lastStruckActor = value => value === null || (Number.isInteger(value) && ((value >= 1 && value <= 4) || (value >= CLONE_BASE && $gameActors._data[value]))) ? value : undefined;
BATTLER_FIELDS._lastStruckId = (value, b, initial, data) => {
    if (value === 0) return 0;
    const skill = data._lastStruckSkill === true;
    return isBaseEntry(skill ? $dataSkills : $dataItems, value) ? value : undefined;
};
BATTLER_FIELDS._svWeaponImageId = (value, b) => (b.enemy().sideviewWeaponImage || []).some(w => w[0] === value) ? value : undefined;
BATTLER_FIELDS._svAttackMotion = (value, b) => (b.enemy().sideviewWeaponImage || []).some(w => w[1] === value) ? value : undefined;
BATTLER_FIELDS._svAttackAnimationId = animationField;
BATTLER_FIELDS._svIdleMotion = (value, b) => (b.enemy().sideviewIdleMotion || []).includes(value) ? value : undefined;
for (const name of ['_letter', '_lastStruckActor', '_lastStruckId', '_svWeaponImageId', '_svAttackMotion', '_svAttackAnimationId', '_svIdleMotion']) ENEMY_FIELDS.add(name);
for (const name of ['_hp', '_mp', '_tp', '_storedBP', '_useBP', '_turnUsedBP', '_currentBreakShield', '_permBarrier']) {
    BATTLER_FIELDS[name] = value => isNum(value) ? Math.max(0, Math.min(FIELD_LIMIT, value)) : undefined;
}
BATTLER_FIELDS._speed = value => value === '__inf' ? Infinity : numField(value);

function cleanBattlerField(b, key, value, data, initial = true) {
    if (!own(BATTLER_FIELDS, key) || (ENEMY_FIELDS.has(key) && !b.isEnemy())) return undefined;
    return BATTLER_FIELDS[key](value, b, initial, data || {});
}

function snapBattler(b) {
    const out = {};
    for (const key of Object.keys(BATTLER_FIELDS)) {
        const value = b[key];
        if (value === undefined || (ENEMY_FIELDS.has(key) && b.isActor())) continue;
        out[key] = value === Infinity ? '__inf' : value;
    }
    if (b.isEnemy() && !b._lastStruckSkill && dbEntry($dataItems, b._lastStruckId)) out._lastStruckId = baseId($dataItems[b._lastStruckId]);
    if (b.isActor()) out._equipment = b.equips().map(e => !!e);
    return JSON.parse(JSON.stringify(out));
}

function cleanBattler(b, data) {
    const out = {};
    for (const key of Object.keys(data)) {
        if (!own(BATTLER_FIELDS, key)) continue;
        const value = cleanBattlerField(b, key, data[key], data, false);
        if (value !== undefined) out[key] = value;
    }
    return out;
}

function applyBattler(b, raw) {
    const wasDead = b.isDead();
    const wasHidden = b.isHidden();
    const data = cleanBattler(b, raw);
    for (const key of Object.keys(b)) {
        if (!own(BATTLER_FIELDS, key) || CORE_FIELDS.has(key) || own(raw, key)) continue;
        if (ENEMY_FIELDS.has(key) && b.isActor()) continue;
        if (b[key] !== undefined) delete b[key];
    }
    assignBattler(b, data);
    lockEnemy(b);
    if (b.isActor() && Array.isArray(raw._equipment) && !b._raidLocal) {
        b._equips.forEach((slot, i) => {
            if (slot && raw._equipment[i] === false && slot.object()) slot.setObject(null);
        });
    }
    clearBattlerCaches(b);
    assignBattler(b, data);
    lockEnemy(b);
    b._passiveStatesRaw = undefined;
    if (!wasDead && b.isDead() && b.isEnemy()) {
        const states = b._states.slice();
        const turns = Object.assign({}, b._stateTurns);
        b.die();
        b._states = states;
        b._stateTurns = turns;
        b.performCollapse();
    } else if (wasDead && !b.isDead()) {
        const sprite = b.battler && b.battler();
        if (sprite && b.isEnemy()) {
            sprite.opacity = 255;
            sprite._effectType = null;
            sprite._appeared = true;
            sprite.updateBitmap && sprite.updateBitmap();
        }
    }
    if (!wasHidden && b.isHidden()) b.requestEffect('escape');
    b.requestMotionRefresh();
}

const CACHE_FIELDS = new Set([
    '_equipReq', '_partyLimitGaugeMax', '_groupDefeat', '_replaceAttackSkillId', '_replaceGuardSkillId',
    '_sparam', '_xparam', '_barrierState', '_baseParamCache', '_isDMGCapped', '_maximumDamage',
    '_minimumDamage', '_defaultDMGCap', '_needsStatusStateRefresh', '_statusRefreshRequested',
    '_requestStatusRefresh', '_anchorX', '_anchorY', '_tempBattler', '_refreshStateAnimation'
]);

function assignBattler(b, data) {
    for (const key of Object.keys(data)) {
        const value = data[key];
        b[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
    }
}

function lockEnemy(b) {
    const ids = S().enemyIds;
    if (!ids || !b.isEnemy()) return;
    const id = ids[b.index()];
    if (id && b._enemyId !== id) b._enemyId = id;
}

let refreshing = false;

alias(Game_Battler.prototype, 'addState', function(orig, args) {
    if (refreshing) return;
    return call(orig, this, args);
});

alias(Game_Battler.prototype, 'removeState', function(orig, args) {
    if (refreshing) return;
    return call(orig, this, args);
});

function clearBattlerCaches(b) {
    refreshing = true;
    const actions = b._actions;
    try {
        b._tempBattler = true;
        b.refresh();
    } finally {
        delete b._tempBattler;
        b._actions = actions;
        refreshing = false;
    }
}

function snapshot() {
    const s = S();
    const sws = {};
    const vars = {};
    for (const id of SYNC_SWITCHES) sws[id] = $gameSwitches.value(id);
    for (const id of SYNC_VARIABLES) vars[id] = $gameVariables.value(id);
    const bags = {};
    for (const p of s.players) {
        if (p.profile) bags[p.id] = p.id === me() ? RaidBattle.localBag() : p.profile.items;
    }
    return {
        battlers: BattleManager.allBattleMembers().map(b => [battlerKey(b), snapBattler(b)]),
        order: BattleManager._actionBattlers.map(battlerKey),
        next: (BattleManager._nextTurnActionBattlers || []).map(battlerKey),
        created: BattleManager._createdFirstTurnActionOrders,
        subject: battlerKey(BattleManager._subject),
        phase: BattleManager._phase,
        entered: !!BattleManager._enteredEndPhase,
        turn: $gameTroop._turnCount,
        flags: Object.assign({}, $gameTroop._eventFlags),
        limit: [$gameParty._partyLimit || 0, $gameTroop._partyLimit || 0],
        bonus: BattleManager._battleBonus,
        sws, vars, bags,
        common: Number($gameTemp._commonEventId) || 0,
        forced: $gameTemp._forceActionQueue ? $gameTemp._forceActionQueue.list : null
    };
}

let battleCatalog = null;

function getBattleCatalog() {
    if (battleCatalog) return battleCatalog;
    const events = new Set();
    const bonuses = new Set(['']);
    const forcedSkills = new Set();
    const addEvent = id => { if (dbEntry($dataCommonEvents, Number(id))) events.add(Number(id)); };
    const scan = text => {
        if (!text) return;
        for (const match of text.matchAll(/reserveCommonEvent\s*\(\s*(\d+)\s*\)/g)) addEvent(match[1]);
        for (const match of text.matchAll(/common event\s*:\s*(\d+)/gi)) addEvent(match[1]);
        for (const match of text.matchAll(/Follow Up Skill: (\d+)>/gi)) forcedSkills.add(Number(match[1]));
        for (const match of text.matchAll(/queueForceAction\s*\([^,]+,\s*(\d+)/g)) forcedSkills.add(Number(match[1]));
    };
    for (const item of baseEntries($dataSkills).concat(baseEntries($dataItems))) {
        const note = item.note || '';
        const bonus = /<(JP|EXP|Gold) x(\d+)>/i.exec(note) && (/<JP x(\d+)>/i.exec(note) || /<EXP x(\d+)>/i.exec(note) || /<Gold x(\d+)>/i.exec(note));
        if (bonus) bonuses.add((/<JP x\d+>/i.test(note) ? 'JP' : /<EXP x\d+>/i.test(note) ? 'EXP' : 'Gold') + ' x' + bonus[1]);
        if (item.occasion !== 0 && item.occasion !== 1) continue;
        for (const effect of item.effects) if (effect.code === Game_Action.EFFECT_COMMON_EVENT) addEvent(effect.dataId);
        scan(item.note);
        if (item.damage) scan(item.damage.formula);
    }
    for (const db of [$dataWeapons, $dataArmors]) for (const entry of baseEntries(db)) scan(entry.note);
    for (const db of [$dataStates, $dataEnemies, $dataActors, $dataClasses]) for (const entry of db) if (entry) scan(entry.note);
    for (const plugin of $plugins) {
        if (!plugin.status) continue;
        for (const value of Object.values(plugin.parameters || {})) if (typeof value === 'string' && /CommonEvent|common event:|ForceAction/i.test(value)) scan(value);
    }
    const scanned = new Set();
    const scanList = list => {
        if (!list || scanned.has(list)) return;
        scanned.add(list);
        for (const cmd of list) {
            if (cmd.code === 117 && dbEntry($dataCommonEvents, cmd.parameters[0])) scanList($dataCommonEvents[cmd.parameters[0]].list);
            else if ((cmd.code === 355 || cmd.code === 655) && typeof cmd.parameters[0] === 'string') scan(cmd.parameters[0]);
        }
    };
    for (const config of Object.values(RAIDS)) {
        const troop = dbEntry($dataTroops, config.troop);
        if (troop) for (const page of troop.pages) scanList(page.list);
    }
    addEvent(Yanfly.Param.FAdvNeutral);
    addEvent(Yanfly.Param.FAdvPreemptive);
    addEvent(Yanfly.Param.FAdvSurprise);
    if (Yanfly.Param.UtilCommonEvents) {
        addEvent(Yanfly.Param.UtilCommonEvents.battleWon);
        addEvent(Yanfly.Param.UtilCommonEvents.battleEscape);
    }
    for (const id of events) scanList($dataCommonEvents[id].list);
    battleCatalog = { events, bonuses, forcedSkills };
    return battleCatalog;
}

function cleanForcedAction(cmd) {
    if (!cmd || cmd.code !== 339 || !Array.isArray(cmd.parameters) || cmd.parameters.length !== 4) return null;
    if (!cmd.parameters.every(Number.isInteger)) return null;
    const [side, param, skillId, target] = cmd.parameters;
    if (!dbEntry($dataSkills, skillId) || target < -2 || target > 9) return null;
    let battler = null;
    if (side === 0 && param >= 0 && param < $gameTroop.members().length) battler = $gameTroop.members()[param];
    else if (side === 1 && param >= CLONE_BASE && param < CLONE_BASE + S().clones.length) battler = $gameActors._data[param];
    if (!battler) return null;
    const known = getBattleCatalog().forcedSkills.has(skillId) || ownsSkill(battler, skillId);
    return known ? { code: 339, indent: 0, parameters: [side, param, skillId, target] } : null;
}

function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.battlers) || !BATTLE_PHASES.includes(snap.phase)) return false;
    const catalog = getBattleCatalog();
    for (const id of SYNC_SWITCHES) {
        if (own(snap.sws, id)) $gameSwitches.setValue(id, snap.sws[id] === true);
    }
    for (const id of SYNC_VARIABLES) {
        if (!own(snap.vars, id)) continue;
        const value = cleanVariable(snap.vars[id]);
        if (value !== undefined) $gameVariables.setValue(id, value);
    }
    applyBags(snap.bags);
    $gameTroop._turnCount = intIn(snap.turn, 0, 100000, $gameTroop._turnCount);
    const flags = {};
    $gameTroop.troop().pages.forEach((page, i) => {
        if (own(snap.flags, i) && snap.flags[i] === true) flags[i] = true;
    });
    $gameTroop._eventFlags = flags;
    const seen = new Set();
    for (const pair of snap.battlers.slice(0, 14)) {
        if (!Array.isArray(pair) || !isPlainObject(pair[1]) || seen.has(pair[0])) continue;
        seen.add(pair[0]);
        const b = battlerOf(pair[0]);
        if (b) applyBattler(b, pair[1]);
    }
    if (Array.isArray(snap.limit) && isNum(snap.limit[0]) && isNum(snap.limit[1])) {
        $gameParty.setPartyLimitGauge(Math.max(0, snap.limit[0]));
        $gameTroop.setPartyLimitGauge(Math.max(0, snap.limit[1]));
    }
    if (catalog.bonuses.has(snap.bonus)) BattleManager._battleBonus = snap.bonus;
    $gameTemp.clearCommonEvent();
    const forced = Array.isArray(snap.forced) ? snap.forced.slice(0, 32).map(cleanForcedAction).filter(Boolean) : [];
    if (forced.length) {
        for (const cmd of forced) $gameTemp.forceActionQueue(cmd);
    } else if (catalog.events.has(snap.common)) {
        $gameTemp._commonEventId = snap.common;
    }
    BattleManager._createdFirstTurnActionOrders = !!snap.created;
    BattleManager._enteredEndPhase = !!snap.entered;
    BattleManager._phase = snap.phase;
    applyOrder(Object.assign({}, snap, { order: keyList(snap.order), next: keyList(snap.next) }));
    BattleManager.refreshStatus();
    if (SceneManager._scene._sideStatusWindows) {
        SceneManager._scene._sideStatusWindows.forEach(w => {
            const boost = w.children.find(c => c instanceof Window_BattleSideBoost);
            if (boost) boost.refresh();
        });
    }
    return true;
}

function cleanChoice(choice) {
    if (!choice || typeof choice !== 'object') return null;
    const page = intIn(choice.page, 0, $gameTroop.troop().pages.length - 1, -1);
    if (page >= 0) return { page };
    return choice.common === true && $gameTemp.isCommonEventReserved() ? { common: true } : null;
}

function sameOrder(list, keys) {
    return !!list && list.length === keys.length && list.every((b, i) => battlerKey(b) === keys[i]);
}

function applyOrder(snap) {
    const bm = BattleManager;
    const subject = battlerOf(snap.subject);
    const orderChanged = !sameOrder(bm._actionBattlers, snap.order);
    const nextChanged = !sameOrder(bm._nextTurnActionBattlers || [], snap.next);
    const subjectChanged = (bm._subject || null) !== subject;
    if (orderChanged) bm._actionBattlers.splice(0, bm._actionBattlers.length, ...snap.order.map(battlerOf));
    if (nextChanged) {
        if (!bm._nextTurnActionBattlers) bm._nextTurnActionBattlers = [];
        bm._nextTurnActionBattlers.splice(0, bm._nextTurnActionBattlers.length, ...snap.next.map(battlerOf));
    }
    if (subjectChanged) {
        if (bm._subject) bm._subject.spriteReturnHome && bm._subject.spriteReturnHome();
        bm._subject = subject;
        if (subject) subject.makeActions();
    } else if (subject && !subject.currentAction() && subject.canMove()) {
        subject.makeActions();
    }
    const win = bm.otbDisplayWindow && bm.otbDisplayWindow();
    if (!win || !snap.created) return;
    if (!orderChanged && !nextChanged && !subjectChanged && win._currentTurnSprites) return;
    rebuildOrderSprites(win, subject);
}

function rebuildOrderSprites(win, subject) {
    const old = (win._currentTurnSprites || []).concat(win._nextTurnSprites || []);
    if (win._subjectSprite) old.push(win._subjectSprite);
    for (const sprite of old) if (sprite) win.disposeSprite(sprite);
    win._currentTurnSprites = [];
    win._nextTurnSprites = [];
    win._subjectSprite = null;
    const order = BattleManager._actionBattlers;
    if (subject) order.unshift(subject);
    win.createNewSpritesFor(true);
    if (subject) order.shift();
    win.createNewSpritesFor(false);
    for (const sprite of win._nextTurnSprites) sprite.x = win._x2;
    if (subject) win.updateShiftOrder();
    BattleManager._requestClearUnableBattlers = false;
    BattleManager._requestCurrentTurnUpdate = true;
    BattleManager._requestCurrentTurnUpdateInstantly = true;
    BattleManager._requestNextTurnUpdate = true;
    BattleManager._requestNextTurnUpdateInstantly = true;
}

//=============================================================================
// Seeded randomness for replayed actions
//=============================================================================

const nativeRandom = Math.random;
let rngState = 0;
let rngDepth = 0;

function rng() {
    rngState = (rngState + 0x6D2B79F5) | 0;
    let t = rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function seedRng(n) {
    const s = S();
    rngState = (s.seed ^ Math.imul(n + 1, 0x9E3779B1) ^ Math.imul(s.epoch + 1, 0x85EBCA6B)) | 0;
}

function seededCall(fn, self, args) {
    if (!RaidBattle.inBattle() || S().ended || rngDepth > 0) return fn.apply(self, args);
    rngDepth++;
    Math.random = rng;
    try {
        return fn.apply(self, args);
    } finally {
        Math.random = nativeRandom;
        rngDepth--;
    }
}

function seedHook(obj, name) {
    const orig = obj[name];
    if (!orig) return;
    obj[name] = function() {
        return seededCall(orig, this, arguments);
    };
    Object.defineProperty(obj[name], 'length', { value: orig.length });
}

//=============================================================================
// Battle sync: checkpoints
//=============================================================================

alias(Game_Troop.prototype, 'setupBattleEvent', function(orig, args) {
    if (RaidBattle.inBattle() && !BattleManager._processingForcedAction) {
        const s = S();
        if (['actionList', 'actionTargetList', 'phaseChange', 'action'].contains(BattleManager._phase)) return;
        if (s.eventChoice !== undefined) {
            const choice = s.eventChoice;
            s.eventChoice = undefined;
            if (choice && choice.page !== undefined) {
                const page = this.troop().pages[choice.page];
                SceneManager._scene._logWindow.clear();
                this._interpreter.setup(page.list);
                if (page.span <= 1) this._eventFlags[choice.page] = true;
                return;
            }
            if (choice && choice.common) {
                this._interpreter.setupReservedCommonEvent();
                return;
            }
            return;
        }
    }
    return call(orig, this, args);
});

function chooseEvent(troop) {
    if ($gameTemp.isCommonEventReserved()) return { common: true };
    const pages = troop.troop().pages;
    for (let i = 0; i < pages.length; i++) {
        if (troop.meetsConditions(pages[i]) && !troop._eventFlags[i]) return { page: i };
    }
    return null;
}

alias(BattleManager, 'updateEventMain', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const s = S();
    if (!['start', 'turn', 'turnEnd'].contains(this._phase)) return call(orig, this, args);
    if (s.ended) return call(orig, this, args);
    if ($gameTroop.isEventRunning()) {
        s.eventRan = true;
        s.needSync = true;
        return call(orig, this, args);
    }
    checkRaidConnection();
    finishPendingTakeOver();
    if (s.migrating && !RaidBattle.isHost()) {
        const data = s.inbox.find(d => d.kind === 'check');
        if (!data) {
            sendAck(1);
            return true;
        }
        s.migrating = false;
    }
    if (s.needSync) {
        const next = s.seq + 1;
        if (RaidBattle.isHost()) {
            if ((s.eventRan || s.migrating) && !s.serverDone && !allAcked(next)) {
                if (!s.waitSince) s.waitSince = Date.now();
                const limit = s.migrating && !s.eventRan ? MIGRATION_TIMEOUT : EVENT_ACK_TIMEOUT;
                if (Date.now() - s.waitSince < limit) return true;
            }
            s.waitSince = 0;
            s.migrating = false;
            const choice = battleOver() ? null : chooseEvent($gameTroop);
            s.seq = next;
            sendState({ kind: 'check', seq: next, snap: snapshot(), choice });
            s.eventChoice = choice;
        } else {
            sendAck(next);
            const data = takeState('check', next);
            if (!data) return true;
            s.seq = next;
            s.eventChoice = applySnapshot(data.snap) ? cleanChoice(data.choice) : null;
        }
        s.needSync = false;
        s.eventRan = false;
        s.turn = null;
        seedRng(s.seq * 2);
    }
    const result = call(orig, this, args);
    s.eventChoice = undefined;
    if ($gameTroop.isEventRunning()) {
        s.eventRan = true;
        s.needSync = true;
    }
    return result;
});

function sendAck(seq) {
    const s = S();
    if (s.acked >= seq) return;
    s.acked = seq;
    sendRaidEventAck(s.epoch, seq);
}

function battleOver() {
    return $gameParty.isAllDead() || ($gameTroop.isAllDead() && !$gameSwitches.value(111));
}

alias(BattleManager, 'startInput', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    call(orig, this, args);
    S().needSync = true;
});

alias(BattleManager, 'endTurn', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    if (this.isTurnBased() && this._spriteset.isPopupPlaying()) return;
    call(orig, this, args);
    S().needSync = true;
});

alias(BattleManager, 'updateTurn', function(orig, args) {
    if (!RaidBattle.inBattle() || this._subject) return call(orig, this, args);
    if (!this._actionBattlers.some(b => b && b.isBattleMember() && b.isAlive()) &&
            this.isTurnBased() && this._spriteset.isPopupPlaying()) return;
    $gameParty.requestMotionRefresh();
    this._subject = this.getNextSubject();
    if (!this._subject) this.endTurn();
});

alias(BattleManager, 'getNextSubject', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const result = seededCall(orig, this, args);
    S().needSync = true;
    return result;
});

alias(BattleManager, 'endAction', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    seededCall(orig, this, args);
    S().needSync = true;
});

//=============================================================================
// Battle sync: turns
//=============================================================================

function ownerOf(subject) {
    return subject.isActor() ? playerById(subject._raidOwner) : null;
}

function needsAI(subject) {
    if (!subject.isActor()) return true;
    const p = ownerOf(subject);
    return !p || !p.connected || !subject.canInput();
}

alias(BattleManager, 'processTurn', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const s = S();
    // Wait for the checkpoint that follows subject selection so input is tied to the right sequence.
    if (s.needSync) return;
    const subject = this._subject;
    if (!s.turn || s.turn.seq !== s.seq) {
        s.turn = {
            seq: s.seq,
            subject,
            input: false,
            submitted: false,
            stored: subject._storedBP,
            used: subject._useBP
        };
        if (subject.isActor() && !needsAI(subject) && !subject._raidLocal) {
            subject.spriteStepForward();
            subject.setActionState('inputting');
        }
    }
    const turn = s.turn;
    if (finishPendingTakeOver()) return;
    if (turn.done) {
        seededCall(BattleManager.endOTBAction, BattleManager, []);
        s.needSync = true;
        return;
    }
    if (!RaidBattle.isHost()) {
        const data = takeState('commit', s.seq);
        if (data) {
            executeCommit(data);
            return;
        }
        if (s.inbox.some(d => d.kind === 'check' && d.seq > s.seq)) {
            closeTurnInput();
            s.needSync = true;
            return;
        }
    } else {
        if (subject.isEnemy()) return hostCommit(enemyAction(subject));
        if (needsAI(subject)) return hostCommit(aiAction(subject));
        const pending = s.actions.findIndex(a => a.seq === s.seq && a.from === subject._raidOwner);
        if (pending >= 0) {
            const action = s.actions.splice(pending, 1)[0];
            s.actions = s.actions.filter(a => a.seq > s.seq);
            hostCommit(validateAction(subject, action));
            return;
        }
    }
    if (subject.isActor() && subject._raidLocal && !turn.input && !turn.submitted && subject.canInput()) {
        turn.input = true;
        subject.createActions();
        this.startOTBInput();
    }
});

function actionInfo(subject, action) {
    const item = action && action.item();
    if (!item) return null;
    return {
        subject: battlerKey(subject),
        cls: classOf(item),
        id: baseId(item),
        localId: item.id,
        data: {
            _targetIndex: action._targetIndex,
            _selectedTargetType: action._selectedTargetType || '',
            _forcedSelectedUnit: action._forcedSelectedUnit || false
        },
        stored: subject._storedBP || 0,
        used: subject._useBP || 0
    };
}

function ownsSkill(battler, skillId) {
    const skill = dbEntry($dataSkills, skillId);
    if (!skill) return false;
    if (skillId === battler.attackSkillId() || skillId === battler.guardSkillId()) return true;
    return battler.skills().includes(skill);
}

function actionItem(subject, info) {
    if (!info || typeof info !== 'object' || (info.cls !== 'skill' && info.cls !== 'item')) return null;
    const db = dbFor(info.cls);
    const base = isBaseEntry(db, info.id);
    if (!base) return null;
    if (info.cls === 'item' && subject._raidLocal) {
        const local = dbEntry(db, info.localId);
        if (local && baseId(local) === info.id && $gameParty.hasItem(local)) return local;
    }
    return base;
}

function canTakeAction(subject, info, item, ai) {
    if (!item || (item.occasion !== 0 && item.occasion !== 1)) return false;
    if (info.cls === 'item') {
        if (!subject.isActor()) return false;
        return subject._raidLocal ? $gameParty.hasItem(item) : (remoteBag(subject)[bagKey(item)] || 0) > 0;
    }
    if (ai && subject.isActor() && (Yanfly.Param.AABAIBypassRequirementSkills || []).includes(item.id)) return true;
    return ownsSkill(subject, item.id);
}

function buildAction(subject, info) {
    const data = info.data && typeof info.data === 'object' ? info.data : {};
    const action = new Game_Action(subject, false);
    action._item.setObject(actionItem(subject, info));
    action._targetIndex = intIn(data._targetIndex, -1, 9, -1);
    const type = data._selectedTargetType;
    if ((type === 'ALL ENEMIES' || type === 'ALL ALLIES') && action.isSingleOrMultiple && action.isSingleOrMultiple()) {
        action._selectedTargetType = type;
        action._targetIndex = -1;
    }
    const unit = data._forcedSelectedUnit;
    if ((unit === 'party' || unit === 'troop') && action.isSpanBothParties && action.isSpanBothParties()) {
        action.chooseSelectionUnit(unit);
    }
    return action;
}

function cleanBP(subject, info) {
    const turn = S().turn;
    const bp = Olivia.OctoBattle.BoostPoint;
    const maxStored = Math.max(0, bp.BP_MaxStored + subject.bparam(0));
    const total = turn.subject === subject ? (turn.stored || 0) + (turn.used || 0) : (subject._storedBP || 0) + (subject._useBP || 0);
    const available = Math.max(0, Math.min(Math.floor(total), maxStored));
    const used = info.cls === 'item' ? 0 : Math.max(0, Math.min(intIn(info.used, 0, 99), available, bp.BP_MaxUse));
    return { used, stored: available - used };
}

function applyBP(subject, info) {
    subject._storedBP = info.stored;
    subject._useBP = info.used;
}

function enemyAction(subject) {
    const action = subject.currentAction();
    if (!action) return null;
    BattleManager.processEnemyUseBoost();
    action.prepare();
    return action.isValid() ? actionInfo(subject, action) : null;
}

function aiAction(subject) {
    const turn = S().turn;
    subject._storedBP = (turn.stored || 0) + (turn.used || 0);
    subject._useBP = 0;
    if (!subject.canMove()) return null;
    let action = null;
    try {
        subject.makeActions();
        if (!subject.currentAction()) subject._actions = [new Game_Action(subject)];
        if (!subject.isConfused() && !subject.isAutoBattle()) subject.makeAutoBattleActions();
        action = subject.currentAction();
        if (action && subject.isConfused()) action.setConfusion();
        if (action && !(action.item() && action.isValid())) action = null;
    } catch (e) {
        console.error(e);
        action = null;
    }
    if (!action) {
        action = new Game_Action(subject);
        action.setAttack();
        action.decideRandomTarget();
        if (!action.item() || !action.isValid()) {
            action.setGuard();
            action.setTarget(subject.index());
        }
        if (!action.item() || !action.isValid()) return null;
    }
    if (action.needsSelection() && !(action._targetIndex >= 0)) action.decideRandomTarget();
    subject._actions = [action];
    return actionInfo(subject, action);
}

function validateAction(subject, info) {
    const turn = S().turn;
    const item = actionItem(subject, info);
    if (!canTakeAction(subject, info, item, false)) return null;
    applyBP(subject, cleanBP(subject, info));
    const action = buildAction(subject, info);
    subject._actions = [action];
    if (!action.isValid()) {
        subject._storedBP = turn.stored;
        subject._useBP = turn.used;
        return null;
    }
    return actionInfo(subject, action);
}

function hostCommit(info) {
    const s = S();
    const subject = BattleManager._subject;
    const commit = { kind: 'commit', seq: s.seq, subject: battlerKey(subject), info, bags: {} };
    for (const p of s.players) {
        if (p.profile) commit.bags[p.id] = p.id === me() ? RaidBattle.localBag() : p.profile.items;
    }
    s.hostSending = commit;
    executeCommit(commit);
    if (s.hostSending === commit) {
        s.hostSending = null;
        sendState(commit);
    }
}

function executeCommit(commit) {
    const s = S();
    closeTurnInput(true);
    applyBags(commit.bags);
    const subject = battlerOf(commit.subject) || BattleManager._subject;
    BattleManager._subject = subject;
    s.turn.done = true;
    if (commit.info && s.hostSending !== commit) {
        const ok = commit.subject === battlerKey(subject) && canTakeAction(subject, commit.info, actionItem(subject, commit.info), true);
        commit = {
            kind: 'commit',
            seq: commit.seq,
            subject: battlerKey(subject),
            info: ok ? Object.assign({}, commit.info, cleanBP(subject, commit.info)) : null,
            targets: Array.isArray(commit.targets) && Number.isInteger(commit.after) ? keyList(commit.targets) : null,
            after: commit.after | 0
        };
    }
    seedRng(s.seq * 2 + 1);
    if (!commit.info) {
        subject.clearActions();
        if (subject.isEnemy()) seededCall(processTurnOriginal, BattleManager, []);
        else {
            subject.setActionState('');
            seededCall(BattleManager.endOTBAction, BattleManager, []);
        }
        s.needSync = true;
        return;
    }
    applyBP(subject, commit.info);
    const action = buildAction(subject, commit.info);
    subject._actions = [action];
    if (subject.isActor()) subject.setActionState('waiting');
    s.commit = commit;
    seededCall(BattleManager.startAction, BattleManager, []);
    s.commit = null;
    if (subject.isEnemy() && BattleManager._subject === subject) subject.removeCurrentAction();
}

const processTurnOriginal = Yanfly.BEC.BattleManager_processTurn;

alias(Game_Action.prototype, 'makeTargets', function(orig, args) {
    const s = S();
    if (RaidBattle.inBattle() && s.commit && this === BattleManager._action && !s.commit.targetsUsed) {
        const commit = s.commit;
        const targets = call(orig, this, args);
        if (s.hostSending === commit) {
            commit.targets = targets.map(battlerKey);
            commit.after = rngState;
            s.hostSending = null;
            sendState(commit);
            commit.targetsUsed = true;
            return targets;
        }
        if (commit.targets) {
            commit.targetsUsed = true;
            rngState = commit.after;
            return commit.targets.map(battlerOf).filter(Boolean);
        }
    }
    return call(orig, this, args);
});

function closeTurnInput(keepBP) {
    const s = S();
    const scene = SceneManager._scene;
    const turn = s.turn;
    if (!turn || !(scene instanceof Scene_Battle)) return;
    if (BattleManager._phase === 'input' || scene._actorCommandWindow.active) {
        const bm = BattleManager;
        scene._actorCommandWindow.deactivate();
        scene._partyCommandWindow.deactivate();
        bm.stopAllSelection();
        if (bm.clearCustomTargetSelectGroup) bm.clearCustomTargetSelectGroup();
        for (const w of [scene._actorWindow, scene._enemyWindow, scene._skillWindow, scene._itemWindow, scene._extraSkillWindow]) {
            if (w) {
                w.deactivate();
                w.hide();
            }
        }
        if (scene._helpWindow.clearBPSubject) scene._helpWindow.clearBPSubject();
        bm.clearActor();
        scene._statusWindow.deselect();
        scene.endCommandSelection();
        if (bm._phase === 'input') bm._phase = 'turn';
        bm._requestNextTurnPreviewClear = true;
        $gameParty.select(null);
        $gameTroop.select(null);
        if (!keepBP && !turn.submitted) {
            turn.subject._storedBP = turn.stored;
            turn.subject._useBP = turn.used;
        }
    }
    turn.input = false;
}

alias(BattleManager, 'selectPreviousCommand', function(orig, args) {
    if (RaidBattle.inBattle()) return;
    return call(orig, this, args);
});

alias(BattleManager, 'selectNextCommand', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const s = S();
    const subject = this._subject;
    const turn = s.turn;
    if (!subject || !turn || turn.submitted || !subject._raidLocal) return;
    const action = subject.inputtingAction() || subject.currentAction();
    const info = actionInfo(subject, action);
    if (!info) {
        BattleManager.clearActor();
        this._phase = 'turn';
        turn.input = false;
        return;
    }
    turn.submitted = true;
    info.epoch = s.epoch;
    info.seq = s.seq;
    info.slot = subject._raidSlot;
    closeTurnInput(true);
    if (RaidBattle.isHost()) {
        info.from = me();
        s.actions.push(info);
    } else {
        const payload = Object.assign({}, info, { bag: RaidBattle.localBag() });
        sendRaidAction(payload);
    }
});

alias(Scene_Battle.prototype, 'changeInputWindow', function(orig, args) {
    if (RaidBattle.inBattle() && BattleManager.isInputting()) {
        const actor = BattleManager.actor();
        if (!actor || !actor._raidLocal) {
            this.endCommandSelection();
            return;
        }
    }
    return call(orig, this, args);
});

alias(BattleManager, 'processEscape', function(orig, args) {
    if (RaidBattle.inBattle()) return false;
    return call(orig, this, args);
});

alias(BattleManager, 'canEscape', function(orig, args) {
    if (RaidBattle.inBattle()) return false;
    return call(orig, this, args);
});

if (Window_ActorCommand.prototype.addEscapeCommand) {
    alias(Window_ActorCommand.prototype, 'addEscapeCommand', function(orig, args) {
        if (RaidBattle.inBattle()) return;
        return call(orig, this, args);
    });
}

for (const name of ['startTurn', 'startInput']) seedHook(BattleManager, name);
seedHook(Game_Battler.prototype, 'onTurnEnd');
seedHook(BattleManager, 'invokeAction');
seedHook(BattleManager, 'processActionSequenceCheck');
seedHook(Game_Action.prototype, 'apply');
seedHook(Game_Troop.prototype, 'updateInterpreter');
alias(BattleManager, 'processForcedAction', function(orig, args) {
    return seededCall(orig, this, args);
});
seedHook(BattleManager, 'startBattle');

//=============================================================================
// Per-player bags
//=============================================================================

let bagOwner = null;

alias(Game_BattlerBase.prototype, 'meetsItemConditions', function(orig, args) {
    if (!isRemoteActor(this)) return call(orig, this, args);
    bagOwner = this;
    try {
        return call(orig, this, args);
    } finally {
        bagOwner = null;
    }
});

alias(Game_Party.prototype, 'hasItem', function(orig, args) {
    if (bagOwner && args[0]) return (remoteBag(bagOwner)[bagKey(args[0])] || 0) > 0;
    return call(orig, this, args);
});

alias(Game_Party.prototype, 'canUse', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const actor = BattleManager.actor();
    if (actor && actor._raidLocal) return actor.canUse(args[0]);
    return this.members().some(a => a._raidLocal && a.canUse(args[0]));
});

alias(Game_Battler.prototype, 'consumeItem', function(orig, args) {
    if (isRemoteActor(this)) {
        const item = args[0];
        if (item && item.consumable) {
            const bag = remoteBag(this);
            const key = bagKey(item);
            bag[key] = Math.max(0, (bag[key] || 0) - 1);
        }
        if ($gameParty.inBattle() && BattleManager.isOTB && BattleManager.isOTB()) {
            this.otbTurnShiftCost();
            this.otbAddActionCost();
        }
        return;
    }
    return call(orig, this, args);
});

alias(Game_Actor.prototype, 'numItems', function(orig, args) {
    if (isRemoteActor(this) && args[0]) return remoteBag(this)[bagKey(args[0])] || 0;
    return call(orig, this, args);
});

alias(Game_Actor.prototype, 'payIndividualSkillItemCost', function(orig, args) {
    if (isRemoteActor(this) && args[0]) {
        const bag = remoteBag(this);
        const key = bagKey(args[0]);
        bag[key] = Math.max(0, (bag[key] || 0) - args[1]);
        return;
    }
    return call(orig, this, args);
});

alias(Game_Battler.prototype, 'performDestroyWeapon', function(orig, args) {
    if (isRemoteActor(this)) {
        if (this._destroyWeapon) {
            this._destroyWeapon = false;
            this._equips[0].setObject(null);
            this.refresh();
        }
        return;
    }
    return call(orig, this, args);
});

alias(BattleManager, 'actionGainItem', function(orig, args) {
    const subject = this._subject;
    if (!isRemoteActor(subject)) return call(orig, this, args);
    const match = /(?:GAIN|LOSE)[ ](.*)[ ](\d+)/i.exec(args[0]);
    if (!match) return true;
    const cls = { ITEM: 'item', WPN: 'weapon', WEAPON: 'weapon', ARM: 'armor', ARMOR: 'armor', ARMOUR: 'armor' }[match[1].toUpperCase()];
    const item = cls && dbFor(cls)[Number(match[2])];
    if (!item) return true;
    const bag = remoteBag(subject);
    const key = bagKey(item);
    const amount = Math.max(1, parseInt(args[1][0])) || 1;
    bag[key] = Math.max(0, (bag[key] || 0) + (/^GAIN/i.test(match[0]) ? amount : -amount));
    return true;
});

alias(BattleManager, 'actionGoldModify', function(orig, args) {
    if (isRemoteActor(this._subject)) return true;
    return call(orig, this, args);
});

//=============================================================================
// Rewards and cleanup
//=============================================================================

function withRewardParty(fn) {
    const s = S();
    const raid = $gameParty._actors;
    const brought = s.clones.filter(c => c._raidLocal).map(c => c.actorId());
    const order = s.saved.actors.slice();
    const size = $gameParty.maxBattleMembers();
    for (const id of brought) {
        const index = order.indexOf(id);
        if (index < size) continue;
        let swap = size - 1;
        if (swap < 0) continue;
        while (swap > 0 && brought.contains(order[swap])) swap--;
        order[index] = order[swap];
        order[swap] = id;
    }
    $gameParty._actors = order;
    const random = Math.random;
    Math.random = nativeRandom;
    try {
        return fn();
    } finally {
        Math.random = random;
        $gameParty._actors = raid;
    }
}

function raidEnemyData(enemy) {
    const troop = dbEntry($dataTroops, S().config.troop);
    const members = troop ? troop.members.filter(member => $dataEnemies[member.enemyId]) : [];
    const member = members[enemy.index()];
    return member ? dbEntry($dataEnemies, member.enemyId) : null;
}

function filterDrops(enemy, drops) {
    const data = raidEnemyData(enemy);
    if (!data || !Array.isArray(drops)) return [];
    const allowed = new Map();
    const allow = item => {
        if (item) allowed.set(bagKey(item), (allowed.get(bagKey(item)) || 0) + 1);
    };
    for (const drop of data.dropItems) if (drop.kind > 0) allow(enemy.itemObject(drop.kind, drop.dataId));
    for (const drop of data.conditionalDropItems || []) allow(drop[0]);
    return drops.filter(item => {
        if (!item) return false;
        const key = bagKey(item);
        const left = allowed.get(key) || 0;
        if (!left) return false;
        allowed.set(key, left - 1);
        return true;
    });
}

alias(Game_Enemy.prototype, 'makeDropItems', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    lockEnemy(this);
    let drops;
    if (!this._treasure || this._treasure.checked || $gameParty._actors.some(id => id < CLONE_BASE)) drops = call(orig, this, args);
    else drops = withRewardParty(() => call(orig, this, args));
    return filterDrops(this, drops);
});

alias(BattleManager, 'makeRewards', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    for (const enemy of $gameTroop.members()) lockEnemy(enemy);
    if (!getBattleCatalog().bonuses.has(this._battleBonus)) this._battleBonus = '';
    call(orig, this, args);
    const rewards = this._rewards;
    const bonus = this._battleBonus || '';
    const multiplier = type => {
        const match = new RegExp('^' + type + ' x(\\d+)$').exec(bonus);
        return match ? Number(match[1]) : 1;
    };
    let exp = 0;
    let gold = 0;
    for (const enemy of $gameTroop.members()) {
        const data = raidEnemyData(enemy);
        if (!data) continue;
        exp += data.exp;
        gold += data.gold;
    }
    const rate = $gameTroop.goldRate();
    const maxExp = Math.ceil(exp * multiplier('EXP'));
    const maxGold = Math.ceil(Math.ceil(gold * (isNum(rate) && rate > 0 ? rate : 0) * multiplier('Gold')) * 1.03) + 1;
    rewards.exp = isNum(rewards.exp) ? Math.max(0, Math.min(rewards.exp, maxExp)) : 0;
    rewards.gold = isNum(rewards.gold) ? Math.max(0, Math.min(rewards.gold, maxGold)) : 0;
});

function ensureDrops() {
    if (!window.$droppeditems) window.$droppeditems = [];
    for (const enemy of $gameTroop.deadMembers()) {
        const treasure = enemy._treasure;
        if (!treasure) continue;
        if (!treasure.checked) {
            treasure.item = enemy.makeDropItems();
            treasure.checked = true;
            treasure.needPopup = true;
        }
        if (!treasure.needPopup) continue;
        treasure.needPopup = false;
        for (const item of filterDrops(enemy, treasure.item)) {
            $gameParty.gainItem(item, 1);
            window.$droppeditems.push(item);
        }
    }
}

alias(BattleManager, 'processVictory', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    const s = S();
    if (s.victory) return;
    s.victory = true;
    s.ended = true;
    ensureDrops();
    $gameParty.removeBattleStates();
    for (const clone of s.clones) {
        if (!clone._raidLocal) continue;
        writeBackClone(clone);
        const real = $gameActors._data[clone.actorId()];
        real.clearXParamPlus();
        if (real.isDead()) real.setHp(1);
        real.refresh();
    }
    $gameParty.performVictory();
    withRewardParty(() => call(orig, this, args));
});

alias(BattleManager, 'processDefeat', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    this._canLose = true;
    return call(orig, this, args);
});

alias(Scene_Battle.prototype, 'createVictoryWindows', function(orig, args) {
    if (RaidBattle.inBattle() && S().victory) return withRewardParty(() => call(orig, this, args));
    return call(orig, this, args);
});

function endRaidSession(result) {
    const s = S();
    s.ended = true;
    if (s.endSent) return;
    s.endSent = true;
    s.result = result;
    if (RaidBattle.isHost() && !s.serverDone && !s.offline) sendRaidBattleEnd();
}

alias(BattleManager, 'endBattle', function(orig, args) {
    if (RaidBattle.inBattle()) endRaidSession(args[0]);
    return call(orig, this, args);
});

alias(BattleManager, 'updateBattleEnd', function(orig, args) {
    if (!RaidBattle.inBattle()) return call(orig, this, args);
    this._canLose = true;
    return call(orig, this, args);
});

alias(Scene_Battle.prototype, 'terminate', function(orig, args) {
    const s = S();
    if (!s || !s.saved) return call(orig, this, args);
    endRaidSession(1);
    try {
        call(orig, this, args);
    } finally {
        RaidBattle.finish();
        if (BattleManager._superMapBgm) BattleManager.replayBgmAndBgs();
    }
});

alias(Game_Switches.prototype, 'setValue', function(orig, args) {
    if (args[0] === 146 && RaidBattle.inBattle()) return;
    return call(orig, this, args);
});

alias(Game_Map.prototype, 'indoors', function(orig, args) {
    if (RaidBattle.inBattle()) return false;
    return call(orig, this, args);
});

alias(Scene_Map.prototype, 'update', function(orig, args) {
    call(orig, this, args);
    const s = S();
    if (s && !s.entered) RaidBattle.tryEnterSelect();
});

alias(SceneManager, 'updateScene', function(orig, args) {
    call(orig, this, args);
    const s = S();
    if (s && !s.entered && this._sceneStarted && !(this._scene instanceof Scene_Map)) RaidBattle.tryEnterSelect();
});
})();
