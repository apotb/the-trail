const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { spawn } = require("child_process");
const WebSocket = require("ws");

const HOST_DIR = __dirname;
const ROOT = path.resolve(HOST_DIR, "../..");
const PUBLIC_DIR = path.join(HOST_DIR, "public");
const CONFIG_PATH = path.join(HOST_DIR, "config.json");
const EXAMPLE_PATH = path.join(HOST_DIR, "config.json.example");
const SERVER_DIR = path.join(ROOT, "server");
const SERVER_SCRIPT = path.join(ROOT, "js", "server.js");
const STATUS_PATH = path.join(SERVER_DIR, "data", "status.json");
const LOG_DIR = path.join(SERVER_DIR, "logs");

const MAX_LOG_LINES = 2000;
const MAX_LOG_FILE = 5 * 1024 * 1024;
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const PREVIEW_LIMIT = 2 * 1024 * 1024;
const LEADERBOARDS = ["Bits Collected", "Damage Dealt", "Enemies Defeated", "Playtime", "Fish Caught", "Potatoes Peeled"];

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.copyFileSync(EXAMPLE_PATH, CONFIG_PATH);
    console.error(`Created ${CONFIG_PATH}. Set a dashboard password there, then start the host again.`);
    process.exit(1);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    console.error(`Could not read ${CONFIG_PATH}: ${err.message}`);
    process.exit(1);
  }
  const config = { ...JSON.parse(fs.readFileSync(EXAMPLE_PATH, "utf8")), ...raw };
  if (typeof config.password !== "string" || config.password === "change-me" || config.password.length < 8) {
    console.error(`Set "password" in ${CONFIG_PATH} to at least 8 characters.`);
    process.exit(1);
  }
  if (!Number.isInteger(config.dashboardPort) || config.dashboardPort < 1 || config.dashboardPort > 65535) {
    console.error(`"dashboardPort" in ${CONFIG_PATH} must be a valid port.`);
    process.exit(1);
  }
  if (config.discordWebhook && !/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+\/?$/.test(config.discordWebhook)) {
    console.error(`"discordWebhook" in ${CONFIG_PATH} is not a Discord webhook URL.`);
    process.exit(1);
  }
  if (config.tailscaleAddress && !isTailscaleAddress(config.tailscaleAddress)) {
    console.error(`"tailscaleAddress" in ${CONFIG_PATH} must be a Tailscale IPv4 address (100.64.x.x to 100.127.x.x).`);
    process.exit(1);
  }
  config.nodePath = config.nodePath || process.execPath;
  return config;
}

