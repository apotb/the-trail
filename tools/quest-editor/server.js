const http = require("http");
const fs = require("fs");
const path = require("path");

const EDITOR_DIR = __dirname;
const ROOT = path.resolve(__dirname, "../..");
const QUESTS_PATH = path.join(ROOT, "data", "Quests.json");
const DATA_DIR = path.join(ROOT, "data");
const ICONSET_PATH = path.join(ROOT, "img", "system", "IconSet.png");
const PORT = Number(process.env.QUEST_EDITOR_PORT) || 8765;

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

function compactActors(filePath) {
  const rows = readJson(filePath);
  return rows
    .filter(Boolean)
    .map((row) => ({
      id: row.id,
      name: row.name || "",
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

function validateQuests(payload) {
  if (!payload || !Array.isArray(payload.quests)) {
    throw new Error("Quests.json must contain a quests array.");
  }
  const ids = new Set();
  payload.quests.forEach((quest, index) => {
    if (!quest || typeof quest !== "object") {
      throw new Error("Quest " + (index + 1) + " is not an object.");
    }
    const id = Number(quest.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new Error("Quest " + (index + 1) + " needs a positive integer id.");
    }
    if (ids.has(id)) {
      throw new Error("Duplicate quest id " + id + ".");
    }
    ids.add(id);
  });
}

function parseNumericRange(str) {
  const through = String(str || "").match(/(\d+)[ ](?:THROUGH|to)[ ](\d+)/i);
  if (through) {
    const start = Math.min(parseInt(through[1], 10), parseInt(through[2], 10));
    const end = Math.max(parseInt(through[1], 10), parseInt(through[2], 10));
    const range = [];
    for (let n = start; n <= end; n += 1) range.push(n);
    return range;
  }
  return String(str || "")
    .split(",")
    .map((part) => parseInt(part, 10))
    .filter((n) => Number.isInteger(n));
}

function mapNames() {
  const names = {};
  const infosPath = path.join(DATA_DIR, "MapInfos.json");
  if (!fs.existsSync(infosPath)) return names;
  readJson(infosPath)
    .filter(Boolean)
    .forEach((info) => {
      names[info.id] = info.name || "";
    });
  return names;
}

function sourceLabel(fileName, names) {
  const match = fileName.match(/^Map(\d+)\.json$/i);
  if (!match) return fileName;
  const id = Number(match[1]);
  const name = names[id];
  return name ? fileName + " (" + name + ")" : fileName;
}

function collectEventLists(data, fileName) {
  const lists = [];
  if (Array.isArray(data)) {
    data.filter(Boolean).forEach((entry) => {
      if (entry.list) lists.push({ event: entry.name || fileName, list: entry.list });
      (entry.pages || []).forEach((page, pageIndex) => {
        lists.push({
          event: (entry.name || "troop") + " p" + (pageIndex + 1),
          list: page.list || [],
        });
      });
    });
  } else if (data && Array.isArray(data.events)) {
    data.events.filter(Boolean).forEach((event) => {
      (event.pages || []).forEach((page, pageIndex) => {
        lists.push({
          event: (event.name || "event") + " p" + (pageIndex + 1),
          list: page.list || [],
        });
      });
    });
  }
  return lists;
}

function pushCommand(commands, row) {
  commands.push(row);
}

function parsePluginCommand(command, source, event, commands) {
  if (!/^Quest\b/i.test(command)) return;
  const line = command.replace(/^Quest\s+/i, "").trim();
  let match;

  if ((match = line.match(/^Add\s+(.*)$/i))) {
    parseNumericRange(match[1]).forEach((questId) => {
      pushCommand(commands, { source, event, command, questId, kind: "add" });
    });
    return;
  }
  if ((match = line.match(/^Remove\s+(.*)$/i))) {
    parseNumericRange(match[1]).forEach((questId) => {
      pushCommand(commands, { source, event, command, questId, kind: "remove" });
    });
    return;
  }
  if ((match = line.match(/^Set (Completed|Failed|Available)\s+(.*)$/i))) {
    parseNumericRange(match[2]).forEach((questId) => {
      pushCommand(commands, {
        source,
        event,
        command,
        questId,
        kind: "status",
      });
    });
    return;
  }
  if ((match = line.match(/^Journal Open To\s+(\d+)$/i))) {
    pushCommand(commands, {
      source,
      event,
      command,
      questId: Number(match[1]),
      kind: "add",
    });
    return;
  }
  if ((match = line.match(/^(\d+)\s+Change Description Entry To\s+(\d+)$/i))) {
    pushCommand(commands, {
      source,
      event,
      command,
      questId: Number(match[1]),
      kind: "description",
      index: Number(match[2]),
    });
    return;
  }
  if ((match = line.match(/^(\d+)\s+Change Subtext Entry To\s+(\d+)$/i))) {
    pushCommand(commands, {
      source,
      event,
      command,
      questId: Number(match[1]),
      kind: "subtext",
      index: Number(match[2]),
    });
    return;
  }
  if ((match = line.match(/^(\d+)\s+(Show|Hide|Complete|Fail|Normalize)(?: All)? Objective(?:s)?(?:\s+(.*))?$/i))) {
    const questId = Number(match[1]);
    const all = /All/i.test(match[0]) && !match[3];
    const indexes = all ? [] : parseNumericRange(match[3] || "");
    if (all) {
      pushCommand(commands, { source, event, command, questId, kind: "objective-all" });
    } else {
      indexes.forEach((index) => {
        pushCommand(commands, {
          source,
          event,
          command,
          questId,
          kind: "objective",
          index,
        });
      });
    }
    return;
  }
  if ((match = line.match(/^(\d+)\s+(Show|Hide|Claim|Deny|Normalize)(?: All)? Reward(?:s)?(?:\s+(.*))?$/i))) {
    const questId = Number(match[1]);
    const all = /All/i.test(match[0]) && !match[3];
    const indexes = all ? [] : parseNumericRange(match[3] || "");
    if (all) {
      pushCommand(commands, { source, event, command, questId, kind: "reward-all" });
    } else {
      indexes.forEach((index) => {
        pushCommand(commands, {
          source,
          event,
          command,
          questId,
          kind: "reward",
          index,
        });
      });
    }
  }
}

function parseScriptCommand(script, source, event, commands) {
  const text = String(script || "");
  const patterns = [
    { re: /\$gameSystem\.questAdd\((\d+)\)/g, kind: "add" },
    { re: /\$gameSystem\.questRemove\((\d+)\)/g, kind: "remove" },
    { re: /\$gameSystem\.questChangeDescriptionIndex\((\d+)\s*,\s*(\d+)\)/g, kind: "description" },
    { re: /\$gameSystem\.questChangeSubtextIndex\((\d+)\s*,\s*(\d+)\)/g, kind: "subtext" },
    { re: /\$gameSystem\.questObjectives(?:Show|Hide|Complete|Fail|Normal)\((\d+)\s*,\s*(\d+)\)/g, kind: "objective" },
    { re: /\$gameSystem\.questRewards(?:Show|Hide|Claim|Deny|Normal)\((\d+)\s*,\s*(\d+)\)/g, kind: "reward" },
  ];
  patterns.forEach((pattern) => {
    let match;
    const re = new RegExp(pattern.re.source, "g");
    while ((match = re.exec(text))) {
      const row = {
        source,
        event,
        command: match[0],
        questId: Number(match[1]),
        kind: pattern.kind,
      };
      if (match[2] !== undefined) row.index = Number(match[2]);
      pushCommand(commands, row);
    }
  });
}

function scanFile(filePath, fileName, names, commands) {
  if (!fs.existsSync(filePath)) return;
  const data = readJson(filePath);
  const source = sourceLabel(fileName, names);
  collectEventLists(data, fileName).forEach((entry) => {
    entry.list.forEach((cmd) => {
      if (!cmd || !Array.isArray(cmd.parameters)) return;
      if (cmd.code === 356 && typeof cmd.parameters[0] === "string") {
        parsePluginCommand(cmd.parameters[0], source, entry.event, commands);
      }
      if ((cmd.code === 355 || cmd.code === 655 || cmd.code === 111) && cmd.parameters[0] != null) {
        const script = Array.isArray(cmd.parameters) ? cmd.parameters[cmd.parameters.length - 1] : cmd.parameters[0];
        if (typeof script === "string") parseScriptCommand(script, source, entry.event, commands);
        if (typeof cmd.parameters[1] === "string") {
          parseScriptCommand(cmd.parameters[1], source, entry.event, commands);
        }
      }
    });
  });
}

function scanNotes(fileName, commands) {
  const filePath = path.join(DATA_DIR, fileName);
  if (!fs.existsSync(filePath)) return;
  readJson(filePath)
    .filter(Boolean)
    .forEach((row) => {
      parseScriptCommand(row.note || "", fileName, row.name || "#" + row.id, commands);
    });
}

function scanQuestCommands() {
  const names = mapNames();
  const commands = [];
  fs.readdirSync(DATA_DIR).forEach((fileName) => {
    if (/^Map\d+\.json$/i.test(fileName) || fileName === "CommonEvents.json" || fileName === "Troops.json") {
      scanFile(path.join(DATA_DIR, fileName), fileName, names, commands);
    }
  });
  ["Items.json", "Weapons.json", "Armors.json"].forEach((fileName) => scanNotes(fileName, commands));

  const quests = (readJson(QUESTS_PATH).quests || []).map((quest) => ({
    id: Number(quest.id),
    objectives: Array.isArray(quest["Objectives List"]) ? quest["Objectives List"].length : 0,
    rewards: Array.isArray(quest["Rewards List"]) ? quest["Rewards List"].length : 0,
    descriptions: Array.isArray(quest.Description) ? quest.Description.length : 0,
    subtexts: Array.isArray(quest.Subtext) ? quest.Subtext.length : 0,
  }));
  const byId = new Map(quests.map((quest) => [quest.id, quest]));
  const added = new Set();
  const issues = [];

  commands.forEach((row) => {
    if (row.kind === "add") added.add(row.questId);
    const quest = byId.get(row.questId);
    if (!quest) {
      issues.push({
        questId: row.questId,
        source: row.source,
        event: row.event,
        command: row.command,
        message: "Quest " + row.questId + " is missing from Quests.json",
      });
      return;
    }
    if (row.kind === "objective" && (row.index < 1 || row.index > quest.objectives)) {
      issues.push({
        questId: row.questId,
        source: row.source,
        event: row.event,
        command: row.command,
        message:
          "Quest " +
          row.questId +
          " has " +
          quest.objectives +
          " objective" +
          (quest.objectives === 1 ? "" : "s"),
      });
    }
    if (row.kind === "reward" && (row.index < 1 || row.index > quest.rewards)) {
      issues.push({
        questId: row.questId,
        source: row.source,
        event: row.event,
        command: row.command,
        message:
          "Quest " +
          row.questId +
          " has " +
          quest.rewards +
          " reward" +
          (quest.rewards === 1 ? "" : "s"),
      });
    }
    if (row.kind === "description" && (row.index < 1 || row.index > quest.descriptions)) {
      issues.push({
        questId: row.questId,
        source: row.source,
        event: row.event,
        command: row.command,
        message:
          "Quest " +
          row.questId +
          " has " +
          quest.descriptions +
          " description entr" +
          (quest.descriptions === 1 ? "y" : "ies"),
      });
    }
    if (row.kind === "subtext" && quest.subtexts > 0 && (row.index < 1 || row.index > quest.subtexts)) {
      issues.push({
        questId: row.questId,
        source: row.source,
        event: row.event,
        command: row.command,
        message:
          "Quest " +
          row.questId +
          " has " +
          quest.subtexts +
          " subtext entr" +
          (quest.subtexts === 1 ? "y" : "ies"),
      });
    }
  });

  const neverAdded = quests.filter((quest) => !added.has(quest.id)).map((quest) => quest.id);
  neverAdded.forEach((questId) => {
    issues.push({
      questId,
      source: "",
      event: "",
      command: "",
      message: "No Quest Add command found for quest " + questId,
    });
  });

  const byQuest = {};
  quests.forEach((quest) => {
    byQuest[quest.id] = {
      added: added.has(quest.id),
      commands: commands.filter((row) => row.questId === quest.id),
      issues: issues.filter((issue) => issue.questId === quest.id),
    };
  });

  return { commands, issues, neverAdded, byQuest };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");

  try {
    if (req.method === "GET" && url.pathname === "/api/quests") {
      const payload = readJson(QUESTS_PATH);
      send(res, 200, JSON.stringify(payload), MIME[".json"]);
      return;
    }

    if (req.method === "PUT" && url.pathname === "/api/quests") {
      const raw = await collectBody(req);
      const payload = JSON.parse(raw);
      validateQuests(payload);
      const pretty = JSON.stringify(payload, null, 2) + "\n";
      fs.writeFileSync(QUESTS_PATH + ".bak", fs.readFileSync(QUESTS_PATH));
      fs.writeFileSync(QUESTS_PATH, pretty, "utf8");
      send(res, 200, JSON.stringify({ ok: true, backup: "data/Quests.json.bak" }), MIME[".json"]);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/database") {
      const payload = {
        items: compactDatabase(path.join(DATA_DIR, "Items.json")),
        weapons: compactDatabase(path.join(DATA_DIR, "Weapons.json")),
        armors: compactDatabase(path.join(DATA_DIR, "Armors.json")),
        actors: compactActors(path.join(DATA_DIR, "Actors.json")),
        iconCount: iconCount(),
      };
      send(res, 200, JSON.stringify(payload), MIME[".json"]);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/quest-commands") {
      send(res, 200, JSON.stringify(scanQuestCommands()), MIME[".json"]);
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/game/")) {
      const filePath = safeJoin(ROOT, url.pathname.slice("/game/".length));
      serveFile(res, filePath);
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
    console.log("Quest editor already running at http://127.0.0.1:" + PORT);
    process.exit(0);
  }
  throw error;
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Quest editor running at http://127.0.0.1:" + PORT);
  console.log("Editing " + QUESTS_PATH);
});
