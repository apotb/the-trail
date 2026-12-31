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
    const gettingOn = this._vehicleGettingOn;
    ___Game_Player__prototype__updateVehicleGetOn___.call(this);
    if (gettingOn && !this._vehicleGettingOn) {
        sendPlayer({
            shadow: false,
            stepAnime: true
        });
    }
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
    if (!$gameTemp._forceDisconnect && hasAcceptedOnlineTerms()) startMultiplayerConnection();
    // Drop other players left over from a save; the server resends any who are still here.
    clearPlayers();
    if (isOnline()) sendPlayer();
};

___Scene_Map__prototype__update___ = Scene_Map.prototype.update;
Scene_Map.prototype.update = function() {
    ___Scene_Map__prototype__update___.call(this);
    autoLeaveParty();
    if (!$gameTemp._forceDisconnect && needsOnlineTermsPrompt() && this.isActive() && !this.isBusy() &&
            !SceneManager.isSceneChanging() && !$gamePlayer.isTransferring()) {
        openOnlineTerms('map');
        return;
    }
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
// Scene_OnlineTerms
//=============================================================================

const ONLINE_TERMS_TEXT = "Online features connect to The Trail's servers and use your Steam account. Please read the Privacy Policy and Terms of Service.";

function openOnlineTerms(next) {
    Input.clear();
    SceneManager.push(Scene_OnlineTerms);
    SceneManager.prepareNextScene(next);
}

function openOnlineTermsLink(url) {
    if (typeof require !== 'undefined') {
        require('nw.gui').Shell.openExternal(url);
    } else {
        window.open(url, '_blank');
    }
}

function connectToMainServer() {
    $gameTemp._inParty = false;
    $gameTemp._forceDisconnect = false;
    SceneManager.push(Scene_Map);
    startMultiplayerConnection();
}

function Scene_OnlineTerms() {
    this.initialize.apply(this, arguments);
}

window.Scene_OnlineTerms = Scene_OnlineTerms;
Scene_OnlineTerms.prototype = Object.create(Scene_MenuBase.prototype);
Scene_OnlineTerms.prototype.constructor = Scene_OnlineTerms;

Scene_OnlineTerms.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
    this._next = 'map';
};

Scene_OnlineTerms.prototype.prepare = function(next) {
    this._next = next || 'map';
};

Scene_OnlineTerms.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    const width = Math.min(760, Graphics.boxWidth);
    this._textWindow = new Window_OnlineTermsText(width);
    this._commandWindow = new Window_OnlineTermsCommand(width);
    this._commandWindow.setHandler('privacy', this.privacyCommand.bind(this));
    this._commandWindow.setHandler('terms', this.termsCommand.bind(this));
    this._commandWindow.setHandler('accept', this.acceptCommand.bind(this));
    this._commandWindow.setHandler('decline', this.declineCommand.bind(this));
    const x = (Graphics.boxWidth - width) / 2;
    const y = (Graphics.boxHeight - this._textWindow.height - this._commandWindow.height) / 2;
    this._textWindow.x = this._commandWindow.x = x;
    this._textWindow.y = y;
    this._commandWindow.y = y + this._textWindow.height;
    this.addWindow(this._textWindow);
    this.addWindow(this._commandWindow);
};

Scene_OnlineTerms.prototype.privacyCommand = function() {
    openOnlineTermsLink(PRIVACY_POLICY_URL);
    this._commandWindow.markOpened('privacy');
    this._commandWindow.activate();
};

Scene_OnlineTerms.prototype.termsCommand = function() {
    openOnlineTermsLink(TERMS_OF_SERVICE_URL);
    this._commandWindow.markOpened('terms');
    this._commandWindow.activate();
};

Scene_OnlineTerms.prototype.acceptCommand = function() {
    if (!this._commandWindow.canAccept()) return this._commandWindow.activate();
    saveOnlineTerms(true);
    Input.clear();
    if (this._next === 'main') {
        connectToMainServer();
    } else if (this._next === 'connect') {
        SceneManager.goto(Scene_ConnectAddress);
        SceneManager.prepareNextScene();
    } else {
        this.popScene();
        // The preserved map does not run onMapLoaded again, so connect here.
        if (!$gameTemp._forceDisconnect) startMultiplayerConnection();
    }
};

Scene_OnlineTerms.prototype.declineCommand = function() {
    saveOnlineTerms(false);
    Input.clear();
    this.popScene();
};

function Window_OnlineTermsText() {
    this.initialize.apply(this, arguments);
}

Window_OnlineTermsText.prototype = Object.create(Window_Base.prototype);
Window_OnlineTermsText.prototype.constructor = Window_OnlineTermsText;

Window_OnlineTermsText.prototype.initialize = function(width) {
    Window_Base.prototype.initialize.call(this, 0, 0, width, this.fittingHeight(1));
    const lines = this.wrap(ONLINE_TERMS_TEXT, this.contentsWidth());
    this.height = this.fittingHeight(lines.length + 1);
    this.createContents();
    this.resetFontSettings();
    this.changeTextColor(this.systemColor());
    this.drawText('Online Play', 0, 0, this.contentsWidth(), 'center');
    this.resetTextColor();
    lines.forEach((line, i) => this.drawText(line, 0, (i + 1) * this.lineHeight(), this.contentsWidth(), 'center'));
};

Window_OnlineTermsText.prototype.wrap = function(text, width) {
    const lines = [];
    let line = '';
    for (const word of text.split(' ')) {
        const next = line ? `${line} ${word}` : word;
        if (line && this.textWidth(next) > width) {
            lines.push(line);
            line = word;
        } else {
            line = next;
        }
    }
    if (line) lines.push(line);
    return lines;
};

function Window_OnlineTermsCommand() {
    this.initialize.apply(this, arguments);
}

Window_OnlineTermsCommand.prototype = Object.create(Window_Command.prototype);
Window_OnlineTermsCommand.prototype.constructor = Window_OnlineTermsCommand;

Window_OnlineTermsCommand.prototype.initialize = function(width) {
    this._termsWidth = width;
    this._opened = { privacy: false, terms: false };
    Window_Command.prototype.initialize.call(this, 0, 0);
};

Window_OnlineTermsCommand.prototype.markOpened = function(symbol) {
    this._opened[symbol] = true;
    this.refresh();
};

Window_OnlineTermsCommand.prototype.canAccept = function() {
    return this._opened.privacy && this._opened.terms;
};

Window_OnlineTermsCommand.prototype.windowWidth = function() {
    return this._termsWidth;
};

Window_OnlineTermsCommand.prototype.itemTextAlign = function() {
    return 'center';
};

Window_OnlineTermsCommand.prototype.makeCommandList = function() {
    this.addCommand('View Privacy Policy', 'privacy');
    this.addCommand('View Terms of Service', 'terms');
    this.addCommand('Accept', 'accept', this.canAccept());
    this.addCommand('Decline', 'decline');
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
    this._commandWindow.setHandler('guilds', this.guildsCommand.bind(this));
    this._commandWindow.setHandler('actor', this.actorCommand.bind(this));
    this._commandWindow.setHandler('main', this.mainServerCommand.bind(this));
    this._commandWindow.setHandler('connect', this.connectCommand.bind(this));
    this._commandWindow.setHandler('lobby', this.lobbyCommand.bind(this));
    this._commandWindow.setHandler('disconnect', this.disconnectCommand.bind(this));
    this._commandWindow.setHandler('cancel', this.cancel.bind(this));
    this.addWindow(this._commandWindow);
};

Scene_Online.prototype.guildsCommand = function() {
    if (!openGuildMenu()) this._commandWindow.activate();
};

Scene_Online.prototype.actorCommand = function() {
    this._actorWindow.activate();
};

Scene_Online.prototype.mainServerCommand = function() {
    if (!hasAcceptedOnlineTerms()) return openOnlineTerms('main');
    connectToMainServer();
    this._commandWindow.activate();
};

Scene_Online.prototype.connectCommand = function() {
    if (!hasAcceptedOnlineTerms()) return openOnlineTerms('connect');
    SceneManager.push(Scene_ConnectAddress);
    SceneManager.prepareNextScene();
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
    return 5;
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
    const active = !!socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING);
    this.addCommand("Guilds", 'guilds', isOnline());
    this.addCommand("Change representative", 'actor');
    this.addCommand(usesDevServer() ? "Connect to dev server" : "Connect to main server", 'main', !active);
    this.addCommand("Connect to IP", 'connect', !active);
    this.addCommand("Disconnect", 'disconnect', active);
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
    return typeof isOnline === 'function' && isOnline();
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
    this.layoutPartyWindows();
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

LobbyMenuOverlay.prototype.layoutPartyWindows = function() {
    if (!this._commandWindow || !this._partyListWindow || !this._partyDetailWindow) return;
    var commandRight = this._commandWindow.x + this._commandWindow.width;
    this._partyListWindow.x = this._commandWindow.x;
    this._partyDetailWindow.x = commandRight - this._partyDetailWindow.width;
};

