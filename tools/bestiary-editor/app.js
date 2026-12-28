const state = {
  enemies: [],
  immuneStates: [],
  selectedId: null,
  tab: "enemies",
  dirty: false,
  dragId: null,
  spriteTimer: 0,
  spriteImage: null,
  spriteUrl: "",
  spriteFrame: 0,
};

const els = {
  status: document.getElementById("status"),
  saveBtn: document.getElementById("saveBtn"),
  reloadBtn: document.getElementById("reloadBtn"),
  searchInput: document.getElementById("searchInput"),
  typeFilter: document.getElementById("typeFilter"),
  enemyList: document.getElementById("enemyList"),
  editorEmpty: document.getElementById("editorEmpty"),
  editorPanel: document.getElementById("editorPanel"),
  editorTitle: document.getElementById("editorTitle"),
  fieldId: document.getElementById("fieldId"),
  fieldName: document.getElementById("fieldName"),
  fieldReveal: document.getElementById("fieldReveal"),
  fieldColor: document.getElementById("fieldColor"),
  fieldLocation: document.getElementById("fieldLocation"),
  fieldLore: document.getElementById("fieldLore"),
  fieldRevealKills: document.getElementById("fieldRevealKills"),
  fieldHidden: document.getElementById("fieldHidden"),
  dropOverrides: document.getElementById("dropOverrides"),
  dropOverrideList: document.getElementById("dropOverrideList"),
  previewBody: document.getElementById("previewBody"),
  spriteCanvas: document.getElementById("spriteCanvas"),
  tabEnemies: document.getElementById("tabEnemies"),
  tabImmune: document.getElementById("tabImmune"),
  enemyLayout: document.getElementById("enemyLayout"),
  immuneLayout: document.getElementById("immuneLayout"),
  immuneSearch: document.getElementById("immuneSearch"),
  immuneList: document.getElementById("immuneList"),
};

function setStatus(text, dirty) {
  els.status.textContent = text;
  els.saveBtn.disabled = !dirty;
}

function markDirty() {
  state.dirty = true;
  setStatus("Unsaved changes", true);
}

function selectedEnemy() {
  return state.enemies.find((enemy) => enemy.id === state.selectedId) || null;
}

function orderValue(enemy) {
  const value = parseFloat(enemy.order);
  return Number.isFinite(value) ? value : enemy.id;
}

function sortEnemies(list) {
  return list.slice().sort((a, b) => {
    const order = orderValue(a) - orderValue(b);
    return order !== 0 ? order : a.id - b.id;
  });
}

function visibleEnemies() {
  const query = els.searchInput.value.trim().toLowerCase();
  const filter = els.typeFilter.value;
  return state.enemies.filter((enemy) => {
    const haystack = [enemy.id, enemy.name, enemy.location, enemy.lore, enemy.revealName].join(" ").toLowerCase();
    if (query && !haystack.includes(query)) return false;
    if (filter === "errors") return hasEnemyError(enemy);
    if (filter === "missing-location") return !enemy.hidden && !enemy.location;
    if (filter === "missing-lore") return !enemy.hidden && !enemy.lore;
    if (filter === "hidden") return enemy.hidden;
    if (filter === "unnamed") return enemy.name === "???";
    if (filter === "unordered") return !enemy.hidden && !enemy.order;
    if (filter === "conditional-drops") return conditionalDrops(enemy).length > 0;
    if (filter === "unconfigured-drops") return hasUnconfiguredDrops(enemy);
    return true;
  });
}

const WINDOW_COLORS = [
  "#ffffff", "#20a0d6", "#ff784c", "#66cc40", "#99ccff", "#ccc0ff", "#ffffa0", "#808080",
  "#c0c0c0", "#2080cc", "#ff3810", "#00a010", "#3e9ade", "#a098ff", "#ffcc20", "#000000",
  "#84aaff", "#ffff40", "#ff2020", "#202040", "#e08040", "#f0c040", "#4080c0", "#40c0f0",
  "#80ff80", "#c08080", "#8080ff", "#ff80ff", "#00a040", "#00e060", "#a060e0", "#c080ff",
];

