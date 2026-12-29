//=============================================================================
// Game_System
//=============================================================================

___Game_System__prototype__initialize___ = Game_System.prototype.initialize;
Game_System.prototype.initialize = function() {
    ___Game_System__prototype__initialize___.call(this);
    this._raidMaps = [];
};

//=============================================================================
// Game_Temp
//=============================================================================

___Game_Temp__prototype__initialize___ = Game_Temp.prototype.initialize;
Game_Temp.prototype.initialize = function() {
    ___Game_Temp__prototype__initialize___.call(this);
    this._players = {};
    this._chat = [];
};

//=============================================================================
// Game_Event
//=============================================================================

Game_Event.prototype.isOtherPlayer = function() {
    return this._spawned && this._spawnMapId === '172' && this._spawnEventId === '3';
};

___Game_Event__prototype__erase___ = Game_Event.prototype.erase;
Game_Event.prototype.erase = function() {
    const spriteset = SceneManager._scene && SceneManager._scene._spriteset;
    if (!spriteset || spriteset.destroyBShadow) return ___Game_Event__prototype__erase___.call(this);
    // Players can disconnect while the map is preserved behind a battle.
    const map = SceneManager._preserved && SceneManager._preserved._spriteset;
    spriteset.destroyBShadow = function(id, character) {
        if (map && map.destroyBShadow) map.destroyBShadow(id, character);
    };
    try {
        return ___Game_Event__prototype__erase___.call(this);
    } finally {
        delete spriteset.destroyBShadow;
    }
};

//=============================================================================
// Game_Player
//=============================================================================

___Game_Player__prototype__moveStraight___ = Game_Player.prototype.moveStraight;
Game_Player.prototype.moveStraight = function(d) {
    ___Game_Player__prototype__moveStraight___.call(this, d);
    if (this.isMovementSucceeded()) {
        sendMove(d);
    } else {
        sendTurn(d);
    }
};

___Game_Player__prototype__locate___ = Game_Player.prototype.locate;
Game_Player.prototype.locate = function(x, y) {
    ___Game_Player__prototype__locate___.call(this, x, y);
    sendTransfer($gameMap.mapId(), $gameMap.mapId(), x, y, $gamePlayer.direction());
};

___Game_Player__prototype__jump___ = Game_Player.prototype.jump;
Game_Player.prototype.jump = function(xPlus, yPlus) {
    ___Game_Player__prototype__jump___.call(this, xPlus, yPlus);
    sendJump(xPlus, yPlus);
};

___Game_Player__prototype__updateVehicleGetOn___ = Game_Player.prototype.updateVehicleGetOn;
Game_Player.prototype.updateVehicleGetOn = function() {
    ___Game_Player__prototype__updateVehicleGetOn___.call(this);
    sendPlayer({
        shadow: false,
        stepAnime: true
    });
};

___Game_Player__prototype__getOffVehicle___ = Game_Player.prototype.getOffVehicle;
Game_Player.prototype.getOffVehicle = function() {
    sendPlayer({
        shadow: true,
        stepAnime: false,
        spriteName: representative().characterName(),
        spriteIndex: representative().characterIndex()
    });
    ___Game_Player__prototype__getOffVehicle___.call(this);
};

___Game_Player__prototype__canMove___ = Game_Player.prototype.canMove;
Game_Player.prototype.canMove = function() {
    if (isChatInputOpen() || isLobbyMenuOpen()) return false;
    return ___Game_Player__prototype__canMove___.call(this);
};

//=============================================================================
// Game_Map
//=============================================================================

Game_Map.prototype.isRaidMap = function() {
    $gameSystem._raidMaps = $gameSystem._raidMaps || [];
    return $gameSystem._raidMaps.includes(this.mapId());
};

___Game_Map__prototype__setup___ = Game_Map.prototype.setup;
Game_Map.prototype.setup = function(mapId) {
    const leavingRaidMap = this.mapId() !== mapId && this.isRaidMap();
    ___Game_Map__prototype__setup___.call(this, mapId);
    if (leavingRaidMap && $gameTemp._inParty) {
        $gameTemp._leavePartyOnTransfer = true;
        autoLeaveParty();
    }
};

async function autoLeaveParty() {
    const temp = $gameTemp;
    if (!temp._leavePartyOnTransfer || temp._autoLeavingParty) return;
    if (typeof RaidBattle !== 'undefined' && RaidBattle.isActive()) return;
    if (!temp._inParty) {
        temp._leavePartyOnTransfer = false;
        return;
    }
    if (Date.now() < (temp._autoLeaveRetry || 0)) return;
    temp._autoLeavingParty = true;
    const result = socket && socket.readyState === WebSocket.OPEN ? await leaveParty() : { success: true };
    temp._autoLeavingParty = false;
    if (!result.success && result.message === "Cannot leave during a raid.") {
        temp._autoLeaveRetry = Date.now() + 1000;
        return;
    }
    temp._leavePartyOnTransfer = false;
    if (result.success || result.message === "Not in a party") {
        temp._inParty = false;
        temp._partyId = null;
        temp._isReady = false;
        temp._openLobbyMenu = false;
        if (_lobbyMenu && temp === $gameTemp) _lobbyMenu.loadLobbyData(_lobbyMenu._lobbyId);
    }
}

//=============================================================================
// Scene_Menu
//=============================================================================

Scene_Menu.prototype.commandOnline = function() {
    SceneManager.push(Scene_Online);
};

Scene_Menu.prototype.commandLobby = function() {
    if (!isMultiplayerConnected()) {
        this._commandWindow.activate();
        return;
    }
    requestLobbyMenu();
    this.popScene();
};

//=============================================================================
// Scene_Map
//=============================================================================

___Scene_Map__prototype__onMapLoaded___ = Scene_Map.prototype.onMapLoaded;
Scene_Map.prototype.onMapLoaded = function() {
    ___Scene_Map__prototype__onMapLoaded___.call(this);
    closeChatInput();
    closeLobbyMenu();
    if (!(socket && socket.readyState === WebSocket.OPEN) && !$gameTemp._forceDisconnect) startMultiplayerConnection(API_STEAM.username());
    if (socket && socket.readyState === WebSocket.OPEN) {
        clearPlayers();
        sendPlayer();
    }
};

___Scene_Map__prototype__update___ = Scene_Map.prototype.update;
Scene_Map.prototype.update = function() {
    ___Scene_Map__prototype__update___.call(this);
    autoLeaveParty();
    // A preserved map skips start() when returning from the menu.
    if ($gameTemp._openLobbyMenu && !SceneManager.isSceneChanging() && this.isActive()) {
        $gameTemp._openLobbyMenu = false;
        if (!$gameTemp._leavePartyOnTransfer) openLobbyMenu();
    }
    updateChatInput();
    updateLobbyMenu();
};

___Scene_Map__prototype__stop___ = Scene_Map.prototype.stop;
Scene_Map.prototype.stop = function() {
    closeChatInput();
    closeLobbyMenu();
    ___Scene_Map__prototype__stop___.call(this);
};

___Scene_Map__prototype__isMenuEnabled___ = Scene_Map.prototype.isMenuEnabled;
Scene_Map.prototype.isMenuEnabled = function() {
    if (isChatInputOpen() || isLobbyMenuOpen()) return false;
    return ___Scene_Map__prototype__isMenuEnabled___.call(this);
};

___Scene_Map__prototype__isMapTouchOk___ = Scene_Map.prototype.isMapTouchOk;
Scene_Map.prototype.isMapTouchOk = function() {
    if (isChatInputOpen() || isLobbyMenuOpen()) return false;
    return ___Scene_Map__prototype__isMapTouchOk___.call(this);
};

___Scene_Map__prototype__updateButtonEvents___ = Scene_Map.prototype.updateButtonEvents;
Scene_Map.prototype.updateButtonEvents = function() {
    if (isChatInputOpen()) return;
    if (___Scene_Map__prototype__updateButtonEvents___) {
        ___Scene_Map__prototype__updateButtonEvents___.call(this);
    }
};

