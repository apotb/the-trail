var AP = AP || {};
AP.Leaderboard = AP.Leaderboard || {};

//=============================================================================
// API_STEAM
//=============================================================================

API_STEAM = new Object();

API_STEAM._dataVariable = 82;
API_STEAM._backupId = Array.from({ length: 17 }, () => Math.floor(Math.random() * 10)).join('');

API_STEAM.loggedIn = function() {
    return OrangeGreenworks.isSteamRunning();
};

API_STEAM.getData = function() {
    data = $gameVariables.value(this._dataVariable);
    return data != 0 ? data : {};
};

API_STEAM.setData = function(data) {
    $gameVariables.setValue(this._dataVariable, data);
};

API_STEAM.resetData = function() {
    this.setData({});
};

API_STEAM.username = function() {
    return OrangeGreenworks.getScreenName();
};

API_STEAM.userId = function() {
    return this.loggedIn() ? OrangeGreenworks.steamId.steamId : this._backupId;
};

//=============================================================================
// API_LEADERBOARD
//=============================================================================

API_LEADERBOARD = new Object();

API_LEADERBOARD._dataVariable = 83;
API_LEADERBOARD._interval = 5 * 60 * 1000;

API_LEADERBOARD.leaderboards = function() {
    return [
        ["Bits Collected", $gameVariables.value(CGMV.ExtraStats.GoldLooted)],
        ["Damage Dealt", $gameVariables.value(CGMV.ExtraStats.DamageDealt)],
        ["Enemies Defeated", $gameParty.killCount()],
        ["Playtime", $gameSystem.playtime()],
        ["Fish Caught", Galv.FISH.totalCaught()],
        ["Potatoes Peeled", $gameSystem._lifetimePotatoes]
    ];
};

API_LEADERBOARD.getLeaderboard = function(leaderboard) {
    const entries = this.getData()[leaderboard];
    return Array.isArray(entries) ? entries.sort((a, b) => b[2] - a[2]) : [];
};

API_LEADERBOARD.setLeaderboard = function(leaderboard, data) {
    var stored = this.getData();
    stored[leaderboard] = data;
    this.setData(stored);
};

API_LEADERBOARD.getData = function() {
    var data = $gameVariables.value(this._dataVariable);
    return data != 0 ? data : {};
};

API_LEADERBOARD.setData = function(data) {
    $gameVariables.setValue(this._dataVariable, data);
};

API_LEADERBOARD.canSubmit = function() {
    return $gameTemp._inGame && isOnline() && (API_STEAM.loggedIn() || online.dev) && !skipsOnlineRecords();
};

API_LEADERBOARD.push = async function() {
    if (!this.canSubmit()) return false;
    const scores = {};
    for (const [name, value] of this.leaderboards()) {
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) scores[name] = value;
    }
    const stored = this.getData();
    for (const name of Object.keys(scores)) {
        if (!Array.isArray(stored[name])) continue;
        for (const entry of stored[name]) {
            if (entry[0] == onlineId() && scores[name] > entry[2]) entry[2] = scores[name];
        }
    }
    this.setData(stored);
    const result = await serverRequest("leaderboard-submit", { scores });
    return !!result.success;
};

API_LEADERBOARD.pull = async function() {
    const game = $gameVariables;
    const result = isOnline() ? await serverRequest("leaderboard-get") : await lookupRequest("leaderboard-get");
    if (!result.success || !result.boards || typeof result.boards !== "object") throw new Error(result.message || "Could not load leaderboards.");
    if (game !== $gameVariables) return;
    const stored = {};
    for (const [name] of this.leaderboards()) {
        const entries = Array.isArray(result.boards[name]) ? result.boards[name] : [];
        stored[name] = entries.filter(e => Array.isArray(e) && Number.isFinite(e[2])).map(e => [String(e[0]), cleanName(e[1]) || "Player", e[2]]);
    }
    this.setData(stored);
    setGuildTags(result.tags);
};

API_LEADERBOARD.refresh = async function() {
    await this.push();
    await this.pull();
};

setInterval(function() {
    if (typeof $gameTemp !== "undefined" && $gameTemp && API_LEADERBOARD.canSubmit()) API_LEADERBOARD.push();
}, API_LEADERBOARD._interval);

//=============================================================================
// Scene_Title
//=============================================================================

Scene_Title_prototype_start = Scene_Title.prototype.start;
Scene_Title.prototype.start = function() {
    Scene_Title_prototype_start.call(this);
    if (!AP.Leaderboard.InitialAPIPull) {
        API_LEADERBOARD.pull().catch(function() {
            AP.Leaderboard.InitialAPIPull = false;
        });
        AP.Leaderboard.InitialAPIPull = true;
    }
};

Scene_Title_prototype_createCommandWindow = Scene_Title.prototype.createCommandWindow;
Scene_Title.prototype.createCommandWindow = function() {
    Scene_Title_prototype_createCommandWindow.call(this);
    this._commandWindow.setHandler('leaderboard', this.commandLeaderboard.bind(this));
};