function nameColorCss(color) {
  const text = String(color || "").trim();
  if (!text) return "";
  if (/^red$/i.test(text)) return WINDOW_COLORS[18];
  const index = parseInt(text, 10);
  if (!Number.isInteger(index) || index < 0 || index > 31) return "";
  return WINDOW_COLORS[index];
}

function badges(enemy) {
  const out = [];
  if (enemy.hidden) out.push('<span class="badge bad">Hidden</span>');
  if (!enemy.location) out.push('<span class="badge warn">No location</span>');
  if (!enemy.lore) out.push('<span class="badge warn">No lore</span>');
  if (enemy.name === "???" && !enemy.revealName) out.push('<span class="badge warn">No reveal name</span>');
  if (!enemy.hidden && !enemy.order) out.push('<span class="badge">Unordered</span>');
  if (!enemy.hidden && !isRevealKillsValid(enemy.revealKills)) out.push('<span class="badge warn">No kills to reveal</span>');
  if (hasUnconfiguredDrops(enemy)) out.push('<span class="badge warn">Unconfigured drops</span>');
  return out.join(" ");
}

let dragScrollFrame = 0;
let dragPointerY = null;

function stopDragScroll() {
  dragPointerY = null;
  if (dragScrollFrame) {
    cancelAnimationFrame(dragScrollFrame);
    dragScrollFrame = 0;
  }
}

function dragScrollStep() {
  dragScrollFrame = 0;
  if (state.dragId == null || dragPointerY == null) return;
  const rect = els.enemyList.getBoundingClientRect();
  const edge = 72;
  let delta = 0;
  if (dragPointerY < rect.top + edge) {
    const strength = Math.min(1, (rect.top + edge - dragPointerY) / edge);
    delta = -Math.ceil(10 + strength * 28);
  } else if (dragPointerY > rect.bottom - edge) {
    const strength = Math.min(1, (dragPointerY - (rect.bottom - edge)) / edge);
    delta = Math.ceil(10 + strength * 28);
  }
  if (delta) els.enemyList.scrollTop += delta;
  dragScrollFrame = requestAnimationFrame(dragScrollStep);
}

function trackDragPointer(event) {
  if (state.dragId == null) return;
  dragPointerY = event.clientY;
  if (!dragScrollFrame) dragScrollFrame = requestAnimationFrame(dragScrollStep);
}

function renderList() {
  const scrollTop = els.enemyList.scrollTop;
  const enemies = visibleEnemies();
  els.enemyList.innerHTML = "";
  enemies.forEach((enemy, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "quest-card" + (enemy.id === state.selectedId ? " active" : "") + (enemy.hidden ? " hidden-enemy" : "");
    card.draggable = els.typeFilter.value === "all" && !els.searchInput.value.trim();
    card.dataset.id = String(enemy.id);
    const displayIndex = state.enemies.filter((row) => !row.hidden).findIndex((row) => row.id === enemy.id) + 1;
    const nameCss = nameColorCss(enemy.color);
    card.innerHTML =
      "<div><strong>" + (enemy.hidden ? "—" : String(displayIndex).padStart(3, "0")) + "</strong> " +
      '<span' + (nameCss ? ' style="color:' + nameCss + '"' : "") + ">" + escapeHtml(enemy.name) + "</span></div>" +
      '<div class="meta"><span>ID ' + enemy.id + (enemy.location ? " · " + escapeHtml(enemy.location) : "") +
      "</span><span>" + badges(enemy) + "</span></div>";
    card.addEventListener("click", () => selectEnemy(enemy.id));
    card.addEventListener("dragstart", (event) => {
      state.dragId = enemy.id;
      card.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
      trackDragPointer(event);
    });
    card.addEventListener("dragend", () => {
      state.dragId = null;
      card.classList.remove("dragging");
      stopDragScroll();
    });
    card.addEventListener("dragover", (event) => {
      event.preventDefault();
      card.classList.add("drop-target");
    });
    card.addEventListener("dragleave", () => card.classList.remove("drop-target"));
    card.addEventListener("drop", (event) => {
      event.preventDefault();
      card.classList.remove("drop-target");
      reorderEnemy(state.dragId, enemy.id);
    });
    els.enemyList.appendChild(card);
  });
  els.enemyList.scrollTop = scrollTop;
}