___Game_Temp__prototype__reserveCommonEvent___ = Game_Temp.prototype.reserveCommonEvent;
Game_Temp.prototype.reserveCommonEvent = function(commonEventId) {
    if (commonEventId === 68) {
        openChatInput();
        return;
    }
    ___Game_Temp__prototype__reserveCommonEvent___.call(this, commonEventId);
};

//=============================================================================
// Scene_Online
//=============================================================================

function Scene_Online() {
    this.initialize.apply(this, arguments);
}

Scene_Online.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Online.prototype.constructor = Scene_Online;

Scene_Online.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
};

Scene_Online.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    this.createWindows();
    if (!$gameTemp._inGame) this.startFadeIn(this.fadeSpeed(), false);
};

Scene_Online.prototype.createWindows = function() {
    this.createCommandWindow();
    this.createActorWindow();
};

Scene_Online.prototype.createCommandWindow = function() {
    this._commandWindow = new Window_OnlineCommand();
    this._commandWindow.y = Graphics.boxHeight - this._commandWindow.windowHeight();
    this._commandWindow.setHandler('actor', this.actorCommand.bind(this));
    this._commandWindow.setHandler('main', this.mainServerCommand.bind(this));
    this._commandWindow.setHandler('connect', this.connectCommand.bind(this));
    this._commandWindow.setHandler('lobby', this.lobbyCommand.bind(this));
    this._commandWindow.setHandler('disconnect', this.disconnectCommand.bind(this));
    this._commandWindow.setHandler('cancel', this.cancel.bind(this));
    this.addWindow(this._commandWindow);
};

Scene_Online.prototype.actorCommand = function() {
    this._actorWindow.activate();
};

Scene_Online.prototype.mainServerCommand = function() {
    $gameTemp._inParty = false;
    SceneManager.push(Scene_Map);
    startMultiplayerConnection(API_STEAM.username());
    this._commandWindow.activate();
};

Scene_Online.prototype.connectCommand = function() {
    const input = window.prompt('Enter the IP you wish to connect to:');
    if (input) {
        const params = input.split(':');
        SceneManager.push(Scene_Map);
        if (input[1]) startMultiplayerConnection(API_STEAM.username(), params[0], params[1]);
        else startMultiplayerConnection(API_STEAM.username(), params[0]);
    }
    this._commandWindow.activate();
};

Scene_Online.prototype.lobbyCommand = function() {
    if (!isMultiplayerConnected()) {
        this._commandWindow.activate();
        return;
    }
    requestLobbyMenu();
    SceneManager.goto(Scene_Map);
};

Scene_Online.prototype.disconnectCommand = function() {
    SceneManager.push(Scene_Map);
    disconnectFromServer();
    this._commandWindow.activate();
    $gameTemp._forceDisconnect = true;
    $gameTemp._inParty = false;
    $gameTemp._isReady = false;
};

Scene_Online.prototype.createActorWindow = function() {
    this._actorWindow = new Window_MenuActor();
    this._actorWindow.setHandler('ok',     this.onActorOk.bind(this));
    this._actorWindow.setHandler('cancel', this.onActorCancel.bind(this));
    this._actorWindow.visible = true;
    this._actorWindow.height = Graphics.boxHeight - this._commandWindow.height;
    this._actorWindow.select($gameVariables.value(87));
    this._actorWindow.refresh();
    this.addWindow(this._actorWindow);
};

Scene_Online.prototype.onActorOk = function() {
    SoundManager.playOk();
    $gameVariables.setValue(87, $gameParty.members()[this._actorWindow.index()].actorId() - 1);
    sendVanity();
    this._actorWindow.deactivate();
    this._commandWindow.activate();
};

Scene_Online.prototype.onActorCancel = function() {
    this._actorWindow.deactivate();
    this._commandWindow.activate();
};

Scene_Online.prototype.cancel = function() {
    if (!$gameTemp._inGame) this.startFadeOut(this.fadeSpeed(), false);
    this.popScene();
};

//=============================================================================
// Window_OnlineCommand
//=============================================================================

function Window_OnlineCommand() {
    this.initialize.apply(this, arguments);
}

Window_OnlineCommand.prototype = Object.create(Window_Command.prototype);
Window_OnlineCommand.prototype.constructor = Window_OnlineCommand;

Window_OnlineCommand.prototype.initialize = function() {
    Window_Command.prototype.initialize.call(this, 0, 0);
};

Window_OnlineCommand.prototype.maxCols = function() {
    return 4;
};

Window_OnlineCommand.prototype.windowWidth = function() {
    return Graphics.boxWidth;
};

Window_OnlineCommand.prototype.windowHeight = function () {
    return this.lineHeight() * 2;
};

Window_OnlineCommand.prototype.itemTextAlign = function() {
    return 'center';
};

Window_OnlineCommand.prototype.makeCommandList = function() {
    this.addCommand("Change representative", 'actor');
    this.addCommand("Connect to main server", 'main', !(socket && socket.readyState === WebSocket.OPEN))
    this.addCommand("Connect to IP", 'connect', !(socket && socket.readyState === WebSocket.OPEN));
    this.addCommand("Disconnect", 'disconnect', socket && socket.readyState === WebSocket.OPEN);
};

Window_OnlineCommand.prototype.drawItem = function(index) {
    var rect = this.itemRectForText(index);
    var align = this.itemTextAlign();
    var text = this.commandName(index);
    this.resetTextColor();
    this.changePaintOpacity(this.isCommandEnabled(index));
    this.drawText(text, rect.x, rect.y, rect.width, align);
};

//=============================================================================
// Scene_LobbyParties
//=============================================================================

function Scene_LobbyParties() {
    this.initialize.apply(this, arguments);
}

Scene_LobbyParties.prototype = Object.create(Scene_Base.prototype);
Scene_LobbyParties.prototype.constructor = Scene_LobbyParties;

var RAID_LOBBIES = {
    55: 'baron_smirnoff_ex',
    180: 'laeryidyean_ex'
};

var _lobbyMenu = null;
var _lobbyCancelLock = 0;

___SceneManager__push___ = SceneManager.push;
SceneManager.push = function(sceneClass) {
    if (sceneClass === Scene_LobbyParties) {
        requestLobbyMenu();
        return;
    }
    ___SceneManager__push___.call(this, sceneClass);
};

___SceneManager__goto___ = SceneManager.goto;
SceneManager.goto = function(sceneClass) {
    if (sceneClass === Scene_LobbyParties) {
        requestLobbyMenu();
        return;
    }
    ___SceneManager__goto___.call(this, sceneClass);
};

function isMultiplayerConnected() {
    return !!(typeof socket !== 'undefined' && socket && socket.readyState === WebSocket.OPEN);
}

function isLobbyMenuOpen() {
    return !!_lobbyMenu;
}

function requestLobbyMenu() {
    if (!isMultiplayerConnected()) return;
    $gameTemp._openLobbyMenu = true;
    if (SceneManager._scene instanceof Scene_Map) {
        $gameTemp._openLobbyMenu = false;
        openLobbyMenu();
    }
}

function openLobbyMenu() {
    if (_lobbyMenu || !(SceneManager._scene instanceof Scene_Map)) return;
    if (!isMultiplayerConnected()) return;
    if (typeof RaidBattle !== 'undefined' && RaidBattle.isActive()) return;
    _lobbyCancelLock = 20;
    Input.clear();
    _lobbyMenu = new LobbyMenuOverlay(SceneManager._scene);
    _lobbyMenu.open();
}

function closeLobbyMenu() {
    if (!_lobbyMenu) return;
    _lobbyMenu.close();
    _lobbyMenu = null;
}

function updateLobbyMenu() {
    if (_lobbyMenu) _lobbyMenu.update();
}

