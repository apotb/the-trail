const $ = (id) => document.getElementById(id);

let logSeq = 0;
let logEntries = [];
let pollTimer = null;
let noticeTimer = null;
let folder = "";
let openFile = null;
let lastPlayers = "";

async function api(route, body) {
  const options = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(route, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && route !== "/api/login") {
    showLogin();
    throw new Error("Please log in.");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function notice(text) {
  const box = $("notice");
  box.textContent = text;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (box.hidden = true), 5000);
}

function confirmAction(text) {
  const dialog = $("confirm");
  $("confirm-text").textContent = text;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function bytes(n) {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function showLogin() {
  clearTimeout(pollTimer);
  $("dashboard").hidden = true;
  $("login").hidden = false;
  $("password").focus();
}

function showDashboard() {
  $("login").hidden = true;
  $("dashboard").hidden = false;
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("login-error").textContent = "";
  try {
    await api("/api/login", { password: $("password").value });
    $("password").value = "";
    logSeq = 0;
    logEntries = [];
    renderLogs();
    await poll();
  } catch (err) {
    $("login-error").textContent = err.message;
  }
});

$("logout").addEventListener("click", async () => {
  await api("/api/logout", {}).catch(() => {});
  showLogin();
});

function showTab(name) {
  for (const button of document.querySelectorAll("[data-tab]")) button.classList.toggle("active", button.dataset.tab === name);
  for (const tab of ["overview", "admin", "guilds", "leaderboards", "files"]) $(`tab-${tab}`).hidden = tab !== name;
  const showLogs = name !== "files";
  $("log-panel").hidden = !showLogs;
  if (showLogs) scrollLogs();
}

for (const button of document.querySelectorAll("[data-tab]")) {
  button.addEventListener("click", () => {
    showTab(button.dataset.tab);
    if (button.dataset.tab === "files") loadFolder(folder);
  });
}

// Status

const STATES = {
  running: ["Running", "good"],
  starting: ["Starting", "warn"],
  stopping: ["Stopping", "warn"],
  backoff: ["Restarting after crash", "bad"],
  stopped: ["Stopped", "bad"],
};

function setState(id, text, kind) {
  const node = $(id);
  node.textContent = text;
  node.className = `state ${kind || ""}`;
}

function renderService(name, service, extra) {
  const [label, kind] = STATES[service.state] || [service.state, ""];
  setState(`${name}-state`, label, kind);
  const parts = [];
  if (service.startedAt) parts.push(`Up ${duration(Date.now() - service.startedAt)}`);
  if (extra) parts.push(extra);
  $(`${name}-detail`).textContent = parts.join(" · ") || "Not running";
  for (const button of document.querySelectorAll(`[data-target="${name}"]`)) {
    const action = button.dataset.action;
    button.disabled = action === "start" ? service.wanted : action === "stop" ? !service.wanted : false;
  }
}

function renderPlayers(game) {
  $("player-count").textContent = game ? `${game.players}/${game.maxPlayers}` : "";
  const key = JSON.stringify(game ? game.online : null);
  if (key === lastPlayers) return;
  lastPlayers = key;
  const list = $("players");
  const ids = $("player-ids");
  list.replaceChildren();
  ids.replaceChildren();
  if (!game || !game.online.length) {
    list.append(el("span", { className: "muted", textContent: game ? "Nobody is online." : "The game server is not running." }));
    return;
  }
  for (const player of game.online) {
    const button = el("button", { title: "Moderate this player" }, [
      el("span", { textContent: player.name }),
      el("small", { textContent: `${player.id} · ${player.map}` }),
    ]);
    button.addEventListener("click", () => {
      $("moderation").elements.target.value = player.id;
      showTab("admin");
    });
    list.append(button);
    ids.append(el("option", { value: player.id, label: player.name }));
  }
}

let lastInfo = "";

function infoItem(title, detail, onClick) {
  const item = el(onClick ? "button" : "div", { className: "info-item" }, [
    el("span", { textContent: title }),
    el("small", { textContent: detail }),
  ]);
  if (onClick) item.addEventListener("click", onClick);
  return item;
}

function fillInfo(id, items, empty) {
  $(id).replaceChildren(...(items.length ? items : [el("span", { className: "muted", textContent: empty })]));
}

function focusField(formId, name, value) {
  const input = $(formId).elements[name];
  input.value = value;
  input.focus();
}

function renderInfo(game) {
  const key = JSON.stringify(game ? [game.online, game.lobbies, game.guilds, game.maxPlayers] : null);
  if (key === lastInfo) return;
  lastInfo = key;
  const offline = "The game server is not running.";
  const players = game ? game.online : [];
  const lobbies = game ? game.lobbies || [] : [];
  const guilds = game ? game.guilds || [] : [];

  $("admin-player-count").textContent = game ? `${game.players}/${game.maxPlayers}` : "";
  $("lobby-count").textContent = game ? lobbies.length : "";
  $("guild-count").textContent = game ? guilds.length : "";

  fillInfo("admin-players", players.map((player) => infoItem(
    player.name,
    [player.id, player.map, player.party || "No party"].join(" · "),
    () => focusField("moderation", "target", player.id),
  )), game ? "Nobody is online." : offline);

  fillInfo("lobbies", lobbies.map((lobby) => {
    const item = infoItem(lobby.name, `${lobby.parties.length} ${lobby.parties.length === 1 ? "party" : "parties"}`);
    for (const party of lobby.parties) {
      const members = party.members.map((member) => `${member.name} ${member.ready ? "✓" : "✗"}`).join(", ");
      item.append(el("small", { className: "party", textContent: `${party.name}: ${members}` }));
    }
    return item;
  }), game ? "No lobbies." : offline);

  const cards = guilds.map((guild) => {
    const select = el("button", { textContent: "Manage" });
    select.addEventListener("click", () => focusField("guild", "guild", guild.id));
    const roster = el("div", { className: "info-list" }, (guild.roster || []).map((member) => infoItem(
      member.leader ? `${member.name} (Leader)` : member.name,
      member.id,
      () => {
        showTab("admin");
        focusField("moderation", "target", member.id);
      },
    )));
    const card = el("article", { className: "panel" }, [
      el("div", { className: "panel-head" }, [
        el("h2", { textContent: `#${guild.id} ${guild.tag ? `[${guild.tag}] ` : ""}${guild.name}` }),
        select,
      ]),
      el("p", { className: "muted", textContent: `Lv ${guild.level} · ${Number(guild.renown).toLocaleString()} Renown · ${guild.members}/${guild.maxMembers} members · ${guild.private ? "Private" : "Public"}` }),
    ]);
    if (guild.description) card.append(el("p", { className: "muted", textContent: `Description: ${guild.description}` }));
    if (guild.motd) card.append(el("p", { className: "muted", textContent: `MOTD: ${guild.motd}` }));
    card.append(roster);
    return card;
  });
  $("guilds").replaceChildren(...(cards.length ? cards : [el("article", { className: "panel muted", textContent: game ? "No guilds yet." : offline })]));
}

let lastBoards = "";

function score(board, value) {
  if (board !== "Playtime") return Number(value).toLocaleString();
  const s = Math.floor(value);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

function renderLeaderboards(game) {
  const boards = game ? game.leaderboards || [] : null;
  const key = JSON.stringify(boards);
  if (key === lastBoards) return;
  lastBoards = key;
  const root = $("leaderboards");
  const scrolled = [...root.querySelectorAll(".info-list")].map((list) => list.scrollTop);
  if (!boards) {
    root.replaceChildren(el("article", { className: "panel muted", textContent: "The game server is not running." }));
    return;
  }
  root.replaceChildren(...boards.map((board) => {
    const count = board.total > board.entries.length ? `top ${board.entries.length} of ${board.total}` : String(board.total);
    const list = el("div", { className: "info-list" });
    if (!board.entries.length) list.append(el("span", { className: "muted", textContent: "No scores yet." }));
    board.entries.forEach((entry, index) => {
      const item = infoItem(
        `#${index + 1} ${entry.name}: ${score(board.name, entry.value)}`,
        entry.banned ? `${entry.id} · Banned` : entry.id,
        () => {
          $("board").value = board.name;
          focusField("clear-scores", "target", entry.id);
        },
      );
      item.title = "Select this player to clear scores";
      list.append(item);
    });
    return el("article", { className: "panel" }, [
      el("h2", {}, [`${board.name} `, el("span", { className: "muted", textContent: count })]),
      list,
    ]);
  }));
  root.querySelectorAll(".info-list").forEach((list, index) => (list.scrollTop = scrolled[index] || 0));
}

function render(state) {
  const game = state.game;
  const version = game ? `${game.version.name || game.version.id} (release ${game.version.release}) · ${game.onlineMode ? "Steam verified" : "Verification off"}` : "";
  renderService("server", state.server, version);
  renderService("tunnel", state.tunnel, "");

  const check = state.public;
  if (check.ok === true) setState("public-state", "Reachable", "good");
  else if (check.ok === false) setState("public-state", "Unreachable", "bad");
  else setState("public-state", "Not checked", "");
  const detail = [check.url];
  if (check.error) detail.push(check.error);
  detail.push(state.discord ? "Discord alerts on" : "Discord alerts off");
  $("public-detail").textContent = detail.filter(Boolean).join(" · ");

  document.querySelector('[data-target="both"][data-action="start"]').disabled = state.server.wanted && state.tunnel.wanted;
  document.querySelector('[data-target="both"][data-action="stop"]').disabled = !state.server.wanted && !state.tunnel.wanted;

  const testAlert = $("test-alert");
  testAlert.disabled = !state.discord || testAlert.dataset.sending === "1";
  testAlert.title = state.discord ? "Send a test message to Discord" : "Add discordWebhook to tools/host/config.json to enable alerts";

  const board = $("board");
  if (board.options.length === 1) for (const name of state.leaderboards) board.append(el("option", { value: name, textContent: name }));

  renderPlayers(game);
  renderInfo(game);
  renderLeaderboards(game);
}

let polling = false;

async function poll() {
  clearTimeout(pollTimer);
  if (polling) return;
  polling = true;
  try {
    const state = await api(`/api/state?since=${logSeq}`);
    showDashboard();
    if (state.logSeq < logSeq) {
      logSeq = 0;
      logEntries = [];
      renderLogs();
    } else {
      render(state);
      appendLogs(state.logs);
      logSeq = state.logSeq;
    }
  } catch (err) {
    if ($("dashboard").hidden) {
      if ($("login").hidden) showLogin();
      return;
    }
    notice(`Lost connection to the host: ${err.message}`);
  } finally {
    polling = false;
  }
  pollTimer = setTimeout(poll, 2000);
}

// Controls

const TARGETS = { server: "the game server", tunnel: "the Cloudflare tunnel", both: "the game server and the Cloudflare tunnel" };

for (const button of document.querySelectorAll("[data-action]")) {
  button.addEventListener("click", async () => {
    const { target, action } = button.dataset;
    if (action !== "start") {
      const verb = action === "stop" ? "Stop" : "Restart";
      if (!(await confirmAction(`${verb} ${TARGETS[target]}? Connected players will be disconnected.`))) return;
    }
    try {
      await api("/api/control", { target, action });
      notice(`Requested ${action} for ${TARGETS[target]}.`);
      poll();
    } catch (err) {
      notice(err.message);
    }
  });
}

$("test-alert").addEventListener("click", async () => {
  const button = $("test-alert");
  button.dataset.sending = "1";
  button.disabled = true;
  try {
    await api("/api/test-alert", {});
    notice("Test alert sent to Discord.");
  } catch (err) {
    notice(err.message);
  } finally {
    delete button.dataset.sending;
    button.disabled = false;
    poll();
  }
});

// Admin

const CONFIRM = {
  ban: (c) => `Ban ${c.target}${c.duration ? ` for ${c.duration}` : " permanently"}?`,
  "guild-disband": (c) => `Disband guild ${c.guild}? This cannot be undone.`,
  "leaderboard-clear": (c) => `Clear ${c.board || "all leaderboard"} scores for ${c.target}?`,
};

async function runCommand(command) {
  const ask = CONFIRM[command.command];
  if (ask && !(await confirmAction(ask(command)))) return false;
  try {
    const result = await api("/api/command", command);
    notice(`Sent: ${result.command}`);
    $("log-filter").value = "";
    renderLogs();
    setTimeout(poll, 300);
    return true;
  } catch (err) {
    notice(err.message);
    return false;
  }
}

function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

for (const button of document.querySelectorAll("[data-command]")) {
  button.addEventListener("click", () => runCommand({ command: button.dataset.command }));
}

for (const form of document.querySelectorAll("[data-form]")) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await runCommand({ command: form.dataset.form, ...formValues(form) })) form.reset();
  });
}