function reorderEnemy(fromId, toId) {
  if (!fromId || fromId === toId) return;
  const fromIndex = state.enemies.findIndex((enemy) => enemy.id === fromId);
  const toIndex = state.enemies.findIndex((enemy) => enemy.id === toId);
  if (fromIndex < 0 || toIndex < 0) return;
  const [moved] = state.enemies.splice(fromIndex, 1);
  state.enemies.splice(toIndex, 0, moved);
  let order = 1;
  state.enemies.forEach((enemy) => {
    if (enemy.hidden) enemy.order = "";
    else enemy.order = String(order++);
  });
  markDirty();
  renderList();
  renderEditor();
}

function selectEnemy(id) {
  if (state.selectedId === id) return;
  applyFields();
  state.selectedId = id;
  renderList();
  renderEditor();
}

function applyFields() {
  const enemy = selectedEnemy();
  if (!enemy || els.editorPanel.classList.contains("hidden")) return;
  enemy.revealName = els.fieldReveal.value.trim();
  enemy.color = els.fieldColor.value.trim();
  enemy.location = els.fieldLocation.value.trim();
  enemy.lore = els.fieldLore.value.trim();
  enemy.revealKills = readRevealKills(els.fieldRevealKills.value);
  enemy.hidden = els.fieldHidden.checked;
}

function renderEditor() {
  const enemy = selectedEnemy();
  if (!enemy) {
    els.editorEmpty.classList.remove("hidden");
    els.editorPanel.classList.add("hidden");
    return;
  }
  els.editorEmpty.classList.add("hidden");
  els.editorPanel.classList.remove("hidden");
  els.editorTitle.textContent = enemy.name + " (#" + enemy.id + ")";
  els.fieldId.value = enemy.id;
  els.fieldName.value = enemy.name;
  els.fieldReveal.value = enemy.revealName || "";
  els.fieldColor.value = enemy.color || "";
  els.fieldLocation.value = enemy.location || "";
  els.fieldLore.value = enemy.lore || "";
  els.fieldRevealKills.value = enemy.revealKills == null || enemy.revealKills === "" ? "" : String(enemy.revealKills);
  els.fieldRevealKills.classList.toggle("invalid", !isRevealKillsValid(enemy.revealKills));
  els.fieldHidden.checked = !!enemy.hidden;
  renderDropOverrides(enemy);
  renderPreview();
}

function conditionalDrops(enemy) {
  return (enemy.drops || []).filter((drop) => drop.conditional);
}

function initDropOverride(drop) {
  const text = String(drop.override || "").trim();
  const evalMatch = text.match(/^Eval\s+(.+)$/i);
  drop.overrideMode = !text ? "" : /^live$/i.test(text) ? "live" : /^(?:\?\?%?|\?\?\?)$/.test(text) ? "unknown" : evalMatch ? "eval" : "fixed";
  drop.overrideValues = {
    fixed: drop.overrideMode === "fixed" ? text : "",
    eval: evalMatch ? evalMatch[1] : "",
  };
  drop.hideZero = !!drop.hideZero;
}

function hasUnconfiguredDrops(enemy) {
  return conditionalDrops(enemy).some((drop) => !isOverrideConfigured(drop));
}

function hasEnemyError(enemy) {
  if (!enemy || enemy.hidden) return false;
  if (!enemy.location || !enemy.lore) return true;
  if (enemy.name === "???" && !enemy.revealName) return true;
  if (!enemy.order) return true;
  if (enemy.color && !nameColorCss(enemy.color)) return true;
  if (!isRevealKillsValid(enemy.revealKills)) return true;
  return conditionalDrops(enemy).some((drop) => !isOverrideConfigured(drop) || !isOverrideValid(drop));
}

