//=============================================================================
// AP_Bestiary.js
//=============================================================================

/*:
 * @plugindesc Bestiary for The Trail. Tracks seen/defeated enemies, obtained
 * drops, and shows a collection-style enemy book.
 * @author AP
 *
 * @help
 * Open with SceneManager.push(Scene_Bestiary) or
 * Scene_Menu.prototype.commandBestiary.
 *
 * Enemy notetags:
 *   <Bestiary Hide>
 *   <Bestiary Order: n>
 *   <Bestiary Location: Telluria Field>
 *   <Bestiary Lore: One flavor sentence.>
 *   <Bestiary Name: Terry>
 *   <Bestiary Color: 18>
 *   <Bestiary Color: red>
 *   <Bestiary Kills: 5>
 *   <Bestiary Drop Rate: Dragon Scale Helmet: 50%>
 *   <Bestiary Drop Rate: Green Mage Crystal: Eval $gameSwitches.value(45) ? 0.05 : 1>
 *   <Bestiary Drop Rate: Fido's Collar: Live>
 *   <Bestiary Drop Rate: Origin Crystal: ??%>
 *   <Bestiary Hide Zero Drop: Fido's Collar>
 *
 * Bestiary Drop Rate only changes the rate shown for a conditional drop.
 * A number is a percentage; an Eval must return a 0-1 rate and can use
 * user, enemy, a, s, and v. Live keeps the current in-game rate.
 * ??% hides the rate and shows ??% instead.
 * Hide Zero Drop omits a Live or Eval conditional drop while its rate is 0%.
 * Bestiary Kills is how many defeats reveal the full entry. Missing or
 * invalid values default to 1.
 *
 * Console:
 *   Bestiary.markAllSeen()
 *   Bestiary.markAllDefeated()
 */

var Imported = Imported || {};
Imported.AP_Bestiary = true;

var Bestiary = Bestiary || {};

if (DataManager && DataManager._databaseFiles) {
    DataManager._databaseFiles.push({
        name: '$dataBestiaryImmuneStates',
        src: 'BestiaryImmuneStates.json'
    });
}

Bestiary._blackIcons = {};
Bestiary._dummyEnemies = {};

Bestiary.ensureData = function() {
    if (!$gameSystem) return;
    $gameSystem._bestiarySeen = $gameSystem._bestiarySeen || [];
    $gameSystem._bestiaryDefeated = $gameSystem._bestiaryDefeated || [];
    $gameSystem._bestiaryKills = $gameSystem._bestiaryKills || {};
    $gameSystem._bestiaryItems = $gameSystem._bestiaryItems || [];
    $gameSystem._bestiaryWeapons = $gameSystem._bestiaryWeapons || [];
    $gameSystem._bestiaryArmors = $gameSystem._bestiaryArmors || [];
    if (!$gameSystem._bestiaryViewedSeen) {
        $gameSystem._bestiaryViewedSeen = $gameSystem._bestiarySeen.slice();
    }
    if ($gameSystem._bestiaryLastFocusId == null) {
        this.migrateFocusFromViewedSeen();
    }
    if ($gameSystem._bestiaryFocusPending == null) {
        $gameSystem._bestiaryFocusPending = false;
    }
    if ($gameSystem._bestiaryLastEnemyId == null) {
        $gameSystem._bestiaryLastEnemyId = 0;
    }
};

Bestiary.migrateFocusFromViewedSeen = function() {
    var viewed = $gameSystem._bestiaryViewedSeen || [];
    var lastUnseen = 0;
    for (var s = $gameSystem._bestiarySeen.length - 1; s >= 0; s--) {
        var id = $gameSystem._bestiarySeen[s];
        if (!viewed.contains(id)) {
            lastUnseen = id;
            break;
        }
    }
    var lastSeen = $gameSystem._bestiarySeen[$gameSystem._bestiarySeen.length - 1] || 0;
    $gameSystem._bestiaryLastFocusId = lastUnseen || lastSeen;
    $gameSystem._bestiaryFocusPending = !!lastUnseen;
};

Bestiary.metaText = function(enemy, key) {
    if (!enemy || !enemy.meta || enemy.meta[key] == null || enemy.meta[key] === true) return '';
    return String(enemy.meta[key]).trim();
};

Bestiary.isHidden = function(enemy) {
    return !!(enemy && enemy.meta && enemy.meta['Bestiary Hide']);
};

Bestiary.orderValue = function(enemy) {
    var text = this.metaText(enemy, 'Bestiary Order');
    if (text === '') return enemy.id;
    var value = parseFloat(text);
    return isNaN(value) ? enemy.id : value;
};

Bestiary.roster = function() {
    if (!$dataEnemies) return [];
    return $dataEnemies.filter(function(enemy) {
        return enemy && !Bestiary.isHidden(enemy);
    }).sort(function(a, b) {
        var order = Bestiary.orderValue(a) - Bestiary.orderValue(b);
        return order !== 0 ? order : a.id - b.id;
    });
};

Bestiary.visibleRoster = function() {
    var roster = this.roster();
    var furthest = -1;
    for (var i = 0; i < roster.length; i++) {
        if (this.isSeen(roster[i].id)) furthest = i;
    }
    return furthest < 0 ? [] : roster.slice(0, furthest + 1);
};

Bestiary.indexOfEnemy = function(enemyId) {
    if (!enemyId) return -1;
    var roster = this.visibleRoster();
    for (var i = 0; i < roster.length; i++) {
        if (roster[i].id === enemyId) return i;
    }
    return -1;
};

Bestiary.setFocus = function(enemyId) {
    var enemy = $dataEnemies && $dataEnemies[enemyId];
    if (!enemy || this.isHidden(enemy)) return;
    this.ensureData();
    $gameSystem._bestiaryLastFocusId = enemyId;
    $gameSystem._bestiaryFocusPending = true;
};

Bestiary.openIndex = function() {
    this.ensureData();
    var roster = this.visibleRoster();
    if (!roster.length) return -1;
    if ($gameSystem._bestiaryFocusPending) {
        var focusIndex = this.indexOfEnemy($gameSystem._bestiaryLastFocusId);
        if (focusIndex >= 0) return focusIndex;
    }
    var lastIndex = this.indexOfEnemy($gameSystem._bestiaryLastEnemyId);
    return lastIndex >= 0 ? lastIndex : 0;
};

Bestiary.markViewed = function() {
    this.ensureData();
    $gameSystem._bestiaryViewedSeen = $gameSystem._bestiarySeen.slice();
    $gameSystem._bestiaryFocusPending = false;
};

Bestiary.rememberEnemy = function(enemyId) {
    this.ensureData();
    $gameSystem._bestiaryLastEnemyId = enemyId || 0;
};

Bestiary.isSeen = function(enemyId) {
    this.ensureData();
    return $gameSystem._bestiarySeen.contains(enemyId);
};

Bestiary.isDefeated = function(enemyId) {
    this.ensureData();
    return $gameSystem._bestiaryDefeated.contains(enemyId);
};

Bestiary.kills = function(enemyId) {
    this.ensureData();
    var count = $gameSystem._bestiaryKills[enemyId] || 0;
    if (!count && this.isDefeated(enemyId)) return 1;
    return count;
};

Bestiary.killsNeeded = function(enemy) {
    var text = this.metaText(enemy, 'Bestiary Kills');
    if (text === '') return 1;
    var value = parseInt(text, 10);
    if (isNaN(value) || value < 1) return 1;
    return value;
};

Bestiary.isRevealed = function(enemyId) {
    var enemy = $dataEnemies && $dataEnemies[enemyId];
    if (!enemy) return false;
    return this.kills(enemyId) >= this.killsNeeded(enemy);
};

Bestiary.revealHint = function(enemy) {
    var remaining = enemy ? Math.max(0, this.killsNeeded(enemy) - this.kills(enemy.id)) : 1;
    var noun = remaining === 1 ? 'kill' : 'kills';
    return 'Requires ' + remaining + ' more ' + noun + ' to fill entry.';
};

