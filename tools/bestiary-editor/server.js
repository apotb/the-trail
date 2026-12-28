const http = require("http");
const fs = require("fs");
const path = require("path");

const EDITOR_DIR = __dirname;
const ROOT = path.resolve(__dirname, "../..");
const ENEMIES_PATH = path.join(ROOT, "data", "Enemies.json");
const STATES_PATH = path.join(ROOT, "data", "States.json");
const SKILLS_PATH = path.join(ROOT, "data", "Skills.json");
const PLUGINS_PATH = path.join(ROOT, "js", "plugins.js");
const IMMUNE_STATES_PATH = path.join(ROOT, "data", "BestiaryImmuneStates.json");
const DATA_DIR = path.join(ROOT, "data");
const ICONSET_PATH = path.join(ROOT, "img", "system", "IconSet.png");
const PORT = Number(process.env.BESTIARY_EDITOR_PORT) || 8766;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function send(res, status, body, type) {
  res.writeHead(status, {
    "Content-Type": type || "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const repaired = raw.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(repaired);
  }
}

function readJson(filePath) {
  return parseJson(fs.readFileSync(filePath, "utf8"));
}

function compactDatabase(filePath) {
  const rows = readJson(filePath);
  return rows
    .filter(Boolean)
    .map((row) => ({
      id: row.id,
      name: row.name || "",
      iconIndex: row.iconIndex || 0,
    }));
}

function iconCount() {
  if (!fs.existsSync(ICONSET_PATH)) return 0;
  const buf = fs.readFileSync(ICONSET_PATH);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return Math.floor(width / 32) * Math.floor(height / 32);
}

function safeJoin(base, requestPath) {
  const cleaned = String(requestPath || "").replace(/^[/\\]+/, "");
  const resolved = path.resolve(base, cleaned);
  const root = path.resolve(base);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

function serveFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    send(res, 404, "Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  send(res, 200, fs.readFileSync(filePath), MIME[ext] || "application/octet-stream");
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function nameRefs() {
  const refs = { items: {}, weapons: {}, armors: {} };
  [
    ["items", "Items.json"],
    ["weapons", "Weapons.json"],
    ["armors", "Armors.json"],
  ].forEach(([key, fileName]) => {
    readJson(path.join(DATA_DIR, fileName))
      .filter(Boolean)
      .forEach((row) => {
        if (row.name) refs[key][row.name.toUpperCase()] = row;
      });
  });
  return refs;
}

function itemFromName(refs, name) {
  const key = String(name || "").trim().toUpperCase();
  return refs.items[key] || refs.weapons[key] || refs.armors[key] || null;
}

function parseTag(note, tag) {
  const match = String(note || "").match(new RegExp("<" + tag + ":\\s*([^>]*)>", "i"));
  return match ? match[1].trim() : "";
}

function parseRevealKills(note) {
  const text = parseTag(note, "Bestiary Kills");
  if (!text) return "";
  const value = parseInt(text, 10);
  return Number.isInteger(value) && value >= 1 ? value : "";
}

function normalizeRevealKills(value) {
  if (value == null || value === "") {
    throw new Error("Kills to reveal must be filled in.");
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error("Kills to reveal must be a whole number of 1 or more.");
  }
  return number;
}

function parseBestiary(note) {
  return {
    hidden: /<Bestiary Hide>/i.test(note || ""),
    order: parseTag(note, "Bestiary Order"),
    location: parseTag(note, "Bestiary Location"),
    lore: parseTag(note, "Bestiary Lore"),
    revealName: parseTag(note, "Bestiary Name"),
    color: parseTag(note, "Bestiary Color"),
    revealKills: parseRevealKills(note),
    sideview: parseTag(note, "Sideview Battler"),
    scale: parseTag(note, "Scale Sprite"),
    breathingSpeed: parseTag(note, "Breathing Speed"),
    floating: /<Floating>/i.test(note || ""),
    armorWeakness: parseTag(note, "Armor Weakness"),
  };
}

function addDrop(list, item, data) {
  if (!item) return;
  const existing = list.find((row) => row.kind === data.kind && row.id === item.id);
  if (!existing) {
    list.push({
      id: item.id,
      name: item.name,
      iconIndex: item.iconIndex || 0,
      kind: data.kind,
      count: 1,
      rate: data.rate,
      nightRate: data.nightRate == null ? null : data.nightRate,
      conditional: !!data.conditional,
      conditions: data.conditions || [],
      override: "",
    });
    return;
  }
  existing.count += 1;
  if (data.nightRate != null) {
    existing.rate = data.rate;
    existing.nightRate = data.nightRate;
  }
  if (data.conditional) {
    existing.conditional = true;
    if (!existing.conditions.length) existing.conditions = data.conditions || [];
  }
}

const DROP_RATE_TAG = /^\s*<Bestiary Drop Rate:\s*([^:]+):\s*(.+)>\s*$/i;
const HIDE_ZERO_TAG = /^\s*<Bestiary Hide Zero Drop:\s*([^>]+)>\s*$/i;

function parseDropRateOverrides(note) {
  const overrides = new Map();
  String(note || "").split(/[\r\n]+/).forEach((line) => {
    const match = line.match(DROP_RATE_TAG);
    if (!match) return;
    const key = match[1].trim().toUpperCase();
    if (!overrides.has(key)) overrides.set(key, match[2].trim());
  });
  return overrides;
}

function parseHideZeroDrops(note) {
  const names = new Set();
  String(note || "").split(/[\r\n]+/).forEach((line) => {
    const match = line.match(HIDE_ZERO_TAG);
    if (match) names.add(match[1].trim().toUpperCase());
  });
  return names;
}

function usesDynamicDropRate(value) {
  const text = String(value || "").trim();
  return /^live$/i.test(text) || /^Eval\s+/i.test(text);
}

function normalizeDropRate(name, value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return "";
  if (/[\r\n]/.test(text)) throw new Error(name + ": drop rate override must be one line.");
  const evalMatch = text.match(/^Eval\s+(.+)$/i);
  if (evalMatch) return "Eval " + evalMatch[1].trim();
  if (/^live$/i.test(text)) return "Live";
  if (text === "??%" || text === "??" || text === "???") return "??%";
  const numberMatch = text.match(/^(\d+(?:\.\d+)?)\s*[%％]?$/);
  if (numberMatch) return numberMatch[1] + "%";
  throw new Error(name + ": drop rate override must be Live, ??%, a percentage, or an Eval expression.");
}

function kindOf(refs, item) {
  if (!item) return 0;
  if (refs.items[item.name.toUpperCase()] === item) return 1;
  if (refs.weapons[item.name.toUpperCase()] === item) return 2;
  return 3;
}

function parseDrops(note, refs) {
  const drops = [];
  const lines = String(note || "").split(/[\r\n]+/);
  let mode = "none";
  let conditionalName = "";
  let conditionalLines = [];
  for (const line of lines) {
    if (/<(?:ENEMY DROP|ENEMY DROPS)>/i.test(line)) mode = "drops";
    else if (/<\/(?:ENEMY DROP|ENEMY DROPS)>/i.test(line)) mode = "none";
    else if (/<NIGHT BOOST>/i.test(line)) mode = "night";
    else if (/<\/NIGHT BOOST>/i.test(line)) mode = "none";
    else if (/<CONDITIONAL[ ](.*)[ ]DROP>/i.test(line)) {
      mode = "conditional";
      conditionalName = RegExp.$1;
      conditionalLines = [];
    } else if (/<\/CONDITIONAL[ ](.*)[ ]DROP>/i.test(line)) {
      const item = itemFromName(refs, conditionalName);
      if (item) {
        addDrop(drops, item, { kind: kindOf(refs, item), rate: 0, conditional: true, conditions: conditionalLines });
      }
      mode = "none";
      conditionalName = "";
      conditionalLines = [];
    } else if (mode === "conditional") {
      if (line.trim()) conditionalLines.push(line.trim());
    } else if (mode === "drops") {
      const match = line.match(/(.*):\s*(\d+(?:\.\d+)?)[%％]/i);
      if (match) {
        const item = itemFromName(refs, match[1]);
        if (item) addDrop(drops, item, { kind: kindOf(refs, item), rate: parseFloat(match[2]) / 100 });
      }
    } else if (mode === "night") {
      const match = line.match(/(.*):\s*(\d+(?:\.\d+)?)[%％]\s*([\+\-]\d+(?:\.\d+)?)[%％]/i);
      if (match) {
        const item = itemFromName(refs, match[1]);
        const day = parseFloat(match[2]) / 100;
        const night = day + parseFloat(match[3]) / 100;
        if (item) addDrop(drops, item, { kind: kindOf(refs, item), rate: day, nightRate: night });
      }
    }
  }
  const overrides = parseDropRateOverrides(note);
  const hideZero = parseHideZeroDrops(note);
  drops.forEach((drop) => {
    if (!drop.conditional) return;
    drop.override = overrides.get(drop.name.toUpperCase()) || "";
    drop.hideZero = hideZero.has(drop.name.toUpperCase());
  });
  return drops;
}

function stripBestiaryTags(note) {
  return String(note || "")
    .replace(/<Bestiary Hide>/gi, "")
    .replace(/<Bestiary Order:\s*[^>]*>/gi, "")
    .replace(/<Bestiary Location:\s*[^>]*>/gi, "")
    .replace(/<Bestiary Lore:\s*[^>]*>/gi, "")
    .replace(/<Bestiary Name:\s*[^>]*>/gi, "")
    .replace(/<Bestiary Color:\s*[^>]*>/gi, "")
    .replace(/<Bestiary Kills:\s*[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s+|\s+$/g, "");
}

function writeBestiaryNote(note, entry, orderValue) {
  const lines = [];
  let source = String(note || "");
  const overrideTags = [];
  if (Array.isArray(entry.dropOverrides)) {
    const edited = new Set();
    entry.dropOverrides.forEach((override) => {
      const name = String((override && override.name) || "").trim();
      if (!name || /[:<>\r\n]/.test(name)) throw new Error("Invalid drop override item name.");
      const key = name.toUpperCase();
      if (edited.has(key)) return;
      edited.add(key);
      const value = normalizeDropRate(name, override.value);
      if (value) overrideTags.push("<Bestiary Drop Rate: " + name + ": " + value + ">");
      if (override.hideZero && usesDynamicDropRate(value)) {
        overrideTags.push("<Bestiary Hide Zero Drop: " + name + ">");
      }
    });
    source = source.split(/\r?\n/).filter((line) => {
      const rateMatch = line.match(DROP_RATE_TAG);
      const hideMatch = line.match(HIDE_ZERO_TAG);
      const name = rateMatch ? rateMatch[1] : hideMatch ? hideMatch[1] : "";
      return !name || !edited.has(name.trim().toUpperCase());
    }).join("\n");
  }
  const base = stripBestiaryTags(source);
  if (base) lines.push(base);
  if (overrideTags.length) lines.push(overrideTags.join("\n"));
  if (entry.hidden) lines.push("<Bestiary Hide>");
  else if (orderValue != null) lines.push("<Bestiary Order: " + orderValue + ">");
  if (entry.location) lines.push("<Bestiary Location: " + entry.location + ">");
  if (entry.lore) lines.push("<Bestiary Lore: " + entry.lore + ">");
  if (entry.revealName) lines.push("<Bestiary Name: " + entry.revealName + ">");
  if (entry.color) lines.push("<Bestiary Color: " + entry.color + ">");
  if (!(entry.hidden && (entry.revealKills == null || entry.revealKills === ""))) {
    lines.push("<Bestiary Kills: " + normalizeRevealKills(entry.revealKills) + ">");
  }
  return lines.join("\n\n");
}

function parseIdList(value) {
  if (Array.isArray(value)) return value.map(Number).filter((id) => id > 0);
  try {
    return parseIdList(JSON.parse(String(value || "[]")));
  } catch (error) {
    return String(value || "")
      .split(/[,\s]+/)
      .map(Number)
      .filter((id) => id > 0);
  }
}

function pluginParams(name) {
  const raw = fs.readFileSync(PLUGINS_PATH, "utf8");
  const match = raw.match(/var \$plugins\s*=\s*(\[[\s\S]*\]);/);
  if (!match) return {};
  const plugins = parseJson(match[1]);
  const plugin = plugins.find((entry) => entry && entry.name === name);
  return (plugin && plugin.parameters) || {};
}

function parsePassiveIds(note) {
  const ids = [];
  String(note || "").split(/[\r\n]+/).forEach((line) => {
    const list = line.match(/<(?:PASSIVE STATE):[ ]*(\d+(?:\s*,\s*\d+)*)>/i);
    if (list) {
      list[1].split(",").forEach((part) => {
        const id = Number(part.trim());
        if (id > 0) ids.push(id);
      });
    }
    const range = line.match(/<(?:PASSIVE STATE):[ ](\d+)[ ](?:THROUGH|to)[ ](\d+)>/i);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      for (let id = start; id <= end; id++) ids.push(id);
    }
  });
  return ids;
}

function parseElements(note) {
  const match = String(note || "").match(/<Element:\s*([^>]*)>/i);
  return match ? match[1].toUpperCase().split(",").map((part) => part.trim()).filter(Boolean) : [];
}

function resistIds(traits) {
  return (traits || [])
    .filter((trait) => trait && trait.code === 14)
    .map((trait) => Number(trait.dataId))
    .filter((id) => id > 0);
}

function noteCategories(note) {
  const categories = [];
  String(note || "").split(/[\r\n]+/).forEach((line) => {
    const match = line.match(/<CATEGORY:[ ](.*)>/i);
    if (match) categories.push(match[1].trim().toUpperCase());
  });
  return categories;
}

function buildStateCategories(states) {
  const categories = { ALL: [] };
  states.forEach((state) => {
    if (!state) return;
    categories.ALL.push(state.id);
    noteCategories(state.note).forEach((category) => {
      categories[category] = categories[category] || [];
      categories[category].push(state.id);
    });
  });
  return categories;
}

function categoryResistIds(note, categories, sourceId) {
  const ids = [];
  String(note || "").split(/[\r\n]+/).forEach((line) => {
    const match = line.match(/<Category Resist:[ ](.*)>/i);
    if (!match) return;
    match[1].toUpperCase().split(",").forEach((name) => {
      (categories[name.trim()] || []).forEach((id) => {
        if (id !== sourceId) ids.push(id);
      });
    });
  });
  return ids;
}

function stateResistIds(state, categories) {
  const ids = new Set(resistIds(state && state.traits));
  categoryResistIds(state && state.note, categories, state && state.id).forEach((id) => ids.add(id));
  return ids;
}

function immunityNoteIds(note) {
  const ids = [];
  const match = String(note || "").match(/<State (?:Immune|Immunity):[ ]*(\d+(?:\s*,\s*\d+)*)>/i);
  if (!match) return ids;
  match[1].split(",").forEach((part) => {
    const id = Number(part.trim());
    if (id > 0) ids.push(id);
  });
  return ids;
}

function passiveApplies(state, enemy, applied) {
  const note = String((state && state.note) || "");
  const block = note.match(/<Custom Passive Condition>\s*([\s\S]*?)<\/Custom Passive Condition>/i);
  if (!block) return true;
  const code = block[1];
  const neededCategories = [];
  const categoryPattern = /category\.contains\(\s*["']([^"']+)["']\s*\)/gi;
  let categoryMatch;
  while ((categoryMatch = categoryPattern.exec(code))) neededCategories.push(categoryMatch[1].toUpperCase());
  if (neededCategories.length) {
    const present = new Set((applied || []).flatMap((entry) => noteCategories(entry.note)));
    if (!neededCategories.every((category) => present.has(category))) return false;
  }
  const element = code.match(/elements\.contains\(\s*["']([^"']+)["']\s*\)/i);
  if (element) return enemy.elements.indexOf(element[1].toUpperCase()) >= 0;
  return true;
}

function enemyPassiveIds() {
  const params = pluginParams("YEP_AutoPassiveStates");
  const ids = parseIdList(params["Enemy Passives"]).concat(
    parseIdList(params["Enemy Passives List"]),
    parseIdList(params["Global Passives"]),
    parseIdList(params["Global Passives List"])
  );
  return ids.filter((id, index) => id > 0 && ids.indexOf(id) === index);
}

function collectEnemyImmunityIds(enemy, statesById, skillsById, sharedPassives, categories) {
  const ids = new Set(resistIds(enemy.traits));
  const passives = parsePassiveIds(enemy.note).concat(sharedPassives);
  (enemy.actions || []).forEach((action) => {
    const skill = skillsById[action.skillId];
    if (skill) parsePassiveIds(skill.note).forEach((id) => passives.push(id));
  });
  const applied = [];
  const appliedIds = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    passives.forEach((passiveId) => {
      if (appliedIds.has(passiveId)) return;
      const state = statesById[passiveId];
      if (!state || !passiveApplies(state, enemy, applied)) return;
      appliedIds.add(passiveId);
      applied.push(state);
      changed = true;
    });
  }
  applied.forEach((state) => {
    stateResistIds(state, categories).forEach((id) => ids.add(id));
    immunityNoteIds(state.note).forEach((id) => ids.add(id));
  });
  immunityNoteIds(enemy.note).forEach((id) => ids.add(id));
  return ids;
}

function readImmuneSettings() {
  if (!fs.existsSync(IMMUNE_STATES_PATH)) return { allowed: null, known: [] };
  const data = readJson(IMMUNE_STATES_PATH);
  return {
    allowed: Array.isArray(data.allowed) ? data.allowed.map(Number) : null,
    known: Array.isArray(data.known) ? data.known.map(Number) : [],
  };
}

function defaultAllowed(state) {
  return !!(state && state.name && state.iconIndex > 0);
}

function packImmuneStates() {
  const states = readJson(STATES_PATH);
  const skills = readJson(SKILLS_PATH);
  const enemies = readJson(ENEMIES_PATH);
  const statesById = {};
  const skillsById = {};
  states.forEach((state) => {
    if (state) statesById[state.id] = state;
  });
  skills.forEach((skill) => {
    if (skill) skillsById[skill.id] = skill;
  });
  const sharedPassives = enemyPassiveIds();
  const categories = buildStateCategories(states);
  const counts = {};
  enemies.forEach((enemy) => {
    if (!enemy) return;
    enemy.elements = parseElements(enemy.note);
    collectEnemyImmunityIds(enemy, statesById, skillsById, sharedPassives, categories).forEach((stateId) => {
      counts[stateId] = (counts[stateId] || 0) + 1;
    });
  });
  const settings = readImmuneSettings();
  const allowed = new Set(settings.allowed || []);
  const known = new Set(settings.known || []);
  return Object.keys(counts)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((id) => {
      const state = statesById[id];
      return state && state.name && state.iconIndex > 0;
    })
    .map((id) => {
      const state = statesById[id];
      const isKnown = known.has(id);
      const checked = settings.allowed
        ? (isKnown ? allowed.has(id) : defaultAllowed(state))
        : defaultAllowed(state);
      return {
        id: id,
        name: state.name || "",
        iconIndex: state.iconIndex || 0,
        enemyCount: counts[id],
        allowed: checked,
      };
    });
}

function writeImmuneStates(entries) {
  const known = [];
  const allowed = [];
  (entries || []).forEach((entry) => {
    const id = Number(entry && entry.id);
    if (!Number.isInteger(id) || id < 1) throw new Error("Immune state entries need a positive integer id.");
    if (known.indexOf(id) >= 0) return;
    known.push(id);
    if (entry.allowed) allowed.push(id);
  });
  known.sort((a, b) => a - b);
  allowed.sort((a, b) => a - b);
  fs.writeFileSync(IMMUNE_STATES_PATH, JSON.stringify({ allowed: allowed, known: known }, null, 2) + "\n", "utf8");
}

function packEnemies() {
  const refs = nameRefs();
  return readJson(ENEMIES_PATH)
    .filter(Boolean)
    .map((enemy) => {
      const parsed = parseBestiary(enemy.note);
      return {
        id: enemy.id,
        name: enemy.name,
        battlerName: enemy.battlerName,
        battlerHue: enemy.battlerHue || 0,
        gold: enemy.gold,
        exp: enemy.exp,
        params: enemy.params,
        note: enemy.note || "",
        hidden: parsed.hidden,
        order: parsed.order,
        location: parsed.location,
        lore: parsed.lore,
        revealName: parsed.revealName,
        color: parsed.color,
        revealKills: parsed.revealKills,
        sideview: parsed.sideview,
        scale: parsed.scale,
        breathingSpeed: parsed.breathingSpeed,
        floating: parsed.floating,
        armorWeakness: parsed.armorWeakness,
        drops: parseDrops(enemy.note, refs),
      };
    });
}

function isDropOverrideConfigured(drop) {
  const text = String((drop && drop.override) || "").trim();
  if (!text) return false;
  if (/^live$/i.test(text)) return true;
  if (text === "??%" || text === "??" || text === "???") return true;
  if (/^Eval\s+.+/i.test(text)) return true;
  return /^\d+(?:\.\d+)?\s*[%％]?$/.test(text);
}

function bestiaryWarnings() {
  return packEnemies()
    .filter((enemy) => !enemy.hidden)
    .map((enemy) => {
      const issues = [];
      if (!enemy.location) issues.push("missing location");
      if (!enemy.lore) issues.push("missing lore");
      if (enemy.name === "???" && !enemy.revealName) issues.push("missing reveal name");
      if (enemy.revealKills === "" || enemy.revealKills == null) issues.push("missing kills to reveal");
      if ((enemy.drops || []).some((drop) => drop.conditional && !isDropOverrideConfigured(drop))) {
        issues.push("unconfigured drops");
      }
      return issues.length ? { id: enemy.id, name: enemy.name, issues: issues } : null;
    })
    .filter(Boolean);
}

function validatePayload(payload) {
  if (!payload || !Array.isArray(payload.entries)) {
    throw new Error("Save payload must contain an entries array.");
  }
  const ids = new Set();
  payload.entries.forEach((entry, index) => {
    const id = Number(entry && entry.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new Error("Entry " + (index + 1) + " needs a positive integer id.");
    }
    if (ids.has(id)) throw new Error("Duplicate enemy id " + id + ".");
    ids.add(id);
    if (!entry.hidden || (entry.revealKills != null && entry.revealKills !== "")) {
      try {
        normalizeRevealKills(entry.revealKills);
      } catch (error) {
        throw new Error("Enemy " + id + ": " + error.message);
      }
    }
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");

  try {
    if (req.method === "GET" && url.pathname === "/api/bestiary") {
      send(res, 200, JSON.stringify({ enemies: packEnemies(), immuneStates: packImmuneStates() }), MIME[".json"]);
      return;
    }

    if (req.method === "PUT" && url.pathname === "/api/bestiary") {
      const raw = await collectBody(req);
      const payload = JSON.parse(raw);
      validatePayload(payload);
      if (payload.immuneStates) writeImmuneStates(payload.immuneStates);
      const enemies = readJson(ENEMIES_PATH);
      if (!Array.isArray(enemies)) throw new Error("Enemies.json must be an array.");
      const byId = new Map(payload.entries.map((entry) => [Number(entry.id), entry]));
      const visibleOrder = payload.entries.filter((entry) => !entry.hidden).map((entry) => Number(entry.id));
      enemies.forEach((enemy) => {
        if (!enemy) return;
        const entry = byId.get(enemy.id);
        if (!entry) return;
        const orderIndex = visibleOrder.indexOf(enemy.id);
        const orderValue = entry.hidden || orderIndex < 0 ? null : orderIndex + 1;
        enemy.note = writeBestiaryNote(enemy.note, {
          hidden: !!entry.hidden,
          location: String(entry.location || "").trim(),
          lore: String(entry.lore || "").trim(),
          revealName: String(entry.revealName || "").trim(),
          color: String(entry.color || "").trim(),
          revealKills: entry.revealKills,
          dropOverrides: entry.dropOverrides,
        }, orderValue);
        enemy.dropItems = [];
      });
      fs.writeFileSync(ENEMIES_PATH + ".bak", fs.readFileSync(ENEMIES_PATH));
      fs.writeFileSync(ENEMIES_PATH, JSON.stringify(enemies, null, 2) + "\n", "utf8");
      send(res, 200, JSON.stringify({ ok: true, backup: "data/Enemies.json.bak" }), MIME[".json"]);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/database") {
      send(res, 200, JSON.stringify({
        items: compactDatabase(path.join(DATA_DIR, "Items.json")),
        weapons: compactDatabase(path.join(DATA_DIR, "Weapons.json")),
        armors: compactDatabase(path.join(DATA_DIR, "Armors.json")),
        iconCount: iconCount(),
      }), MIME[".json"]);
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/game/")) {
      serveFile(res, safeJoin(ROOT, decodeURIComponent(url.pathname.slice("/game/".length))));
      return;
    }

    const relative = url.pathname === "/" ? "index.html" : url.pathname;
    serveFile(res, safeJoin(EDITOR_DIR, relative));
  } catch (error) {
    send(res, 400, JSON.stringify({ ok: false, error: error.message }), MIME[".json"]);
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.log("Bestiary editor already running at http://127.0.0.1:" + PORT);
    process.exit(0);
  }
  throw error;
});

if (require.main === module) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log("Bestiary editor running at http://127.0.0.1:" + PORT);
    console.log("Editing " + ENEMIES_PATH);
  });
}

module.exports = { packImmuneStates, writeImmuneStates, packEnemies, bestiaryWarnings };