function closeLobbyMenuForRaid() {
    $gameTemp._openLobbyMenu = false;
    closeChatInput();
    closeLobbyMenu();
    Input.clear();
    $gameTemp.clearDestination();
}

function finishRaidLobby(partyId) {
    $gameTemp._isReady = false;
    if (partyId !== undefined) {
        $gameTemp._partyId = partyId;
        $gameTemp._inParty = !!partyId;
    }
    $gameTemp._openLobbyMenu = true;
}

function LobbyMenuOverlay(scene) {
    this._scene = scene;
    this._lobbyData = null;
    this._mapId = $gameMap.mapId();
    this._lobbyId = RAID_LOBBIES[this._mapId] || 'laeryidyean_ex';
    this._refreshInterval = null;
}

LobbyMenuOverlay.prototype.open = function() {
    this.createCommandWindow();
    this.createPartyListWindow();
    this.createPartyDetailWindow();
    this._commandWindow.setPartyListWindow(this._partyListWindow);
    this._commandWindow.activate();
    this.loadLobbyData(this._lobbyId);
    this.startAutoRefresh();
};

LobbyMenuOverlay.prototype.close = function() {
    this.stopAutoRefresh();
    this.removeWindow(this._commandWindow);
    this.removeWindow(this._partyListWindow);
    this.removeWindow(this._partyDetailWindow);
    this._commandWindow = null;
    this._partyListWindow = null;
    this._partyDetailWindow = null;
};

LobbyMenuOverlay.prototype.addWindow = function(window) {
    if (this._scene && this._scene.addWindow) this._scene.addWindow(window);
};

LobbyMenuOverlay.prototype.removeWindow = function(window) {
    if (window && this._scene && this._scene._windowLayer) {
        this._scene._windowLayer.removeChild(window);
    }
};

LobbyMenuOverlay.prototype.createCommandWindow = function() {
    this._commandWindow = new Window_OnlinePartyCommand();
    this._commandWindow.x = Math.floor((Graphics.boxWidth - this._commandWindow.width) / 2);
    this._commandWindow.y = 40;
    this._commandWindow.setHandler('browse', this.browseCommand.bind(this));
    this._commandWindow.setHandler('create', this.createCommand.bind(this));
    this._commandWindow.setHandler('leave', this.leaveCommand.bind(this));
    this._commandWindow.setHandler('refresh', this.refreshCommand.bind(this));
    this._commandWindow.setHandler('ready', this.readyCommand.bind(this));
    this._commandWindow.setHandler('unready', this.unreadyCommand.bind(this));
    this._commandWindow.setHandler('start', this.startCommand.bind(this));
    this._commandWindow.setHandler('name', this.nameCommand.bind(this));
    this._commandWindow.setHandler('password', this.passwordCommand.bind(this));
    this._commandWindow.setHandler('cancel', this.cancelCommand.bind(this));
    this.addWindow(this._commandWindow);
};

LobbyMenuOverlay.prototype.centerGapWidth = function() {
    var topWindowBottom = this._commandWindow.y + this._commandWindow.height;
    var playerY = $gamePlayer ? $gamePlayer.screenY() : Math.floor(Graphics.boxHeight / 2);
    var gap = Math.round(playerY - topWindowBottom);
    var maxGap = Graphics.boxWidth - 300 - 360 - 48;
    return Math.max(48, Math.min(gap, maxGap));
};

LobbyMenuOverlay.prototype.centerGapX = function() {
    var playerX = $gamePlayer ? $gamePlayer.screenX() : Math.floor(Graphics.boxWidth / 2);
    var gapX = Math.round(playerX - this.centerGapWidth() / 2);
    var minX = 300 + 24;
    var maxX = Graphics.boxWidth - 360 - 24 - this.centerGapWidth();
    return Math.max(minX, Math.min(gapX, maxX));
};

LobbyMenuOverlay.prototype.createPartyListWindow = function() {
    var wy = this._commandWindow.y + this._commandWindow.height + 16;
    this._partyListWindow = new Window_PartyList(this.centerGapX() - 300, wy, 300, 248);
    this._partyListWindow.setHandler('ok', this.onPartyJoin.bind(this));
    this._partyListWindow.setHandler('cancel', this.onPartyListCancel.bind(this));
    this.addWindow(this._partyListWindow);
};

LobbyMenuOverlay.prototype.createPartyDetailWindow = function() {
    var wy = this._commandWindow.y + this._commandWindow.height + 16;
    var wx = this.centerGapX() + this.centerGapWidth();
    this._partyDetailWindow = new Window_PartyDetail(wx, wy, 360, 248);
    this._partyDetailWindow.setPartyListWindow(this._partyListWindow);
    this.addWindow(this._partyDetailWindow);
};

LobbyMenuOverlay.prototype.update = function() {
    if (_lobbyCancelLock > 0) _lobbyCancelLock--;
    if (this._partyDetailWindow) {
        this._partyDetailWindow.refresh();
    }
    if (isChatInputOpen()) {
        this.deactivateWindows();
    }
};

LobbyMenuOverlay.prototype.deactivateWindows = function() {
    if (this._commandWindow) this._commandWindow.deactivate();
    if (this._partyListWindow) this._partyListWindow.deactivate();
};

LobbyMenuOverlay.prototype.activateCommandWindow = function() {
    if (isChatInputOpen()) return;
    if (this._partyListWindow) this._partyListWindow.deactivate();
    if (this._commandWindow) this._commandWindow.activate();
};

LobbyMenuOverlay.prototype.cancelCommand = function() {
    if (_lobbyCancelLock > 0) {
        this.activateCommandWindow();
        return;
    }
    closeLobbyMenu();
};

LobbyMenuOverlay.prototype.browseCommand = function() {
    this._partyListWindow.activate();
    if (this._partyListWindow.maxItems() > 0) {
        this._partyListWindow.select(0);
    }
};

LobbyMenuOverlay.prototype.leftLobbyMap = function() {
    if (this._mapId === $gameMap.mapId()) return false;
    $gameTemp._leavePartyOnTransfer = true;
    autoLeaveParty();
    return true;
};

LobbyMenuOverlay.prototype.createCommand = async function() {
    const result = await createParty(this._lobbyId);
    if (result && result.success) {
        $gameTemp._inParty = true;
        $gameTemp._partyId = result.partyId; // Store party ID
        if (this.leftLobbyMap()) return;
        await this.refreshLobbyMenu();
    } else {
        this.activateCommandWindow();
    }
};

LobbyMenuOverlay.prototype.leaveCommand = async function() {
    try {
        const result = await leaveParty();
        if (result && result.success) {
            $gameTemp._inParty = false;
            $gameTemp._partyId = null; // Clear party ID
            $gameTemp._isReady = false; // Clear ready status
            await this.refreshLobbyMenu();
        } else {
            SoundManager.playBuzzer();
            this.activateCommandWindow();
        }
    } catch (error) {
        console.error("Error in leaveCommand:", error);
        SoundManager.playBuzzer();
        this.activateCommandWindow();
    }
};

LobbyMenuOverlay.prototype.refreshCommand = function() {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
        console.warn("Server disconnected, closing lobby");
        closeLobbyMenu();
        return;
    }
    this.loadLobbyData(this._lobbyId);
    this.activateCommandWindow();
};

LobbyMenuOverlay.prototype.requiredRaidMembers = function() {
    var parties = this._partyListWindow ? this._partyListWindow._parties : [];
    var party = parties.find(p => p.id === $gameTemp._partyId);
    var isLeader = party && party.id === API_STEAM.userId();
    var size = party && party.members ? Math.max(party.members.length, 2) : 2;
    // Later joins can only lower a player's pick count, so the current size is the largest it can be.
    if (size === 2) return 2;
    if (size === 3) return isLeader ? 2 : 1;
    return 1;
};