Bestiary.defeatedCount = function() {
    this.ensureData();
    return this.roster().filter(function(enemy) {
        return Bestiary.isDefeated(enemy.id);
    }).length;
};

Bestiary.completionRate = function() {
    var total = this.roster().length;
    if (!total) return 0;
    return Math.floor((this.defeatedCount() / total) * 100);
};

Bestiary.markSeen = function(enemyId) {
    if (!enemyId || !$dataEnemies[enemyId]) return;
    this.ensureData();
    if (!$gameSystem._bestiarySeen.contains(enemyId)) {
        $gameSystem._bestiarySeen.push(enemyId);
        this.setFocus(enemyId);
    }
};

Bestiary.markDefeated = function(enemyId) {
    if (!enemyId || !$dataEnemies[enemyId]) return;
    this.ensureData();
    var wasRevealed = this.isRevealed(enemyId);
    this.markSeen(enemyId);
    if (!$gameSystem._bestiaryDefeated.contains(enemyId)) {
        $gameSystem._bestiaryDefeated.push(enemyId);
    }
    $gameSystem._bestiaryKills[enemyId] = ($gameSystem._bestiaryKills[enemyId] || 0) + 1;
    if (!wasRevealed && this.isRevealed(enemyId)) {
        this.setFocus(enemyId);
    }
    this.updateSteam();
};

Bestiary.eachEnemy = function(callback) {
    if (!$dataEnemies) return;
    for (var i = 1; i < $dataEnemies.length; i++) {
        if ($dataEnemies[i]) callback($dataEnemies[i]);
    }
};

Bestiary.refreshOpenScene = function() {
    var scene = SceneManager._scene;
    if (!(scene instanceof Scene_Bestiary)) return;
    if (scene._listWindow) {
        var index = scene._listWindow.index();
        scene._listWindow.refresh();
        if (scene._listWindow.maxItems() > 0) {
            scene._listWindow.select(Math.min(Math.max(index, 0), scene._listWindow.maxItems() - 1));
        }
    }
    scene.refreshDetail();
};

Bestiary.markAllSeen = function() {
    if (!$gameSystem) return;
    this.ensureData();
    this.eachEnemy(function(enemy) {
        Bestiary.markSeen(enemy.id);
    });
    this.refreshOpenScene();
};

Bestiary.markAllDefeated = function() {
    if (!$gameSystem) return;
    this.ensureData();
    this.eachEnemy(function(enemy) {
        var wasRevealed = Bestiary.isRevealed(enemy.id);
        Bestiary.markSeen(enemy.id);
        if (!$gameSystem._bestiaryDefeated.contains(enemy.id)) {
            $gameSystem._bestiaryDefeated.push(enemy.id);
        }
        var needed = Bestiary.killsNeeded(enemy);
        if (($gameSystem._bestiaryKills[enemy.id] || 0) < needed) {
            $gameSystem._bestiaryKills[enemy.id] = needed;
        }
        if (!wasRevealed && Bestiary.isRevealed(enemy.id)) {
            Bestiary.setFocus(enemy.id);
        }
    });
    this.updateSteam();
    this.refreshOpenScene();
};

Bestiary.updateSteam = function() {
    this.ensureData();
    if (window.OrangeGreenworks && OrangeGreenworks.setStat) {
        OrangeGreenworks.setStat('bestiaryCompletion', this.completionRate());
    }
};

Bestiary.baseItem = function(item) {
    if (!item) return null;
    if (DataManager.getBaseItem) return DataManager.getBaseItem(item) || item;
    return item;
};

Bestiary.markObtained = function(item) {
    item = this.baseItem(item);
    if (!item) return;
    this.ensureData();
    var list;
    if (DataManager.isItem(item)) list = $gameSystem._bestiaryItems;
    else if (DataManager.isWeapon(item)) list = $gameSystem._bestiaryWeapons;
    else if (DataManager.isArmor(item)) list = $gameSystem._bestiaryArmors;
    else return;
    if (!list.contains(item.id)) list.push(item.id);
};

Bestiary.hasObtained = function(item) {
    item = this.baseItem(item);
    if (!item) return false;
    this.ensureData();
    if (DataManager.isItem(item)) return $gameSystem._bestiaryItems.contains(item.id);
    if (DataManager.isWeapon(item)) return $gameSystem._bestiaryWeapons.contains(item.id);
    if (DataManager.isArmor(item)) return $gameSystem._bestiaryArmors.contains(item.id);
    return false;
};

Bestiary.seedObtainedFromParty = function() {
    if (!$gameParty) return;
    this.ensureData();
    $gameParty.items().forEach(function(item) { Bestiary.markObtained(item); });
    $gameParty.weapons().forEach(function(item) { Bestiary.markObtained(item); });
    $gameParty.armors().forEach(function(item) { Bestiary.markObtained(item); });
    $gameParty.members().forEach(function(actor) {
        actor.equips().forEach(function(item) { Bestiary.markObtained(item); });
    });
};

Bestiary.markEnemySeen = function(enemy) {
    if (!enemy || enemy.isHidden()) return;
    this.markSeen(enemy.enemyId());
};

Bestiary.markTroopSeen = function() {
    if (!$gameTroop) return;
    $gameTroop.members().forEach(function(enemy) {
        Bestiary.markEnemySeen(enemy);
    });
};

Bestiary.location = function(enemy) {
    return this.metaText(enemy, 'Bestiary Location') || '???';
};

Bestiary.lore = function(enemy) {
    return this.metaText(enemy, 'Bestiary Lore') || 'No records have been written yet';
};

Bestiary.revealedName = function(enemy) {
    return this.metaText(enemy, 'Bestiary Name');
};

Bestiary.nameColor = function(enemy) {
    var text = this.metaText(enemy, 'Bestiary Color');
    if (!text) return null;
    if (/^red$/i.test(text)) return 18;
    var value = parseInt(text, 10);
    if (isNaN(value) || value < 0 || value > 31) return null;
    return value;
};

Bestiary.shownName = function(enemy, defeated) {
    var name = enemy.name;
    if (defeated && this.revealedName(enemy)) name = this.revealedName(enemy);
    return name;
};

Bestiary.displayName = function(enemy, defeated) {
    var name = this.shownName(enemy, defeated);
    var roster = this.roster();
    var duplicates = roster.filter(function(other) {
        if (!Bestiary.isSeen(other.id)) return false;
        var otherName = other.name;
        if (Bestiary.isRevealed(other.id) && Bestiary.revealedName(other)) {
            otherName = Bestiary.revealedName(other);
        }
        return otherName === name;
    });
    if (duplicates.length > 1) {
        var location = this.location(enemy);
        if (location && location !== '???') name += ' (' + location + ')';
        else name += ' #' + enemy.id;
    }
    return name;
};

Bestiary.itemFromName = function(name) {
    var key = String(name || '').toUpperCase();
    if (window.Yanfly) {
        if (Yanfly.ItemIdRef && Yanfly.ItemIdRef[key]) return $dataItems[Yanfly.ItemIdRef[key]];
        if (Yanfly.WeaponIdRef && Yanfly.WeaponIdRef[key]) return $dataWeapons[Yanfly.WeaponIdRef[key]];
        if (Yanfly.ArmorIdRef && Yanfly.ArmorIdRef[key]) return $dataArmors[Yanfly.ArmorIdRef[key]];
    }
    var groups = [$dataItems, $dataWeapons, $dataArmors];
    for (var g = 0; g < groups.length; g++) {
        var found = null;
        for (var i = 1; i < groups[g].length; i++) {
            if (groups[g][i] && groups[g][i].name.toUpperCase() === key) found = groups[g][i];
        }
        if (found) return found;
    }
    return null;
};

Bestiary.itemFromKind = function(kind, id) {
    if (kind === 1) return $dataItems[id];
    if (kind === 2) return $dataWeapons[id];
    if (kind === 3) return $dataArmors[id];
    return null;
};

Bestiary.dummyEnemy = function(enemyId) {
    if (!this._dummyEnemies[enemyId]) {
        this._dummyEnemies[enemyId] = new Game_Enemy(enemyId, 0, 0);
    }
    return this._dummyEnemies[enemyId];
};