Scene_Title.prototype.commandLeaderboard = function() {
    this._commandWindow.close();
    this.startFadeOut(this.fadeSpeed(), false);
    SceneManager.push(Scene_Leaderboard);
};

//=============================================================================
// Scene_File
//=============================================================================

Scene_File_prototype_onSaveSuccess = Scene_File.prototype.onSaveSuccess;
Scene_File.prototype.onSaveSuccess = function() {
    Scene_File_prototype_onSaveSuccess.call(this);
    API_LEADERBOARD.push();
};

//=============================================================================
// Scene_Menu
//=============================================================================

Scene_Menu.prototype.commandLeaderboard = function() {
    SceneManager.push(Scene_Leaderboard);
};

//=============================================================================
// Scene_Leaderboard
//=============================================================================

function Scene_Leaderboard() {
    this.initialize.apply(this, arguments);
}

Scene_Leaderboard.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Leaderboard.prototype.constructor = Scene_Leaderboard;

Scene_Leaderboard.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
};

Scene_Leaderboard.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    this.createWindows();
    if (!$gameTemp._inGame) this.startFadeIn(this.fadeSpeed(), false);
    API_LEADERBOARD.refresh().then(() => {
        if (SceneManager._scene === this) this._leaderboardWindow.refresh();
    }, () => {});
};

Scene_Leaderboard.prototype.createWindows = function() {
    this.createLeaderboardWindow();
    this.createLoginWindow();
};

Scene_Leaderboard.prototype.createLeaderboardWindow = function() {
    this._leaderboardWindow = new Window_Leaderboard();
    this.addWindow(this._leaderboardWindow);
};

Scene_Leaderboard.prototype.createLoginWindow = function() {
    this._loginWindow = new Window_Login();
    this._loginWindow.y = Graphics.boxHeight - this._loginWindow.windowHeight();
    this._loginWindow.setHandler('refresh', this.refreshCommand.bind(this));
    this._loginWindow.setHandler('cancel', this.cancel.bind(this));
    this.addWindow(this._loginWindow);
};

Scene_Leaderboard.prototype.refreshCommand = async function() {
    try {
        await API_LEADERBOARD.refresh();
        AudioManager.playSe({
            "name": "Absorb1",
            "volume": 100,
            "pitch": 100,
            "pan": 0
        });
        this._leaderboardWindow.refresh();
    } catch (error) {
        SoundManager.playBuzzer();
    }
    this._loginWindow.activate();
};

Scene_Leaderboard.prototype.cancel = function() {
    if (!$gameTemp._inGame) this.startFadeOut(this.fadeSpeed(), false);
    this.popScene();
};

//=============================================================================
// Window_Leaderboard
//=============================================================================

function Window_Leaderboard() {
    this.initialize.apply(this, arguments);
}

Window_Leaderboard.prototype = Object.create(Window_Command.prototype);
Window_Leaderboard.prototype.constructor = Window_Leaderboard;

Window_Leaderboard.prototype.initialize = function() {
    Window_Command.prototype.initialize.call(this, 0, 0);
    this.deselect();
    this.deactivate();
};

Window_Leaderboard.prototype.leaderboards = function() {
    let lb = API_LEADERBOARD.leaderboards();
    if ($gameTemp._lbFish) lb = lb.slice(4, 5);
    else if ($gameTemp._lbPotatoes) lb = lb.slice(5);
    else lb = lb.slice(0, 4);
    return lb;
};

Window_Leaderboard.prototype.maxCols = function() {
    return this.leaderboards().length;
};

Window_Leaderboard.prototype.maxRows = function() {
    return (this.windowHeight() / this.lineHeight()) - 1;
};

Window_Leaderboard.prototype.windowWidth = function() {
    return Graphics.boxWidth;
};

Window_Leaderboard.prototype.windowHeight = function() {
    return Graphics.boxHeight - Window_Login.prototype.windowHeight();
};

Window_Leaderboard.prototype.itemTextAlign = function() {
    return 'center';
};

Window_Leaderboard.prototype.makeCommandList = function() {
    for (const lb of this.leaderboards()) {
        this.addCommand(lb[0], '');
        i = 0;
        leaderboard = API_LEADERBOARD.getLeaderboard(lb[0])
        for (i = 0; i < this.maxRows() - 1; i++) {
            if (leaderboard[i]) {
                entry = leaderboard[i];
                if (lb[0] == "Playtime") value = this.formatPlaytime(entry[2]);
                else value = Yanfly.Util.toGroup(entry[2]);
                this.addCommand("#" + (i + 1) + " " + entry[1] + ": " + value, '', true, entry);
            } else {
                this.addCommand("");
            }
        }
    }
};

Window_Leaderboard.prototype.formatPlaytime = function(playtime) {
    var hour = Math.floor(playtime / 60 / 60);
    var min = Math.floor(playtime / 60) % 60;
    var sec = playtime % 60;
    return hour.padZero(2) + ':' + min.padZero(2) + ':' + sec.padZero(2);
};