LobbyMenuOverlay.prototype.readyCommand = async function() {
    var required = this.requiredRaidMembers();
    if (RaidBattle.livingMembers().length < required) {
        SoundManager.playBuzzer();
        addChat({
            type: "message",
            message: `[PARTY] You need at least ${required} living party member${required === 1 ? '' : 's'} to ready up.`,
            time: getDate()
        });
        this.activateCommandWindow();
        return;
    }
    const result = await partyReady();
    if (!this._commandWindow) return;
    if (result && result.success) {
        $gameTemp._isReady = true;
        this._commandWindow.refresh();
    }
    this.activateCommandWindow();
};

LobbyMenuOverlay.prototype.unreadyCommand = async function() {
    const result = await partyUnready();
    if (!this._commandWindow) return;
    if (result && result.success) {
        $gameTemp._isReady = false;
        this._commandWindow.refresh();
    }
    this.activateCommandWindow();
};

function updateLobbyParty(partyId) {
    if (typeof RaidBattle !== 'undefined' && RaidBattle.session && RaidBattle.session.partyId !== undefined) {
        RaidBattle.session.partyId = partyId;
    }
    if (_lobbyMenu) _lobbyMenu.loadLobbyData(_lobbyMenu._lobbyId);
}

LobbyMenuOverlay.prototype.updateMemberReady = function(data) {
    if (!this._partyListWindow || !this._commandWindow) return;
    var party = (this._partyListWindow._parties || []).find(p => p.id === data.partyId);
    var member = party && party.members && party.members.find(m => m && m.id === data.playerId);
    if (!member) {
        this.loadLobbyData(this._lobbyId);
        return;
    }
    member.ready = data.ready;
    this._partyDetailWindow.refresh();
    this._commandWindow.refresh();
};

LobbyMenuOverlay.prototype.currentParty = function() {
    var parties = this._partyListWindow ? this._partyListWindow._parties : [];
    return parties.find(p => p.id === $gameTemp._partyId) || null;
};

LobbyMenuOverlay.prototype.isLeader = function() {
    return !!($gameTemp._inParty && $gameTemp._partyId && $gameTemp._partyId === API_STEAM.userId());
};

LobbyMenuOverlay.prototype.nameCommand = function() {
    if (!this.isLeader()) {
        SoundManager.playBuzzer();
        this.activateCommandWindow();
        return;
    }
    var party = this.currentParty();
    openPartyTextScene({
        mode: 'name',
        current: party && party.name ? party.name : '',
        lobbyId: this._lobbyId
    });
};

LobbyMenuOverlay.prototype.passwordCommand = function() {
    if (!this.isLeader()) {
        SoundManager.playBuzzer();
        this.activateCommandWindow();
        return;
    }
    openPartyTextScene({
        mode: 'password',
        current: '',
        lobbyId: this._lobbyId
    });
};

LobbyMenuOverlay.prototype.startCommand = async function() {
    const result = await partyStart();
    if (result && result.success) {
        closeLobbyMenuForRaid();
        return;
    }
    if (result && result.message) {
        SoundManager.playBuzzer();
        addChat({ type: "message", message: `[PARTY] ${result.message}`, time: getDate() });
    }
    this.activateCommandWindow();
};

LobbyMenuOverlay.prototype.startAutoRefresh = function() {
    var self = this;
    this._refreshInterval = setInterval(function() {
        if (socket && socket.readyState === WebSocket.OPEN) {
            self.loadLobbyData(self._lobbyId);
        }
    }, 5000); // Refresh every 5 seconds
};

LobbyMenuOverlay.prototype.stopAutoRefresh = function() {
    if (this._refreshInterval) {
        clearInterval(this._refreshInterval);
        this._refreshInterval = null;
    }
};

LobbyMenuOverlay.prototype.onPartyJoin = async function() {
    if ($gameTemp._inParty) {
        SoundManager.playBuzzer();
        this._partyListWindow.activate();
        return;
    }
    
    var party = this._partyListWindow.currentParty();
    if (party) {
        if (party.locked) {
            openPartyTextScene({
                mode: 'join',
                current: '',
                partyId: party.id,
                lobbyId: this._lobbyId
            });
            return;
        }
        await this.finishJoin(party.id);
    }
};

LobbyMenuOverlay.prototype.finishJoin = async function(partyId, password) {
    const result = await joinParty(this._lobbyId, partyId, password || '');
    if (result && result.success) {
        $gameTemp._inParty = true;
        $gameTemp._partyId = result.partyId; // Store party ID
        if (this.leftLobbyMap()) return;
        sendPlayer(); // Update server with current player data
        await this.refreshLobbyMenu();
    } else {
        if (result && result.message) {
            addChat({ type: "message", message: `[PARTY] ${result.message}`, time: getDate() });
        }
        if (this._partyListWindow) this._partyListWindow.activate();
    }
};

LobbyMenuOverlay.prototype.onPartyListCancel = function() {
    if ($gameTemp._inParty && $gameTemp._partyId && this._partyListWindow._parties) {
        var partyIndex = this._partyListWindow._parties.findIndex(p => p.id === $gameTemp._partyId);
        if (partyIndex >= 0) {
            this._partyListWindow.select(partyIndex);
        } else {
            this._partyListWindow.deselect();
        }
    } else {
        this._partyListWindow.deselect();
    }
    this._partyListWindow.deactivate();
    this.activateCommandWindow();
};

LobbyMenuOverlay.prototype.refreshLobbyMenu = async function() {
    await this.loadLobbyData(this._lobbyId);
    this.activateCommandWindow();
};

LobbyMenuOverlay.prototype.loadLobbyData = async function(lobbyId) {
    // Remember current selection
    var currentIndex = this._partyListWindow ? this._partyListWindow.index() : -1;
    
    const lobbyData = await fetchLobby(lobbyId);
    if (!this._partyListWindow || !this._partyDetailWindow) return;
    
    if (!lobbyData || !lobbyData.lobby) {
        this._partyListWindow.setParties([]);
        this._partyDetailWindow.setParties([]);
        if (this._commandWindow) this._commandWindow.refresh();
        return;
    }
    
    const lobby = lobbyData.lobby;
    let parties = lobby.parties || [];
    
    this._lobbyData = lobbyData;
    this._partyListWindow.setParties(parties, true); // Skip auto-select
    this._partyDetailWindow.setParties(parties);
    
    // Restore selection or auto-select player's party
    if ($gameTemp._inParty && $gameTemp._partyId) {
        var partyIndex = parties.findIndex(p => p.id === $gameTemp._partyId);
        if (partyIndex >= 0) {
            this._partyListWindow.select(partyIndex);
        } else {
            this._partyListWindow.deselect();
        }
    } else if (currentIndex >= 0 && currentIndex < parties.length) {
        // Restore previous selection if still valid
        this._partyListWindow.select(currentIndex);
    } else {
        this._partyListWindow.deselect();
    }
    
    if (this._commandWindow) this._commandWindow.refresh();
};

//=============================================================================
// Window_OnlinePartyCommand
//=============================================================================

function Window_OnlinePartyCommand() {
    this.initialize.apply(this, arguments);
}

Window_OnlinePartyCommand.prototype = Object.create(Window_Command.prototype);
Window_OnlinePartyCommand.prototype.constructor = Window_OnlinePartyCommand;

Window_OnlinePartyCommand.prototype.initialize = function() {
    Window_Command.prototype.initialize.call(this, 0, 0);
    this._partyListWindow = null;
};

Window_OnlinePartyCommand.prototype.windowWidth = function() {
    return 880;
};

Window_OnlinePartyCommand.prototype.standardPadding = function() {
    return 12;
};

Window_OnlinePartyCommand.prototype.lineHeight = function() {
    return 32;
};

Window_OnlinePartyCommand.prototype.maxCols = function() {
    return 4;
};

Window_OnlinePartyCommand.prototype.itemTextAlign = function() {
    return 'center';
};

Window_OnlinePartyCommand.prototype.setPartyListWindow = function(window) {
    this._partyListWindow = window;
};

