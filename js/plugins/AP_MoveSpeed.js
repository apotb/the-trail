//=============================================================================
// AP_MoveSpeed.js
//=============================================================================

/*:
 * @plugindesc Party movement speed from the leader's equipment and state notetags.
 * The bonus applies only while the player is moving manually.
 * @author AP
 *
 * @help
 * Equipment and state notetag:
 *   <Move Speed: +0.05>
 *   <Move Speed: -0.10>
 *
 * The value is added to RPG Maker move speed. Default walking speed is 4.
 * Only the party leader's equipped items and current states contribute.
 * Passive states are included while their conditions are met.
 *
 * The bonus applies during keyboard and mouse movement.
 * Cutscenes, forced move routes, vehicles, stealth, and slippery tiles
 * keep their normal speeds.
 *
 * Walking speed in meters/second treats 1 tile as 1 meter:
 *   60 * 2^speed / 256
 *
 * Equip compare shows walking m/s only, rounded to hundredths.
 * Dash, Always Dash, vehicles, stealth, and slippery speed are excluded.
 */

(function() {
    'use strict';

    var BASE_WALK_SPEED = 4;
    var TILES_PER_SECOND_AT_SPEED_0 = 60 / 256;
    var MOVE_SPEED_TAG = /<Move Speed:\s*([+-]?\d*\.?\d+)\s*>/gi;

    function parseMoveSpeedNote(item) {
        if (!item) return 0;
        var note = item.note || '';
        var bonus = 0;
        var found = false;
        var match;
        MOVE_SPEED_TAG.lastIndex = 0;
        while ((match = MOVE_SPEED_TAG.exec(note))) {
            found = true;
            var value = parseFloat(match[1]);
            if (!isNaN(value)) bonus += value;
        }
        if (!found && item.meta && item.meta['Move Speed'] != null) {
            var metaValue = parseFloat(item.meta['Move Speed']);
            if (!isNaN(metaValue)) bonus += metaValue;
        }
        return bonus;
    }

    function tilesPerSecond(speed) {
        return TILES_PER_SECOND_AT_SPEED_0 * Math.pow(2, speed);
    }

    function roundHundredths(value) {
        return Math.round(Number(value) * 100) / 100;
    }

    function formatHundredths(value) {
        return roundHundredths(value).toFixed(2);
    }

    function isMoveSpeedParam(paramId) {
        return typeof SRD !== 'undefined' && SRD.EquipCompareUpgrade &&
            SRD.EquipCompareUpgrade.names[paramId] === 'Move Speed';
    }

    function realPartyLeader() {
        if (!$gameParty) return null;
        return _Game_Party_leader ? _Game_Party_leader.call($gameParty) : $gameParty.leader();
    }

    function isLeaderCompareActor(actor) {
        var leader = realPartyLeader();
        return !!(actor && leader && actor !== leader &&
            actor.actorId && actor.actorId() === leader.actorId());
    }

    function withLeaderCompareActor(actor, callback) {
        if (!isLeaderCompareActor(actor)) return callback();
        var previous = $gameParty._moveSpeedCompareActor;
        $gameParty._moveSpeedCompareActor = actor;
        actor._passiveStatesRaw = undefined;
        actor._moveSpeedTerrainTag = undefined;
        try {
            return callback();
        } finally {
            $gameParty._moveSpeedCompareActor = previous;
            actor._passiveStatesRaw = undefined;
        }
    }

    function registerCompareStat() {
        var compare = typeof SRD !== 'undefined' && SRD.EquipCompareUpgrade;
        if (!compare || !compare.names) return;
        if (compare.names.indexOf('Move Speed') >= 0) return;
        var index = compare.names.length;
        compare.names[index] = 'Move Speed';
        compare.evals[index] = '$gameParty.moveSpeedMps(actor)';
        compare.tags[index] = 'val m/s';
        compare.forms[index] = 'val m/s';
        compare.reves[index] = false;
        compare.cates[index] = 'Other';
        compare.extrs[index] = 0;
    }

    registerCompareStat();

    Game_Actor.prototype.refreshMoveSpeedPassives = function() {
        var terrainTag = $gamePlayer ? $gamePlayer.terrainTag() : 0;
        if (this._moveSpeedTerrainTag !== terrainTag) {
            this._moveSpeedTerrainTag = terrainTag;
            this._passiveStatesRaw = undefined;
        }
    };

    Game_Actor.prototype.moveSpeedBonus = function() {
        var actor = this;
        return withLeaderCompareActor(actor, function() {
            var bonus = 0;
            var seenStates = {};
            actor.refreshMoveSpeedPassives();
            actor.equips().forEach(function(item) {
                bonus += parseMoveSpeedNote(item);
            });
            actor.states().forEach(function(state) {
                if (!state || seenStates[state.id]) return;
                seenStates[state.id] = true;
                bonus += parseMoveSpeedNote(state);
            });
            return Math.round(bonus * 10000) / 10000;
        });
    };

    var _Game_Party_leader = Game_Party.prototype.leader;
    Game_Party.prototype.leader = function() {
        if (this._moveSpeedCompareActor) return this._moveSpeedCompareActor;
        return _Game_Party_leader.call(this);
    };

    Game_Party.prototype.leaderMoveSpeedBonus = function() {
        var leader = realPartyLeader();
        return leader ? leader.moveSpeedBonus() : 0;
    };

    Game_Party.prototype.compareMoveSpeedBonus = function(actor) {
        var leader = realPartyLeader();
        if (!leader) return 0;
        if (actor && actor.actorId() === leader.actorId()) {
            return actor.moveSpeedBonus();
        }
        return leader.moveSpeedBonus();
    };

    Game_Party.prototype.moveSpeedMps = function(actor) {
        var bonus = actor ? this.compareMoveSpeedBonus(actor) : this.leaderMoveSpeedBonus();
        return roundHundredths(tilesPerSecond(BASE_WALK_SPEED + bonus));
    };

    Game_Party.prototype.compareMoveSpeedMpsDiff = function(newActor, currentActor) {
        return roundHundredths(this.moveSpeedMps(newActor) - this.moveSpeedMps(currentActor));
    };

    Game_Player.prototype.canApplyMoveSpeedBonus = function() {
        if (this.isInVehicle()) return false;
        if (this._vehicleGettingOn || this._vehicleGettingOff) return false;
        if (this.isMoveRouteForcing()) return false;
        if ($gameMap && $gameMap.isEventRunning()) return false;
        if (this.isStealthMode && this.isStealthMode()) return false;
        if (this.onSlipperyFloor && this.onSlipperyFloor()) return false;
        return true;
    };

    var _Game_Player_realMoveSpeed = Game_Player.prototype.realMoveSpeed;
    Game_Player.prototype.realMoveSpeed = function() {
        var speed = _Game_Player_realMoveSpeed
            ? _Game_Player_realMoveSpeed.call(this)
            : Game_CharacterBase.prototype.realMoveSpeed.call(this);
        if (this.canApplyMoveSpeedBonus()) {
            speed += $gameParty.leaderMoveSpeedBonus();
        }
        return speed;
    };

    var _Window_EquipStatus_drawParamName = Window_EquipStatus.prototype.drawParamName;
    Window_EquipStatus.prototype.drawParamName = function(x, y, paramId) {
        if (isMoveSpeedParam(paramId)) {
            this.changeTextColor(this.systemColor());
            this.drawText(SRD.EquipCompareUpgrade.names[paramId], x, y, this.width - 230);
            return;
        }
        _Window_EquipStatus_drawParamName.call(this, x, y, paramId);
    };

    var _Window_EquipStatus_drawCurrentParam = Window_EquipStatus.prototype.drawCurrentParam;
    Window_EquipStatus.prototype.drawCurrentParam = function(x, y, paramId) {
        if (isMoveSpeedParam(paramId)) {
            this.resetTextColor();
            var param = $gameParty.moveSpeedMps(this._actor);
            var result = SRD.EquipCompareUpgrade.forms[paramId].replace(/val/, formatHundredths(param));
            this.drawText(result, x + this.width - 212, y, 88, 'right');
            return;
        }
        _Window_EquipStatus_drawCurrentParam.call(this, x, y, paramId);
    };

    var _Window_EquipStatus_drawNewParam = Window_EquipStatus.prototype.drawNewParam;
    Window_EquipStatus.prototype.drawNewParam = function(x, y, paramId) {
        if (isMoveSpeedParam(paramId)) {
            var newValue = $gameParty.moveSpeedMps(this._tempActor);
            var diffvalue = $gameParty.compareMoveSpeedMpsDiff(this._tempActor, this._actor);
            var result = SRD.EquipCompareUpgrade.forms[paramId].replace(/val/, formatHundredths(newValue));
            this.changeTextColor(this.paramchangeTextColor(diffvalue, paramId));
            this.drawText(result, x + this.width - 100, y, 88, 'right');
            return;
        }
        _Window_EquipStatus_drawNewParam.call(this, x, y, paramId);
    };

    if (typeof Window_StatCompare !== 'undefined') {
        var _Window_StatCompare_showStat = Window_StatCompare.prototype.showStat;
        Window_StatCompare.prototype.showStat = function(paramId, diffvalue) {
            if (isMoveSpeedParam(paramId) && this._actor && this._tempActor) {
                diffvalue = $gameParty.compareMoveSpeedMpsDiff(this._tempActor, this._actor);
            }
            return _Window_StatCompare_showStat.call(this, paramId, diffvalue);
        };

        var _Window_StatCompare_drawCurrentParam = Window_StatCompare.prototype.drawCurrentParam;
        Window_StatCompare.prototype.drawCurrentParam = function(x, y, paramId) {
            if (isMoveSpeedParam(paramId)) {
                this.resetTextColor();
                var param = $gameParty.moveSpeedMps(this._actor);
                var result = SRD.EquipCompareUpgrade.forms[paramId].replace(/val/, formatHundredths(param));
                this.drawText(result, x, y + this.lineHeight(), this.contents.width / 5, 'center');
                return;
            }
            _Window_StatCompare_drawCurrentParam.call(this, x, y, paramId);
        };

        var _Window_StatCompare_drawNewParam = Window_StatCompare.prototype.drawNewParam;
        Window_StatCompare.prototype.drawNewParam = function(x, y, paramId) {
            if (isMoveSpeedParam(paramId)) {
                var newValue = $gameParty.moveSpeedMps(this._tempActor);
                var diffvalue = $gameParty.compareMoveSpeedMpsDiff(this._tempActor, this._actor);
                var result = SRD.EquipCompareUpgrade.forms[paramId].replace(/val/, formatHundredths(newValue));
                this.changeTextColor(this.textColor(diffvalue == 0 ? 7 : 14));
                this.drawText(result, x, y + this.lineHeight() * 3, this.contents.width / 5, 'center');
                return;
            }
            _Window_StatCompare_drawNewParam.call(this, x, y, paramId);
        };

        var _Window_StatCompare_drawParamDifference = Window_StatCompare.prototype.drawParamDifference;
        Window_StatCompare.prototype.drawParamDifference = function(x, y, paramId) {
            if (isMoveSpeedParam(paramId)) {
                var diffvalue = $gameParty.compareMoveSpeedMpsDiff(this._tempActor, this._actor);
                if (diffvalue === 0) return;
                this.changeTextColor(this.paramchangeTextColor(diffvalue, paramId));
                var text = formatHundredths(diffvalue) + SRD.EquipCompareUpgrade.forms[paramId].replace(/val/, '');
                if (diffvalue > 0) {
                    text = ' (+' + text + ')';
                } else {
                    text = ' (' + text + ')';
                }
                this.drawText(text, x, y + this.lineHeight() * 2, this.contents.width / 5, 'center');
                return;
            }
            _Window_StatCompare_drawParamDifference.call(this, x, y, paramId);
        };
    }
})();
