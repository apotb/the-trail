Game_System.prototype.autosaveInterval = function() {
  return [0, 1, 2, 3, 5, 10, 15, 30];
};

Game_System.prototype.getAutosaveInterval = function() {
  return this.autosaveInterval()[ConfigManager.autosaveInterval];
};

Game_System.prototype.setAutosaveInterval = function(minutes) {
  this._autosaveTarget = Date.now() + minutes * 60000;
};

Game_System.prototype.forceAutosave = function() {
  this._forceAutosave = true;
};

___Window_Options__prototype__statusText___ = Window_Options.prototype.statusText;
Window_Options.prototype.statusText = function(index) {
  var symbol = this.commandSymbol(index);
  var value = this.getConfigValue(symbol);
  if (symbol === 'autosaveInterval') {
    if (value == 0) return 'Never';
    return $gameSystem.autosaveInterval()[value] + ' minute' + (value > 1 ? 's' : '');
  } else {
    return ___Window_Options__prototype__statusText___.call(this, index);
  }
};

___Window_Options__prototype__changeValue___ = Window_Options.prototype.changeValue;
Window_Options.prototype.changeValue = function(symbol, value) {
  ___Window_Options__prototype__changeValue___.call(this, symbol, value);
  if (symbol === 'autosaveInterval') {
    $gameSystem.setAutosaveInterval($gameSystem.getAutosaveInterval());
  }
};

(function() {
  var _save = DataManager.saveGameWithoutRescue;
  var _menuSaveEnabled = Window_MenuCommand.prototype.isSaveEnabled;
  var worker;

  function autosaveBusy() {
    return $gameTemp._saving || !!($gameScreen && $gameScreen.picture(16));
  }

  Window_MenuCommand.prototype.isSaveEnabled = function() {
    return !autosaveBusy() && _menuSaveEnabled.call(this);
  };

  var _push = SceneManager.push;
  SceneManager.push = function(sceneClass) {
    if (sceneClass === Scene_Save && autosaveBusy()) return;
    _push.call(this, sceneClass);
  };

  DataManager.saveGameWithoutRescue = function(savefileId) {
    if (savefileId !== this.maxSavefiles() || !StorageManager.isLocalMode()) {
      return _save.call(this, savefileId);
    }
    if ($gameTemp._saving) return true;

    var json = JsonEx.stringify(this.makeSaveContents());
    var info = this.makeSavefileInfo();
    var fs = require('fs');
    var file = StorageManager.localFilePath(savefileId);
    $gameTemp._saving = true;

    function finish(data) {
      fs.writeFile(file + '.tmp', data, function(err) {
        if (err) {
          console.error(err);
          $gameTemp._saving = false;
          return;
        }
        fs.copyFile(file + '.tmp', file, function(err2) {
          if (!err2) {
            var globalInfo = DataManager.loadGlobalInfo() || [];
            globalInfo[savefileId] = info;
            DataManager.saveGlobalInfo(globalInfo);
            if ($gameTemp._inGame) DataManager.saveFileIcon(savefileId);
          } else console.error(err2);
          $gameTemp._saving = false;
        });
      });
    }

    try {
      worker = worker || new Worker('js/autosaveWorker.js');
      worker.onmessage = function(e) { finish(e.data); };
      worker.onerror = function() { finish(LZString.compressToBase64(json)); };
      worker.postMessage(json);
    } catch (e) {
      finish(LZString.compressToBase64(json));
    }
    return true;
  };
})();