function readRevealKills(value) {
  const text = String(value == null ? "" : value).trim();
  if (text === "") return "";
  const number = Number(text);
  return Number.isFinite(number) ? number : text;
}

function normalizeRevealKills(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 ? number : "";
}

function isRevealKillsValid(value) {
  if (value == null || value === "") return false;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1;
}

function isOverrideConfigured(drop) {
  if (drop.overrideMode === "live" || drop.overrideMode === "unknown") return true;
  if (drop.overrideMode === "fixed") return fixedOverride(drop) != null;
  if (drop.overrideMode === "eval") return !!overrideValue(drop);
  return false;
}

function overrideValue(drop) {
  return String((drop.overrideValues && drop.overrideValues[drop.overrideMode]) || "").trim();
}

function fixedOverride(drop) {
  const match = overrideValue(drop).match(/^(\d+(?:\.\d+)?)\s*[%％]?$/);
  return match ? parseFloat(match[1]) / 100 : null;
}

function isOverrideValid(drop) {
  if (!drop.overrideMode || drop.overrideMode === "live" || drop.overrideMode === "unknown") return true;
  if (drop.overrideMode === "fixed") return fixedOverride(drop) != null;
  if (drop.overrideMode === "eval") return !!overrideValue(drop);
  return true;
}

function overrideText(drop) {
  const value = overrideValue(drop);
  if (drop.overrideMode === "live") return "Live";
  if (drop.overrideMode === "unknown") return "??%";
  if (drop.overrideMode === "fixed") return value.replace(/\s*[%％]$/, "") + "%";
  if (drop.overrideMode === "eval") return "Eval " + value.replace(/^Eval\s+/i, "");
  return "";
}

function canHideZeroDrop(drop) {
  return drop.overrideMode === "live" || drop.overrideMode === "eval";
}

function renderDropOverrides(enemy) {
  const drops = conditionalDrops(enemy);
  els.dropOverrides.classList.toggle("hidden", !drops.length);
  els.dropOverrideList.innerHTML = "";
  drops.forEach((drop) => {
    const row = document.createElement("div");
    row.className = "drop-override";
    const label = drop.name + (drop.count > 1 ? " x" + drop.count : "");
    row.innerHTML =
      '<div class="drop-override-head"><span class="icon" style="' + iconStyle(drop.iconIndex) + '"></span><span>' +
      escapeHtml(label) + "</span></div><code>" + escapeHtml((drop.conditions || []).join("\n")) + "</code>";

    const fields = document.createElement("div");
    fields.className = "drop-override-fields";
    const mode = document.createElement("select");
    mode.setAttribute("aria-label", drop.name + " override type");
    [["", "Not set"], ["live", "Live rate"], ["fixed", "Fixed %"], ["eval", "Eval"], ["unknown", "??%"]].forEach(([value, text]) => {
      mode.add(new Option(text, value));
    });
    mode.value = drop.overrideMode;
    const input = document.createElement("input");
    input.type = "text";
    input.setAttribute("aria-label", drop.name + " override value");

    const hideZero = document.createElement("label");
    hideZero.className = "drop-hide-zero";
    const hideZeroBox = document.createElement("input");
    hideZeroBox.type = "checkbox";
    hideZeroBox.setAttribute("aria-label", drop.name + " hide if rate is 0%");
    hideZero.append(hideZeroBox, document.createTextNode("Hide from bestiary if rate is 0%"));

    const sync = () => {
      input.disabled = !drop.overrideMode || drop.overrideMode === "live" || drop.overrideMode === "unknown";
      input.value = drop.overrideValues[drop.overrideMode] || "";
      input.placeholder = drop.overrideMode === "fixed" ? "50%"
        : drop.overrideMode === "eval" ? "$gameSwitches.value(45) ? 0.05 : 1"
        : drop.overrideMode === "live" ? "Uses the current in-game rate"
        : drop.overrideMode === "unknown" ? "Shows ??%"
        : "Choose Live rate, Fixed %, Eval, or ??%";
      input.classList.toggle("invalid", drop.overrideMode === "fixed" || drop.overrideMode === "eval" ? !isOverrideValid(drop) : false);
      mode.classList.toggle("invalid", !isOverrideConfigured(drop));
      hideZeroBox.disabled = !canHideZeroDrop(drop);
      hideZeroBox.checked = canHideZeroDrop(drop) && !!drop.hideZero;
      hideZero.classList.toggle("disabled", hideZeroBox.disabled);
    };
    mode.addEventListener("change", () => {
      drop.overrideMode = mode.value;
      sync();
      markDirty();
      renderList();
      renderPreview();
    });
    hideZeroBox.addEventListener("change", () => {
      drop.hideZero = hideZeroBox.checked;
      markDirty();
      renderPreview();
    });
    input.addEventListener("input", () => {
      drop.overrideValues[drop.overrideMode] = input.value;
      input.classList.toggle("invalid", !isOverrideValid(drop));
      mode.classList.toggle("invalid", !isOverrideConfigured(drop));
      markDirty();
      renderList();
      renderPreview();
    });
    sync();
    fields.append(mode, input);
    row.appendChild(fields);
    row.appendChild(hideZero);
    els.dropOverrideList.appendChild(row);
  });
}