function isTailscaleAddress(address) {
  const parts = String(address).split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

const config = loadConfig();

// Logs

const logs = [];
let logSeq = 0;
let logFile = path.join(LOG_DIR, "host.log");

function steamKey() {
  try {
    const text = fs.readFileSync(path.join(SERVER_DIR, "server.properties"), "utf8");
    const match = /^[ \t]*steam-api-key[ \t]*=[ \t]*([^\r\n]*)/m.exec(text);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

let cachedKey = steamKey();

function redact(text) {
  let out = String(text).replace(/^([ \t]*steam-api-key[ \t]*=[ \t]*)[^\r\n]+/gim, "$1********");
  for (const secret of [cachedKey, process.env.STEAM_API_KEY, config.discordWebhook]) {
    if (secret && secret.length >= 8) out = out.split(secret).join("********");
  }
  return out;
}

function addLog(source, line) {
  const text = redact(String(line).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
  const entry = { seq: ++logSeq, time: Date.now(), source, text };
  logs.push(entry);
  if (logs.length > MAX_LOG_LINES) logs.splice(0, logs.length - MAX_LOG_LINES);
  const formatted = `${new Date(entry.time).toISOString()} [${source}] ${text}`;
  console.log(formatted);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_FILE) {
      fs.renameSync(logFile, path.join(LOG_DIR, "host.old.log"));
    }
    fs.appendFileSync(logFile, formatted + "\n");
  } catch {}
}

// Discord

let alertChain = Promise.resolve();

function alert(message) {
  addLog("host", message);
  if (!config.discordWebhook) return Promise.resolve("Discord alerts are off.");
  alertChain = alertChain.then(async () => {
    let error = null;
    try {
      const res = await fetch(config.discordWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "The Trail Server", content: redact(message).slice(0, 1900), allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) error = `Discord alert failed with HTTP ${res.status}`;
    } catch (err) {
      error = `Discord alert failed: ${err.message}`;
    }
    if (error) addLog("host", error);
    return error;
  });
  return alertChain;
}

// Supervisor

function readStatus() {
  try {
    return JSON.parse(fs.readFileSync(STATUS_PATH, "utf8"));
  } catch {
    return null;
  }
}

class Service {
  constructor(name, label, command, args, options = {}) {
    this.name = name;
    this.label = label;
    this.command = command;
    this.args = args;
    this.options = options;
    this.child = null;
    this.state = "stopped";
    this.wanted = false;
    this.startedAt = 0;
    this.failures = 0;
    this.retryTimer = null;
    this.readyTimer = null;
    this.lastAlert = 0;
    this.recovering = false;
    this.exitPromise = Promise.resolve();
    this.readyPromise = Promise.resolve(false);
    this.queue = Promise.resolve();
  }

  run(task) {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  launch() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.child || shuttingDown) return;
    if (this.options.beforeStart) this.options.beforeStart();
    this.state = "starting";
    this.startedAt = Date.now();
    addLog("host", `Starting ${this.label}`);

    let settleReady;
    this.readyPromise = new Promise((resolve) => (settleReady = resolve));
    const ready = () => {
      if (this.child !== child || this.state !== "starting") return;
      clearInterval(this.readyTimer);
      this.state = "running";
      settleReady(true);
      setTimeout(checkPublic, 25000).unref();
      if (this.recovering) {
        this.recovering = false;
        alert(`${this.label} restarted successfully.`);
      }
    };

    let child;
    try {
      child = spawn(this.command, this.args, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (err) {
      addLog(this.name, err.message);
      this.state = "stopped";
      settleReady(false);
      this.crashed(err.message);
      return;
    }
    this.child = child;
    child.stdin.on("error", () => {});
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => {
        addLog(this.name, line);
        if (this.options.readyLine && this.options.readyLine.test(line)) ready();
      });
    }
    if (this.options.isReady) {
      this.readyTimer = setInterval(() => {
        if (this.options.isReady(child.pid)) ready();
      }, 500);
    }

    let done = false;
    this.exitPromise = new Promise((resolve) => {
      const finish = (reason) => {
        if (done) return;
        done = true;
        clearInterval(this.readyTimer);
        settleReady(false);
        this.child = null;
        const wasStopping = this.state === "stopping";
        this.state = "stopped";
        addLog("host", `${this.label} exited (${reason})`);
        resolve();
        if (!wasStopping && this.wanted && !shuttingDown) this.crashed(reason);
      };
      child.on("error", (err) => {
        addLog(this.name, err.message);
        if (!child.pid) finish(err.code || err.message);
      });
      child.on("close", (code, signal) => finish(signal || `code ${code}`));
    });
  }

  crashed(reason) {
    if (Date.now() - this.startedAt > 60000) this.failures = 0;
    this.failures++;
    const delay = Math.min(60000, 2000 * 2 ** (this.failures - 1));
    const now = Date.now();
    if (this.manualRestart) {
      this.recovering = true;
    } else if (this.failures === 1 || now - this.lastAlert > 10 * 60 * 1000) {
      this.lastAlert = now;
      alert(this.failures === 1
        ? `${this.label} stopped unexpectedly (${reason}). Restarting.`
        : `${this.label} restart failed (${reason}). Attempt ${this.failures}.`);
      this.recovering = true;
    }
    this.state = "backoff";
    addLog("host", `Restarting ${this.label} in ${delay / 1000}s`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted) this.launch();
    }, delay);
  }

  start() {
    this.wanted = true;
    if (!this.child) {
      this.failures = 0;
      this.launch();
    }
  }

  async stop() {
    this.wanted = false;
    this.recovering = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const child = this.child;
    if (!child) {
      this.state = "stopped";
      return;
    }
    this.state = "stopping";
    addLog("host", `Stopping ${this.label}`);
    if (this.options.graceful) child.stdin.write("stop\n");
    else child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    await this.exitPromise;
    clearTimeout(timer);
  }

  async waitReady(ms) {
    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(() => resolve(false), ms)));
    const ok = await Promise.race([this.readyPromise, timeout]);
    clearTimeout(timer);
    return ok;
  }

  async restart() {
    await this.stop();
    await this.relaunch();
  }

  async relaunch() {
    this.manualRestart = true;
    this.start();
    const ok = await this.waitReady(30000);
    this.manualRestart = false;
    if (ok) alert(`${this.label} restarted successfully.`);
    else {
      alert(`${this.label} restart failed.`);
      this.recovering = this.wanted;
      this.lastAlert = Date.now();
    }
  }

  snapshot() {
    return {
      state: this.state,
      wanted: this.wanted,
      pid: this.child ? this.child.pid : null,
      startedAt: this.child ? this.startedAt : null,
      failures: this.failures,
    };
  }
}