Bestiary.skillIdFromAi = function(line) {
    if (!line) return 0;
    if (line.match(/:[ ](?:SKILL)[ ](\d+)/i)) return parseInt(RegExp.$1, 10);
    var name = '';
    if (line.match(/:[ ](.*),[ ](.*)/i)) name = String(RegExp.$1).trim();
    else if (line.match(/:[ ](.*)/i)) name = String(RegExp.$1).trim();
    if (!name) return 0;
    if (window.Yanfly && Yanfly.SkillIdRef && Yanfly.SkillIdRef[name.toUpperCase()]) {
        return Yanfly.SkillIdRef[name.toUpperCase()];
    }
    var found = 0;
    for (var i = 1; i < $dataSkills.length; i++) {
        if ($dataSkills[i] && $dataSkills[i].name.toUpperCase() === name.toUpperCase()) found = i;
    }
    return found;
};

Bestiary.enemySkills = function(enemyId) {
    var enemy = $dataEnemies[enemyId];
    var skills = [];
    var seen = {};
    if (!enemy) return skills;
    var add = function(skill) {
        if (!skill || !skill.name || seen[skill.id]) return;
        seen[skill.id] = true;
        skills.push(skill);
    };
    (enemy.actions || []).forEach(function(action) {
        add($dataSkills[action.skillId]);
    });
    (enemy.aiPattern || []).forEach(function(line) {
        add($dataSkills[Bestiary.skillIdFromAi(line)]);
    });
    return this.sortEnemySkills(skills);
};

Bestiary.sortEnemySkills = function(skills) {
    var attack = null;
    var guard = null;
    var rest = [];
    for (var i = 0; i < skills.length; i++) {
        var skill = skills[i];
        var name = String(skill && skill.name || '').toUpperCase();
        if (!attack && (skill.id === 1 || name === 'ATTACK')) attack = skill;
        else if (!guard && (skill.id === 2 || name === 'GUARD')) guard = skill;
        else rest.push(skill);
    }
    var ordered = [];
    if (attack) ordered.push(attack);
    if (guard) ordered.push(guard);
    return ordered.concat(rest);
};

Bestiary.formatNumber = function(value) {
    if (window.Yanfly && Yanfly.Util && Yanfly.Util.toGroup) {
        return Yanfly.Util.toGroup(value);
    }
    return String(value);
};

Bestiary.formatRate = function(rate) {
    var pct = rate * 100;
    if (Math.abs(pct - Math.round(pct)) < 0.001) return Math.round(pct) + '%';
    var text = pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return text + '%';
};

Bestiary.formatBoost = function(rate) {
    return (rate >= 0 ? '+' : '-') + this.formatRate(Math.abs(rate));
};

Bestiary.addDrop = function(list, item, data) {
    if (!item) return;
    var existing = list.filter(function(row) { return row.item === item; })[0];
    if (!existing) {
        list.push({
            item: item,
            count: data.count || 1,
            rate: data.rate || 0,
            nightBoost: data.nightBoost,
            conditional: !!data.conditional,
            unknownRate: !!data.unknownRate
        });
        return;
    }
    existing.count += data.count || 1;
    if (data.nightBoost != null) {
        existing.rate = data.rate;
        existing.nightBoost = data.nightBoost;
    } else if (!existing.conditional) {
        existing.rate = data.rate;
    }
    if (data.conditional) existing.conditional = true;
    if (data.unknownRate) existing.unknownRate = true;
};

Bestiary.parseDropRateOverrides = function(lines) {
    var overrides = [];
    for (var i = 0; i < lines.length; i++) {
        // Greedy match so evals containing '>' keep their full expression.
        var match = lines[i].match(/^\s*<Bestiary Drop Rate:\s*([^:]+):\s*(.+)>\s*$/i);
        if (!match) continue;
        var item = this.itemFromName(match[1].trim());
        var value = match[2].trim();
        if (!item) continue;
        var evalMatch = value.match(/^Eval\s+(.+)$/i);
        if (/^live$/i.test(value)) {
            continue;
        } else if (/^\?\?%?$/.test(value) || value === '???') {
            overrides.push({ item: item, unknownRate: true });
        } else if (evalMatch) {
            overrides.push({ item: item, code: evalMatch[1] });
        } else if (value.match(/^(\d+(?:\.\d+)?)\s*[%％]?$/)) {
            overrides.push({ item: item, rate: parseFloat(RegExp.$1) * 0.01 });
        }
    }
    return overrides;
};

Bestiary.dropRateOverride = function(overrides, item) {
    for (var i = 0; i < overrides.length; i++) {
        if (overrides[i].item === item) return overrides[i];
    }
    return null;
};

Bestiary.parseHideZeroDrops = function(lines) {
    var items = [];
    for (var i = 0; i < lines.length; i++) {
        var match = lines[i].match(/^\s*<Bestiary Hide Zero Drop:\s*(.+)>\s*$/i);
        if (!match) continue;
        var item = this.itemFromName(match[1].trim());
        if (item && items.indexOf(item) < 0) items.push(item);
    }
    return items;
};

Bestiary.hideZeroDrop = function(items, item) {
    return items.indexOf(item) >= 0;
};

Bestiary.evaluateDropRateOverride = function(override, enemyId) {
    if (override.code == null) return override.rate;
    DropManager._enemy = this.dummyEnemy(enemyId);
    var rate = Number(DropManager.conditionEval(override.code));
    return isFinite(rate) ? Math.max(rate, 0) : 0;
};

Bestiary.parseDrops = function(enemy) {
    var drops = [];
    if (!enemy || !enemy.note) return drops;
    var lines = enemy.note.split(/[\r\n]+/);
    var overrides = this.parseDropRateOverrides(lines);
    var hideZeroDrops = this.parseHideZeroDrops(lines);
    var mode = 'none';
    var conditionalName = '';
    var conditionalLines = [];
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.match(/<(?:ENEMY DROP|ENEMY DROPS)>/i)) {
            mode = 'drops';
        } else if (line.match(/<\/(?:ENEMY DROP|ENEMY DROPS)>/i)) {
            mode = 'none';
        } else if (line.match(/<NIGHT BOOST>/i)) {
            mode = 'night';
        } else if (line.match(/<\/NIGHT BOOST>/i)) {
            mode = 'none';
        } else if (line.match(/<CONDITIONAL[ ](.*)[ ]DROP>/i)) {
            mode = 'conditional';
            conditionalName = String(RegExp.$1);
            conditionalLines = [];
        } else if (line.match(/<\/CONDITIONAL[ ](.*)[ ]DROP>/i)) {
            var item = this.itemFromName(conditionalName);
            if (item && window.DropManager) {
                var override = this.dropRateOverride(overrides, item);
                var rate;
                var dynamicRate = true;
                var unknownRate = !!(override && override.unknownRate);
                if (unknownRate) {
                    rate = 0;
                    dynamicRate = false;
                } else if (override) {
                    rate = this.evaluateDropRateOverride(override, enemy.id);
                    dynamicRate = override.code != null;
                } else {
                    DropManager._enemy = this.dummyEnemy(enemy.id);
                    rate = DropManager.getConditionalRate(conditionalLines);
                }
                rate = Math.max(rate, 0);
                if (!(dynamicRate && rate <= 0 && this.hideZeroDrop(hideZeroDrops, item))) {
                    this.addDrop(drops, item, { rate: rate, conditional: true, unknownRate: unknownRate });
                }
            }
            mode = 'none';
            conditionalName = '';
            conditionalLines = [];
        } else if (mode === 'drops') {
            if (line.match(/(.*):[ ](\d+(?:\.\d+)?)([%％])/i)) {
                var dropItem = this.itemFromName(RegExp.$1);
                var dropRate = parseFloat(RegExp.$2) * 0.01;
                this.addDrop(drops, dropItem, { rate: dropRate });
            }
        } else if (mode === 'night' && line.match(/(.*):[ ](\d+(?:\.\d+)?)([%％])[ ]([\+\-]\d+(?:\.\d+)?)([%％])/i)) {
            var nightItem = this.itemFromName(RegExp.$1);
            var dayRate = parseFloat(RegExp.$2) * 0.01;
            var nightBoost = parseFloat(RegExp.$4) * 0.01;
            this.addDrop(drops, nightItem, { rate: dayRate, nightBoost: nightBoost });
        } else if (mode === 'conditional') {
            conditionalLines.push(line);
        } else if (line.match(/<(?:ITEM|DROP ITEM)[ ](\d+):[ ](\d+(?:\.\d+)?)([%％])>/i)) {
            this.addDrop(drops, $dataItems[parseInt(RegExp.$1, 10)], { rate: parseFloat(RegExp.$2) * 0.01 });
        } else if (line.match(/<(?:WEAPON|DROP WEAPON)[ ](\d+):[ ](\d+(?:\.\d+)?)([%％])>/i)) {
            this.addDrop(drops, $dataWeapons[parseInt(RegExp.$1, 10)], { rate: parseFloat(RegExp.$2) * 0.01 });
        } else if (line.match(/<(?:ARMOR|DROP ARMOR)[ ](\d+):[ ](\d+(?:\.\d+)?)([%％])>/i)) {
            this.addDrop(drops, $dataArmors[parseInt(RegExp.$1, 10)], { rate: parseFloat(RegExp.$2) * 0.01 });
        } else if (line.match(/<DROP[ ](.*):[ ](\d+(?:\.\d+)?)([%％])>/i)) {
            this.addDrop(drops, this.itemFromName(RegExp.$1), { rate: parseFloat(RegExp.$2) * 0.01 });
        }
    }
    return this.sortDrops(drops);
};