function formatRate(rate) {
  const pct = rate * 100;
  if (Math.abs(pct - Math.round(pct)) < 0.001) return Math.round(pct) + "%";
  return String(pct.toFixed(2)).replace(/0+$/, "").replace(/\.$/, "") + "%";
}

function iconStyle(iconIndex) {
  const x = (iconIndex % 16) * 32;
  const y = Math.floor(iconIndex / 16) * 32;
  return "background-image:url('/game/img/system/IconSet.png');background-position:-" + x + "px -" + y + "px";
}

function renderPreview() {
  const enemy = selectedEnemy();
  if (!enemy) return;
  const name = enemy.revealName || enemy.name;
  const nameCss = nameColorCss(enemy.color);
  const drops = (enemy.drops || []).map((drop) => {
    let rate = formatRate(drop.rate);
    if (drop.nightRate != null) rate += " / " + formatRate(drop.nightRate) + " night";
    if (drop.conditional && drop.overrideMode === "fixed" && fixedOverride(drop) != null) {
      rate = formatRate(fixedOverride(drop)) + " override";
    } else if (drop.conditional && drop.overrideMode === "eval") {
      rate = "custom eval";
    } else if (drop.conditional && drop.overrideMode === "unknown") {
      rate = "??%";
    } else if (drop.conditional) {
      rate += " conditional";
    }
    if (drop.conditional && canHideZeroDrop(drop) && drop.hideZero) rate += " · hide at 0%";
    const label = drop.name + (drop.count > 1 ? " x" + drop.count : "");
    return '<div class="drop"><span class="icon" style="' + iconStyle(drop.iconIndex) + '"></span><span>' +
      escapeHtml(label) + '</span><span class="muted">' + rate + "</span></div>";
  }).join("");
  els.previewBody.innerHTML =
    '<h4' + (nameCss ? ' style="color:' + nameCss + '"' : "") + ">" + escapeHtml(name) + "</h4>" +
    '<div class="line">Location: ' + escapeHtml(enemy.location || "???") + "</div>" +
    '<div class="line">Lore: ' + escapeHtml(enemy.lore || "No records have been written yet") + "</div>" +
    '<div class="line">Reveals after ' + (isRevealKillsValid(enemy.revealKills) ? normalizeRevealKills(enemy.revealKills) : "???") +
    (normalizeRevealKills(enemy.revealKills) === 1 ? " kill" : " kills") + "</div>" +
    '<div class="line">HP ' + enemy.params[0] + " · Bits " + enemy.gold + " · EXP " + enemy.exp + "</div>" +
    (enemy.armorWeakness ? '<div class="line">Armor: ' + escapeHtml(enemy.armorWeakness) + "</div>" : "") +
    '<div class="drops">' + (drops || '<div class="muted">No recorded drops.</div>') + "</div>";
  loadSprite(enemy);
}

function encodePath(filePath) {
  return String(filePath || "").split("/").map(encodeURIComponent).join("/");
}