const game = new Service("server", "Game server", config.nodePath, [SERVER_SCRIPT, "--host"], {
  graceful: true,
  beforeStart: () => (cachedKey = steamKey()),
  isReady: (pid) => {
    const status = readStatus();
    return !!status && status.pid === pid;
  },
});

const tunnelArgs = Array.isArray(config.tunnelArgs) ? config.tunnelArgs : ["tunnel", "run", config.tunnelName];
const tunnel = new Service("tunnel", "Cloudflare tunnel", config.cloudflaredPath, tunnelArgs, {
  readyLine: /Registered tunnel connection/,
});

const services = { server: game, tunnel };

function control(target, action) {
  const list = target === "both" ? [game, tunnel] : [services[target]];
  if (action === "start") {
    if (target === "both") {
      game.run(async () => {
        game.start();
        await game.waitReady(15000);
      });
      tunnel.run(async () => {
        await game.queue;
        tunnel.start();
      });
      return;
    }
    list[0].run(() => list[0].start());
  } else if (action === "stop") {
    for (const service of [...list].reverse()) service.run(() => service.stop());
  } else if (action === "restart") {
    if (target === "both") {
      const tunnelStopped = tunnel.run(() => tunnel.stop());
      const gameRestarted = game.run(async () => {
        await tunnelStopped;
        await game.restart();
      });
      tunnel.run(async () => {
        await gameRestarted;
        await tunnel.relaunch();
      });
      return;
    }
    list[0].run(() => list[0].restart());
  }
}

// Public hostname check

const publicCheck = { ok: null, checkedAt: null, error: "" };
let publicFailures = 0;
let publicAlerted = false;

function probePublic() {
  return new Promise((resolve) => {
    let ws;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.terminate(); } catch {}
      resolve(error);
    };
    const timer = setTimeout(() => finish("timed out"), 10000);
    try {
      ws = new WebSocket(config.publicUrl, { handshakeTimeout: 10000 });
    } catch (err) {
      return finish(err.message);
    }
    ws.on("open", () => ws.send(JSON.stringify({ type: "ping" })));
    ws.on("message", (data) => {
      try {
        if (JSON.parse(data.toString()).type === "pong") finish(null);
      } catch {}
    });
    ws.on("unexpected-response", (req, res) => finish(`HTTP ${res.statusCode}`));
    ws.on("error", (err) => finish(err.message));
    ws.on("close", () => finish("connection closed"));
  });
}

async function checkPublic() {
  if (!config.publicUrl) return;
  const up = [game, tunnel].every((s) => s.state === "running" && Date.now() - s.startedAt > 20000);
  if (!up) {
    publicCheck.ok = null;
    publicCheck.error = "";
    publicFailures = 0;
    return;
  }
  const error = await probePublic();
  if (game.state !== "running" || tunnel.state !== "running") return;
  publicCheck.ok = !error;
  publicCheck.checkedAt = Date.now();
  publicCheck.error = error || "";
  if (error) {
    publicFailures++;
    if (publicFailures >= 2 && !publicAlerted) {
      publicAlerted = true;
      alert(`Public check of ${config.publicUrl} failed (${error}).`);
    }
  } else {
    publicFailures = 0;
    if (publicAlerted) {
      publicAlerted = false;
      alert(`${config.publicUrl} is reachable again.`);
    }
  }
}