Bestiary.dropSortRarity = function(item) {
    item = this.baseItem(item);
    if (!item) return 0;
    if (item.rarity === undefined && DataManager.initRarity) DataManager.initRarity(item);
    var rarity = item.rarity || 0;
    return rarity === 11 ? -1 : rarity;
};

Bestiary.sortDrops = function(drops) {
    drops.sort(function(a, b) {
        var rarity = Bestiary.dropSortRarity(a.item) - Bestiary.dropSortRarity(b.item);
        if (rarity !== 0) return rarity;
        if (a.rate !== b.rate) return b.rate - a.rate;
        var nameA = a.item && a.item.name ? a.item.name : '';
        var nameB = b.item && b.item.name ? b.item.name : '';
        if (nameA < nameB) return -1;
        if (nameA > nameB) return 1;
        return 0;
    });
    return drops;
};

Bestiary.weaknessData = function() {
    var params = PluginManager.parameters('Olivia_OctoBattle');
    var elements = [15, 16, 17, 2, 3, 4, 5, 6, 7, 13, 14, 8, 9];
    var icons = [131, 135, 130, 96, 97, 98, 99, 100, 101, 200, 778, 102, 103];
    var unknown = 635;
    try {
        if (params['Shown Elements']) elements = JSON.parse(params['Shown Elements']).map(Number);
        if (params['Element Icons']) icons = JSON.parse(params['Element Icons']).map(Number);
        if (params['Unknown Weakness Icon']) unknown = Number(params['Unknown Weakness Icon']);
    } catch (e) {}
    return { elements: elements, icons: icons, unknown: unknown };
};

Bestiary.revealedWeaknesses = function(enemyId) {
    if ($gameSystem.getRevealedEnemyWeaknesses) {
        return $gameSystem.getRevealedEnemyWeaknesses(enemyId) || [];
    }
    return ($gameSystem._revealedEnemyWeaknesses && $gameSystem._revealedEnemyWeaknesses[enemyId]) || [];
};

Bestiary.enemyWeaknesses = function(enemyId) {
    var dummy = this.dummyEnemy(enemyId);
    var data = this.weaknessData();
    var revealed = this.revealedWeaknesses(enemyId);
    var rows = [];
    for (var i = 0; i < data.elements.length; i++) {
        var elementId = data.elements[i];
        var rate = dummy.elementRate(elementId);
        if (rate > 1) {
            rows.push({
                elementId: elementId,
                icon: revealed.contains(elementId) ? data.icons[i] : data.unknown,
                revealed: revealed.contains(elementId)
            });
        }
    }
    return rows;
};

Bestiary.immuneStateAllowed = function(stateId) {
    var data = window.$dataBestiaryImmuneStates;
    if (!data || !Array.isArray(data.allowed)) return true;
    return data.allowed.indexOf(Number(stateId)) >= 0;
};

Bestiary.enemyImmunities = function(enemyId) {
    var dummy = this.dummyEnemy(enemyId);
    var ids = [];
    var add = function(stateId) {
        stateId = Number(stateId);
        if (stateId > 0 && ids.indexOf(stateId) < 0) ids.push(stateId);
    };
    dummy.stateResistSet().forEach(add);
    var states = dummy.states();
    for (var i = 0; i < states.length; i++) {
        var state = states[i];
        if (!state || !state.note) continue;
        if (state.note.match(/<State (?:Immune|Immunity):[ ]*(\d+(?:\s*,\s*\d+)*)>/i)) {
            String(RegExp.$1).match(/\d+/g).forEach(add);
        }
    }
    ids.sort(function(a, b) {
        var p1 = $dataStates[a] ? $dataStates[a].priority : 0;
        var p2 = $dataStates[b] ? $dataStates[b].priority : 0;
        if (p1 !== p2) return p2 - p1;
        return a - b;
    });
    var rows = [];
    for (var j = 0; j < ids.length; j++) {
        var data = $dataStates[ids[j]];
        if (!data || !data.name || data.iconIndex <= 0) continue;
        if (!this.immuneStateAllowed(data.id)) continue;
        rows.push({
            stateId: data.id,
            icon: data.iconIndex,
            name: data.name
        });
    }
    return rows;
};

Bestiary.blackIcon = function(iconIndex) {
    var source = ImageManager.loadSystem('IconSet');
    if (!source.isReady()) return source;
    if (this._blackIcons[iconIndex] && this._blackIcons[iconIndex].isReady()) {
        return this._blackIcons[iconIndex];
    }
    var pw = Window_Base._iconWidth;
    var ph = Window_Base._iconHeight;
    var bitmap = new Bitmap(pw, ph);
    var sx = iconIndex % 16 * pw;
    var sy = Math.floor(iconIndex / 16) * ph;
    bitmap.blt(source, sx, sy, pw, ph, 0, 0);
    var ctx = bitmap._context;
    var image = ctx.getImageData(0, 0, pw, ph);
    for (var i = 0; i < image.data.length; i += 4) {
        if (image.data[i + 3] > 0) {
            image.data[i] = 0;
            image.data[i + 1] = 0;
            image.data[i + 2] = 0;
        }
    }
    ctx.putImageData(image, 0, 0);
    bitmap._setDirty();
    this._blackIcons[iconIndex] = bitmap;
    return bitmap;
};

//=============================================================================
// Tracking
//=============================================================================

Bestiary.Game_System_initialize = Game_System.prototype.initialize;
Game_System.prototype.initialize = function() {
    Bestiary.Game_System_initialize.call(this);
    this._bestiarySeen = [];
    this._bestiaryDefeated = [];
    this._bestiaryKills = {};
    this._bestiaryItems = [];
    this._bestiaryWeapons = [];
    this._bestiaryArmors = [];
    this._bestiaryViewedSeen = [];
    this._bestiaryLastFocusId = 0;
    this._bestiaryFocusPending = false;
    this._bestiaryLastEnemyId = 0;
};

Bestiary.DataManager_extractSaveContents = DataManager.extractSaveContents;
DataManager.extractSaveContents = function(contents) {
    Bestiary.DataManager_extractSaveContents.call(this, contents);
    Bestiary.ensureData();
    Bestiary.seedObtainedFromParty();
    Bestiary.updateSteam();
};

Bestiary.BattleManager_startBattle = BattleManager.startBattle;
BattleManager.startBattle = function() {
    Bestiary.BattleManager_startBattle.call(this);
    Bestiary.markTroopSeen();
};