Window_OnlinePartyCommand.prototype.makeCommandList = function() {
    var hasParties = this._partyListWindow && this._partyListWindow.maxItems() > 0;
    var inParty = $gameTemp._inParty || false;
    var isReady = $gameTemp._isReady || false;
    var isLeader = inParty && $gameTemp._partyId === API_STEAM.userId();
    
    // Check if player is the party leader, has enough members, and all are ready
    var canStart = false;
    if (inParty && $gameTemp._partyId && this._partyListWindow) {
        var currentParty = this._partyListWindow._parties.find(p => p.id === $gameTemp._partyId);
        if (currentParty && currentParty.members) {
            var hasEnoughMembers = currentParty.members.length >= 2;
            var allReady = currentParty.members.every(m => m && m.ready);
            canStart = isLeader && hasEnoughMembers && allReady;
        }
    }
    
    this.addCommand('Browse Parties', 'browse', hasParties);
    this.addCommand('Create Party', 'create', !inParty);
    this.addCommand('Leave Party', 'leave', inParty);
    this.addCommand('Name Party', 'name', isLeader);
    if (isReady) {
        this.addCommand('Unready', 'unready', inParty);
    } else {
        this.addCommand('Ready Up', 'ready', inParty);
    }
    this.addCommand('Start', 'start', canStart);
    this.addCommand('Refresh', 'refresh');
    this.addCommand('Set Password', 'password', isLeader);
};

//=============================================================================
// Window_PartyList
//=============================================================================

function Window_PartyList(x, y, width, height) {
    this.initialize.apply(this, arguments);
}

Window_PartyList.prototype = Object.create(Window_Selectable.prototype);
Window_PartyList.prototype.constructor = Window_PartyList;

Window_PartyList.prototype.initialize = function(x, y, width, height) {
    Window_Selectable.prototype.initialize.call(this, x, y, width, height);
    this._parties = [];
    this.refresh();
};

Window_PartyList.prototype.standardPadding = function() {
    return 12;
};

Window_PartyList.prototype.lineHeight = function() {
    return 32;
};

Window_PartyList.prototype.setParties = function(parties, skipSelect) {
    this._parties = parties || [];
    this.refresh();
    if (!skipSelect && this._parties.length > 0) {
        this.select(0);
    }
};

Window_PartyList.prototype.maxItems = function() {
    return (this._parties && this._parties.length) || 0;
};

Window_PartyList.prototype.itemHeight = function() {
    return 32;
};

Window_PartyList.prototype.drawItem = function(index) {
    var party = this._parties[index];
    if (!party) return;
    
    var rect = this.itemRectForText(index);
    var partyName = party.name || 'Unknown Party';
    var memberCount = party.members ? party.members.length : 0;
    var text = partyName + ' (' + memberCount + '/4)';
    var x = rect.x;
    
    this.resetTextColor();
    this.drawText(text, x, rect.y, rect.width);
    x += this.textWidth(text);
    if (party.locked) {
        this.drawIcon(1370, x + 2, rect.y);
        x += Window_Base._iconWidth + 4;
    }
    if (party.inRaid) {
        this.drawText(' - In Raid', x, rect.y, rect.x + rect.width - x);
    }
};

Window_PartyList.prototype.currentParty = function() {
    return this._parties[this.index()] || null;
};

//=============================================================================
// Window_PartyDetail
//=============================================================================

function Window_PartyDetail(x, y, width, height) {
    this.initialize.apply(this, arguments);
}

Window_PartyDetail.prototype = Object.create(Window_Base.prototype);
Window_PartyDetail.prototype.constructor = Window_PartyDetail;

Window_PartyDetail.prototype.initialize = function(x, y, width, height) {
    Window_Base.prototype.initialize.call(this, x, y, width, height);
    this._parties = [];
    this._partyListWindow = null;
    this.refresh();
};

Window_PartyDetail.prototype.standardPadding = function() {
    return 12;
};

Window_PartyDetail.prototype.lineHeight = function() {
    return 24;
};

Window_PartyDetail.prototype.standardFontSize = function() {
    return 20;
};

Window_PartyDetail.prototype.setPartyListWindow = function(partyListWindow) {
    this._partyListWindow = partyListWindow;
};

Window_PartyDetail.prototype.setParties = function(parties) {
    this._parties = parties || [];
    this.refresh();
};

Window_PartyDetail.prototype.refresh = function() {
    this.contents.clear();
    if (!this._partyListWindow || this._parties.length === 0) {
        return;
    }
    
    var party = this._partyListWindow.currentParty();
    if (!party) {
        this.drawText('Select a party to view details', 0, 0, this.contentsWidth());
        return;
    }
    
    this.drawPartyDetails(party);
};

Window_PartyDetail.prototype.drawPartyDetails = function(party) {
    var lineHeight = this.lineHeight();
    var y = 0;
    
    // Draw party name and creation time
    this.changeTextColor(this.systemColor());
    this.drawText('Party Information:', 0, y, this.contentsWidth());
    y += lineHeight;
    
    this.resetTextColor();
    this.drawText('Name: ' + (party.name || 'Unknown'), 20, y, this.contentsWidth());
    y += lineHeight;
    this.drawText('Password: ' + (party.locked ? 'Required' : 'None'), 20, y, this.contentsWidth());
    y += lineHeight;
    
    if (party.createdAt) {
        var createdDate = new Date(party.createdAt);
        this.drawText('Created: ' + createdDate.toLocaleTimeString(), 20, y, this.contentsWidth());
        y += lineHeight;
    }
    
    // Draw members header
    y += lineHeight / 2;
    this.changeTextColor(this.systemColor());
    this.drawText('Members (' + (party.members ? party.members.length : 0) + '):', 0, y, this.contentsWidth());
    y += lineHeight;
    
    // Draw members list
    this.resetTextColor();
    if (party.members && party.members.length > 0) {
        for (var i = 0; i < party.members.length; i++) {
            var member = party.members[i];
            var memberName = 'Unknown Player';
            var isReady = false;
            
            if (member && typeof member === 'object') {
                memberName = member.name || 'Unknown Player';
                isReady = member.ready || false;
            } else if (member) {
                memberName = member;
            }
            
            var readyIcon = isReady ? '✓ ' : '✗ ';
            this.drawText((i + 1) + '. ' + readyIcon + memberName, 20, y, this.contentsWidth());
            y += lineHeight;
        }
    } else {
        this.drawText('No members', 20, y, this.contentsWidth());
    }
};

Window_PartyDetail.prototype.open = function() {
    this.refresh();
    Window_Base.prototype.open.call(this);
};

//=============================================================================
// Chat Input
//=============================================================================

const CHAT_MAX_LENGTH = 200;

var _chatInputOpen = false;
var _chatInputElement = null;
var _chatInputWaitRelease = false;
var _chatHistorySnapHideUntil = 0;
var _chatInputPrefill = '';

function isChatInputOpen() {
    return _chatInputOpen;
}

function chatHistorySnapHide() {
    return Date.now() < _chatHistorySnapHideUntil;
}

function getChatInputLine() {
    if (!_chatInputOpen) return '';
    const text = _chatInputElement ? _chatInputElement.value : '';
    const caret = Math.floor(Date.now() / 500) % 2 === 0 ? '|' : '';
    return text + caret;
}

function openChatInput(prefill) {
    if (_chatInputOpen) return false;
    if (!(socket && socket.readyState === WebSocket.OPEN)) return false;
    if (!(SceneManager._scene instanceof Scene_Map)) return false;

    _chatInputOpen = true;
    _chatInputWaitRelease = true;
    _chatInputPrefill = prefill || '';
    Input.clear();

    if (_lobbyMenu) _lobbyMenu.deactivateWindows();
    createChatInputElement();
    document.addEventListener('keyup', onChatOpenKeyUp, true);
    return true;
}