// Admin commands

function field(value, max = 200) {
  return String(value ?? "").replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ").trim().slice(0, max);
}

function token(value, label) {
  const text = field(value, 40);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(text)) throw new HttpError(400, `Enter a valid ${label}.`);
  return text;
}

function guildId(value) {
  const text = field(value, 12);
  if (!/^\d+$/.test(text)) throw new HttpError(400, "Enter a numeric guild ID.");
  return text;
}

function buildCommand(body) {
  switch (body.command) {
    case "players":
    case "lobbies":
    case "guilds":
    case "backup":
      return body.command;
    case "say": {
      const message = field(body.message);
      if (!message) throw new HttpError(400, "Enter a message.");
      return `say ${message}`;
    }
    case "kick": {
      const target = field(body.target, 64);
      if (!target) throw new HttpError(400, "Enter a player ID or name.");
      return `kick ${target}`;
    }
    case "ban":
    case "mute": {
      const parts = [body.command, token(body.target, "player ID")];
      const duration = field(body.duration, 12);
      if (duration) {
        if (!/^\d+[smhdw]$/i.test(duration)) throw new HttpError(400, "Use a duration like 30m, 12h, 7d, or 2w.");
        parts.push(duration);
      }
      const reason = field(body.reason, 120);
      if (reason) parts.push(reason);
      return parts.join(" ");
    }
    case "unban":
    case "unmute":
      return `${body.command} ${token(body.target, "player ID")}`;
    case "guild-reset": {
      const name = field(body.field, 20);
      if (!["name", "tag", "description", "motd", "renown"].includes(name)) throw new HttpError(400, "Choose a guild field.");
      const parts = ["guild", "reset", guildId(body.guild), name];
      const amount = field(body.amount, 16);
      if (name === "renown" && amount) {
        if (!/^\d+$/.test(amount)) throw new HttpError(400, "Renown must be a whole number.");
        parts.push(amount);
      }
      return parts.join(" ");
    }
    case "guild-disband":
      return `guild disband ${guildId(body.guild)}`;
    case "leaderboard-clear": {
      const id = token(body.target, "player ID");
      const board = field(body.board, 40);
      if (board && !LEADERBOARDS.includes(board)) throw new HttpError(400, "Unknown leaderboard.");
      return `leaderboard clear ${id}${board ? ` ${board}` : ""}`;
    }
    default:
      throw new HttpError(400, "Unknown command.");
  }
}

// File manager

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function resolveServerPath(relative) {
  const input = String(relative || "");
  if (input.includes("\0") || input.includes("\\") || input.includes(":") || input.startsWith("/")) {
    throw new HttpError(400, "Invalid path.");
  }
  const parts = input.split("/").filter(Boolean);
  if (!fs.existsSync(SERVER_DIR)) throw new HttpError(404, "The server folder does not exist yet.");
  const root = fs.realpathSync(SERVER_DIR);
  let current = root;
  for (const part of parts) {
    if (part === "." || part === ".." || /[. ]$/.test(part)) throw new HttpError(400, "Invalid path.");
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      throw new HttpError(404, "Not found.");
    }
    if (stat.isSymbolicLink()) throw new HttpError(403, "Links are not allowed.");
  }
  const real = fs.realpathSync(current);
  if (real !== root && !real.startsWith(root + path.sep)) throw new HttpError(403, "Invalid path.");
  return { full: real, relative: parts.join("/") };
}

function listFolder(relative) {
  const target = resolveServerPath(relative);
  if (!fs.statSync(target.full).isDirectory()) throw new HttpError(400, "Not a folder.");
  const entries = [];
  for (const entry of fs.readdirSync(target.full, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) continue;
    try {
      const stat = fs.statSync(path.join(target.full, entry.name));
      entries.push({ name: entry.name, folder: entry.isDirectory(), size: entry.isDirectory() ? null : stat.size, modified: stat.mtimeMs });
    } catch {}
  }
  entries.sort((a, b) => (b.folder - a.folder) || a.name.localeCompare(b.name));
  return { path: target.relative, entries };
}

