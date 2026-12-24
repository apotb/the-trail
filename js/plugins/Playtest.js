battle = function(troop) {
    if (!SceneManager._scene instanceof Scene_Map) return console.error("NOT ON MAP");
    BattleManager.setup(troop, true, true);
    $gamePlayer.makeEncounterCount();
    SceneManager.push(Scene_Battle);
};

resetItems = function() {
    $dataWeapons.concat($dataArmors).filter(i => i && i.id > Yanfly.Param.ItemStartingId).forEach(i => ItemManager.effectIUSResetStat(i, 'FULL'));
};

allItems = function() {
    $dataItems.filter(item => item && item.name !== '' && !DataManager.isIndependent(item)).forEach(item => $gameParty.gainItem(item, 9999));
};

allEquips = function() {
    $dataWeapons.concat($dataArmors).filter(i => i && i.id < Yanfly.Param.ItemStartingId).forEach(i => $gameParty.gainItem(i, 1));
};

all = function() {
    allItems();
    allEquips();
};

scene = function() {
    return SceneManager._scene;
};

item = function(name, amount=1) {
    $gameParty.gainItem($dataItems[Yanfly.ItemIdRef[name]], amount);
};

weapon = function(name, amount=1) {
    $gameParty.gainItem($dataWeapons[Yanfly.WeaponIdRef[name]], amount);
};

armor = function(name, amount=1) {
    $gameParty.gainItem($dataArmors[Yanfly.ArmorIdRef[name]], amount);
};

(function() {
    var _SceneManager_updateMain = SceneManager.updateMain;
    var tabWasPressed = false;
    SceneManager.updateMain = function() {
        _SceneManager_updateMain.apply(this, arguments);
        updatePlaytestSpeedToggle();
    };

    function updatePlaytestSpeedToggle() {
        var tabPressed = Input.isPressed('tab');
        var tabTriggered = tabPressed && !tabWasPressed;
        tabWasPressed = tabPressed;

        if (!$gameTemp || !$gameTemp.isPlaytest()) return;
        if (typeof DebugManager === 'undefined') return;
        if (!tabTriggered) return;
        if (isTabUsedByScene()) return;

        DebugManager.gameSpeed = DebugManager.gameSpeed === 2 ? 1 : 2;
        syncPlaytestSpeedControl();
    }

    function isTabUsedByScene() {
        var scene = SceneManager._scene;
        return scene instanceof Scene_Shop ||
            scene instanceof Scene_Equip ||
            (typeof Scene_Synthesis !== 'undefined' && scene instanceof Scene_Synthesis);
    }

    function syncPlaytestSpeedControl() {
        if (typeof MakerManager === 'undefined' || !MakerManager.document) return;
        var speedSelect = MakerManager.document.getElementById('gameSpd');
        if (speedSelect) speedSelect.value = String(DebugManager.gameSpeed);
    }
})();