function closeChatInput(send) {
    if (!_chatInputOpen && !_chatInputElement) return;

    const message = _chatInputElement ? _chatInputElement.value.trim() : '';
    destroyChatInputElement();

    _chatInputOpen = false;
    _chatInputWaitRelease = false;
    _chatInputPrefill = '';
    _chatHistorySnapHideUntil = Date.now() + 150;
    document.removeEventListener('keyup', onChatOpenKeyUp, true);
    Input.clear();

    if (send && message) sendChat(message);
    if (_lobbyMenu) _lobbyMenu.activateCommandWindow();
}

function createChatInputElement() {
    destroyChatInputElement();

    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'trail-chat-input';
    input.maxLength = CHAT_MAX_LENGTH;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Chat message');
    input.style.position = 'fixed';
    input.style.left = '0';
    input.style.top = '0';
    input.style.width = '1px';
    input.style.height = '1px';
    input.style.opacity = '0';
    input.style.zIndex = '20';
    input.style.margin = '0';
    input.style.padding = '0';
    input.style.border = 'none';
    input.style.outline = 'none';
    input.style.overflow = 'hidden';
    input.style.background = 'transparent';
    input.style.color = 'transparent';
    input.style.caretColor = 'transparent';
    input.style.fontFamily = 'GameFont, PixelOperator, sans-serif';
    input.style.userSelect = 'text';
    input.style.webkitUserSelect = 'text';
    input.oncontextmenu = function() { return true; };

    input.addEventListener('keydown', onChatInputKeyDown);
    input.addEventListener('keyup', stopChatInputEvent);
    input.addEventListener('keypress', stopChatInputEvent);
    input.addEventListener('paste', stopChatInputEvent);
    input.addEventListener('copy', stopChatInputEvent);
    input.addEventListener('cut', stopChatInputEvent);
    input.addEventListener('mousedown', stopChatInputEvent);

    document.body.appendChild(input);
    _chatInputElement = input;
    lockChatInputPageScroll(true);
}

function destroyChatInputElement() {
    if (!_chatInputElement) return;
    if (_chatInputElement.parentNode) _chatInputElement.parentNode.removeChild(_chatInputElement);
    _chatInputElement = null;
    lockChatInputPageScroll(false);
}

function stopChatInputEvent(event) {
    event.stopPropagation();
}

function onChatInputKeyDown(event) {
    event.stopPropagation();
    if (event.key === 'Enter') {
        event.preventDefault();
        SoundManager.playOk();
        closeChatInput(true);
    } else if (event.key === 'Escape') {
        event.preventDefault();
        SoundManager.playCancel();
        closeChatInput(false);
    }
}

function onChatOpenKeyUp() {
    if (!_chatInputOpen || !_chatInputWaitRelease) return;
    _chatInputWaitRelease = false;
    document.removeEventListener('keyup', onChatOpenKeyUp, true);
    if (_chatInputElement) {
        _chatInputElement.value = _chatInputPrefill;
        _chatInputPrefill = '';
        focusChatInputElement();
    }
}

function isSlashChatKey(event) {
    return event.key === '/' && !event.ctrlKey && !event.altKey && !event.metaKey;
}

function onSlashChatKeyDown(event) {
    if (!isSlashChatKey(event) || event.repeat) return;
    if (_chatInputOpen) return;
    if (!(SceneManager._scene instanceof Scene_Map) || !SceneManager._scene.isActive()) return;
    if (SceneManager.isSceneChanging()) return;
    if ($gameMap && $gameMap.isEventRunning()) return;
    if (!openChatInput('/')) return;
    event.preventDefault();
    event.stopPropagation();
}

function reserveSlashChatKeys() {
    if (typeof Input !== 'undefined' && Input.keyMapper) {
        delete Input.keyMapper[191];
        delete Input.keyMapper[111];
    }
    if (typeof ConfigManager !== 'undefined' && ConfigManager.keyMapper) {
        delete ConfigManager.keyMapper[191];
        delete ConfigManager.keyMapper[111];
    }
}

document.addEventListener('keydown', onSlashChatKeyDown, true);
reserveSlashChatKeys();

function focusChatInputElement() {
    if (!_chatInputElement) return;
    _chatInputElement.focus({ preventScroll: true });
    window.scrollTo(0, 0);
}

function lockChatInputPageScroll(lock) {
    const overflow = lock ? 'hidden' : '';
    document.documentElement.style.overflow = overflow;
    document.body.style.overflow = overflow;
    window.scrollTo(0, 0);
}

function updateChatInput() {
    if (!_chatInputOpen) return;

    if (!(SceneManager._scene instanceof Scene_Map) || !(socket && socket.readyState === WebSocket.OPEN)) {
        closeChatInput(false);
        return;
    }

    if (_chatInputWaitRelease) return;

    if (_chatInputElement && document.activeElement !== _chatInputElement) {
        focusChatInputElement();
    }
}

function prepareChatHudData(hudData) {
    if (!Array.isArray(hudData)) return;
    hudData.forEach(function(piece) {
        if (!piece) return;
        const value = String(piece.Value || '');
        const chatMatch = value.match(/getChat\(\)\[(\d+)\]/);
        if (chatMatch) {
            piece.Condition = 'getChat()[' + chatMatch[1] + ']';
        } else if (value.includes('getChatInputLine()')) {
            piece.Condition = 'isChatInputOpen()';
        } else if (value.includes('$gameVariables.value(36)')) {
            const condition = String(piece.Condition || 'true');
            if (!condition.includes('isLobbyMenuOpen()')) {
                piece.Condition = '(' + condition + ')&&!isLobbyMenuOpen()';
            }
        }
    });
}

if (typeof Window_MapActiveQuest !== 'undefined') {
    const _Online_Window_MapActiveQuest_isWindowVisible = Window_MapActiveQuest.prototype.isWindowVisible;
    Window_MapActiveQuest.prototype.isWindowVisible = function() {
        if (isLobbyMenuOpen()) return false;
        return _Online_Window_MapActiveQuest_isWindowVisible.call(this);
    };
}

if (typeof Scene_Map !== 'undefined' && Scene_Map.prototype.createHud) {
    const _Online_Scene_Map_createHud = Scene_Map.prototype.createHud;
    Scene_Map.prototype.createHud = function() {
        prepareChatHudData(window.$dataMapHUD);
        _Online_Scene_Map_createHud.call(this);
    };
}

if (typeof Scene_Battle !== 'undefined' && Scene_Battle.prototype.createHud) {
    const _Online_Scene_Battle_createHud = Scene_Battle.prototype.createHud;
    Scene_Battle.prototype.createHud = function() {
        prepareChatHudData(window.$dataBattleHUD);
        _Online_Scene_Battle_createHud.call(this);
    };
}

function chatHudPieceColor(sprite) {
    const value = String(sprite['Value'] || '');
    const chatMatch = value.match(/getChat\(\)\[(\d+)\]/);
    if (chatMatch && typeof getChatLineColor === 'function') {
        const color = getChatLineColor(Number(chatMatch[1]));
        if (color) sprite._chatHudColor = color;
        return color || sprite._chatHudColor || null;
    }
    if (value.includes('getChatInputLine()') && typeof getChatInputColor === 'function') {
        return getChatInputColor();
    }
    return null;
}

function applyChatHudColor(sprite) {
    const color = chatHudPieceColor(sprite);
    if (!color || !sprite.bitmap) return false;
    if (sprite.bitmap.textColor === color) return false;
    sprite.bitmap.textColor = color;
    return true;
}

const ChatHudText = typeof HUDManager !== 'undefined' && HUDManager.types && HUDManager.types.Text
    ? HUDManager.types.Text.class
    : null;

if (ChatHudText) {
    const _Online_Sprite_HUDText_update = ChatHudText.prototype.update;
    ChatHudText.prototype.update = function() {
        const colorChanged = applyChatHudColor(this);
        _Online_Sprite_HUDText_update.call(this);
        if (colorChanged) this.refresh();
    };

    const _Online_Sprite_HUDText_refreshProperties = ChatHudText.prototype.refreshProperties;
    ChatHudText.prototype.refreshProperties = function() {
        _Online_Sprite_HUDText_refreshProperties.call(this);
        applyChatHudColor(this);
    };
}