for (const id of ["moderation", "guild"]) {
  const form = $(id);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const command = event.submitter ? event.submitter.value : "";
    if (command) await runCommand({ command, ...formValues(form) });
  });
}

$("guild").elements.field.addEventListener("change", (event) => {
  $("renown-field").hidden = event.target.value !== "renown";
});

for (const button of document.querySelectorAll("[data-open-file]")) {
  button.addEventListener("click", async () => {
    const file = button.dataset.openFile;
    showTab("files");
    await loadFolder(file.split("/").slice(0, -1).join("/"));
    await viewFile(file);
  });
}

// Logs

function logLine(entry) {
  const time = new Date(entry.time).toLocaleTimeString();
  return el("div", {}, [
    el("span", { className: "log-time", textContent: `${time} ` }),
    el("span", { className: `log-${entry.source}`, textContent: `[${entry.source}] ` }),
    document.createTextNode(entry.text),
  ]);
}

function scrollLogs() {
  if ($("log-follow").checked) $("logs").scrollTop = $("logs").scrollHeight;
}

function appendLogs(entries) {
  if (!entries.length) return;
  logEntries.push(...entries);
  if (logEntries.length > 2000) {
    logEntries = logEntries.slice(-2000);
    return renderLogs();
  }
  const filter = $("log-filter").value;
  const fragment = document.createDocumentFragment();
  for (const entry of entries) if (!filter || entry.source === filter) fragment.append(logLine(entry));
  $("logs").append(fragment);
  scrollLogs();
}