function readServerFile(relative) {
  const target = resolveServerPath(relative);
  const stat = fs.statSync(target.full);
  if (!stat.isFile()) throw new HttpError(400, "Not a file.");
  cachedKey = steamKey();
  const content = redact(fs.readFileSync(target.full, "utf8"));
  return { path: target.relative, name: path.basename(target.full), size: stat.size, modified: stat.mtimeMs, content };
}

function previewFile(relative) {
  const file = readServerFile(relative);
  if (file.name.toLowerCase().endsWith(".json")) {
    try {
      file.content = JSON.stringify(JSON.parse(file.content), null, 2);
    } catch {}
  }
  if (file.content.length > PREVIEW_LIMIT) {
    file.content = file.content.slice(-PREVIEW_LIMIT);
    file.truncated = true;
  }
  return file;
}

// Dashboard HTTP

const sessions = new Map();
const loginAttempts = new Map();
const passwordHash = crypto.createHash("sha256").update(config.password).digest();
const boundAddresses = new Set();

function send(res, status, body, type = "application/json; charset=utf-8", headers = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...headers,
  });
  res.end(body);
}

function json(res, status, data, headers) {
  send(res, status, JSON.stringify(data), "application/json; charset=utf-8", headers);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 16 * 1024) {
        reject(new HttpError(413, "Request too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
        resolve(data);
      } catch {
        reject(new HttpError(400, "Invalid request."));
      }
    });
    req.on("error", reject);
  });
}

function sessionToken(req) {
  const match = /(?:^|;\s*)trail_host=([a-f0-9]{64})/.exec(req.headers.cookie || "");
  return match ? match[1] : null;
}

function loggedIn(req) {
  const key = sessionToken(req);
  const expires = key && sessions.get(key);
  if (!expires) return false;
  if (expires < Date.now()) {
    sessions.delete(key);
    return false;
  }
  return true;
}

function allowedHost(host) {
  if (!host) return false;
  const [name, port] = host.toLowerCase().split(":");
  if (Number(port || 80) !== config.dashboardPort) return false;
  const machine = os.hostname().toLowerCase();
  return name === "localhost" || boundAddresses.has(name) || name === machine || (name.startsWith(machine + ".") && name.endsWith(".ts.net"));
}