if (typeof ConfigManager !== 'undefined' && ConfigManager.applyKeyConfig) {
    const _Online_ConfigManager_applyKeyConfig = ConfigManager.applyKeyConfig;
    ConfigManager.applyKeyConfig = function() {
        reserveSlashChatKeys();
        _Online_ConfigManager_applyKeyConfig.call(this);
        reserveSlashChatKeys();
    };
}

if (typeof Window_KeyConfig !== 'undefined') {
    const _Online_Window_KeyConfig_isKeyEnabled = Window_KeyConfig.prototype.isKeyEnabled;
    Window_KeyConfig.prototype.isKeyEnabled = function(keyName) {
        if (keyName === '/' || keyName === '#pD/') return false;
        return _Online_Window_KeyConfig_isKeyEnabled.call(this, keyName);
    };

    const _Online_Window_KeyConfig_drawItemAction = Window_KeyConfig.prototype.drawItemAction;
    Window_KeyConfig.prototype.drawItemAction = function(index) {
        const name = this.commandName(index);
        if (name === '/' || name === '#pD/') {
            this.resetFontSettings();
            this.contents.fontSize -= 8;
            this.changeTextColor(this.textColor(Yanfly.Param.KeyConfigActionColor));
            this.changePaintOpacity(true);
            const rect = this.itemRectForText(index);
            rect.y += this.lineHeight();
            this.drawText('Chat', rect.x, rect.y, rect.width, this.itemTextAlign());
            return;
        }
        _Online_Window_KeyConfig_drawItemAction.call(this, index);
    };
}

//=============================================================================
// Party name / password input
//=============================================================================

const PARTY_TEXT_MAX = 32;

function openPartyTextScene(config) {
    $gameTemp._partyText = config;
    $gameTemp._openLobbyMenu = true;
    closeLobbyMenu();
    SceneManager.push(Scene_PartyText);
    SceneManager.prepareNextScene(config);
}

function Scene_PartyText() {
    this.initialize.apply(this, arguments);
}

window.Scene_PartyText = Scene_PartyText;
Scene_PartyText.prototype = Object.create(Scene_Name.prototype);
Scene_PartyText.prototype.constructor = Scene_PartyText;

Scene_PartyText.prototype.initialize = function() {
    Scene_Name.prototype.initialize.call(this);
    this._busy = false;
};

Scene_PartyText.prototype.prepare = function(config) {
    this._config = config || $gameTemp._partyText || { mode: 'name', current: '' };
    this._maxLength = PARTY_TEXT_MAX;
};

Scene_PartyText.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    this.createEditWindow();
    this.createInputWindow();
};

Scene_PartyText.prototype.createEditWindow = function() {
    this._editWindow = new Window_PartyNameEdit(this._config, this._maxLength);
    this.addWindow(this._editWindow);
};

Scene_PartyText.prototype.createInputWindow = function() {
    this._inputWindow = new Window_PartyNameInput(this._editWindow, this._config.mode);
    this._inputWindow.setHandler('ok', this.onInputOk.bind(this));
    this._inputWindow.setHandler('cancel', this.onInputCancel.bind(this));
    this.addWindow(this._inputWindow);
};

Scene_PartyText.prototype.onInputOk = async function() {
    if (this._busy) return;
    this._busy = true;
    this._inputWindow.deactivate();
    Input.clear();
    const value = this._editWindow.name().trim();
    const config = this._config;
    if (config.mode === 'name') {
        const result = await renameParty(value);
        if (!result || !result.success) {
            SoundManager.playBuzzer();
            if (result && result.message) addChat({ type: 'message', message: '[PARTY] ' + result.message, time: getDate() });
            this._busy = false;
            this._inputWindow.activate();
            return;
        }
    } else if (config.mode === 'password') {
        const result = await setPartyPassword(value);
        if (!result || !result.success) {
            SoundManager.playBuzzer();
            if (result && result.message) addChat({ type: 'message', message: '[PARTY] ' + result.message, time: getDate() });
            this._busy = false;
            this._inputWindow.activate();
            return;
        }
    } else if (config.mode === 'join') {
        $gameTemp._pendingPartyJoin = { lobbyId: config.lobbyId, partyId: config.partyId, password: value };
    }
    this.popScene();
};

Scene_PartyText.prototype.onInputCancel = function() {
    if (this._busy) return;
    this._busy = true;
    Input.clear();
    this.popScene();
};

function Window_PartyNameEdit() {
    this.initialize.apply(this, arguments);
}

Window_PartyNameEdit.prototype = Object.create(Window_Base.prototype);
Window_PartyNameEdit.prototype.constructor = Window_PartyNameEdit;

Window_PartyNameEdit.prototype.initialize = function(config, maxLength) {
    var width = this.windowWidth();
    var height = this.windowHeight();
    var x = (Graphics.boxWidth - width) / 2;
    var y = (Graphics.boxHeight - (height + this.fittingHeight(9) + 8)) / 2;
    Window_Base.prototype.initialize.call(this, x, y, width, height);
    this._config = config || {};
    this._name = String(this._config.current || '').slice(0, maxLength);
    this._index = this._name.length;
    this._maxLength = maxLength;
    this._defaultName = this._name;
    this.deactivate();
    this.refresh();
};

Window_PartyNameEdit.prototype.windowWidth = function() {
    return PARTY_TEXT_MAX * 22.5;
};

Window_PartyNameEdit.prototype.windowHeight = function() {
    return this.fittingHeight(4);
};

Window_PartyNameEdit.prototype.name = function() {
    return this._name;
};

Window_PartyNameEdit.prototype.restoreDefault = function() {
    this._name = this._defaultName;
    this._index = this._name.length;
    this.refresh();
    return this._name.length > 0;
};

Window_PartyNameEdit.prototype.add = function(ch) {
    if (this._index < this._maxLength) {
        this._name += ch;
        this._index++;
        this.refresh();
        return true;
    }
    return false;
};

Window_PartyNameEdit.prototype.back = function() {
    if (this._index > 0) {
        this._index--;
        this._name = this._name.slice(0, this._index);
        this.refresh();
        return true;
    }
    return false;
};

Window_PartyNameEdit.prototype.charWidth = function() {
    var text = $gameSystem.isJapanese() ? '\uff21' : 'A';
    return this.textWidth(text);
};

Window_PartyNameEdit.prototype.left = function() {
    var nameWidth = (this._maxLength + 1) * this.charWidth();
    return Math.min((this.contentsWidth() - nameWidth) / 2, this.contentsWidth() - nameWidth);
};

Window_PartyNameEdit.prototype.itemRect = function(index) {
    return {
        x: this.left() + index * this.charWidth(),
        y: this.lineHeight() * 2.5,
        width: this.charWidth(),
        height: this.lineHeight()
    };
};

Window_PartyNameEdit.prototype.underlineRect = function(index) {
    var rect = this.itemRect(index);
    rect.x++;
    rect.y += rect.height - 4;
    rect.width -= 2;
    rect.height = 2;
    return rect;
};

Window_PartyNameEdit.prototype.drawUnderline = function(index) {
    var rect = this.underlineRect(index);
    this.contents.paintOpacity = 48;
    this.contents.fillRect(rect.x, rect.y, rect.width, rect.height, this.normalColor());
    this.contents.paintOpacity = 255;
};

Window_PartyNameEdit.prototype.drawChar = function(index) {
    var rect = this.itemRect(index);
    this.resetTextColor();
    this.drawText(this._name[index] || '', rect.x, rect.y, rect.width, 'center');
};

Window_PartyNameEdit.prototype.headerText = function() {
    if (this._config.mode === 'password') return 'Set Party Password';
    if (this._config.mode === 'join') return 'Enter Party Password';
    return this._config.current || 'Party Name';
};