function spriteUrl(enemy) {
  if (enemy.sideview) return "/game/img/sv_actors/" + encodePath(enemy.sideview) + ".png";
  return "/game/img/sv_enemies/" + encodePath(enemy.battlerName) + ".png";
}

function loadSprite(enemy) {
  const url = spriteUrl(enemy);
  if (state.spriteUrl === url) return;
  state.spriteUrl = url;
  state.spriteImage = null;
  const image = new Image();
  image.onload = () => {
    if (state.spriteUrl !== url) return;
    state.spriteImage = image;
    state.spriteFrame = 0;
    drawSprite(selectedEnemy() || enemy);
  };
  image.onerror = () => {
    if (state.spriteUrl !== url) return;
    state.spriteImage = null;
    const ctx = els.spriteCanvas.getContext("2d");
    ctx.clearRect(0, 0, els.spriteCanvas.width, els.spriteCanvas.height);
  };
  image.src = url;
}

function drawSprite(enemy) {
  const canvas = els.spriteCanvas;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const image = state.spriteImage;
  if (!image) return;
  const sv = !!enemy.sideview;
  const sw = sv ? image.width / 9 : image.width;
  const sh = sv ? image.height / 6 : image.height;
  const pattern = sv ? (state.spriteFrame % 3) : 0;
  const sx = sv ? pattern * sw : 0;
  const scale = Math.min(280 / sw, 200 / sh, 2.2);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (canvas.width - dw) / 2;
  const dy = canvas.height - dh - 8;
  ctx.imageSmoothingEnabled = false;
  ctx.save();
  if (sv) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(image, sx, 0, sw, sh, canvas.width - dx - dw, dy, dw, dh);
  } else {
    ctx.drawImage(image, sx, 0, sw, sh, dx, dy, dw, dh);
  }
  ctx.restore();
}

function tickSprite() {
  const enemy = selectedEnemy();
  if (enemy && state.spriteImage && enemy.sideview) {
    state.spriteFrame = (state.spriteFrame + 1) % 4;
    drawSprite(enemy);
  }
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function visibleImmuneStates() {
  const query = els.immuneSearch.value.trim().toLowerCase();
  return state.immuneStates.filter((entry) => {
    if (!query) return true;
    return [entry.id, entry.name].join(" ").toLowerCase().includes(query);
  });
}

function renderImmuneStates() {
  const rows = visibleImmuneStates();
  els.immuneList.innerHTML = "";
  if (!rows.length) {
    els.immuneList.innerHTML = '<p class="muted">No matching immune states.</p>';
    return;
  }
  rows.forEach((entry) => {
    const card = document.createElement("label");
    card.className = "immune-card";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = !!entry.allowed;
    checkbox.addEventListener("change", () => {
      entry.allowed = checkbox.checked;
      markDirty();
    });
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.setAttribute("style", iconStyle(entry.iconIndex));
    const text = document.createElement("div");
    text.innerHTML =
      "<div>" + escapeHtml(entry.name || "State " + entry.id) + "</div>" +
      '<div class="meta">ID ' + entry.id + " · " + entry.enemyCount +
      (entry.enemyCount === 1 ? " enemy" : " enemies") + "</div>";
    card.append(checkbox, icon, text);
    els.immuneList.appendChild(card);
  });
}

function setTab(tab) {
  state.tab = tab;
  const enemies = tab === "enemies";
  els.tabEnemies.classList.toggle("active", enemies);
  els.tabImmune.classList.toggle("active", !enemies);
  els.enemyLayout.classList.toggle("hidden", !enemies);
  els.immuneLayout.classList.toggle("hidden", enemies);
  if (!enemies) renderImmuneStates();
}

async function loadAll() {
  setStatus("Loading...", false);
  const response = await fetch("/api/bestiary");
  if (!response.ok) throw new Error("Could not load Enemies.json");
  const payload = await response.json();
  state.enemies = sortEnemies(payload.enemies || []);
  state.immuneStates = payload.immuneStates || [];
  state.enemies.forEach((enemy) => conditionalDrops(enemy).forEach(initDropOverride));
  state.dirty = false;
  if (!selectedEnemy()) state.selectedId = state.enemies[0] ? state.enemies[0].id : null;
  setStatus("Loaded " + state.enemies.length + " enemies", false);
  renderList();
  renderEditor();
  renderImmuneStates();
}

async function saveAll() {
  applyFields();
  for (const enemy of state.enemies) {
    const invalid = conditionalDrops(enemy).find((drop) => !isOverrideValid(drop));
    if (invalid) {
      state.selectedId = enemy.id;
      renderList();
      renderEditor();
      alert(enemy.name + ": enter a valid override for " + invalid.name + ".");
      return;
    }
    if (!enemy.hidden && !isRevealKillsValid(enemy.revealKills)) {
      state.selectedId = enemy.id;
      renderList();
      renderEditor();
      alert(enemy.name + ": fill in kills to reveal with a whole number of 1 or more.");
      return;
    }
  }
  const entries = state.enemies.map((enemy) => ({
    id: enemy.id,
    hidden: !!enemy.hidden,
    location: enemy.location || "",
    lore: enemy.lore || "",
    revealName: enemy.revealName || "",
    color: enemy.color || "",
    revealKills: enemy.hidden && !isRevealKillsValid(enemy.revealKills) ? "" : normalizeRevealKills(enemy.revealKills),
    dropOverrides: conditionalDrops(enemy).map((drop) => ({
      name: drop.name,
      value: overrideText(drop),
      hideZero: canHideZeroDrop(drop) && !!drop.hideZero,
    })),
  }));
  const response = await fetch("/api/bestiary", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      entries,
      immuneStates: state.immuneStates.map((entry) => ({ id: entry.id, allowed: !!entry.allowed })),
    }),
  });
  const result = await response.json();
  if (!response.ok) {
    alert(result.error || "Save failed");
    return;
  }
  state.dirty = false;
  setStatus("Saved bestiary data", false);
  await loadAll();
}