function login(req, res, body) {
  const ip = req.socket.remoteAddress;
  const now = Date.now();
  const attempt = loginAttempts.get(ip) || { count: 0, since: now };
  if (now - attempt.since > 15 * 60 * 1000) Object.assign(attempt, { count: 0, since: now });
  if (attempt.count >= 10) throw new HttpError(429, "Too many attempts. Try again later.");
  const given = crypto.createHash("sha256").update(String(body.password ?? "")).digest();
  if (!crypto.timingSafeEqual(given, passwordHash)) {
    attempt.count++;
    loginAttempts.set(ip, attempt);
    addLog("host", `Failed dashboard login from ${ip}`);
    throw new HttpError(401, "Wrong password.");
  }
  loginAttempts.delete(ip);
  for (const [key, expires] of sessions) if (expires < now) sessions.delete(key);
  const key = crypto.randomBytes(32).toString("hex");
  sessions.set(key, now + SESSION_MS);
  json(res, 200, { ok: true }, { "Set-Cookie": `trail_host=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
}

function dashboardState(since) {
  const status = readStatus();
  const live = status && game.child && status.pid === game.child.pid && Date.now() - status.updatedAt < 30000 ? status : null;
  return {
    server: game.snapshot(),
    tunnel: tunnel.snapshot(),
    game: live,
    public: game.state === "running" && tunnel.state === "running" && publicCheck.checkedAt > Math.max(game.startedAt, tunnel.startedAt)
      ? { url: config.publicUrl, ...publicCheck }
      : { url: config.publicUrl, ok: null, checkedAt: null, error: "" },
    discord: !!config.discordWebhook,
    leaderboards: LEADERBOARDS,
    logSeq,
    logs: logs.filter((entry) => entry.seq > since),
  };
}

const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};

async function handle(req, res) {
  try {
    if (!allowedHost(req.headers.host)) return send(res, 403, "Forbidden", "text/plain; charset=utf-8");
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname;

    if (req.method === "GET" && STATIC[route]) {
      const [file, type] = STATIC[route];
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, file)), type);
    }
    if (!route.startsWith("/api/")) return send(res, 404, "Not found", "text/plain; charset=utf-8");

    let body = {};
    if (req.method === "POST") {
      if (req.headers.origin !== `http://${req.headers.host}`) throw new HttpError(403, "Forbidden.");
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) throw new HttpError(415, "Invalid request.");
      body = await readBody(req);
    } else if (req.method !== "GET") {
      throw new HttpError(405, "Method not allowed.");
    }

    if (route === "/api/login" && req.method === "POST") return login(req, res, body);
    if (!loggedIn(req)) throw new HttpError(401, "Please log in.");

    if (req.method === "POST") {
      if (route === "/api/logout") {
        sessions.delete(sessionToken(req));
        return json(res, 200, { ok: true }, { "Set-Cookie": "trail_host=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
      }
      if (route === "/api/control") {
        if (!["server", "tunnel", "both"].includes(body.target) || !["start", "stop", "restart"].includes(body.action)) {
          throw new HttpError(400, "Unknown action.");
        }
        control(body.target, body.action);
        return json(res, 200, { ok: true });
      }
      if (route === "/api/test-alert") {
        if (!config.discordWebhook) throw new HttpError(409, "Add discordWebhook to tools/host/config.json first.");
        const error = await alert("Test alert from The Trail server dashboard.");
        if (error) throw new HttpError(502, redact(error));
        return json(res, 200, { ok: true });
      }
      if (route === "/api/command") {
        const line = buildCommand(body);
        if (!game.child || game.state !== "running") throw new HttpError(409, "The game server is not running.");
        addLog("host", `> ${line}`);
        game.child.stdin.write(line + "\n");
        return json(res, 200, { ok: true, command: line });
      }
      throw new HttpError(404, "Not found.");
    }

    if (route === "/api/state") return json(res, 200, dashboardState(Number(url.searchParams.get("since")) || 0));
    if (route === "/api/files") return json(res, 200, listFolder(url.searchParams.get("path")));
    if (route === "/api/file") return json(res, 200, previewFile(url.searchParams.get("path")));
    if (route === "/api/download") {
      const file = readServerFile(url.searchParams.get("path"));
      return send(res, 200, file.content, "text/plain; charset=utf-8", {
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      });
    }
    throw new HttpError(404, "Not found.");
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err instanceof HttpError) return json(res, err.status, { error: err.message });
    addLog("host", `Dashboard error: ${err.message}`);
    json(res, 500, { error: "Something went wrong." });
  }
}

function findTailscaleAddress() {
  if (config.tailscaleAddress) return config.tailscaleAddress;
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (!/tailscale/i.test(name)) continue;
    for (const info of addresses || []) {
      if (info.family === "IPv4" && isTailscaleAddress(info.address)) return info.address;
    }
  }
  return null;
}

function listen(address, onError) {
  const server = http.createServer(handle);
  server.on("error", (err) => {
    boundAddresses.delete(address);
    onError(err);
  });
  boundAddresses.add(address);
  server.listen(config.dashboardPort, address, () => addLog("host", `Dashboard at http://${address}:${config.dashboardPort}`));
  return server;
}

function bindTailscale() {
  const address = findTailscaleAddress();
  if (!address) return setTimeout(bindTailscale, 15000);
  listen(address, (err) => {
    addLog("host", `Could not bind Tailscale address ${address}: ${err.message}`);
    setTimeout(bindTailscale, 15000);
  });
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  addLog("host", "Host shutting down");
  await tunnel.stop();
  await game.stop();
  await Promise.race([alertChain, new Promise((r) => setTimeout(r, 3000))]);
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, shutdown);

const local = listen("127.0.0.1", (err) => {
  console.error(`Could not start the dashboard: ${err.message}`);
  process.exit(1);
});

local.once("listening", () => {
  bindTailscale();
  if (!config.discordWebhook) addLog("host", "Discord alerts are off. Add discordWebhook to tools/host/config.json to enable them.");
  control("both", "start");
  setInterval(checkPublic, 60000);
});