LobbyMenuOverlay.prototype.createPartyListWindow = function() {
    var wy = this._commandWindow.y + this._commandWindow.height + 16;
    this._partyListWindow = new Window_PartyList(0, wy, 360, 248);
    this._partyListWindow.setHandler('ok', this.onPartyJoin.bind(this));
    this._partyListWindow.setHandler('cancel', this.onPartyListCancel.bind(this));
    this.addWindow(this._partyListWindow);
};

LobbyMenuOverlay.prototype.createPartyDetailWindow = function() {
    var wy = this._commandWindow.y + this._commandWindow.height + 16;
    this._partyDetailWindow = new Window_PartyDetail(0, wy, 360, 248);
    this._partyDetailWindow.setPartyListWindow(this._partyListWindow);
    this.addWindow(this._partyDetailWindow);
};

LobbyMenuOverlay.prototype.update = function() {
    if (_lobbyCancelLock > 0) _lobbyCancelLock--;
    this.layoutPartyWindows();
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

function chatHudSegments(sprite) {
    if (typeof getChatLineSegments !== 'function' || typeof $gameParty === 'undefined' || !$gameParty) return null;
    const match = String(sprite['Value'] || '').match(/getChat\(\)\[(\d+)\]/);
    return match ? getChatLineSegments(Number(match[1])) : null;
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
        const segments = chatHudSegments(this);
        const tagColor = segments ? segments[1].color : null;
        const tagChanged = this._isActive && tagColor !== (this._chatTagColor || null);
        _Online_Sprite_HUDText_update.call(this);
        if (colorChanged || tagChanged) this.refresh();
    };

    const _Online_Sprite_HUDText_refresh = ChatHudText.prototype.refresh;
    ChatHudText.prototype.refresh = function() {
        _Online_Sprite_HUDText_refresh.apply(this, arguments);
        const segments = chatHudSegments(this);
        this._chatTagColor = segments ? segments[1].color : null;
        if (!segments) return;
        if (segments.map(s => s.text).join('') !== this._value) return;
        this.bitmap.addLoadListener(function() {
            this.bitmap.clear();
            drawTextSegments(this.bitmap, segments, 0, 0, this.bitmap.width, this.bitmap.height, this['Align']);
        }.bind(this));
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
    if (this._config.header) return this._config.header;
    if (this._config.mode === 'password') return 'Set Party Password';
    if (this._config.mode === 'join') return 'Enter Party Password';
    return this._config.current || 'Party Name';
};

Window_PartyNameEdit.prototype.helpText = function() {
    if (this._config.help) return this._config.help;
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
    if (this._modeName === 'guildCreate' && this._editWindow.name().trim() === '') {
        SoundManager.playCancel();
        this.deactivate();
        this.callCancelHandler();
        return;
    }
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
// Connect to IP
//=============================================================================

const CONNECT_ADDRESS_MAX = 48;
const CONNECT_ADDRESS_HELP = 'Enter host, host:port, or wss://host';

function Scene_ConnectAddress() {
    this.initialize.apply(this, arguments);
}

window.Scene_ConnectAddress = Scene_ConnectAddress;
Scene_ConnectAddress.prototype = Object.create(Scene_Name.prototype);
Scene_ConnectAddress.prototype.constructor = Scene_ConnectAddress;

Scene_ConnectAddress.prototype.initialize = function() {
    Scene_Name.prototype.initialize.call(this);
};

Scene_ConnectAddress.prototype.prepare = function() {
    this._maxLength = CONNECT_ADDRESS_MAX;
};

Scene_ConnectAddress.prototype.create = function() {
    this._maxLength = this._maxLength || CONNECT_ADDRESS_MAX;
    Scene_MenuBase.prototype.create.call(this);
    this.createEditWindow();
    this.createInputWindow();
};

Scene_ConnectAddress.prototype.createEditWindow = function() {
    this._editWindow = new Window_ConnectAddressEdit(this._maxLength);
    this.addWindow(this._editWindow);
};

Scene_ConnectAddress.prototype.createInputWindow = function() {
    this._inputWindow = new Window_PartyNameInput(this._editWindow, 'connect');
    this._inputWindow.setHandler('ok', this.onInputOk.bind(this));
    this._inputWindow.setHandler('cancel', this.onInputCancel.bind(this));
    this.addWindow(this._inputWindow);
};

Scene_ConnectAddress.prototype.onInputOk = function() {
    const value = this._editWindow.name().trim();
    if (!parseServerAddress(value)) {
        SoundManager.playBuzzer();
        this._editWindow.setError('That is not a valid server address.');
        this._inputWindow.activate();
        return;
    }
    $gameTemp._lastServerAddress = value;
    $gameTemp._inParty = false;
    $gameTemp._forceDisconnect = false;
    SceneManager.push(Scene_Map);
    startMultiplayerConnection(value);
};

Scene_ConnectAddress.prototype.onInputCancel = function() {
    Input.clear();
    this.popScene();
};

function Window_ConnectAddressEdit() {
    this.initialize.apply(this, arguments);
}

Window_ConnectAddressEdit.prototype = Object.create(Window_PartyNameEdit.prototype);
Window_ConnectAddressEdit.prototype.constructor = Window_ConnectAddressEdit;

Window_ConnectAddressEdit.prototype.initialize = function(maxLength) {
    Window_PartyNameEdit.prototype.initialize.call(this, {
        current: $gameTemp._lastServerAddress || '',
        header: 'Connect to IP',
        help: CONNECT_ADDRESS_HELP
    }, maxLength);
};

Window_ConnectAddressEdit.prototype.windowWidth = function() {
    return Math.min(Graphics.boxWidth - 48, CONNECT_ADDRESS_MAX * 22.5);
};

Window_ConnectAddressEdit.prototype.helpText = function() {
    return this._error || CONNECT_ADDRESS_HELP;
};

Window_ConnectAddressEdit.prototype.setError = function(message) {
    this._error = message;
    this.refresh();
};

Window_ConnectAddressEdit.prototype.add = function(ch) {
    this._error = '';
    return Window_PartyNameEdit.prototype.add.call(this, ch);
};

Window_ConnectAddressEdit.prototype.back = function() {
    this._error = '';
    return Window_PartyNameEdit.prototype.back.call(this);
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
    if (id) return otherPlayer(id);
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
// Guilds
//=============================================================================

const GUILD_PRIVATE_ICON = 1370;
const GUILD_PUBLIC_ICON = 1371;
const GUILD_LEADER_ICON = 523;
const GUILD_OFFICER_ICON = 458;
const GUILD_RENOWN_ICON = 520;
const GUILD_DEFAULT_ICON = 163;
const GUILD_ONLINE_COLOR = '#6bcf7a';
const GUILD_OFFLINE_COLOR = '#808080';
const GUILD_NAME_MAX_LENGTH = 24;
const GUILD_TAG_MAX_LENGTH = 6;
const GUILD_CREATE_COST = 1000;
const GUILD_MOTD_MAX_LENGTH = 80;
const GUILD_DESC_MAX_LENGTH = 80;

function openGuildMenu() {
    if (!isMultiplayerConnected() || SceneManager.isSceneChanging()) return false;
    if (typeof RaidBattle !== 'undefined' && RaidBattle.isActive()) return false;
    if (isLobbyMenuOpen()) closeLobbyMenu();
    Input.clear();
    SceneManager.push(Scene_Guild);
    return true;
}

function onGuildStateChanged() {
    const scene = SceneManager._scene;
    if (scene instanceof Scene_Guild && scene._commandWindow) scene.onGuildStateChanged();
}

___BattleManager__gainExp___ = BattleManager.gainExp;
BattleManager.gainExp = function() {
    const members = $gameParty.allMembers().filter(Boolean);
    const exp = this._rewards ? this._rewards.exp : 0;
    const rate = members.length ? Math.max(...members.map(actor => actor.exr)) : 0;
    const enemies = exp > 0 ? $gameTroop.deadMembers().map(enemy => enemy.enemyId()) : [];
    ___BattleManager__gainExp___.apply(this, arguments);
    if (Math.round(exp * rate) > 0) sendGuildRenown($gameTroop._troopId, enemies, rate);
};

___Window_EventMiniLabel__prototype__refresh___ = Window_EventMiniLabel.prototype.refresh;
Window_EventMiniLabel.prototype.refresh = function() {
    const character = this._character;
    const other = character && (character._onlineName || (character.isOtherPlayer && character.isOtherPlayer()));
    if (!other) return ___Window_EventMiniLabel__prototype__refresh___.apply(this, arguments);
    // Other players' names are drawn as plain text so escape codes never run.
    const tag = character._guildTag;
    const name = String(character._onlineName || '');
    this.contents.clear();
    this.resetFontSettings();
    const segments = [{ text: name, color: this.contents.textColor }];
    if (name && tag && tag.text) {
        segments.push({ text: ' ', color: this.contents.textColor });
        segments.push({ text: formatGuildTag(tag), color: tag.color });
    }
    const textWidth = Math.ceil(segments.reduce((sum, s) => sum + this.textWidth(s.text), 0)) + 2;
    const width = textWidth + this.textPadding() * 2;
    this.width = Math.max(width, Yanfly.Param.EMWMinWidth) + this.standardPadding() * 2;
    this.height = this.windowHeight();
    this.createContents();
    this.resetFontSettings();
    if (name) drawTextSegments(this.contents, segments, 0, 0, this.contents.width, this.lineHeight(), 'center');
};

function guildPrivacyIcon(guild) {
    return guild && guild.private ? GUILD_PRIVATE_ICON : GUILD_PUBLIC_ICON;
}

function formatRenown(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function guildIcon(guild) {
    return (guild && guild.icon) || GUILD_DEFAULT_ICON;
}

// Draws the guild icon, name, and privacy icon as one group.
function drawGuildName(win, guild, x, y, width, color) {
    color = color || win.contents.textColor;
    const iconWidth = Window_Base._iconWidth + 6;
    win.drawIcon(guildIcon(guild), x, y + 2);
    const segments = [{ text: String(guild.name), color }];
    if (guild.tag && guild.tag.text) {
        segments.push({ text: ' ', color });
        segments.push({ text: formatGuildTag(guild.tag), color: guild.tag.color });
    }
    const textWidth = segments.reduce((sum, s) => sum + win.textWidth(s.text), 0);
    const available = Math.max(1, Math.min(Math.ceil(textWidth), width - iconWidth * 2));
    drawTextSegments(win.contents, segments, x + iconWidth, y, available, win.lineHeight(), 'left');
    win.drawIcon(guildPrivacyIcon(guild), x + iconWidth + available + 6, y + 2);
}

function Scene_Guild() {
    this.initialize.apply(this, arguments);
}

window.Scene_Guild = Scene_Guild;
Scene_Guild.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Guild.prototype.constructor = Scene_Guild;

Scene_Guild.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
    this._busy = false;
    this._mode = 'main';
};

Scene_Guild.prototype.guild = function() {
    return guildState.guild;
};

Scene_Guild.prototype.isLeader = function() {
    const guild = this.guild();
    return !!guild && guild.leaderId === String(API_STEAM.userId());
};

Scene_Guild.prototype.isOfficer = function() {
    const member = ownGuildMember(this.guild());
    return !!(member && member.officer);
};

Scene_Guild.prototype.isOpen = function() {
    return SceneManager._scene === this && !SceneManager.isSceneChanging();
};

Scene_Guild.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    const width = Graphics.boxWidth;
    const height = Graphics.boxHeight;
    this._headerWindow = new Window_GuildHeader(0, 0, width);
    this._statusWindow = new Window_GuildStatus(0, 0, width);
    this._statusWindow.y = height - this._statusWindow.height;
    const top = this._headerWindow.height;
    const bodyHeight = this._statusWindow.y - top;
    this._commandWindow = new Window_GuildCommand(0, top, bodyHeight);
    const handlers = {
        create: this.createCommand, browse: this.browseCommand, invites: this.invitesCommand,
        leaderboard: this.leaderboardCommand, cancel: this.cancelCommand, settings: this.settingsCommand,
        invite: this.inviteCommand, renown: this.renownCommand, leave: this.leaveCommand, name: this.nameCommand,
        icon: this.iconCommand, privacy: this.privacyCommand, tag: this.tagCommand, motd: this.motdCommand,
        desc: this.descCommand, officer: this.officerCommand,
        transfer: this.transferCommand, kick: this.kickCommand, disband: this.disbandCommand
    };
    for (const symbol in handlers) this._commandWindow.setHandler(symbol, handlers[symbol].bind(this));
    this._listWindow = new Window_GuildList(this._commandWindow.width, top, width - this._commandWindow.width, bodyHeight);
    this._listWindow.setHandler('ok', this.onListOk.bind(this));
    this._listWindow.setHandler('cancel', this.onListCancel.bind(this));
    this._listWindow.deactivate();
    this.addWindow(this._headerWindow);
    this.addWindow(this._commandWindow);
    this.addWindow(this._listWindow);
    this.addWindow(this._statusWindow);
    this.layout();
    this.showMain();
    guildRequest('guild-get').then(result => {
        if (!result.success && this.isOpen()) this.setStatus(result.message, true);
    });
};

Scene_Guild.prototype.layout = function() {
    const header = this._headerWindow;
    header.refresh();
    const top = header.height;
    const bodyHeight = this._statusWindow.y - top;
    for (const win of [this._commandWindow, this._listWindow]) {
        if (win.y === top && win.height === bodyHeight) continue;
        win.y = top;
        win.height = bodyHeight;
        win._height = bodyHeight;
        win.createContents();
        win.refresh();
        win.updateCursor();
    }
};

Scene_Guild.prototype.signature = function() {
    const guild = this.guild();
    return guild ? `${guild.id}:${this.isLeader()}:${this.isOfficer()}:${guild.level}` : 'none';
};

Scene_Guild.prototype.onGuildStateChanged = function() {
    if (!isMultiplayerConnected()) {
        this.closeCommand();
        return;
    }
    this.layout();
    this._commandWindow.refreshCommands();
    const changed = this._signature !== this.signature();
    if (changed && !this._busy && this._mode !== 'leaderboard') {
        this.closePopup();
        this.closeTextEntry();
        this.showMain();
        return;
    }
    if (this._mode === 'main') this.showMainList();
    if (this._mode === 'members' || this._mode === 'transfer' || this._mode === 'kick' || this._mode === 'officer') {
        this._listWindow.setItems(this._mode, this.guild().members, true);
    }
    if (this._mode === 'invites') this._listWindow.setItems('invites', guildState.invites, true);
    if (this._mode === 'tag') this._listWindow.setItems('tag', [this.guild()], true);
};

Scene_Guild.prototype.setStatus = function(text, error) {
    this._statusWindow.setText(text || '', !!error);
    if (this._textEntry) this._statusWindow.visible = !!error;
};

Scene_Guild.prototype.showMainList = function() {
    const guild = this.guild();
    if (guild) this._listWindow.setItems('members', guild.members);
    else this._listWindow.setItems('intro', []);
    this._listWindow.deselect();
};

Scene_Guild.prototype.showMain = function(status) {
    this._mode = 'main';
    this._signature = this.signature();
    this.layout();
    this._commandWindow.refreshCommands();
    this._listWindow.deactivate();
    this.showMainList();
    this._commandWindow.activate();
    if (status) this.setStatus(status);
    else if (!this.guild() && status === undefined && guildState.invites.length) this.setStatus(this.pendingInviteStatus());
    else if (this.commandHelp()) this.setStatus(this.commandHelp());
    else if (status !== undefined) this.setStatus(status);
};

Scene_Guild.prototype.commandHelp = function() {
    const guild = this.guild();
    if (!guild) {
        return {
            create: `Create a guild for ${formatRenown(GUILD_CREATE_COST)} Bits.`,
            browse: 'Look for a guild to join.',
            invites: 'See personal invitations to guilds.',
            leaderboard: 'Guilds ranked by Renown.'
        }[this._commandWindow.currentSymbol()] || '';
    }
    return {
        invite: 'Choose a player on this map to invite.',
        renown: "View your guild's Renown rewards.",
        leaderboard: 'Guilds ranked by Renown.',
        tag: 'Change guild tag settings.',
        settings: 'Manage guild settings.',
        motd: 'Set a message shown to members when they connect.',
        desc: 'Set a description shown to players viewing your guild.',
        officer: 'Promote or demote guild officers.',
        leave: `Leave ${guild.name}.`,
        name: "Change your guild's name.",
        icon: 'Choose a guild icon from any of your items.',
        privacy: 'Set your guild to public or private.',
        transfer: 'Transfer guild ownership.',
        kick: 'Kick someone from the guild.',
        disband: 'Destroy the guild. This cannot be undone!'
    }[this._commandWindow.currentSymbol()] || '';
};

Scene_Guild.prototype.onCommandSelected = function() {
    if (this._mode !== 'main' || !this._commandWindow || !this._commandWindow.active) return;
    const help = this.commandHelp();
    if (help) this.setStatus(help);
    else if (!this.guild()) this.setStatus(this.pendingInviteStatus());
};

Scene_Guild.prototype.pendingInviteStatus = function() {
    const count = guildState.invites.length;
    return count ? `You have ${count} pending guild invite${count === 1 ? '' : 's'}.` : '';
};

Scene_Guild.prototype.showList = function(mode, items, status) {
    this._mode = mode;
    this._signature = this.signature();
    this._commandWindow.deactivate();
    this._listStatus = status;
    this._listWindow.setItems(mode, items);
    this._listWindow.select(0);
    this._listWindow.activate();
    this.setStatus(this.listStatus());
};

Scene_Guild.prototype.listStatus = function() {
    if (this._mode === 'browse' || this._mode === 'invites' || this._mode === 'leaderboard') {
        const item = this._listWindow.item();
        if (item && item.description) return item.description;
    }
    return this._listStatus;
};

Scene_Guild.prototype.request = async function(type, payload) {
    this._busy = true;
    const result = await guildRequest(type, payload);
    this._busy = false;
    if (!this.isOpen()) return result;
    if (!result.success) {
        SoundManager.playBuzzer();
        this.setStatus(result.message || 'Something went wrong.', true);
    }
    return result;
};

Scene_Guild.prototype.runAction = async function(type, payload, success) {
    const result = await this.request(type, payload);
    if (!this.isOpen()) return result;
    if (result.success) {
        this.showMain(success || result.message || '');
    } else if (this._signature !== this.signature()) {
        this.showMain();
    } else if (this._mode === 'main') {
        this._commandWindow.activate();
    } else {
        this._listWindow.activate();
    }
    return result;
};

Scene_Guild.prototype.openPopup = function(title, choices, onCancel, body) {
    this.closePopup();
    this._popup = new Window_GuildPopup(title, choices, body);
    this._popup.setHandler('choice', () => {
        const choice = this._popup.currentExt();
        this.closePopup();
        choice.action();
    });
    this._popup.setHandler('cancel', () => {
        this.closePopup();
        onCancel();
    });
    this._popupCancel = onCancel;
    this.addWindow(this._popup);
    this._popup.activate();
};

Scene_Guild.prototype.closePopup = function() {
    if (!this._popup) return;
    this._popup.deactivate();
    this._windowLayer.removeChild(this._popup);
    this._popup = null;
};

Scene_Guild.prototype.confirm = function(title, onYes, onNo) {
    this.openPopup(title, [
        { name: 'No', action: onNo },
        { name: 'Yes', action: onYes }
    ], onNo);
};

Scene_Guild.prototype.backToCommand = function() {
    this._commandWindow.activate();
};

Scene_Guild.prototype.backToList = function() {
    this._listWindow.activate();
};

Scene_Guild.prototype.openTextEntry = function(config, maxLength, onOk) {
    this.closeTextEntry();
    const entry = { config, onOk };
    entry.edit = config.multiline ? new Window_GuildMotdEdit(config, maxLength) : new Window_PartyNameEdit(config, maxLength);
    const mode = config.blankClears ? 'password' : (config.blankCancels ? 'guildCreate' : 'guild');
    entry.input = new Window_PartyNameInput(entry.edit, mode);
    entry.input.setHandler('ok', async () => {
        if (this._busy) return;
        Input.clear();
        const value = entry.edit.name().trim();
        const result = await onOk(value, entry);
        if (this._textEntry === entry && result === false) entry.input.activate();
    });
    entry.input.setHandler('cancel', () => {
        if (this._busy) return;
        Input.clear();
        this.closeTextEntry();
        if (config.onCancel) config.onCancel();
        else this.showMain('');
    });
    this._textEntry = entry;
    for (const win of [this._headerWindow, this._commandWindow, this._listWindow, this._statusWindow]) win.hide();
    this.addWindow(entry.edit);
    this.addWindow(entry.input);
    entry.input.activate();
};

Scene_Guild.prototype.closeTextEntry = function() {
    const entry = this._textEntry;
    if (!entry) return;
    entry.input.deactivate();
    this._windowLayer.removeChild(entry.edit);
    this._windowLayer.removeChild(entry.input);
    this._textEntry = null;
    for (const win of [this._headerWindow, this._commandWindow, this._listWindow, this._statusWindow]) win.show();
};

Scene_Guild.prototype.textAction = async function(type, payload, success) {
    const result = await this.request(type, payload);
    if (!this.isOpen()) return true;
    if (!result.success) return false;
    this.closeTextEntry();
    this.showMain(success);
    return true;
};

Scene_Guild.prototype.cancelCommand = function() {
    if (this._commandWindow._settings) {
        this._commandWindow._settings = false;
        this._commandWindow.deactivate();
        this._commandWindow.refresh();
        this._commandWindow.select(Math.max(0, this._commandWindow.findSymbol('settings')));
        return this.showMain('');
    }
    this.closeCommand();
};

Scene_Guild.prototype.settingsCommand = function() {
    this._commandWindow._settings = true;
    this._commandWindow.refresh();
    this._commandWindow.select(0);
    this.showMain('');
};

Scene_Guild.prototype.closeCommand = function() {
    if (this.isOpen()) this.popScene();
};

Scene_Guild.prototype.createCommand = function() {
    if ($gameParty.gold() < GUILD_CREATE_COST) {
        SoundManager.playBuzzer();
        this.setStatus(`You need ${formatRenown(GUILD_CREATE_COST)} Bits to create a guild.`, true);
        return this.backToCommand();
    }
    this.setStatus('');
    this.openTextEntry({
        current: '',
        header: `Create Guild (${formatRenown(GUILD_CREATE_COST)} Bits)`,
        blankCancels: true,
        help: 'Enter a name for your guild.'
    }, GUILD_NAME_MAX_LENGTH, async value => {
        const result = await this.request('guild-check-name', { name: value });
        if (!this.isOpen()) return true;
        if (!result.success) return false;
        this.closeTextEntry();
        const choose = isPrivate => async () => {
            const created = await this.runAction('guild-create', { name: result.name, private: isPrivate },
                `Created ${result.name}.`);
            if (created && created.success) $gameParty.loseGold(GUILD_CREATE_COST);
        };
        this.openPopup(`Create ${result.name} as...`, [
            { name: 'Public', icon: GUILD_PUBLIC_ICON, action: choose(false) },
            { name: 'Private', icon: GUILD_PRIVATE_ICON, action: choose(true) }
        ], () => this.showMain(''));
        return true;
    });
};

Scene_Guild.prototype.browseCommand = async function() {
    const result = await this.request('guild-list');
    if (!this.isOpen()) return;
    if (!result.success) return this.backToCommand();
    const isFull = guild => guild.memberCount >= guild.maxMembers ? 1 : 0;
    const guilds = result.guilds.slice().sort((a, b) => (isFull(a) - isFull(b)) || (b.renown - a.renown) || (a.id - b.id));
    this.showList('browse', guilds, guilds.length ? 'Choose a guild to join.' : 'There are no public guilds yet.');
};

Scene_Guild.prototype.invitesCommand = function() {
    const invites = guildState.invites;
    this.showList('invites', invites, invites.length ? 'Choose an invite.' : 'You have no pending invites.');
};

Scene_Guild.prototype.leaderboardCommand = async function() {
    const result = await this.request('guild-leaderboard');
    if (!this.isOpen()) return;
    if (!result.success) return this.backToCommand();
    this.showList('leaderboard', result.guilds, 'Guilds ranked by Renown.');
};

Scene_Guild.prototype.inviteCommand = async function() {
    const result = await this.request('guild-invite-candidates');
    if (!this.isOpen()) return;
    if (!result.success) return this.backToCommand();
    this.showList('invite', result.players, 'Choose a player on this map to invite.');
};

Scene_Guild.prototype.renownCommand = function() {
    const guild = this.guild();
    const path = guild.renownPath || [];
    if (!path.length) {
        SoundManager.playBuzzer();
        this.setStatus('The Renown path is unavailable.', true);
        return this.backToCommand();
    }
    this.showList('renown', [{ renownHelp: true }].concat(path), `Your guild has ${formatRenown(guild.renown)} total Renown.`);
};

Scene_Guild.prototype.leaveCommand = function() {
    const guild = this.guild();
    if (this.isLeader()) {
        SoundManager.playBuzzer();
        this.setStatus(guild.members.length > 1
            ? 'Transfer leadership to another member before leaving.'
            : 'You are the only member. Disband the guild to leave it.', true);
        return this.backToCommand();
    }
    this.confirm(`Leave ${guild.name}?`,
        () => this.runAction('guild-leave'),
        () => this.backToCommand());
};

Scene_Guild.prototype.nameCommand = function() {
    this.setStatus('');
    this.openTextEntry({
        current: this.guild().name,
        header: this.guild().name,
        help: '...will be renamed to...'
    }, GUILD_NAME_MAX_LENGTH, value => this.textAction('guild-rename', { name: value }, 'Guild renamed.'));
};

Scene_Guild.prototype.iconCommand = function() {
    const seen = new Set();
    const items = $gameParty.items().filter(item => {
        if (!item || !item.iconIndex || item.itypeId > 2) return false;
        const key = (item.baseItemId || item.id) + ':' + item.iconIndex;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    this.showList('icon', items, items.length ? 'Choose an item to use as your guild icon.' : 'You have no items to choose from.');
};

Scene_Guild.prototype.privacyCommand = function() {
    const guild = this.guild();
    const next = !guild.private;
    this.runAction('guild-privacy', { private: next },
        next ? 'Your guild is now private and invite-only.' : 'Your guild is now public.');
};

function ownGuildMember(guild) {
    return guild ? guild.members.find(m => m.id === String(API_STEAM.userId())) || null : null;
}

Scene_Guild.prototype.tagCommand = function() {
    const guild = this.guild();
    if (!this.isLeader()) return this.showList('tag', [guild], 'Select the tag to show or hide it for yourself.');
    this.showList('tag', [guild], guild.level >= guild.tagLevel
        ? 'Select your tag to change it, its color, or your visibility.'
        : `Guild tags unlock at Renown ${guild.tagLevel}.`);
};

Scene_Guild.prototype.openTagVisibility = function(onCancel) {
    const member = ownGuildMember(this.guild());
    const hidden = !!(member && member.hideTag);
    const setVisible = visible => async () => {
        const result = await this.request('guild-tag-visibility', { visible });
        if (!this.isOpen()) return;
        if (this._signature !== this.signature()) return this.showMain();
        if (result.success) return this.showTag(visible ? 'Your guild tag is now visible.' : 'Your guild tag is now hidden.');
        this.backToList();
    };
    this.openPopup('Guild Tag Visibility', [
        { name: 'Show Tag', action: setVisible(true) },
        { name: 'Hide Tag', action: setVisible(false) }
    ], onCancel);
    this._popup.select(hidden ? 1 : 0);
};

Scene_Guild.prototype.openTagMenu = function() {
    if (!this.isLeader()) return this.openTagVisibility(() => this.backToList());
    const guild = this.guild();
    const choices = [
        { name: 'Change Tag', action: () => this.editTag() },
        { name: 'Change Color', action: () => this.editTagColor() }
    ];
    if (guild.bracketLevel && guild.level >= guild.bracketLevel) {
        choices.push({ name: 'Change Brackets', action: () => this.editTagBrackets() });
    }
    const visibilityIndex = choices.length;
    choices.push({ name: 'Change Visibility', action: () => this.openTagVisibility(() => {
        this.openTagMenu();
        this._popup.select(visibilityIndex);
    }) });
    this.openPopup('Guild Tag', choices, () => this.backToList());
};

function guildBracketPair(guild) {
    const style = (guild.bracketStyles || []).find(s => s.name === guild.tagBrackets);
    return style ? style.brackets : '[]';
}

Scene_Guild.prototype.editTagBrackets = function() {
    const guild = this.guild();
    const styles = guild.bracketStyles || [];
    this.showList('tagBrackets', styles, 'Choose a bracket style for your guild tag.');
    this._listWindow.select(Math.max(0, styles.findIndex(s => s.name === guild.tagBrackets)));
};

Scene_Guild.prototype.showTag = function(status) {
    this._headerWindow.refresh();
    this.showList('tag', [this.guild()], status);
};

Scene_Guild.prototype.editTag = function() {
    this.setStatus('');
    this.openTextEntry({
        current: this.guild().tagText,
        header: 'Guild Tag',
        help: `Enter a tag up to ${GUILD_TAG_MAX_LENGTH} characters long.`,
        onCancel: () => this.showTag('')
    }, GUILD_TAG_MAX_LENGTH, async value => {
        const result = await this.request('guild-tag', { tag: value });
        if (!this.isOpen()) return true;
        if (!result.success) return false;
        this.closeTextEntry();
        this.showTag('Guild tag updated.');
        return true;
    });
};

Scene_Guild.prototype.editTagColor = function() {
    const guild = this.guild();
    this.showList('tagColor', guild.tagColors, 'Choose a color for your guild tag.');
    this._listWindow.select(Math.max(0, guild.tagColors.findIndex(c => c.name === guild.tagColor)));
};

Scene_Guild.prototype.motdCommand = function() {
    const guild = this.guild();
    this.setStatus('');
    this.openTextEntry({
        current: guild.motd || '',
        header: 'Guild MOTD',
        help: 'Leave blank to clear the MOTD.',
        multiline: true,
        blankClears: !!guild.motd,
        blankCancels: !guild.motd
    }, GUILD_MOTD_MAX_LENGTH, value => this.textAction('guild-motd', { motd: value },
        value ? 'Guild MOTD updated.' : 'Guild MOTD cleared.'));
};

Scene_Guild.prototype.descCommand = function() {
    const guild = this.guild();
    this.setStatus('');
    this.openTextEntry({
        current: guild.description || '',
        header: 'Guild Description',
        help: 'Leave blank to clear the description.',
        multiline: true,
        blankClears: !!guild.description,
        blankCancels: !guild.description
    }, GUILD_DESC_MAX_LENGTH, value => this.textAction('guild-description', { description: value },
        value ? 'Guild description updated.' : 'Guild description cleared.'));
};

Scene_Guild.prototype.officerCommand = function() {
    const guild = this.guild();
    const count = guild.members.filter(m => m.officer).length;
    this.showList('officer', guild.members, `Choose a member to promote or demote. Officers: ${count}/${guild.officerLimit}`);
};

function Window_GuildMotdEdit() {
    this.initialize.apply(this, arguments);
}

Window_GuildMotdEdit.prototype = Object.create(Window_PartyNameEdit.prototype);
Window_GuildMotdEdit.prototype.constructor = Window_GuildMotdEdit;

Window_GuildMotdEdit.prototype.windowWidth = function() {
    return Math.min(1160, Graphics.boxWidth);
};

Window_GuildMotdEdit.prototype.windowHeight = function() {
    return this.fittingHeight(3);
};

Window_GuildMotdEdit.prototype.refresh = function() {
    this.contents.clear();
    this.resetTextColor();
    const lh = this.lineHeight();
    const width = this.contents.width;
    this.drawText(this.headerText(), 0, 0, width, 'center');
    this.drawText(`${this._name.length}/${this._maxLength}`, 0, 0, width, 'right');
    this.drawText(this.helpText(), 0, lh, width, 'center');

    const maxWidth = width - 40;
    let text = this._name;
    while (text && this.textWidth(text) > maxWidth) text = text.slice(1);
    const y = lh * 2;
    this.contents.paintOpacity = 48;
    this.contents.fillRect(12, y + lh - 4, width - 24, 2, this.normalColor());
    this.contents.paintOpacity = 255;
    this.drawText(text, 12, y, maxWidth);
    this.setCursorRect(12 + this.textWidth(text), y, this.charWidth(), lh);
};

Scene_Guild.prototype.transferCommand = function() {
    this.showList('transfer', this.guild().members, 'Choose the member who will become the new leader.');
};

Scene_Guild.prototype.kickCommand = function() {
    this.showList('kick', this.guild().members, 'Choose a member to kick.');
};

Scene_Guild.prototype.disbandCommand = function() {
    const guild = this.guild();
    this.confirm(`Disband ${guild.name}?`,
        () => this.runAction('guild-disband', {}, `${guild.name} has been disbanded.`),
        () => this.backToCommand());
};

Scene_Guild.prototype.onListCancel = function() {
    if (this._mode === 'tagColor' || this._mode === 'tagBrackets') return this.showTag('');
    this.showMain('');
};

Scene_Guild.prototype.onListOk = async function() {
    const item = this._listWindow.item();
    if (!item) return this.backToList();
    switch (this._mode) {
        case 'browse':
            return this.confirm(`Join ${item.name}?`,
                () => this.runAction('guild-join', { guildId: item.id }, `You joined ${item.name}.`),
                () => this.backToList());
        case 'invites':
            return this.openPopup(`${item.name} invite from ${item.from}`, [
                { name: 'Accept', action: () => this.runAction('guild-invite-accept', { guildId: item.id }, `You joined ${item.name}.`) },
                { name: 'Decline', action: async () => {
                    const result = await this.request('guild-invite-decline', { guildId: item.id });
                    if (!this.isOpen()) return;
                    if (result.success && guildState.invites.length === 0) return this.showMain('Invite declined.');
                    this._listWindow.setItems('invites', guildState.invites, true);
                    if (result.success) this.setStatus('Invite declined.');
                    this.backToList();
                } }
            ], () => this.backToList());
        case 'invite': {
            const result = await this.request('guild-invite', { playerId: item.id });
            if (!this.isOpen()) return;
            if (result.success) {
                item.invited = true;
                this._listWindow.refresh();
                this.setStatus(result.message);
            }
            return this.backToList();
        }
        case 'icon':
            return this.runAction('guild-icon', { icon: item.iconIndex }, 'Guild icon updated.');
        case 'renown':
            return this.openPopup('How does Renown work?', [
                { name: 'Got it', action: () => this.backToList() }
            ], () => this.backToList(),
            'EXP gained from defeating monsters is also gained as Renown. Your party member with the highest experience gain is used to calculate how much Renown you earn.\nJoin raid parties with guild members to increase Renown gain.');
        case 'tag':
            return this.openTagMenu();
        case 'tagColor': {
            const result = await this.request('guild-tag-color', { color: item.name });
            if (!this.isOpen()) return;
            if (result.success) return this.showTag('Tag color updated.');
            return this.backToList();
        }
        case 'tagBrackets': {
            const result = await this.request('guild-tag-brackets', { brackets: item.name });
            if (!this.isOpen()) return;
            if (result.success) return this.showTag('Tag brackets updated.');
            return this.backToList();
        }
        case 'officer': {
            const promote = !item.officer;
            return this.confirm(promote ? `Promote ${item.name} to officer?` : `Demote ${item.name}?`,
                () => this.runAction('guild-officer', { playerId: item.id, officer: promote },
                    promote ? `${item.name} is now an officer.` : `${item.name} is no longer an officer.`),
                () => this.backToList());
        }
        case 'transfer':
            return this.confirm(`Make ${item.name} the guild leader?`,
                () => this.runAction('guild-transfer', { playerId: item.id }, `${item.name} is now the guild leader.`),
                () => this.backToList());
        case 'kick':
            return this.confirm(`Kick ${item.name} from the guild?`,
                () => this.runAction('guild-kick', { playerId: item.id }, `${item.name} was kicked.`),
                () => this.backToList());
    }
    this.backToList();
};

function Window_GuildHeader() {
    this.initialize.apply(this, arguments);
}

Window_GuildHeader.prototype = Object.create(Window_Base.prototype);
Window_GuildHeader.prototype.constructor = Window_GuildHeader;

Window_GuildHeader.prototype.initialize = function(x, y, width) {
    Window_Base.prototype.initialize.call(this, x, y, width, this.fittingHeight(3));
    this.refresh();
};

Window_GuildHeader.prototype.refresh = function() {
    const guild = guildState.guild;
    const lines = guild && guild.motd ? 3 : 2;
    const height = this.fittingHeight(lines);
    if (this.height !== height) {
        this.height = height;
        this.createContents();
    }
    this.contents.clear();
    this.resetTextColor();
    const width = this.contentsWidth();
    const lh = this.lineHeight();
    if (!guild) {
        this.changeTextColor(this.systemColor());
        this.drawText('Guilds', 0, 0, width);
        this.resetTextColor();
        this.drawText('You are not in a guild.', 0, lh, width);
        return;
    }
    const iconWidth = Window_Base._iconWidth + 8;
    const members = `Members: ${guild.memberCount}/${guild.maxMembers}`;
    let right = width - this.textWidth(members);
    this.drawText(members, 0, 0, width, 'right');
    if (guild.createdAt) {
        const created = new Date(guild.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const createdText = `Created on ${created}`;
        right -= 32;
        this.drawText(createdText, 0, 0, right, 'right');
        right -= this.textWidth(createdText);
    }
    drawGuildName(this, guild, 0, 0, right - 24);

    if (guild.motd) {
        this.changeTextColor(GUILD_CHAT_COLOR);
        this.drawText(guild.motd, 0, lh, width, 'center');
        this.resetTextColor();
    }

    const row = guild.motd ? lh * 2 : lh;
    this.drawIcon(GUILD_RENOWN_ICON, 0, row + 2);
    this.changeTextColor(this.systemColor());
    this.drawText('Renown', iconWidth, row, width - iconWidth);
    this.resetTextColor();
    const levelX = iconWidth + this.textWidth('Renown ') + 4;
    this.drawText(String(guild.level), levelX, row, 60);

    const maxed = guild.levelEnd == null;
    const span = maxed ? 1 : guild.levelEnd - guild.levelStart;
    const progress = maxed ? 1 : guild.renown - guild.levelStart;
    const rate = Math.max(0, Math.min(1, progress / span));
    const barX = Math.ceil(levelX + this.textWidth('20') + 20);
    const barW = width - barX;
    const barY = row + 4;
    const barH = lh - 8;
    this.contents.fillRect(barX, barY, barW, barH, 'rgba(0, 0, 0, 0.6)');
    this.contents.gradientFillRect(barX + 2, barY + 2, Math.floor((barW - 4) * rate), barH - 4,
        this.textColor(30), this.textColor(31));
    const label = maxed ? `${formatRenown(guild.renown)} (MAX)` : `${formatRenown(progress)} / ${formatRenown(span)}`;
    this.changeTextColor('#ffffff');
    this.drawText(label, barX, row, barW, 'center');
    this.resetTextColor();
};

function Window_GuildStatus() {
    this.initialize.apply(this, arguments);
}

Window_GuildStatus.prototype = Object.create(Window_Base.prototype);
Window_GuildStatus.prototype.constructor = Window_GuildStatus;

Window_GuildStatus.prototype.initialize = function(x, y, width) {
    Window_Base.prototype.initialize.call(this, x, y, width, this.fittingHeight(1));
};

Window_GuildStatus.prototype.setText = function(text, error) {
    this.contents.clear();
    this.resetTextColor();
    if (error) this.changeTextColor(this.textColor(18));
    this.drawText(text, 0, 0, this.contentsWidth());
    this.resetTextColor();
};

function Window_GuildCommand() {
    this.initialize.apply(this, arguments);
}

Window_GuildCommand.prototype = Object.create(Window_Command.prototype);
Window_GuildCommand.prototype.constructor = Window_GuildCommand;

Window_GuildCommand.prototype.windowWidth = function() {
    return 240;
};

Window_GuildCommand.prototype.initialize = function(x, y, height) {
    this._height = height;
    Window_Command.prototype.initialize.call(this, x, y);
};

Window_GuildCommand.prototype.windowHeight = function() {
    return this._height;
};

Window_GuildCommand.prototype.select = function(index) {
    const previous = this.index();
    Window_Command.prototype.select.call(this, index);
    const scene = SceneManager._scene;
    if (previous !== this.index() && scene instanceof Scene_Guild && scene._commandWindow === this) scene.onCommandSelected();
};

Window_GuildCommand.prototype.refreshCommands = function() {
    const symbol = this.currentSymbol();
    this.refresh();
    const index = this.findSymbol(symbol);
    this.select(index >= 0 ? index : 0);
};

Window_GuildCommand.prototype.makeCommandList = function() {
    const guild = guildState.guild;
    if (!guild) {
        this._settings = false;
        const invites = guildState.invites.length;
        this.addCommand('Create', 'create');
        this.addCommand('Browse', 'browse');
        this.addCommand(invites ? `Invites (${invites})` : 'Invites', 'invites');
        this.addCommand('Leaderboard', 'leaderboard');
        return;
    }
    const self = ownGuildMember(guild);
    const leader = guild.leaderId === String(API_STEAM.userId());
    const officer = !!(self && self.officer);
    if (this._settings && leader) {
        this.addCommand('Name', 'name');
        this.addCommand('Icon', 'icon');
        this.addCommand('Privacy', 'privacy');
        return;
    }
    this._settings = false;
    if (guild.memberCount < guild.maxMembers) this.addCommand('Invite', 'invite');
    this.addCommand('Renown', 'renown');
    this.addCommand('Leaderboard', 'leaderboard');
    const others = guild.members.length > 1;
    if (leader || officer) {
        if (leader) this.addCommand('Settings', 'settings');
        if (leader || guild.level >= guild.tagLevel) this.addCommand('Tag', 'tag');
        if (guild.descLevel && guild.level >= guild.descLevel) this.addCommand('Description', 'desc');
        if (guild.level >= (guild.motdLevel || 3)) this.addCommand('MOTD', 'motd');
    }
    if (leader) {
        if (guild.officerLimit > 0) this.addCommand('Officers', 'officer', others);
        this.addCommand('Transfer', 'transfer', others);
        this.addCommand('Kick', 'kick', others);
        this.addCommand('Disband', 'disband');
    } else if (officer) {
        this.addCommand('Kick', 'kick', guild.members.some(m => !m.leader && !m.officer));
    } else if (guild.level >= guild.tagLevel) {
        this.addCommand('Tag', 'tag');
    }
    if (!leader) this.addCommand('Leave', 'leave');
};

function Window_GuildList() {
    this.initialize.apply(this, arguments);
}

Window_GuildList.prototype = Object.create(Window_Selectable.prototype);
Window_GuildList.prototype.constructor = Window_GuildList;

Window_GuildList.prototype.initialize = function(x, y, width, height) {
    this._items = [];
    this._mode = 'intro';
    Window_Selectable.prototype.initialize.call(this, x, y, width, height);
};

Window_GuildList.prototype.setItems = function(mode, items, keepIndex) {
    let index = this.index();
    const selected = this.item();
    if (keepIndex && index >= 0 && selected && selected.id != null && mode === this._mode && items) {
        const next = items.findIndex(item => item && item.id === selected.id);
        if (next >= 0) index = next;
    }
    this._mode = mode;
    this._items = (items || []).slice();
    if (!keepIndex) this.setTopRow(0);
    this.refresh();
    if (keepIndex && index >= 0) this.select(Math.max(0, Math.min(index, this._items.length - 1)));
};

Window_GuildList.prototype.itemHeight = function() {
    if (this._mode !== 'tag') return Window_Selectable.prototype.itemHeight.call(this);
    const member = ownGuildMember(this._items[0]);
    return this.lineHeight() * (member && !member.leader ? 3 : 4);
};

Window_GuildList.prototype.select = function(index) {
    const previous = this.index();
    Window_Selectable.prototype.select.call(this, index);
    const scene = SceneManager._scene;
    if (previous !== this.index() && this.active && scene instanceof Scene_Guild && scene._listWindow === this
        && (this._mode === 'browse' || this._mode === 'invites' || this._mode === 'leaderboard')) {
        scene.setStatus(scene.listStatus());
    }
};

Window_GuildList.prototype.maxItems = function() {
    return this._items ? this._items.length : 0;
};

Window_GuildList.prototype.item = function() {
    return this._items[this.index()] || null;
};

Window_GuildList.prototype.isCurrentItemEnabled = function() {
    const item = this.item();
    if (!item) return false;
    if (this._mode === 'leaderboard' || this._mode === 'members') return false;
    if (this._mode === 'transfer') return !item.leader;
    if (this._mode === 'kick') {
        const self = ownGuildMember(guildState.guild);
        return !item.leader && (!item.officer || !!(self && self.leader));
    }
    if (this._mode === 'officer') {
        const guild = guildState.guild;
        return !item.leader && (item.officer || this._items.filter(m => m.officer).length < guild.officerLimit);
    }
    if (this._mode === 'browse') return item.memberCount < item.maxMembers;
    if (this._mode === 'invite') return !item.invited;
    if (this._mode === 'tag') return item.level >= item.tagLevel;
    return true;
};

Window_GuildList.prototype.processOk = function() {
    if (this._mode === 'leaderboard') return;
    if (this._mode === 'renown' && !(this.item() && this.item().renownHelp)) return;
    Window_Selectable.prototype.processOk.call(this);
};

Window_GuildList.prototype.refresh = function() {
    Window_Selectable.prototype.refresh.call(this);
    if (this.contents && this._mode === 'tag' && this._items[0]) this.drawTagUnlocks(this._items[0]);
    if (!this.contents || this._items.length) return;
    const empty = {
        intro: 'Create your own guild or join another one.',
        browse: 'No public guilds.',
        invites: 'No pending invites.',
        invite: 'No other players on this map can be invited.',
        leaderboard: 'No guilds yet.',
        icon: 'No items.'
    }[this._mode];
    this.resetTextColor();
    if (empty) this.drawText(empty, this.textPadding(), 0, this.contentsWidth() - this.textPadding() * 2);
};

Window_GuildList.prototype.drawItem = function(index) {
    const item = this._items[index];
    if (!item) return;
    const rect = this.itemRectForText(index);
    this.resetTextColor();
    this.changePaintOpacity(true);
    if (this._mode === 'members' || this._mode === 'transfer' || this._mode === 'kick' || this._mode === 'officer') {
        this.drawMember(item, rect);
    } else if (this._mode === 'browse' || this._mode === 'invites') {
        this.drawBrowse(item, rect);
    } else if (this._mode === 'leaderboard') {
        this.drawRanking(item, index, rect);
    } else if (this._mode === 'invite') {
        this.changePaintOpacity(!item.invited);
        this.drawText(item.name, rect.x, rect.y, rect.width - 140);
        if (item.invited) this.drawText('Invited', rect.x, rect.y, rect.width, 'right');
    } else if (this._mode === 'icon') {
        this.drawItemName(item, rect.x, rect.y, rect.width - 140);
        this.resetTextColor();
        if (guildIcon(guildState.guild) === item.iconIndex) this.drawText('Current', rect.x, rect.y, rect.width, 'right');
    } else if (this._mode === 'renown') {
        this.drawRenown(item, rect);
    } else if (this._mode === 'tag') {
        this.drawTagInfo(item, rect);
    } else if (this._mode === 'tagColor') {
        const guild = guildState.guild;
        const label = item.name.charAt(0).toUpperCase() + item.name.slice(1);
        this.drawText(label, rect.x, rect.y, 200);
        drawTextSegments(this.contents, [{ text: formatGuildTag({ brackets: guildBracketPair(guild) }, guild.tagText || 'TAG'), color: item.color }],
            rect.x + 200, rect.y, 200, this.lineHeight(), 'left');
        if (guild.tagColor === item.name) this.drawText('Current', rect.x, rect.y, rect.width, 'right');
    } else if (this._mode === 'tagBrackets') {
        const guild = guildState.guild;
        const current = guild.tagColors.find(c => c.name === guild.tagColor) || { color: '#c8c8c8' };
        const label = item.name.charAt(0).toUpperCase() + item.name.slice(1);
        this.drawText(label, rect.x, rect.y, 200);
        drawTextSegments(this.contents, [{ text: formatGuildTag(item, guild.tagText || 'TAG'), color: current.color }],
            rect.x + 200, rect.y, 200, this.lineHeight(), 'left');
        if (guild.tagBrackets === item.name) this.drawText('Current', rect.x, rect.y, rect.width, 'right');
    }
    this.changePaintOpacity(true);
    this.resetTextColor();
};

Window_GuildList.prototype.drawTagInfo = function(guild, rect) {
    const lh = this.lineHeight();
    const valueX = rect.x + 220;
    const current = guild.tagColors.find(c => c.name === guild.tagColor) || { name: 'gray', color: '#c8c8c8' };
    const unlocked = guild.level >= guild.tagLevel;
    const member = ownGuildMember(guild);
    const isMember = !!member && !member.leader;
    const hidden = !!(member && member.hideTag);
    const rows = isMember ? ['Tag', 'Visibility', 'Preview'] : ['Tag', 'Tag Color', 'Visibility', 'Preview'];
    this.changeTextColor(this.systemColor());
    rows.forEach((label, i) => this.drawText(label, rect.x, rect.y + lh * i, 210));
    this.resetTextColor();
    const tagText = formatGuildTag({ brackets: guildBracketPair(guild) }, guild.tagText || 'TAG');
    if (!unlocked) this.drawText(`Locked until Renown ${guild.tagLevel}`, valueX, rect.y, rect.width - 220);
    else if (!guild.tagText) this.drawText('Not set', valueX, rect.y, rect.width - 220);
    else drawTextSegments(this.contents, [{ text: tagText, color: current.color }], valueX, rect.y, rect.width - 220, lh, 'left');

    const colorName = current.name.charAt(0).toUpperCase() + current.name.slice(1);
    if (!isMember) drawTextSegments(this.contents, [{ text: colorName, color: current.color }], valueX, rect.y + lh, rect.width - 220, lh, 'left');
    this.drawText(hidden ? 'Hidden' : 'Visible', valueX, rect.y + lh * (rows.length - 2), rect.width - 220);

    const player = API_STEAM.username() || 'Player';
    const preview = hidden ? [
        { text: `${player}: Hello!`, color: GLOBAL_CHAT_COLOR }
    ] : [
        { text: `${player} `, color: GLOBAL_CHAT_COLOR },
        { text: tagText, color: current.color },
        { text: ': Hello!', color: GLOBAL_CHAT_COLOR }
    ];
    drawTextSegments(this.contents, preview, valueX, rect.y + lh * (rows.length - 1), rect.width - 220, lh, 'left');
};

Window_GuildList.prototype.drawTagUnlocks = function(guild) {
    const colors = guild.allTagColors || [];
    if (!colors.length) return;
    const lh = this.lineHeight();
    const x = this.textPadding();
    let y = this.itemHeight() + lh;
    this.changeTextColor(this.systemColor());
    this.drawText('Tag Colors', x, y, 300);
    const levels = Array.from(new Set(colors.map(c => c.level)));
    for (const level of levels) {
        y += lh;
        const unlocked = guild.level >= level;
        this.changePaintOpacity(unlocked);
        this.resetTextColor();
        this.drawIcon(GUILD_RENOWN_ICON, x, y + 2);
        this.drawText(`Renown ${level}`, x + Window_Base._iconWidth + 6, y, 150);
        const group = colors.filter(c => c.level === level);
        const segments = [];
        group.forEach((c, i) => {
            if (i) segments.push({ text: ',  ', color: this.normalColor() });
            segments.push({ text: c.name.charAt(0).toUpperCase() + c.name.slice(1), color: c.color });
        });
        drawTextSegments(this.contents, segments, x + 220, y, this.contentsWidth() - x * 2 - 360, lh, 'left');
        this.drawText(unlocked ? 'Unlocked' : 'Locked', x, y, this.contentsWidth() - x * 2, 'right');
    }
    this.changePaintOpacity(true);
};

Window_GuildList.prototype.drawRenown = function(rank, rect) {
    const guild = guildState.guild;
    if (!guild) return;
    if (rank.renownHelp) {
        this.changeTextColor(this.systemColor());
        this.drawText('How does Renown work?', rect.x, rect.y, rect.width, 'center');
        return;
    }
    const current = rank.level === guild.level;
    const color = current ? this.textColor(14) : (rank.level < guild.level ? GUILD_ONLINE_COLOR : GUILD_OFFLINE_COLOR);
    this.changeTextColor(color);
    this.drawIcon(GUILD_RENOWN_ICON, rect.x, rect.y + 2);
    this.drawText(`Renown ${rank.level}`, rect.x + Window_Base._iconWidth + 6, rect.y, 150);

    const cost = formatRenown(rank.renown);
    const costWidth = this.textWidth('99,999,999');
    const unlockX = rect.x + 200;
    const unlockWidth = rect.x + rect.width - costWidth - 24 - unlockX;
    const segments = [];
    (rank.unlocks || []).forEach((unlock, i) => {
        if (i) segments.push({ text: '  +  ', color });
        segments.push({ text: unlock.text, color });
        (unlock.colors || []).forEach((c, j) => {
            if (j) segments.push({ text: ', ', color });
            segments.push({ text: c.text, color: c.color });
        });
    });
    if (!segments.length) segments.push({ text: '-', color });
    drawTextSegments(this.contents, segments, unlockX, rect.y, unlockWidth, this.lineHeight(), 'left');
    this.changeTextColor(color);
    this.drawText(cost, rect.x, rect.y, rect.width, 'right');
};

function formatLastSeen(time) {
    const minutes = Math.floor(Math.max(0, getDate() - time) / 60000);
    if (minutes < 1) return 'Seen just now';
    if (minutes < 60) return `Seen ${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `Seen ${hours}h ago`;
    return `Seen ${Math.floor(hours / 24)}d ago`;
}

Window_GuildList.prototype.drawMember = function(member, rect) {
    const contribution = formatRenown(member.contribution);
    const iconWidth = Window_Base._iconWidth + 6;
    const contributionRight = rect.x + rect.width - iconWidth;
    const color = member.online ? GUILD_ONLINE_COLOR : GUILD_OFFLINE_COLOR;
    const seen = member.online ? (member.location || '') : (member.lastSeen ? formatLastSeen(member.lastSeen) : '');
    const seenRight = contributionRight - Math.max(this.textWidth(contribution), this.textWidth('99,999,999')) - 24;
    const seenWidth = seen ? Math.min(this.textWidth(seen), Math.floor((seenRight - rect.x) * 0.5)) : 0;
    const labelRight = seen ? seenRight - seenWidth : contributionRight - this.textWidth(contribution);
    const nameWidth = Math.min(this.textWidth(member.name), labelRight - rect.x - 16 - iconWidth);
    this.changeTextColor(color);
    if (seen) this.drawText(seen, seenRight - seenWidth, rect.y, seenWidth, 'right');
    this.drawText(member.name, rect.x, rect.y, nameWidth);
    if (member.leader) this.drawIcon(GUILD_LEADER_ICON, rect.x + nameWidth + 6, rect.y + 2);
    else if (member.officer) this.drawIcon(GUILD_OFFICER_ICON, rect.x + nameWidth + 6, rect.y + 2);
    this.drawText(contribution, rect.x, rect.y, contributionRight - rect.x, 'right');
    this.drawIcon(GUILD_RENOWN_ICON, contributionRight + 6, rect.y + 2);
};

Window_GuildList.prototype.drawBrowse = function(guild, rect) {
    const iconWidth = Window_Base._iconWidth + 8;
    const full = guild.memberCount >= guild.maxMembers;
    if (this._mode === 'browse') this.changePaintOpacity(!full);
    const right = `Renown ${guild.level}   ${guild.memberCount}/${guild.maxMembers}`;
    const renownIconX = rect.x + rect.width - this.textWidth(right) - iconWidth;
    drawGuildName(this, guild, rect.x, rect.y, renownIconX - rect.x - 20);
    this.drawIcon(GUILD_RENOWN_ICON, renownIconX, rect.y + 2);
    this.drawText(right, rect.x, rect.y, rect.width, 'right');
};

Window_GuildList.prototype.drawRanking = function(guild, index, rect) {
    const own = guildState.guild && guildState.guild.id === guild.id;
    const color = own ? this.textColor(1) : (index < 3 ? this.textColor([14, 0, 20][index]) : this.normalColor());
    const rankWidth = 64;
    this.changeTextColor(color);
    this.drawText(`#${index + 1}`, rect.x, rect.y, rankWidth);
    const members = `${guild.memberCount}/${guild.maxMembers}`;
    const membersRight = rect.x + rect.width;
    const membersLeft = membersRight - this.textWidth(members);
    const renownIconX = membersLeft - 20 - Window_Base._iconWidth;
    const stats = `Renown ${guild.level}   ${formatRenown(guild.renown)}`;
    const statsRight = renownIconX - 6;
    const left = rect.x + rankWidth;
    drawGuildName(this, guild, left, rect.y, statsRight - this.textWidth(stats) - 20 - left, color);
    this.changeTextColor(color);
    this.drawText(stats, rect.x, rect.y, statsRight - rect.x, 'right');
    this.drawIcon(GUILD_RENOWN_ICON, renownIconX, rect.y + 2);
    this.drawText(members, rect.x, rect.y, rect.width, 'right');
};

function Window_GuildPopup() {
    this.initialize.apply(this, arguments);
}

Window_GuildPopup.prototype = Object.create(Window_Command.prototype);
Window_GuildPopup.prototype.constructor = Window_GuildPopup;

Window_GuildPopup.prototype.initialize = function(title, choices, body) {
    this._title = title;
    this._choices = choices;
    this._hasBody = !!body;
    this._body = [];
    Window_Command.prototype.initialize.call(this, 0, 0);
    if (body) {
        this._body = this.wrapBody(body);
        this.height = this.windowHeight();
        this.createContents();
        this.refresh();
        this.select(0);
        this.updateCursor();
    }
    this.x = Math.floor((Graphics.boxWidth - this.width) / 2);
    this.y = Math.floor((Graphics.boxHeight - this.height) / 2);
    this.backOpacity = 255;
};

Window_GuildPopup.prototype.windowWidth = function() {
    return this._hasBody ? Math.min(860, Graphics.boxWidth) : 640;
};

Window_GuildPopup.prototype.windowHeight = function() {
    return this.fittingHeight(this._choices.length + this.headerLines());
};

Window_GuildPopup.prototype.headerLines = function() {
    return this._body.length ? this._body.length + 2 : 1;
};

Window_GuildPopup.prototype.wrapBody = function(text) {
    const pad = this.textPadding();
    const maxWidth = this.contentsWidth() - pad * 2;
    const lines = [];
    for (const paragraph of String(text).split('\n')) {
        let line = '';
        for (const word of paragraph.split(' ')) {
            const next = line ? `${line} ${word}` : word;
            if (line && this.textWidth(next) > maxWidth) {
                lines.push(line);
                line = word;
            } else line = next;
        }
        lines.push(line);
    }
    return lines;
};

Window_GuildPopup.prototype.maxPageRows = function() {
    return this._choices.length;
};

Window_GuildPopup.prototype.itemRect = function(index) {
    const rect = Window_Command.prototype.itemRect.call(this, index);
    rect.y += this.lineHeight() * this.headerLines();
    return rect;
};

Window_GuildPopup.prototype.makeCommandList = function() {
    for (const choice of this._choices) this.addCommand(choice.name, 'choice', true, choice);
};

Window_GuildPopup.prototype.refresh = function() {
    Window_Command.prototype.refresh.call(this);
    this.changeTextColor(this.systemColor());
    this.drawText(this._title, 0, 0, this.contentsWidth(), 'center');
    this.resetTextColor();
    const pad = this.textPadding();
    this._body.forEach((line, i) => this.drawText(line, pad, this.lineHeight() * (i + 1), this.contentsWidth() - pad * 2, 'center'));
};

Window_GuildPopup.prototype.itemTextAlign = function() {
    return 'center';
};

Window_GuildPopup.prototype.drawItem = function(index) {
    const choice = this._list[index].ext;
    if (!choice.icon) return Window_Command.prototype.drawItem.call(this, index);
    const rect = this.itemRectForText(index);
    const iconWidth = Window_Base._iconWidth + 6;
    const x = rect.x + Math.floor((rect.width - iconWidth - this.textWidth(choice.name)) / 2);
    this.resetTextColor();
    this.drawIcon(choice.icon, x, rect.y + 2);
    this.drawText(choice.name, x + iconWidth, rect.y, rect.width);
};

//=============================================================================
// End
//=============================================================================