function renderLogs() {
  const filter = $("log-filter").value;
  const fragment = document.createDocumentFragment();
  for (const entry of logEntries) if (!filter || entry.source === filter) fragment.append(logLine(entry));
  $("logs").replaceChildren(fragment);
  scrollLogs();
}

$("log-filter").addEventListener("change", renderLogs);
$("log-follow").addEventListener("change", scrollLogs);

// Files

function join(base, name) {
  return base ? `${base}/${name}` : name;
}

async function loadFolder(target) {
  try {
    const data = await api(`/api/files?path=${encodeURIComponent(target)}`);
    folder = data.path;
    const crumbs = $("breadcrumbs");
    crumbs.replaceChildren();
    const parts = folder ? folder.split("/") : [];
    ["server", ...parts].forEach((part, index) => {
      if (index) crumbs.append(el("span", { className: "muted", textContent: "/" }));
      const crumb = el("button", { textContent: part });
      crumb.addEventListener("click", () => loadFolder(parts.slice(0, index).join("/")));
      crumbs.append(crumb);
    });

    const body = $("file-list");
    body.replaceChildren();
    if (!data.entries.length) {
      body.append(el("tr", {}, [el("td", { colSpan: 3, className: "muted", textContent: "This folder is empty." })]));
    }
    for (const entry of data.entries) {
      const full = join(folder, entry.name);
      const link = el("button", { textContent: entry.folder ? `${entry.name}/` : entry.name });
      link.addEventListener("click", () => (entry.folder ? loadFolder(full) : viewFile(full)));
      const row = el("tr", { className: full === openFile ? "selected" : "" }, [
        el("td", {}, [link]),
        el("td", { textContent: entry.folder ? "Folder" : bytes(entry.size) }),
        el("td", { textContent: new Date(entry.modified).toLocaleString() }),
      ]);
      row.dataset.path = full;
      body.append(row);
    }
  } catch (err) {
    notice(err.message);
  }
}

async function viewFile(target) {
  try {
    const file = await api(`/api/file?path=${encodeURIComponent(target)}`);
    openFile = file.path;
    $("file-name").textContent = file.path;
    $("file-meta").textContent = `${bytes(file.size)} · Modified ${new Date(file.modified).toLocaleString()}${file.truncated ? " · Showing the end of the file" : ""}`;
    $("file-content").textContent = file.content;
    $("file-download").href = `/api/download?path=${encodeURIComponent(file.path)}`;
    $("file-view").hidden = false;
    for (const row of $("file-list").children) row.classList.toggle("selected", row.dataset.path === openFile);
    $("file-view").scrollIntoView({ block: "nearest" });
  } catch (err) {
    notice(err.message);
  }
}

$("refresh-files").addEventListener("click", async () => {
  await loadFolder(folder);
  if (openFile) await viewFile(openFile);
});

$("file-close").addEventListener("click", () => {
  openFile = null;
  $("file-view").hidden = true;
  for (const row of $("file-list").children) row.classList.remove("selected");
});

poll();