Bestiary.BattleManager_update = BattleManager.update;
BattleManager.update = function() {
    Bestiary.BattleManager_update.call(this);
    if ($gameParty && $gameParty.inBattle && $gameParty.inBattle()) {
        Bestiary.markTroopSeen();
    }
};

Bestiary.Game_Enemy_setup = Game_Enemy.prototype.setup;
Game_Enemy.prototype.setup = function(enemyId, x, y) {
    Bestiary.Game_Enemy_setup.call(this, enemyId, x, y);
    if ($gameParty && $gameParty.inBattle && $gameParty.inBattle()) {
        Bestiary.markEnemySeen(this);
    }
};

Bestiary.Game_Enemy_transform = Game_Enemy.prototype.transform;
Game_Enemy.prototype.transform = function(enemyId) {
    Bestiary.Game_Enemy_transform.call(this, enemyId);
    if ($gameParty && $gameParty.inBattle && $gameParty.inBattle()) {
        Bestiary.markEnemySeen(this);
    }
};

Bestiary.Game_BattlerBase_appear = Game_BattlerBase.prototype.appear;
Game_BattlerBase.prototype.appear = function() {
    Bestiary.Game_BattlerBase_appear.call(this);
    if (this.isEnemy() && $gameParty && $gameParty.inBattle && $gameParty.inBattle()) {
        Bestiary.markEnemySeen(this);
    }
};

Bestiary.Game_BattlerBase_die = Game_BattlerBase.prototype.die;
Game_BattlerBase.prototype.die = function() {
    Bestiary.Game_BattlerBase_die.call(this);
    if (this.isEnemy() && !this.isHidden()) Bestiary.markDefeated(this.enemyId());
};

Bestiary.Game_Party_gainItem = Game_Party.prototype.gainItem;
Game_Party.prototype.gainItem = function(item, amount, includeEquip) {
    Bestiary.Game_Party_gainItem.call(this, item, amount, includeEquip);
    if (amount > 0) Bestiary.markObtained(item);
};

//=============================================================================
// Scene_Menu
//=============================================================================

Scene_Menu.prototype.commandBestiary = function() {
    SceneManager.push(Scene_Bestiary);
};

//=============================================================================
// Sprite_BestiaryPreview
//=============================================================================

function Sprite_BestiaryPreview() {
    this.initialize.apply(this, arguments);
}

Sprite_BestiaryPreview.prototype = Object.create(Sprite.prototype);
Sprite_BestiaryPreview.prototype.constructor = Sprite_BestiaryPreview;

Sprite_BestiaryPreview.prototype.initialize = function() {
    Sprite.prototype.initialize.call(this);
    this._enemyId = 0;
    this._battler = null;
    this._sv = false;
    this._motion = null;
    this._pattern = 0;
    this._motionCount = 0;
    this._attackWait = 0;
    this._attacking = false;
    this._fitScale = 1;
    this._bitmapReady = false;
    this._loadToken = 0;
    this.anchor.x = 0.5;
    this.anchor.y = 1;
    this._weaponSprite = new Sprite_Weapon();
    this.addChild(this._weaponSprite);
    this._mainSprite = new Sprite();
    this._mainSprite.anchor.x = 0.5;
    this._mainSprite.anchor.y = 1;
    this.addChild(this._mainSprite);
};

Sprite_BestiaryPreview.prototype.setEnemy = function(enemyId) {
    if (this._enemyId === enemyId) return;
    this._enemyId = enemyId || 0;
    this._bitmapReady = false;
    this._loadToken++;
    this._pattern = 0;
    this._motionCount = 0;
    this._attacking = false;
    this._motion = null;
    this._fitScale = 1;
    this.clearWeapon();
    this._mainSprite.visible = false;
    this._mainSprite.bitmap = null;
    this.scale.x = 0;
    this.scale.y = 0;
    if (!enemyId) {
        this.visible = false;
        this._battler = null;
        return;
    }
    this.visible = true;
    this._battler = Bestiary.dummyEnemy(enemyId);
    var enemy = $dataEnemies[enemyId];
    this._sv = !!(enemy.sideviewBattler && enemy.sideviewBattler.length);
    var bitmap;
    if (this._sv) {
        bitmap = ImageManager.loadSvActor(this._battler.svBattlerName());
        this.startIdleMotion();
        this.scheduleAttack();
    } else {
        bitmap = ImageManager.loadSvEnemy(enemy.battlerName, enemy.battlerHue);
    }
    this._mainSprite.bitmap = bitmap;
    var token = this._loadToken;
    bitmap.addLoadListener(function() {
        if (token !== this._loadToken) return;
        this.onBitmapReady();
    }.bind(this));
};

Sprite_BestiaryPreview.prototype.weaponImageId = function() {
    if (!this._battler || !this._battler.weaponImageId) return 0;
    try {
        if (this._battler.getUniqWeapAniId) this._battler.getUniqWeapAniId();
        return this._battler.weaponImageId() || 0;
    } catch (e) {
        return 0;
    }
};

Sprite_BestiaryPreview.prototype.clearWeapon = function() {
    this._weaponSprite._weaponImageId = 0;
    this._weaponSprite.setFrame(0, 0, 0, 0);
};

Sprite_BestiaryPreview.prototype.motionData = function(motionType) {
    return Sprite_Actor.MOTIONS[motionType] || Sprite_Actor.MOTIONS.wait;
};

Sprite_BestiaryPreview.prototype.startIdleMotion = function() {
    var motionType = 'wait';
    if (this._battler && this._battler.idleMotion) motionType = this._battler.idleMotion();
    this._motion = this.motionData(motionType);
    this._pattern = 0;
    this._motionCount = 0;
    this._attacking = false;
    this.clearWeapon();
};

Sprite_BestiaryPreview.prototype.scheduleAttack = function() {
    this._attackWait = 150 + Math.floor(Math.random() * 150);
};

Sprite_BestiaryPreview.prototype.startAttackMotion = function() {
    var motionType = 'swing';
    if (this._battler && this._battler.attackMotion) motionType = this._battler.attackMotion();
    this._motion = this.motionData(motionType);
    if (this._motion.loop) this._motion = Sprite_Actor.MOTIONS.swing;
    this._pattern = 0;
    this._motionCount = 0;
    this._attacking = true;
    var weaponId = this.weaponImageId();
    if (weaponId) this._weaponSprite.setup(weaponId);
    else this.clearWeapon();
    this.updateFrame();
};

Sprite_BestiaryPreview.prototype.onBitmapReady = function() {
    var bitmap = this._mainSprite.bitmap;
    if (!bitmap || !bitmap.isReady()) return;
    this._bitmapReady = true;
    this.updateFrame();
    this.fitScale();
    this.applyScale();
    this._mainSprite.visible = true;
};

Sprite_BestiaryPreview.prototype.fitScale = function() {
    var bitmap = this._mainSprite.bitmap;
    if (!bitmap || !bitmap.isReady()) return;
    var width = this._sv ? bitmap.width / 9 : bitmap.width;
    var height = this._sv ? bitmap.height / 6 : bitmap.height;
    var enemyScale = Math.abs(($dataEnemies[this._enemyId].spriteScaleX || 1));
    width *= enemyScale;
    height *= enemyScale;
    if (this._sv && this.weaponImageId()) width += 64;
    var maxW = 340;
    var maxH = 340;
    this._fitScale = Math.min(maxW / Math.max(width, 1), maxH / Math.max(height, 1), 2.2);
};

Sprite_BestiaryPreview.prototype.update = function() {
    Sprite.prototype.update.call(this);
    if (!this.visible || !this._battler) return;
    if (this._mainSprite.bitmap && this._mainSprite.bitmap.isReady() && !this._bitmapReady) {
        this.onBitmapReady();
    }
    if (!this._bitmapReady) return;
    this.updateAnimation();
    this.updateBreathing();
    this.updateFloating();
};