Window_Leaderboard.prototype.itemRect = function(index) {
    var rect = new Rectangle();
    var maxCols = this.maxCols();
    var maxRows = this.maxRows();
    rect.width = this.itemWidth();
    rect.height = this.itemHeight();
    rect.x = Math.floor(index / maxRows) * (rect.width + this.spacing()) - this._scrollX;
    rect.y = (index % maxRows) * rect.height - this._scrollY;
    return rect;
};

Window_Leaderboard.prototype.drawItem = function(index) {
    var rect = this.itemRectForText(index);
    var align = this.itemTextAlign();
    switch (index % this.maxRows()) {
        case 0:
            this.changeTextColor(this.textColor(28));
            break;
        case 1:
            this.changeTextColor(this.textColor(14));
            break;
        case 2:
            this.changeTextColor(this.textColor(0));
            break;
        case 3:
            this.changeTextColor(this.textColor(20));
            break;
        case 4:
        case 5:
        case 6:
        case 7:
        case 8:
        case 9:
        case 10:
            this.changeTextColor(this.textColor(8));
            break;
        default:
            this.changeTextColor(this.textColor(7));
            break;
    }
    this.changePaintOpacity(this.isCommandEnabled(index));
    var entry = this._list[index].ext;
    var guildTag = entry && typeof guildTagFor === "function" ? guildTagFor(entry[0]) : null;
    if (guildTag && guildTag.text) {
        var tagPrefix = "#" + (index % this.maxRows()) + " ";
        var tagName = String(entry[1]);
        var tagSuffix = this.commandName(index).slice(tagPrefix.length + tagName.length);
        var baseColor = this.contents.textColor;
        var isSelf = API_STEAM.loggedIn() && entry[0] == API_STEAM.userId();
        drawTextSegments(this.contents, [
            { text: tagPrefix, color: baseColor },
            { text: tagName, color: isSelf ? this.textColor(1) : baseColor },
            { text: " ", color: baseColor },
            { text: formatGuildTag(guildTag), color: guildTag.color },
            { text: tagSuffix, color: baseColor }
        ], rect.x, rect.y, rect.width, this.lineHeight(), align);
    } else if (API_STEAM.loggedIn() && entry && entry[0] == API_STEAM.userId()) {
        var text = this.commandName(index);
        var prefix = "#" + (index % this.maxRows()) + " ";
        var name = entry[1];
        var suffix = text.slice(prefix.length + name.length);
        var pw = this.textWidth(prefix);
        var nw = this.textWidth(name);
        var x = rect.x + (rect.width - pw - nw - this.textWidth(suffix)) / 2;
        var color = this.contents.textColor;
        this.drawText(prefix, x, rect.y, rect.width, 'left');
        this.changeTextColor(this.textColor(1));
        this.drawText(name, x + pw, rect.y, rect.width, 'left');
        this.changeTextColor(color);
        this.drawText(suffix, x + pw + nw, rect.y, rect.width, 'left');
    } else {
        this.drawText(this.commandName(index), rect.x, rect.y, rect.width, align);
    }
};

//=============================================================================
// Window_Login
//=============================================================================

function Window_Login() {
    this.initialize.apply(this, arguments);
}

Window_Login.prototype = Object.create(Window_Command.prototype);
Window_Login.prototype.constructor = Window_Login;

Window_Login.prototype.initialize = function() {
    Window_Command.prototype.initialize.call(this, 0, 0);
};

Window_Login.prototype.maxCols = function() {
    return 2;
};

Window_Login.prototype.windowWidth = function() {
    return Graphics.boxWidth;
};

Window_Login.prototype.windowHeight = function () {
    return this.lineHeight() * 2;
};

Window_Login.prototype.itemTextAlign = function() {
    return 'center';
};

Window_Login.prototype.makeCommandList = function() {
    this.addCommand(this.loginText(), 'login', false);
    this.addCommand("Refresh", 'refresh');
};

Window_Login.prototype.loginText = function() {
    return API_STEAM.loggedIn() ? "Logged in as " + API_STEAM.username() : "No Steam account detected";
};

Window_Login.prototype.drawItem = function(index) {
    var rect = this.itemRectForText(index);
    var align = this.itemTextAlign();
    var text = this.commandName(index);
    this.resetTextColor();
    this.changePaintOpacity(this.isCommandEnabled(index));
    if (index === 0 && API_STEAM.loggedIn()) {
        var prefix = "Logged in as ";
        var name = API_STEAM.username();
        var pw = this.textWidth(prefix);
        var x = rect.x + (rect.width - pw - this.textWidth(name)) / 2;
        this.drawText(prefix, x, rect.y, rect.width, 'left');
        this.changeTextColor(this.textColor(1));
        this.drawText(name, x + pw, rect.y, rect.width, 'left');
    } else {
        this.drawText(text, rect.x, rect.y, rect.width, align);
    }
};

//=============================================================================
// End
//=============================================================================