["fieldReveal", "fieldColor", "fieldLocation", "fieldLore", "fieldRevealKills"].forEach((id) => {
  document.getElementById(id).addEventListener("input", () => {
    applyFields();
    markDirty();
    if (id === "fieldRevealKills") {
      const enemy = selectedEnemy();
      els.fieldRevealKills.classList.toggle("invalid", !enemy || !enemy.hidden && !isRevealKillsValid(enemy.revealKills));
    }
    renderList();
    renderPreview();
  });
});

els.fieldColor.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const text = els.fieldColor.value.trim();
  let current = /^red$/i.test(text) ? 18 : parseInt(text, 10);
  if (!Number.isInteger(current) || current < 0 || current > 31) current = event.key === "ArrowUp" ? -1 : 32;
  const next = Math.min(31, Math.max(0, current + (event.key === "ArrowUp" ? 1 : -1)));
  if (String(next) === text) return;
  els.fieldColor.value = String(next);
  applyFields();
  markDirty();
  renderList();
  renderPreview();
});

els.fieldHidden.addEventListener("change", () => {
  applyFields();
  markDirty();
  renderList();
  renderPreview();
});

els.searchInput.addEventListener("input", renderList);
els.typeFilter.addEventListener("change", renderList);
els.tabEnemies.addEventListener("click", () => setTab("enemies"));
els.tabImmune.addEventListener("click", () => setTab("immune"));
els.immuneSearch.addEventListener("input", renderImmuneStates);
els.enemyList.addEventListener("dragover", (event) => {
  event.preventDefault();
  trackDragPointer(event);
});
document.addEventListener("dragover", trackDragPointer);
document.addEventListener("drop", stopDragScroll);
els.reloadBtn.addEventListener("click", () => {
  if (state.dirty && !confirm("Discard unsaved changes?")) return;
  loadAll().catch((error) => setStatus(error.message, false));
});
els.saveBtn.addEventListener("click", () => saveAll().catch((error) => alert(error.message)));

window.addEventListener("beforeunload", (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

setInterval(tickSprite, 180);
loadAll().catch((error) => setStatus(error.message, false));