Sprite_BestiaryPreview.prototype.updateAnimation = function() {
    if (!this._sv || !this._motion) return;
    if (!this._attacking && --this._attackWait <= 0) this.startAttackMotion();
    var speed = 12;
    if (this._battler.sideviewFrameSpeed) speed = this._battler.sideviewFrameSpeed();
    if (++this._motionCount >= speed) {
        if (this._motion.loop) {
            this._pattern = (this._pattern + 1) % 4;
        } else if (this._pattern < 2) {
            this._pattern++;
        } else {
            this.startIdleMotion();
            this.scheduleAttack();
        }
        this._motionCount = 0;
        this.updateFrame();
    }
};

Sprite_BestiaryPreview.prototype.updateFrame = function() {
    var bitmap = this._mainSprite.bitmap;
    if (!bitmap || !bitmap.isReady()) return;
    if (this._sv) {
        var motionIndex = this._motion ? this._motion.index : 1;
        var pattern = this._pattern < 3 ? this._pattern : 1;
        var cw = bitmap.width / 9;
        var ch = bitmap.height / 6;
        var cx = Math.floor(motionIndex / 6) * 3 + pattern;
        var cy = motionIndex % 6;
        this._mainSprite.setFrame(cx * cw, cy * ch, cw, ch);
    } else {
        this._mainSprite.setFrame(0, 0, bitmap.width, bitmap.height);
    }
};

Sprite_BestiaryPreview.prototype.applyScale = function() {
    var enemy = $dataEnemies[this._enemyId];
    if (!enemy) return;
    var enemyScaleX = enemy.spriteScaleX || 1;
    var enemyScaleY = enemy.spriteScaleY || 1;
    var scaleX = this._fitScale * enemyScaleX;
    var scaleY = this._fitScale * enemyScaleY;
    if (this._battler && this._battler.isBreathing && this._battler.isBreathing()) {
        var c = Graphics.frameCount;
        var s = this._battler.breathingSpeed();
        scaleX += Math.cos(c / s) * this._battler.breathXRate() * this._fitScale;
        scaleY += Math.cos(c / s) * this._battler.breathYRate() * this._fitScale;
    }
    this.scale.x = this._sv ? -Math.abs(scaleX) : scaleX;
    this.scale.y = scaleY;
};

Sprite_BestiaryPreview.prototype.updateBreathing = function() {
    this.applyScale();
};

Sprite_BestiaryPreview.prototype.updateFloating = function() {
    var baseY = this._baseY || this.y;
    this._baseY = this._baseY || this.y;
    if (this._battler.isFloating && this._battler.isFloating()) {
        var c = Graphics.frameCount;
        var s = this._battler.floatSpeed();
        var rate = this._battler.floatRate();
        var height = this._battler.floatHeight();
        this.y = this._baseY + Math.cos(c / s) * rate * height;
    } else {
        this.y = this._baseY;
    }
};

Sprite_BestiaryPreview.prototype.setBasePosition = function(x, y) {
    this.x = x;
    this.y = y;
    this._baseY = y;
};

//=============================================================================
// Window_BestiaryPreview
//=============================================================================

function Window_BestiaryPreview() {
    this.initialize.apply(this, arguments);
}

Window_BestiaryPreview.prototype = Object.create(Window_Base.prototype);
Window_BestiaryPreview.prototype.constructor = Window_BestiaryPreview;

Window_BestiaryPreview.prototype.initialize = function(x, y, width, height) {
    Window_Base.prototype.initialize.call(this, x, y, width, height);
    this.createBackground();
};

Window_BestiaryPreview.prototype.createBackground = function() {
    var bitmap = new Bitmap(this.width, this.height);
    bitmap.fillRect(0, 0, this.width, this.height, 'black');
    this._windowBackSprite.bitmap = bitmap;
    this.backOpacity = 255;
};

Window_BestiaryPreview.prototype._refreshBack = function() {
    Window.prototype._refreshBack.call(this);
    this.createBackground();
};

//=============================================================================
// Scene_Bestiary
//=============================================================================

function Scene_Bestiary() {
    this.initialize.apply(this, arguments);
}

Scene_Bestiary.prototype = Object.create(Scene_MenuBase.prototype);
Scene_Bestiary.prototype.constructor = Scene_Bestiary;

Scene_Bestiary.prototype.initialize = function() {
    Scene_MenuBase.prototype.initialize.call(this);
};

Scene_Bestiary.prototype.create = function() {
    Scene_MenuBase.prototype.create.call(this);
    Bestiary.ensureData();
    Bestiary.seedObtainedFromParty();
    Bestiary.updateSteam();
    this.createWindows();
};

Scene_Bestiary.prototype.createWindows = function() {
    var listRows = 8;
    var listHeight = listRows * 36 + 18 * 2 + 4;
    var listWidth = Graphics.boxHeight - listHeight;
    var previewSize = listWidth;
    var rightX = listWidth;
    var rightWidth = Graphics.boxWidth - listWidth;
    // Header plus six drop rows. The old 240px window fit four rows and
    // left a gap just short of a fifth.
    var dropHeight = (6 + 1) * 36 + 18 * 2;
    var infoHeight = Graphics.boxHeight - dropHeight;

    this._previewWindow = new Window_BestiaryPreview(0, 0, previewSize, previewSize);
    this.addWindow(this._previewWindow);
    this.createSprite();

    this._listWindow = new Window_BestiaryList(0, previewSize, listWidth, Graphics.boxHeight - previewSize);
    this._listWindow.setHandler('cancel', this.popScene.bind(this));
    this._listWindow.setHandler('ok', this.onListOk.bind(this));
    this._listWindow.setHandler('change', this.onListChange.bind(this));
    this.addWindow(this._listWindow);

    this._infoWindow = new Window_BestiaryInfo(rightX, 0, rightWidth, infoHeight);
    this.addWindow(this._infoWindow);

    this._dropWindow = new Window_BestiaryDrops(rightX, infoHeight, rightWidth, Graphics.boxHeight - infoHeight);
    this._dropWindow.setHandler('cancel', this.onDropCancel.bind(this));
    this.addWindow(this._dropWindow);

    this._listWindow.activate();
    this._listWindow.select(Bestiary.openIndex());
    this._listWindow.centerOpenCursor();
    Bestiary.markViewed();
    this.rememberCurrentEnemy();
    this.refreshDetail();
};

Scene_Bestiary.prototype.terminate = function() {
    this.rememberCurrentEnemy();
    Scene_MenuBase.prototype.terminate.call(this);
};

Scene_Bestiary.prototype.rememberCurrentEnemy = function() {
    if (!this._listWindow) return;
    var enemy = this._listWindow.enemy();
    Bestiary.rememberEnemy(enemy ? enemy.id : 0);
};

Scene_Bestiary.prototype.createSprite = function() {
    this._previewSprite = new Sprite_BestiaryPreview();
    this._previewSprite.setBasePosition(this._previewWindow.width / 2, this._previewWindow.height - 12);
    this._previewMask = new PIXI.Graphics();
    this._previewMask.beginFill(0xFFFFFF);
    this._previewMask.drawRect(0, 0, this._previewWindow.width, this._previewWindow.height);
    this._previewMask.endFill();
    this._previewWindow.addChild(this._previewMask);
    this._previewSprite.mask = this._previewMask;
    this._previewWindow.addChild(this._previewSprite);
};

Scene_Bestiary.prototype.onListChange = function() {
    this.rememberCurrentEnemy();
    this.refreshDetail();
};

Scene_Bestiary.prototype.onListOk = function() {
    var enemy = this._listWindow.enemy();
    if (enemy && Bestiary.isRevealed(enemy.id) && this._dropWindow.maxItems() > 0) {
        this._listWindow.deactivate();
        this._dropWindow.activate();
        this._dropWindow.select(0);
    } else {
        this._listWindow.activate();
    }
};

Scene_Bestiary.prototype.onDropCancel = function() {
    this._dropWindow.deselect();
    this._dropWindow.deactivate();
    this._listWindow.activate();
};

