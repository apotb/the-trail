/*:
 * @plugindesc Runtime-only Super Tools Engine for release builds.
 * @author SumRndmDde
 *
 * @help
 * Loads data/Windows.json layouts and provides what SRD_HUDMaker needs.
 * The editor and debug tools are not included.
 */

var SRD = SRD || {};
SRD.SuperToolsEngine = SRD.SuperToolsEngine || {};
SRD.NotetagGetters = SRD.NotetagGetters || [];

var Imported = Imported || {};
Imported["SumRndmDde Super Tools Engine"] = 1.31;

var $dataWindows = {};

function MakerManager() {
	throw new Error('MakerManager is a static class!');
}

function DebugManager() {
	throw new Error('DebugManager is a static class!');
}

MakerManager.window = null;
MakerManager.onFinish = function() {};
MakerManager.assignWindow = function() {};
MakerManager.getLauncherButtonsRaw = function() { return []; };
DebugManager.gameSpeed = 1;

(function(_) {

"use strict";

_.isPlaytest = false;

DataManager._testExceptions = ["Windows.json"];

DataManager._databaseFiles.push({name: '$dataWindows', src: "Windows.json"});

if(!SRD.DataManager_isDatabaseLoaded) {

SRD.notetagsLoaded = false;
SRD.DataManager_isDatabaseLoaded = DataManager.isDatabaseLoaded;
DataManager.isDatabaseLoaded = function() {
	if(!SRD.DataManager_isDatabaseLoaded.apply(this, arguments)) return false;
	if(!SRD.notetagsLoaded) {
		SRD.NotetagGetters.forEach(function(func) {
			func.call(this);
		}, this);
		SRD.notetagsLoaded = true;
	}
	return true;
};

}

_.DataManager_loadDataFile = DataManager.loadDataFile;
DataManager.loadDataFile = function(name, src) {
	if(src.substring(0, 5) === 'Test_') {
		const oriSrc = src.substring(5);
		if(this._testExceptions.contains(oriSrc)) {
			src = oriSrc;
		}
	}
	_.DataManager_loadDataFile.call(this, name, src);
};

//-----------------------------------------------------------------------------
// SceneManager
//-----------------------------------------------------------------------------

_.SceneManager_onSceneStart = SceneManager.onSceneStart;
SceneManager.onSceneStart = function() {
	_.SceneManager_onSceneStart.apply(this, arguments);
	this._scene.initCustomWindowPositions();
};

//-----------------------------------------------------------------------------
// Scene_Base
//-----------------------------------------------------------------------------

_.Scene_Base_initialize = Scene_Base.prototype.initialize;
Scene_Base.prototype.initialize = function() {
	_.Scene_Base_initialize.apply(this, arguments);
	this.windowIds = {};
};

Scene_Base.prototype.initCustomWindowPositions = function() {
	if(!$dataWindows[this.constructor.name]) return;
	const children = this._windowLayer.children;
	if(!children) return;
	for(let i = 0; i < children.length; i++) {
		const win = children[i];
		if(win && $dataWindows[this.constructor.name][win.getWindowCode()]) {
			const info = $dataWindows[this.constructor.name][win.getWindowCode()];
			const errorText = 'Error with ' + this.constructor.name + '\'s ' + win.getWindowCode();
			if(info.x !== undefined) win.x = info.x;
			if(info.y !== undefined) win.y = info.y;
			if(info.opacity !== undefined) {
				try {
					win.opacity = eval(info.opacity);
				} catch(e) {
					console.log(errorText + ' opacity input.\n' + e);
				}
			}
			if(info.width !== undefined) {
				try {
					win.width = eval(info.width);
				} catch(e) {
					console.log(errorText + ' width input.\n' + e);
				}
			}
			if(info.height !== undefined) {
				try {
					win.height = eval(info.height);
				} catch(e) {
					console.log(errorText + ' height input.\n' + e);
				}
			}
			if(info.rows !== undefined) {
				const errorCatch = win.numVisibleRows();
				win.numVisibleRows = function() {
					try {
						return eval(info.rows);
					} catch(e) {
						console.log(errorText + ' rows input.\n' + e);
						return errorCatch;
					}
				};
			}
			if(info.cols !== undefined) {
				const errorCatch = win.maxCols();
				win.maxCols = function() {
					try {
						return eval(info.cols);
					} catch(e) {
						console.log(errorText + ' cols input.\n' + e);
						return errorCatch;
					}
				};
			}
			if(info.lineHeight !== undefined) {
				const errorCatch = win.lineHeight();
				win.lineHeight = function() {
					try {
						return eval(info.lineHeight);
					} catch(e) {
						console.log(errorText + ' line height input.\n' + e);
						return errorCatch;
					}
				};
			}
			if(info.align !== undefined) {
				win.itemTextAlign = function() {
					return info.align;
				};
			}
			if(win._ste_isCommand) {
				win.height = win.windowHeight();
			}
			if(win.createContents) win.createContents();
			if(win.refresh) {
				try {
					win.refresh();
				} catch(e) {
					console.log(e);
				}
			}
			if(win._refreshAllParts) win._refreshAllParts();
			if(win.updateCursor) win.updateCursor();
		}
	}
};

//-----------------------------------------------------------------------------
// Scene_ItemBase
//-----------------------------------------------------------------------------

_.Scene_ItemBase_showSubWindow = Scene_ItemBase.prototype.showSubWindow;
Scene_ItemBase.prototype.showSubWindow = function(window) {
	let tempX = window.x;
    _.Scene_ItemBase_showSubWindow.apply(this, arguments);
    if($dataWindows[this.constructor.name] && $dataWindows[this.constructor.name][window.getWindowCode()]) {
		window.x = tempX;
	}
};

//-----------------------------------------------------------------------------
// Scene_Battle
//-----------------------------------------------------------------------------

_.Scene_Battle_updateWindowPositions = Scene_Battle.prototype.updateWindowPositions;
Scene_Battle.prototype.updateWindowPositions = function() {
	if(this.disableWindowPositionUpdates()) return;
    _.Scene_Battle_updateWindowPositions.apply(this, arguments);
};

Scene_Battle.prototype.disableWindowPositionUpdates = function() {
	return !!($dataWindows["Scene_Battle"] && $dataWindows["Scene_Battle"]["Window_BattleStatus"]);
};

//-----------------------------------------------------------------------------
// Window_Base
//-----------------------------------------------------------------------------

_.Window_Base_initialize = Window_Base.prototype.initialize;
Window_Base.prototype.initialize = function(x, y, width, height) {
	_.Window_Base_initialize.apply(this, arguments);
	this.initWindowId();
};

Window_Base.prototype.initWindowId = function() {
	const scene = SceneManager._scene;
	const cnstr = this.constructor.name;
	if(scene.windowIds[cnstr] === undefined) scene.windowIds[cnstr] = 1;
	else scene.windowIds[cnstr] += 1;
	this._menuEditorId = scene.windowIds[cnstr];
};

Window_Base.prototype.getWindowCode = function() {
	let result = this.constructor.name;
	if(this._menuEditorId > 1) result += " " + this._menuEditorId;
	return result;
};

//-----------------------------------------------------------------------------
// Window_Command
//-----------------------------------------------------------------------------

_.Window_Command_initialize = Window_Command.prototype.initialize;
Window_Command.prototype.initialize = function(x, y) {
	_.Window_Command_initialize.apply(this, arguments);
	this._ste_isCommand = true;
};

})(SRD.SuperToolsEngine);