Window_PartyNameEdit.prototype.helpText = function() {
    if (this._config.mode === 'password') return 'Leave blank to clear the password.';
    if (this._config.mode === 'join') return '...is required to join...';
    return '...will be renamed to...';
};

Window_PartyNameEdit.prototype.refresh = function() {
    this.contents.clear();
    var lh = this.lineHeight();
    this.drawText(this.headerText(), 0, lh * 0.5, this.contents.width, 'center');
    this.drawText(this.helpText(), 0, lh * 1.5, this.contents.width, 'center');
    for (var i = 0; i < this._maxLength; i++) this.drawUnderline(i);
    for (var j = 0; j < this._name.length; j++) this.drawChar(j);
    var rect = this.itemRect(this._index);
    this.setCursorRect(rect.x, rect.y, rect.width, rect.height);
};

function Window_PartyNameInput() {
    this.initialize.apply(this, arguments);
}

Window_PartyNameInput.prototype = Object.create(Window_NameInput.prototype);
Window_PartyNameInput.prototype.constructor = Window_PartyNameInput;

Window_PartyNameInput.prototype.initialize = function(editWindow, mode) {
    this._modeName = mode;
    Window_NameInput.prototype.initialize.call(this, editWindow);
};

Window_PartyNameInput.prototype.onNameOk = function() {
    Input.clear();
    if (this._editWindow.name() === '') {
        if (this._modeName === 'password') {
            SoundManager.playOk();
            this.deactivate();
            this.callOkHandler();
        } else if (this._modeName === 'join') {
            SoundManager.playCancel();
            this.deactivate();
            this.callCancelHandler();
        } else if (this._editWindow.restoreDefault()) {
            SoundManager.playOk();
        } else {
            SoundManager.playBuzzer();
        }
    } else {
        this._editWindow._name = this._editWindow._name.trim();
        SoundManager.playOk();
        this.deactivate();
        this.callOkHandler();
    }
};

___Scene_Map__prototype__update_partyJoin___ = Scene_Map.prototype.update;
Scene_Map.prototype.update = function() {
    ___Scene_Map__prototype__update_partyJoin___.call(this);
    if ($gameTemp._pendingPartyJoin && _lobbyMenu && !SceneManager.isSceneChanging() && this.isActive()) {
        const pending = $gameTemp._pendingPartyJoin;
        $gameTemp._pendingPartyJoin = null;
        _lobbyMenu.finishJoin(pending.partyId, pending.password);
    }
};

//=============================================================================
// Overhead player chat
//=============================================================================

const OVERHEAD_CHAT_FONT_SIZE = 18;
const OVERHEAD_CHAT_MAX_WIDTH = 280;

function findChatCharacter(chat) {
    if (!chat) return null;
    const selfId = typeof API_STEAM !== 'undefined' && API_STEAM.userId ? String(API_STEAM.userId()) : '';
    const id = chat.id != null && chat.id !== '' ? String(chat.id) : '';
    if (id && id === selfId) return $gamePlayer;
    const players = ($gameTemp && $gameTemp._players) || {};
    if (id && players[id]) return players[id];
    if (id && players[chat.id]) return players[chat.id];
    if (!id && chat.name && typeof API_STEAM !== 'undefined' && chat.name === API_STEAM.username()) return $gamePlayer;
    if (chat.name) {
        for (const playerId in players) {
            if (players[playerId] && players[playerId]._onlineName === chat.name) return players[playerId];
        }
    }
    return null;
}

function showPlayerOverheadChat(chat) {
    if (!chat || chat.type !== 'chat' || !chat.message) return;
    const character = findChatCharacter(chat);
    if (!character) return;
    const time = chat.time || (typeof getDate === 'function' ? getDate() : Date.now());
    if (character._overheadChatTime && time < character._overheadChatTime) return;
    character._overheadChat = String(chat.message);
    character._overheadChatTime = time;
}

function overheadChatText(character) {
    if (!character || !character._overheadChat) return '';
    const now = typeof getDate === 'function' ? getDate() : Date.now();
    const duration = typeof CHAT_TIME === 'number' ? CHAT_TIME : 15000;
    if (now - character._overheadChatTime >= duration) {
        character._overheadChat = '';
        return '';
    }
    return character._overheadChat;
}

function Window_PlayerOverheadChat() {
    this.initialize.apply(this, arguments);
}

Window_PlayerOverheadChat.prototype = Object.create(Window_Base.prototype);
Window_PlayerOverheadChat.prototype.constructor = Window_PlayerOverheadChat;

Window_PlayerOverheadChat.prototype.initialize = function() {
    Window_Base.prototype.initialize.call(this, 0, 0, 80, 36);
    this.opacity = 0;
    this.contentsOpacity = 255;
    this._text = '';
    this.visible = false;
};

Window_PlayerOverheadChat.prototype.standardFontSize = function() {
    return OVERHEAD_CHAT_FONT_SIZE;
};

Window_PlayerOverheadChat.prototype.lineHeight = function() {
    return this.standardFontSize() + 8;
};

Window_PlayerOverheadChat.prototype.standardPadding = function() {
    return 4;
};

Window_PlayerOverheadChat.prototype.setText = function(text) {
    text = String(text || '');
    if (this._text === text) return;
    this._text = text;
    this.refresh();
};

Window_PlayerOverheadChat.prototype.refresh = function() {
    this.contents.clear();
    if (!this._text) {
        this.visible = false;
        return;
    }
    this.resetFontSettings();
    this.changeTextColor('#ffffff');
    const textWidth = Math.min(this.textWidth(this._text), OVERHEAD_CHAT_MAX_WIDTH);
    this.width = textWidth + this.standardPadding() * 2 + this.textPadding() * 2;
    this.height = this.fittingHeight(1);
    this.createContents();
    this.resetFontSettings();
    this.changeTextColor('#ffffff');
    this.drawText(this._text, this.textPadding(), 0, this.contents.width - this.textPadding() * 2, 'center');
    this.visible = true;
};

Sprite_Character.prototype.removeOverheadChat = function() {
    if (!this._overheadChat) return;
    if (this._overheadChat.parent) this._overheadChat.parent.removeChild(this._overheadChat);
    this._overheadChat = null;
};

Sprite_Character.prototype.updateOverheadChat = function() {
    if (this._isReflectionSprite) {
        this.removeOverheadChat();
        return;
    }
    const character = this._character;
    if (!character || character._erased) {
        this.removeOverheadChat();
        return;
    }
    const message = overheadChatText(character);
    if (!message) {
        this.removeOverheadChat();
        return;
    }
    const spriteset = SceneManager._scene && SceneManager._scene._spriteset;
    if (!spriteset) return;
    if (!this._overheadChat) {
        this._overheadChat = new Window_PlayerOverheadChat();
        spriteset.addChild(this._overheadChat);
    }
    this._overheadChat.setText(message);
    this._overheadChat.scale.x = 1 / spriteset.scale.x;
    this._overheadChat.scale.y = 1 / spriteset.scale.y;
    const win = this._overheadChat;
    const chatWidth = win.width * win.scale.x;
    const chatHeight = win.height * win.scale.y;
    const nameWin = this._miniLabel;
    const nameShown = !!(nameWin && nameWin.visible && nameWin._text);
    const spriteHeight = this.height || (this.patternHeight ? this.patternHeight() : 48);
    win.x = this.x - chatWidth / 2;
    if (nameShown) {
        const nameScaleY = nameWin.scale.y || 1;
        const namePad = ((nameWin.standardPadding && nameWin.standardPadding()) || 18) * nameScaleY;
        win.y = nameWin.y + namePad - chatHeight + 8;
    } else {
        win.y = this.y - spriteHeight - chatHeight - 4;
    }
};

const _Online_Sprite_Character_update_overheadChat = Sprite_Character.prototype.update;
Sprite_Character.prototype.update = function() {
    _Online_Sprite_Character_update_overheadChat.call(this);
    this.updateOverheadChat();
};

//=============================================================================
// End
//=============================================================================