Scene_Bestiary.prototype.refreshDetail = function() {
    if (!this._listWindow) return;
    var enemy = this._listWindow.enemy();
    var seen = enemy && Bestiary.isSeen(enemy.id);
    if (this._previewSprite) this._previewSprite.setEnemy(seen ? enemy.id : 0);
    if (this._infoWindow) this._infoWindow.setEnemy(enemy);
    if (this._dropWindow) this._dropWindow.setEnemy(enemy);
};

//=============================================================================
// Window_BestiaryList
//=============================================================================

function Window_BestiaryList() {
    this.initialize.apply(this, arguments);
}

Window_BestiaryList.prototype = Object.create(Window_Selectable.prototype);
Window_BestiaryList.prototype.constructor = Window_BestiaryList;

Window_BestiaryList.prototype.initialize = function(x, y, width, height) {
    Window_Selectable.prototype.initialize.call(this, x, y, width, height);
    this._data = [];
    this.refresh();
};

Window_BestiaryList.prototype.maxItems = function() {
    return this._data ? this._data.length : 0;
};

Window_BestiaryList.prototype.enemy = function() {
    return this._data[this.index()] || null;
};

Window_BestiaryList.prototype.select = function(index) {
    var lastIndex = this.index();
    Window_Selectable.prototype.select.call(this, index);
    if (this.index() !== lastIndex) this.callHandler('change');
};

Window_BestiaryList.prototype.centerOpenCursor = function() {
    if (this.index() < 0) return;
    // Keep the opened entry on the 4th of 8 visible rows when possible.
    this.setTopRow(this.row() - 3);
};

Window_BestiaryList.prototype.refresh = function() {
    this._data = Bestiary.visibleRoster();
    this.createContents();
    this.drawAllItems();
};

Window_BestiaryList.prototype.drawItem = function(index) {
    var enemy = this._data[index];
    var rect = this.itemRect(index);
    var seen = Bestiary.isSeen(enemy.id);
    var defeated = Bestiary.isRevealed(enemy.id);
    var number = (index + 1).padZero(3);
    this.changePaintOpacity(seen);
    this.drawText(number, rect.x, rect.y, 52);
    if (seen) {
        var nameColor = Bestiary.nameColor(enemy);
        if (nameColor != null) this.changeTextColor(this.textColor(nameColor));
        else if (!defeated) this.changeTextColor(this.textColor(7));
        this.drawText(Bestiary.displayName(enemy, defeated), rect.x + 56, rect.y, rect.width - 64);
        this.resetTextColor();
    } else {
        this.drawText('???', rect.x + 56, rect.y, rect.width - 64);
    }
    this.changePaintOpacity(true);
};

Window_BestiaryList.prototype.isCurrentItemEnabled = function() {
    return true;
};

//=============================================================================
// Window_BestiaryInfo
//=============================================================================

function Window_BestiaryInfo() {
    this.initialize.apply(this, arguments);
}

Window_BestiaryInfo.prototype = Object.create(Window_Base.prototype);
Window_BestiaryInfo.prototype.constructor = Window_BestiaryInfo;

Window_BestiaryInfo.prototype.initialize = function(x, y, width, height) {
    Window_Base.prototype.initialize.call(this, x, y, width, height);
    this._enemy = null;
    this._immuneHitboxes = [];
    this._battler = null;
};

Window_BestiaryInfo.prototype.standardPadding = function() {
    return 12;
};

Window_BestiaryInfo.prototype.setEnemy = function(enemy) {
    this._enemy = enemy;
    this.refresh();
};

Window_BestiaryInfo.prototype.refresh = function() {
    this.contents.clear();
    this._immuneHitboxes = [];
    this._battler = null;
    if (!this._enemy) return;
    var enemy = this._enemy;
    if (!Bestiary.isSeen(enemy.id)) {
        this.changeTextColor(this.systemColor());
        this.drawText('No data recorded.', 0, 0, this.contentsWidth(), 'center');
        this.resetTextColor();
        return;
    }
    var defeated = Bestiary.isRevealed(enemy.id);
    var y = 0;
    var section = 26;
    this.contents.fontSize = 28;
    var nameColor = Bestiary.nameColor(enemy);
    if (nameColor != null) this.changeTextColor(this.textColor(nameColor));
    this.drawText(Bestiary.shownName(enemy, defeated), 0, y, this.contentsWidth());
    this.resetTextColor();
    y += this.lineHeight();
    this.contents.fontSize = 22;
    if (defeated) {
        this.changeTextColor(this.textColor(8));
        this.drawText('"' + Bestiary.lore(enemy) + '"', 0, y, this.contentsWidth());
        this.resetTextColor();
        y += section;
    }
    var gap = 28;
    var x = 0;
    var locationLabelW = this.textWidth('Location') + 12;
    var killsLabelW = this.textWidth('Kills') + 12;
    var killsValue = String(Bestiary.kills(enemy.id));
    var killsValueW = Math.max(this.textWidth(killsValue), 24);
    var weaknesses = defeated ? Bestiary.enemyWeaknesses(enemy.id) : [];
    var weakLabelW = this.textWidth('Weak') + 12;
    var weakValueW = weaknesses.length ? weaknesses.length * 36 : this.textWidth('None');
    var reserved = gap + killsLabelW + killsValueW + (defeated ? gap + weakLabelW + weakValueW : 0);
    var location = Bestiary.location(enemy);
    var locationW = Math.min(this.textWidth(location) + 4, Math.max(40, this.contentsWidth() - locationLabelW - reserved));
    this.changeTextColor(this.systemColor());
    this.drawText('Location', x, y, locationLabelW);
    this.resetTextColor();
    x += locationLabelW;
    this.drawText(location, x, y, locationW);
    x += locationW + gap;
    this.changeTextColor(this.systemColor());
    this.drawText('Kills', x, y, killsLabelW);
    this.resetTextColor();
    x += killsLabelW;
    this.drawText(killsValue, x, y, killsValueW);
    x += killsValueW;
    if (defeated) {
        x += gap;
        this.changeTextColor(this.systemColor());
        this.drawText('Weak', x, y, weakLabelW);
        this.resetTextColor();
        x += weakLabelW;
        if (!weaknesses.length) {
            this.drawText('None', x, y, weakValueW);
        } else {
            weaknesses.forEach(function(row) {
                this.drawIcon(row.icon, x, y + 2);
                x += 36;
            }, this);
        }
        y += this.lineHeight();
        x = 0;
        var immunities = Bestiary.enemyImmunities(enemy.id);
        var immuneLabelW = this.textWidth('Immune') + 12;
        this.changeTextColor(this.systemColor());
        this.drawText('Immune', x, y, immuneLabelW);
        this.resetTextColor();
        x += immuneLabelW;
        if (!immunities.length) {
            this.drawText('None', x, y, this.textWidth('None'));
        } else {
            var iconW = Window_Base._iconWidth;
            var iconH = Window_Base._iconHeight;
            immunities.forEach(function(row) {
                if (x + iconW > this.contentsWidth()) {
                    y += this.lineHeight();
                    x = immuneLabelW;
                }
                this.drawIcon(row.icon, x, y + 2);
                this._immuneHitboxes.push({
                    x: x,
                    y: y + 2,
                    w: iconW,
                    h: iconH,
                    stateId: row.stateId
                });
                x += iconW;
            }, this);
        }
    }
    if (!defeated) {
        this.contents.fontSize = this.standardFontSize();
        return;
    }
    y += this.lineHeight();
    var dummy = Bestiary.dummyEnemy(enemy.id);
    var paramIcons = $gameSystem.coreStatIcons()[1];
    var goldIcon = (window.Yanfly && Yanfly.Icon && Yanfly.Icon.Gold) ? Yanfly.Icon.Gold : 262;
    var stats = [
        [paramIcons[0], 'HP', dummy.mhp],
        [paramIcons[2], 'ATK', dummy.atk],
        [paramIcons[3], 'DEF', dummy.def],
        [paramIcons[4], 'MAT', dummy.mat],
        [paramIcons[5], 'MDF', dummy.mdf],
        [paramIcons[6], 'AGI', dummy.agi],
        [goldIcon, 'Bits', enemy.gold],
        [14, 'EXP', enemy.exp]
    ];
    var colW = Math.floor(this.contentsWidth() / 4);
    var rowH = this.lineHeight();
    for (var i = 0; i < stats.length; i++) {
        var sx = (i % 4) * colW;
        var sy = y + Math.floor(i / 4) * rowH;
        var icon = stats[i][0];
        var tx = sx;
        if (icon) {
            this.drawIcon(icon, sx, sy + 2);
            tx += Window_Base._iconWidth + 4;
        }
        this.changeTextColor(this.systemColor());
        this.drawText(stats[i][1], tx, sy, 52);
        this.resetTextColor();
        this.drawText(Bestiary.formatNumber(stats[i][2]), sx, sy, colW - 8, 'right');
    }
    y += rowH * 2;
    this.changeTextColor(this.systemColor());
    this.drawText('Skills', 0, y, this.contentsWidth());
    this.resetTextColor();
    y += section;
    var skills = Bestiary.enemySkills(enemy.id);
    if (!skills.length) {
        this.drawText('None', 0, y, 80);
    } else {
        var cols = 3;
        var skillRows = Math.ceil(skills.length / cols);
        var skillLine = this.lineHeight();
        var available = this.contentsHeight() - y;
        if (skillRows * skillLine > available) {
            skillLine = Math.max(32, Math.floor(available / skillRows));
        }
        var skillW = Math.floor(this.contentsWidth() / cols);
        var iconPad = Math.max(0, Math.floor((skillLine - Window_Base._iconHeight) / 2));
        for (var s = 0; s < skills.length; s++) {
            var skillX = (s % cols) * skillW;
            var skillY = y + Math.floor(s / cols) * skillLine;
            this.drawIcon(skills[s].iconIndex, skillX, skillY + iconPad);
            this.contents.drawText(skills[s].name, skillX + 36, skillY, skillW - 40, skillLine);
        }
    }
    this.contents.fontSize = this.standardFontSize();
};

Window_BestiaryInfo.prototype.update = function() {
    Window_Base.prototype.update.call(this);
    if (this.tooltipWindow && this.tooltipWindow() && this.isMouseOverStates() && this._battler) {
        this.updateStateIconTooltipWindow();
    }
};

Window_BestiaryInfo.prototype.isMouseOverStates = function() {
    this._battler = null;
    if (!this._immuneHitboxes || !this._immuneHitboxes.length) return false;
    if (this.isFullyVisible && !this.isFullyVisible()) return false;
    if (!this.canvasToLocalX || TouchInput._mouseOverX == null) return false;
    var x = this.canvasToLocalX(TouchInput._mouseOverX) - this.padding;
    var y = this.canvasToLocalY(TouchInput._mouseOverY) - this.padding;
    for (var i = 0; i < this._immuneHitboxes.length; i++) {
        var box = this._immuneHitboxes[i];
        if (x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h) {
            this._battler = Bestiary.tooltipBattlerForState($dataStates[box.stateId]);
            return !!this._battler;
        }
    }
    return false;
};

Bestiary.tooltipBattlerForState = function(state) {
    if (!state) return null;
    this._tooltipBattlers = this._tooltipBattlers || {};
    if (!this._tooltipBattlers[state.id]) {
        this._tooltipBattlers[state.id] = {
            _state: state,
            _stateTurns: {},
            states: function() {
                return [this._state];
            },
            isBuffAffected: function() {
                return false;
            },
            isDebuffAffected: function() {
                return false;
            }
        };
    }
    return this._tooltipBattlers[state.id];
};

//=============================================================================
// Window_BestiaryDrops
//=============================================================================

function Window_BestiaryDrops() {
    this.initialize.apply(this, arguments);
}

Window_BestiaryDrops.prototype = Object.create(Window_Selectable.prototype);
Window_BestiaryDrops.prototype.constructor = Window_BestiaryDrops;

Window_BestiaryDrops.prototype.initialize = function(x, y, width, height) {
    Window_Selectable.prototype.initialize.call(this, x, y, width, height);
    this._enemy = null;
    this._data = [];
};

Window_BestiaryDrops.prototype.maxCols = function() {
    return 2;
};

Window_BestiaryDrops.prototype.maxItems = function() {
    return this._data ? this._data.length : 0;
};

Window_BestiaryDrops.prototype.setEnemy = function(enemy) {
    this._enemy = enemy;
    this.refresh();
};

Window_BestiaryDrops.prototype.refresh = function() {
    this._data = [];
    if (this._enemy && Bestiary.isRevealed(this._enemy.id)) {
        this._data = Bestiary.parseDrops(this._enemy);
    }
    this.createContents();
    this.drawAllItems();
};

Window_BestiaryDrops.prototype.rarityColor = function(item) {
    item = Bestiary.baseItem(item);
    if (!item) return this.normalColor();
    if (item.textColor === undefined && DataManager.initRarity) {
        DataManager.initRarity(item);
    }
    return this.textColor(item.textColor || 0);
};

Window_BestiaryDrops.prototype.drawItem = function(index) {
    var drop = this._data[index];
    var rect = this.itemRect(index);
    var obtained = Bestiary.hasObtained(drop.item);
    if (obtained) {
        this.drawIcon(drop.item.iconIndex, rect.x + 2, rect.y + 2);
    } else {
        this.drawBlackIcon(drop.item.iconIndex, rect.x + 2, rect.y + 2);
    }
    var name = obtained ? drop.item.name : '???';
    if (drop.count > 1) name += ' x' + drop.count;
    var rateText = drop.unknownRate ? '??%' : Bestiary.formatRate(drop.rate);
    var boostText = drop.nightBoost != null ? ' [' + Bestiary.formatBoost(drop.nightBoost) + ']' : '';
    var boostWidth = boostText ? this.textWidth(boostText) : 0;
    var rateWidth = this.textWidth(rateText);
    var rateGap = 16;
    var rateRight = rect.x + rect.width - 8;
    this.changeTextColor(this.rarityColor(drop.item));
    this.drawText(name, rect.x + 40, rect.y, rect.width - 48 - rateWidth - boostWidth - rateGap);
    this.drawText(rateText, rateRight - boostWidth - rateWidth, rect.y, rateWidth);
    if (boostText) {
        this.changeTextColor(this.textColor(30));
        this.drawText(boostText, rateRight - boostWidth, rect.y, boostWidth);
    }
    this.resetTextColor();
};

Window_BestiaryDrops.prototype.drawBlackIcon = function(iconIndex, x, y) {
    var bitmap = Bestiary.blackIcon(iconIndex);
    if (bitmap === ImageManager.loadSystem('IconSet')) {
        bitmap.addLoadListener(this.refresh.bind(this));
        return;
    }
    this.contents.blt(bitmap, 0, 0, Window_Base._iconWidth, Window_Base._iconHeight, x, y);
};

Window_BestiaryDrops.prototype.drawAllItems = function() {
    if (!this._enemy) return;
    if (!Bestiary.isSeen(this._enemy.id)) return;
    this.contents.fontSize = 22;
    this.changeTextColor(this.systemColor());
    this.drawText('Drops', 8, 0, this.contentsWidth());
    this.resetTextColor();
    if (!Bestiary.isRevealed(this._enemy.id)) {
        this.drawText(Bestiary.revealHint(this._enemy), 8, this.lineHeight(), this.contentsWidth());
        this.contents.fontSize = this.standardFontSize();
        return;
    }
    if (!this._data.length) {
        this.drawText('This enemy has no recorded drops.', 8, this.lineHeight(), this.contentsWidth());
        this.contents.fontSize = this.standardFontSize();
        return;
    }
    this.contents.fontSize = this.standardFontSize();
    Window_Selectable.prototype.drawAllItems.call(this);
};

Window_BestiaryDrops.prototype.itemRect = function(index) {
    var rect = Window_Selectable.prototype.itemRect.call(this, index);
    rect.y += this.lineHeight();
    return rect;
};

Window_BestiaryDrops.prototype.maxPageRows = function() {
    var rows = Window_Selectable.prototype.maxPageRows.call(this);
    return Math.max(1, rows - 1);
};
