const DIFFICULTIES = [
  "\\i[127] Pushover",
  "\\i[127]\\i[127] Easy Peasy",
  "\\i[126]\\i[126]\\i[126] Slight Challenge",
  "\\i[126]\\i[126]\\i[126]\\i[126] A Bit Tricky",
  "\\i[125]\\i[125]\\i[125]\\i[125]\\i[125] Tough Objective",
  "\\i[125]\\i[125]\\i[125]\\i[125]\\i[125]\\i[125] Legendary Challenge",
];

const DEFAULT_COLORS = {
  0: "#FFFFFF",
  1: "#20A0D6",
  2: "#FF784C",
  3: "#66CC40",
  4: "#99CCFF",
  5: "#CCC0FF",
  6: "#FFFFA0",
  7: "#808080",
  8: "#C0C0C0",
  9: "#2080CC",
  10: "#FF3810",
  11: "#00A010",
  12: "#3E9ADE",
  13: "#A098FF",
  14: "#FFCC20",
  15: "#000000",
  16: "#84AAFF",
  17: "#FFFF40",
  18: "#FF2020",
  19: "#202040",
  20: "#E08040",
  21: "#F0C040",
  22: "#4080C0",
  23: "#40C0F0",
  24: "#80FF80",
  25: "#C08080",
  26: "#8080FF",
  27: "#FF80FF",
  28: "#00A040",
  29: "#00E060",
  30: "#A060E0",
  31: "#C080FF",
};

const ARRAY_FIELDS = {
  Description: "descriptionList",
  "Objectives List": "objectiveList",
  "Rewards List": "rewardList",
  Subtext: "subtextList",
};

const INSERT_BUTTONS = [
  { code: "icon", label: "Icon" },
  { code: "color", label: "Color" },
  { code: "item", label: "Item" },
  { code: "weapon", label: "Weapon" },
  { code: "armor", label: "Armor" },
  { code: "actor", label: "Actor" },
];

const state = {
  quests: [],
  selectedId: null,
  dirty: false,
  database: { items: [], weapons: [], armors: [], actors: [], iconCount: 2320 },
  colors: { ...DEFAULT_COLORS },
  wiring: { byQuest: {}, issues: [], neverAdded: [] },
  insertTarget: null,
  insertStart: 0,
  insertEnd: 0,
  dbKind: "items",
};

const els = {
  status: document.getElementById("status"),
  saveBtn: document.getElementById("saveBtn"),
  reloadBtn: document.getElementById("reloadBtn"),
  searchInput: document.getElementById("searchInput"),
  typeFilter: document.getElementById("typeFilter"),
  addBtn: document.getElementById("addBtn"),
  questList: document.getElementById("questList"),
  editorEmpty: document.getElementById("editorEmpty"),
  editorPanel: document.getElementById("editorPanel"),
  editorTitle: document.getElementById("editorTitle"),
  fieldId: document.getElementById("fieldId"),
  fieldType: document.getElementById("fieldType"),
  fieldTitle: document.getElementById("fieldTitle"),
  fieldDifficulty: document.getElementById("fieldDifficulty"),
  fieldFrom: document.getElementById("fieldFrom"),
  fieldLocation: document.getElementById("fieldLocation"),
  idWarning: document.getElementById("idWarning"),
  previewEntry: document.getElementById("previewEntry"),
  previewMode: document.getElementById("previewMode"),
  previewSubtext: document.getElementById("previewSubtext"),
  previewSubtextWrap: document.getElementById("previewSubtextWrap"),
  preview: document.getElementById("preview"),
  wiringPanel: document.getElementById("wiringPanel"),
  dupBtn: document.getElementById("dupBtn"),
  deleteBtn: document.getElementById("deleteBtn"),
  iconModal: document.getElementById("iconModal"),
  iconGrid: document.getElementById("iconGrid"),
  iconSearch: document.getElementById("iconSearch"),
  iconSearchPreview: document.getElementById("iconSearchPreview"),
  iconSearchPreviewIcon: document.getElementById("iconSearchPreviewIcon"),
  iconSearchPreviewLabel: document.getElementById("iconSearchPreviewLabel"),
  closeIconModal: document.getElementById("closeIconModal"),
  colorModal: document.getElementById("colorModal"),
  colorGrid: document.getElementById("colorGrid"),
  closeColorModal: document.getElementById("closeColorModal"),
  dbModal: document.getElementById("dbModal"),
  dbModalTitle: document.getElementById("dbModalTitle"),
  dbSearch: document.getElementById("dbSearch"),
  dbList: document.getElementById("dbList"),
  closeDbModal: document.getElementById("closeDbModal"),
};

function setStatus(text, dirty) {
  els.status.textContent = text;
  els.saveBtn.disabled = !dirty;
}

function markDirty() {
  state.dirty = true;
  setStatus("Unsaved changes", true);
}

function stripCodes(text) {
  return String(text || "")
    .replace(/\\compare\d*<[^>]+>/gi, "")
    .replace(/\\evalText<<.*?>>/gi, "")
    .replace(/\\qi\[\d+\]/gi, "")
    .replace(/\\qw\[\d+\]/gi, "")
    .replace(/\\qa\[\d+\]/gi, "")
    .replace(/\\i\[\d+\]/gi, "")
    .replace(/\\c\[\d+\]/gi, "")
    .replace(/\\[ni]i\[\d+\]/gi, "")
    .replace(/\\[ni]a\[\d+\]/gi, "")
    .replace(/\\[ni]w\[\d+\]/gi, "")
    .replace(/\\N\[\d+\]/gi, "")
    .replace(/\\fb|\\fr/gi, "")
    .replace(/\\[{}]/g, "")
    .trim();
}

function lookupName(kind, id) {
  const list = state.database[kind] || [];
  const row = list.find((entry) => entry.id === Number(id));
  return row ? row.name : kind + " " + id;
}

function actorName(id) {
  const row = (state.database.actors || []).find((entry) => entry.id === Number(id));
  return row && row.name ? row.name : "Actor " + id;
}

function iconHtml(index) {
  const x = (Number(index) % 16) * 32;
  const y = Math.floor(Number(index) / 16) * 32;
  return (
    '<span class="icon" style="background-image:url(\'/game/img/system/IconSet.png\');background-position:-' +
    x +
    "px -" +
    y +
    'px"></span>'
  );
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function textColor(index) {
  return state.colors[index] || DEFAULT_COLORS[index] || "#FFFFFF";
}

function applyNormalTextColor() {
  document.documentElement.style.setProperty("--quest-normal", textColor(0));
}

function loadWindowColors() {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const colors = {};
      for (let n = 0; n < 32; n += 1) {
        const px = 96 + (n % 8) * 12 + 6;
        const py = 144 + Math.floor(n / 8) * 12 + 6;
        const pixel = ctx.getImageData(px, py, 1, 1).data;
        colors[n] =
          "#" +
          [pixel[0], pixel[1], pixel[2]]
            .map((value) => value.toString(16).padStart(2, "0"))
            .join("")
            .toUpperCase();
      }
      state.colors = colors;
      applyNormalTextColor();
      resolve();
    };
    img.onerror = () => {
      state.colors = { ...DEFAULT_COLORS };
      applyNormalTextColor();
      resolve();
    };
    img.src = "/game/img/system/Window.png";
  });
}

function encodeDescriptionBreaks(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n/g, "<br>");
}

function expandPreviewCodes(text) {
  let source = String(text || "");
  source = source.replace(/\\qi\[(\d+)\]/gi, "0");
  source = source.replace(/\\qw\[(\d+)\]/gi, "0");
  source = source.replace(/\\qa\[(\d+)\]/gi, "0");
  source = source.replace(/\\compare<([^:>]+):([^>]+)>/gi, (_, left, right) => {
    const x = Number(left);
    const y = Number(right);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return "";
    return x >= y ? "\\c[24]" : "\\c[25]";
  });
  source = source.replace(/\\evalText<<(.*?)>>/gi, (_, code) => "[" + code + "]");
  return source;
}

function renderCodes(text) {
  const source = expandPreviewCodes(text);
  const tokenRe =
    /\\n<br><br>\\n|\\N\[(\d+)\]|\\n|<br>|\r?\n|\\i\[(\d+)\]|\\ii\[(\d+)\]|\\iw\[(\d+)\]|\\ia\[(\d+)\]|\\c\[(\d+)\]|\\fb|\\fr|\\[{}]/gi;
  let html = "";
  let lastIndex = 0;
  let colorOpen = false;
  let boldOpen = false;
  let currentColor = null;
  let match;

  function closeColor() {
    if (colorOpen) html += "</span>";
    colorOpen = false;
  }

  function openColor(index) {
    closeColor();
    currentColor = index;
    html += '<span style="color:' + textColor(index) + '">';
    colorOpen = true;
  }

  while ((match = tokenRe.exec(source))) {
    html += escapeHtml(source.slice(lastIndex, match.index));
    const token = match[0];
    if (/^\\n<br><br>\\n$/i.test(token) || /^<br>$/i.test(token)) {
      html += token.toLowerCase() === "<br>" ? "<br>" : "<br><br>";
    } else if (/^\\n$/i.test(token) || /^\r?\n$/.test(token)) {
      html += "<br>";
    } else if (match[1] !== undefined) {
      html += escapeHtml(actorName(match[1]));
    } else if (match[2] !== undefined) {
      html += iconHtml(match[2]);
    } else if (match[3] !== undefined) {
      const item = state.database.items.find((entry) => entry.id === Number(match[3]));
      html += (item ? iconHtml(item.iconIndex) : "") + escapeHtml(lookupName("items", match[3]));
    } else if (match[4] !== undefined) {
      const item = state.database.weapons.find((entry) => entry.id === Number(match[4]));
      html += (item ? iconHtml(item.iconIndex) : "") + escapeHtml(lookupName("weapons", match[4]));
    } else if (match[5] !== undefined) {
      const item = state.database.armors.find((entry) => entry.id === Number(match[5]));
      html += (item ? iconHtml(item.iconIndex) : "") + escapeHtml(lookupName("armors", match[5]));
    } else if (match[6] !== undefined) {
      openColor(match[6]);
    } else if (/^\\fb$/i.test(token)) {
      if (boldOpen) {
        closeColor();
        html += "</strong>";
      }
      html += "<strong>";
      boldOpen = true;
      if (currentColor !== null) openColor(currentColor);
    } else if (/^\\fr$/i.test(token)) {
      if (boldOpen) {
        closeColor();
        html += "</strong>";
        boldOpen = false;
        if (currentColor !== null) openColor(currentColor);
      }
    }
    lastIndex = tokenRe.lastIndex;
  }

  html += escapeHtml(source.slice(lastIndex));
  closeColor();
  if (boldOpen) html += "</strong>";
  return html;
}

function emptyQuest(id) {
  return {
    id,
    originalId: id,
    Title: "\\i[87]New Quest",
    Type: "Side Quests",
    Difficulty: "\\i[126]\\i[126]\\i[126] Slight Challenge",
    From: "",
    Location: "",
    Description: [""],
    "Objectives List": [""],
    "Visible Objectives": [1],
    "Rewards List": [],
    "Visible Rewards": [],
    Subtext: [],
  };
}

function normalizeQuest(quest) {
  const next = emptyQuest(Number(quest.id) || 1);
  Object.assign(next, quest);
  next.id = Number(next.id) || 1;
  next.originalId = next.id;
  ["Description", "Objectives List", "Rewards List", "Subtext"].forEach((key) => {
    next[key] = Array.isArray(next[key]) ? next[key].map((value) => String(value ?? "")) : [];
  });
  next["Visible Objectives"] = Array.isArray(next["Visible Objectives"])
    ? next["Visible Objectives"].map(Number).filter((n) => n > 0)
    : [];
  next["Visible Rewards"] = Array.isArray(next["Visible Rewards"])
    ? next["Visible Rewards"].map(Number).filter((n) => n > 0)
    : [];
  return next;
}

function placeholderText(text) {
  const raw = String(text || "").trim();
  if (!raw) return true;
  const stripped = stripCodes(raw).replace(/<br>/gi, " ").trim();
  if (stripped === "???") return true;
  if (
    stripped &&
    stripped.length <= 48 &&
    stripped === stripped.toUpperCase() &&
    /[A-Z]/.test(stripped) &&
    !/[a-z]/.test(stripped)
  ) {
    return true;
  }
  return false;
}

function isIncomplete(quest) {
  const missingRequired = !(
    quest.Title &&
    quest.Type &&
    quest.Difficulty &&
    quest.From &&
    quest.Location &&
    Array.isArray(quest.Description) &&
    quest.Description.length &&
    Array.isArray(quest["Objectives List"]) &&
    quest["Objectives List"].length
  );
  if (missingRequired) return true;
  if (placeholderText(quest.Title) || placeholderText(quest.From) || placeholderText(quest.Location)) return true;
  if ((quest.Description || []).every(placeholderText)) return true;
  if ((quest["Objectives List"] || []).every(placeholderText)) return true;
  return false;
}

function wiringFor(quest) {
  if (!quest) return { added: false, commands: [], issues: [] };
  return (
    state.wiring.byQuest[quest.originalId] ||
    state.wiring.byQuest[quest.id] || { added: false, commands: [], issues: [] }
  );
}

function hasWiringIssues(quest) {
  return wiringFor(quest).issues.length > 0 || quest.id !== quest.originalId;
}

function selectedQuest() {
  return state.quests.find((quest) => quest.id === state.selectedId) || null;
}

function nextId() {
  return state.quests.reduce((max, quest) => Math.max(max, quest.id), 0) + 1;
}

function fillDifficultyOptions(current) {
  const values = DIFFICULTIES.slice();
  if (current && !values.includes(current)) values.unshift(current);
  els.fieldDifficulty.innerHTML = values
    .map((value) => '<option value="' + value.replace(/"/g, "&quot;") + '">' + stripCodes(value) + "</option>")
    .join("");
}

function expandSearchText(text) {
  return String(text || "").replace(/\\(ii|iw|ia)\[(\d+)\]/gi, (_, kind, id) => {
    const map = { ii: "items", iw: "weapons", ia: "armors" };
    return lookupName(map[kind.toLowerCase()], id);
  });
}

function questHaystack(quest) {
  return [
    quest.id,
    quest.Title,
    quest.From,
    quest.Location,
    quest.Type,
    quest.Difficulty,
    ...(quest.Description || []),
    ...(quest["Objectives List"] || []),
    ...(quest["Rewards List"] || []),
    ...(quest.Subtext || []),
  ]
    .map(expandSearchText)
    .join(" ")
    .toLowerCase();
}

function renderList() {
  const query = els.searchInput.value.trim().toLowerCase();
  const filter = els.typeFilter.value;
  els.questList.innerHTML = "";

  state.quests.forEach((quest) => {
    const haystack = questHaystack(quest);
    if (query && !haystack.includes(query) && !stripCodes(quest.Title).toLowerCase().includes(query)) {
      return;
    }
    if (filter === "incomplete" && !isIncomplete(quest)) return;
    if (filter === "wiring" && !hasWiringIssues(quest)) return;
    if (filter !== "all" && filter !== "incomplete" && filter !== "wiring" && quest.Type !== filter) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "quest-card" + (quest.id === state.selectedId ? " active" : "");
    button.innerHTML =
      "<div>" +
      renderCodes(quest.Title || "Untitled") +
      "</div><div class=\"meta\"><span>#" +
      quest.id +
      " · " +
      (quest.Type || "No type") +
      "</span>" +
      (isIncomplete(quest) ? '<span class="badge bad">Incomplete</span>' : "") +
      (hasWiringIssues(quest) ? '<span class="badge warn">Wiring</span>' : "") +
      "</div>";
    button.addEventListener("click", () => selectQuest(quest.id));
    els.questList.appendChild(button);
  });
}

function makeInsertTools(target, withBreak) {
  const bar = document.createElement("div");
  bar.className = "insert-tools";
  INSERT_BUTTONS.forEach((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = entry.label;
    button.addEventListener("click", () => openInsert(entry.code, target));
    bar.appendChild(button);
  });
  if (withBreak) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Break";
    button.addEventListener("click", () => insertText(target, "\\n<br><br>\\n"));
    bar.appendChild(button);
  }
  return bar;
}

function fillStaticInsertTools() {
  document.querySelectorAll("[data-insert-for]").forEach((bar) => {
    const target = document.getElementById(bar.dataset.insertFor);
    bar.replaceWith(makeInsertTools(target, false));
  });
}

function renderArray(field) {
  const quest = selectedQuest();
  const container = document.getElementById(ARRAY_FIELDS[field]);
  container.innerHTML = "";
  const visibleKey = field === "Objectives List" ? "Visible Objectives" : field === "Rewards List" ? "Visible Rewards" : null;

  quest[field].forEach((value, index) => {
    const item = document.createElement("div");
    item.className = "stack-item";
    const visibleToggle = visibleKey
      ? '<label title="Visible at start"><input type="checkbox" data-visible="' +
        visibleKey +
        '" data-index="' +
        (index + 1) +
        '"' +
        (quest[visibleKey].includes(index + 1) ? " checked" : "") +
        "> Visible</label>"
      : "<span></span>";

    item.innerHTML =
      '<div class="item-tools"><strong>' +
      field +
      " " +
      (index + 1) +
      "</strong>" +
      visibleToggle +
      '<div class="row-actions">' +
      '<button type="button" data-move="-1">Up</button>' +
      '<button type="button" data-move="1">Down</button>' +
      '<button type="button" data-remove="1">Remove</button>' +
      "</div></div>";

    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.addEventListener("input", () => {
      quest[field][index] = textarea.value;
      markDirty();
      renderPreview();
      renderList();
    });
    item.appendChild(textarea);
    item.appendChild(makeInsertTools(textarea, field === "Description"));

    item.querySelector("[data-move='-1']").addEventListener("click", () => moveItem(field, index, -1));
    item.querySelector("[data-move='1']").addEventListener("click", () => moveItem(field, index, 1));
    item.querySelector("[data-remove]").addEventListener("click", () => removeItem(field, index));
    const checkbox = item.querySelector("input[type=checkbox]");
    if (checkbox) {
      checkbox.addEventListener("change", () => {
        const visibleIndex = index + 1;
        const list = quest[visibleKey];
        if (checkbox.checked && !list.includes(visibleIndex)) list.push(visibleIndex);
        if (!checkbox.checked) quest[visibleKey] = list.filter((n) => n !== visibleIndex);
        quest[visibleKey].sort((a, b) => a - b);
        markDirty();
        renderPreview();
      });
    }
    container.appendChild(item);
  });
}

function swapVisible(list, fromIndex, toIndex) {
  const from = fromIndex + 1;
  const to = toIndex + 1;
  const hasFrom = list.includes(from);
  const hasTo = list.includes(to);
  const next = list.filter((n) => n !== from && n !== to);
  if (hasFrom) next.push(to);
  if (hasTo) next.push(from);
  next.sort((a, b) => a - b);
  return next;
}

function moveItem(field, index, delta) {
  const quest = selectedQuest();
  const target = index + delta;
  if (target < 0 || target >= quest[field].length) return;
  const copy = quest[field][index];
  quest[field][index] = quest[field][target];
  quest[field][target] = copy;
  if (field === "Objectives List") {
    quest["Visible Objectives"] = swapVisible(quest["Visible Objectives"], index, target);
  }
  if (field === "Rewards List") {
    quest["Visible Rewards"] = swapVisible(quest["Visible Rewards"], index, target);
  }
  markDirty();
  renderEditor();
}

function removeItem(field, index) {
  const quest = selectedQuest();
  quest[field].splice(index, 1);
  if (field === "Objectives List") {
    quest["Visible Objectives"] = quest["Visible Objectives"]
      .filter((n) => n !== index + 1)
      .map((n) => (n > index + 1 ? n - 1 : n));
  }
  if (field === "Rewards List") {
    quest["Visible Rewards"] = quest["Visible Rewards"]
      .filter((n) => n !== index + 1)
      .map((n) => (n > index + 1 ? n - 1 : n));
  }
  markDirty();
  renderEditor();
}

function previewLines(list, visibleList, showAll, iconIndex) {
  return list
    .map((text, index) => {
      const visible = visibleList.includes(index + 1);
      if (!visible && !showAll) return "";
      return (
        '<div class="line' +
        (visible ? "" : " hidden-line") +
        '">' +
        iconHtml(iconIndex) +
        " " +
        renderCodes(text) +
        (visible ? "" : ' <span class="muted">(hidden at start)</span>') +
        "</div>"
      );
    })
    .join("");
}

function renderPreview() {
  const quest = selectedQuest();
  if (!quest) return;
  const descriptions = quest.Description.length ? quest.Description : [""];
  const previousEntry = Number(els.previewEntry.value) || 0;
  els.previewEntry.innerHTML = descriptions
    .map((_, index) => '<option value="' + index + '">Entry ' + (index + 1) + "</option>")
    .join("");
  const entryIndex = Math.min(previousEntry, descriptions.length - 1);
  els.previewEntry.value = String(entryIndex);

  const subtexts = quest.Subtext.length ? quest.Subtext : [];
  const previousSubtext = Number(els.previewSubtext.value) || 0;
  if (subtexts.length) {
    els.previewSubtextWrap.classList.remove("hidden");
    els.previewSubtext.innerHTML = subtexts
      .map((_, index) => '<option value="' + index + '">Subtext ' + (index + 1) + "</option>")
      .join("");
    els.previewSubtext.value = String(Math.min(previousSubtext, subtexts.length - 1));
  } else {
    els.previewSubtextWrap.classList.add("hidden");
    els.previewSubtext.innerHTML = "";
  }

  const showAll = els.previewMode.value === "all";
  const objectives = previewLines(quest["Objectives List"], quest["Visible Objectives"], showAll, 184);
  const rewards = previewLines(quest["Rewards List"], quest["Visible Rewards"], showAll, 184);
  const subtextIndex = Number(els.previewSubtext.value) || 0;
  const subtext = subtexts.length ? renderCodes(subtexts[subtextIndex]) : "";

  els.preview.innerHTML =
    "<h4>" +
    renderCodes(quest.Title) +
    "</h4>" +
    '<div class="line"><span style="color:' +
    textColor(4) +
    '">Level:</span> ' +
    renderCodes(quest.Difficulty) +
    "</div>" +
    '<div class="line"><span style="color:' +
    textColor(4) +
    '">From:</span> ' +
    renderCodes(quest.From) +
    "</div>" +
    '<div class="line"><span style="color:' +
    textColor(4) +
    '">Location:</span> ' +
    renderCodes(quest.Location) +
    "</div><br>" +
    '<strong class="section">Description</strong>' +
    "<div>" +
    renderCodes(descriptions[entryIndex]) +
    "</div><br>" +
    '<strong class="section">Objectives</strong>' +
    (objectives || '<div class="line muted">None visible</div>') +
    "<br><strong class=\"section\">Rewards</strong>" +
    (rewards || '<div class="line muted">None visible</div>') +
    (subtext ? '<div class="subtext">' + subtext + "</div>" : "");
}

function renderWiring() {
  const quest = selectedQuest();
  if (!quest) {
    els.wiringPanel.innerHTML = "";
    return;
  }
  const wiring = wiringFor(quest);
  const parts = [];
  if (quest.id !== quest.originalId) {
    parts.push(
      '<div class="issue">This quest ID changed from ' +
        quest.originalId +
        " to " +
        quest.id +
        ". Map commands still point at " +
        quest.originalId +
        " until those events are updated.</div>"
    );
  }
  if (!wiring.issues.length) {
    parts.push('<div class="ok">No wiring issues found for this quest.</div>');
  } else {
    wiring.issues.forEach((issue) => {
      parts.push(
        '<div class="issue">' +
          escapeHtml(issue.message) +
          (issue.command ? "<br>" + escapeHtml(issue.source + " · " + issue.event + " · " + issue.command) : "") +
          "</div>"
      );
    });
  }
  if (wiring.commands.length) {
    parts.push("<div class=\"muted\">" + wiring.commands.length + " related command" + (wiring.commands.length === 1 ? "" : "s") + "</div>");
    wiring.commands.slice(0, 12).forEach((row) => {
      parts.push('<div class="cmd">' + escapeHtml(row.source + " · " + row.command) + "</div>");
    });
    if (wiring.commands.length > 12) {
      parts.push('<div class="muted">+' + (wiring.commands.length - 12) + " more</div>");
    }
  }
  els.wiringPanel.innerHTML = parts.join("");
}

function renderIdWarning() {
  const quest = selectedQuest();
  if (!quest) {
    els.idWarning.classList.add("hidden");
    return;
  }
  const wiring = wiringFor(quest);
  if (quest.id !== quest.originalId && wiring.commands.length) {
    els.idWarning.textContent =
      "Maps still use quest ID " + quest.originalId + ". Changing this ID does not update those plugin commands.";
    els.idWarning.classList.remove("hidden");
    return;
  }
  els.idWarning.classList.add("hidden");
}

function renderEditor() {
  const quest = selectedQuest();
  if (!quest) {
    els.editorEmpty.classList.remove("hidden");
    els.editorPanel.classList.add("hidden");
    return;
  }
  els.editorEmpty.classList.add("hidden");
  els.editorPanel.classList.remove("hidden");
  els.editorTitle.textContent = "#" + quest.id + " " + (stripCodes(quest.Title) || "Untitled");
  els.fieldId.value = quest.id;
  els.fieldType.value = quest.Type || "Side Quests";
  els.fieldTitle.value = quest.Title || "";
  fillDifficultyOptions(quest.Difficulty);
  els.fieldDifficulty.value = quest.Difficulty || DIFFICULTIES[2];
  els.fieldFrom.value = quest.From || "";
  els.fieldLocation.value = quest.Location || "";
  Object.keys(ARRAY_FIELDS).forEach(renderArray);
  renderPreview();
  renderWiring();
  renderIdWarning();
}

function selectQuest(id) {
  state.selectedId = id;
  els.previewEntry.value = "0";
  els.previewSubtext.value = "0";
  renderList();
  renderEditor();
}

function bindField(element, key, transform) {
  element.addEventListener("input", () => {
    const quest = selectedQuest();
    if (!quest) return;
    quest[key] = transform ? transform(element.value) : element.value;
    markDirty();
    renderPreview();
    renderList();
    if (key === "Title") {
      els.editorTitle.textContent = "#" + quest.id + " " + (stripCodes(quest.Title) || "Untitled");
    }
  });
}

function commitIdChange() {
  const quest = selectedQuest();
  if (!quest) return;
  const next = Number(els.fieldId.value);
  if (!Number.isInteger(next) || next < 1) {
    els.fieldId.value = quest.id;
    return;
  }
  if (next === quest.id) return;
  if (state.quests.some((entry) => entry !== quest && entry.id === next)) {
    alert("Quest id " + next + " is already used.");
    els.fieldId.value = quest.id;
    return;
  }
  const wiring = wiringFor(quest);
  if (wiring.commands.length) {
    const ok = confirm(
      "Maps still use quest ID " +
        quest.originalId +
        ". Changing this ID will not update those plugin commands. Continue?"
    );
    if (!ok) {
      els.fieldId.value = quest.id;
      return;
    }
  }
  quest.id = next;
  state.selectedId = next;
  markDirty();
  renderList();
  renderEditor();
}

function rememberInsertTarget(target) {
  state.insertTarget = target;
  if (!target) return;
  state.insertStart = typeof target.selectionStart === "number" ? target.selectionStart : target.value.length;
  state.insertEnd = typeof target.selectionEnd === "number" ? target.selectionEnd : target.value.length;
}

function insertText(target, code) {
  if (!target) return;
  rememberInsertTarget(target);
  const start = state.insertStart;
  const end = state.insertEnd;
  target.value = target.value.slice(0, start) + code + target.value.slice(end);
  const caret = start + code.length;
  target.focus();
  if (typeof target.setSelectionRange === "function") target.setSelectionRange(caret, caret);
  target.dispatchEvent(new Event("input"));
}

function closeModals() {
  els.iconModal.classList.add("hidden");
  els.colorModal.classList.add("hidden");
  els.dbModal.classList.add("hidden");
}

function iconCount() {
  return Number(state.database.iconCount) || 2320;
}

function iconSearchIndex() {
  const raw = String(els.iconSearch.value || "").trim();
  if (!raw) return null;
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0 || index >= iconCount()) {
    return null;
  }
  return index;
}

function updateIconSearchPreview() {
  const index = iconSearchIndex();
  if (index === null) {
    els.iconSearchPreview.classList.add("hidden");
    els.iconSearchPreviewIcon.innerHTML = "";
    els.iconSearchPreviewLabel.textContent = "";
    return;
  }
  els.iconSearchPreview.classList.remove("hidden");
  els.iconSearchPreviewIcon.innerHTML = iconHtml(index);
  els.iconSearchPreviewLabel.textContent = "Icon " + index;
}

function openInsert(kind, target) {
  rememberInsertTarget(target);
  if (kind === "icon") openIconPicker();
  else if (kind === "color") openColorPicker();
  else if (kind === "item") openDbPicker("items", "Choose Item", "\\ii[");
  else if (kind === "weapon") openDbPicker("weapons", "Choose Weapon", "\\iw[");
  else if (kind === "armor") openDbPicker("armors", "Choose Armor", "\\ia[");
  else if (kind === "actor") openDbPicker("actors", "Choose Actor", "\\N[");
}

function openIconPicker() {
  closeModals();
  els.iconModal.classList.remove("hidden");
  if (els.iconGrid.childElementCount !== iconCount()) {
    els.iconGrid.innerHTML = "";
    for (let i = 0; i < iconCount(); i += 1) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "icon-cell";
      cell.title = "Icon " + i;
      cell.innerHTML = iconHtml(i);
      cell.addEventListener("click", () => insertIcon(i));
      els.iconGrid.appendChild(cell);
    }
  }
  els.iconSearch.value = "";
  updateIconSearchPreview();
  els.iconSearch.focus();
}

function insertIcon(index) {
  insertText(state.insertTarget, "\\i[" + index + "]");
  closeModals();
}

function openColorPicker() {
  closeModals();
  els.colorModal.classList.remove("hidden");
  if (!els.colorGrid.childElementCount) {
    for (let i = 0; i < 32; i += 1) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "color-cell";
      cell.title = "Color " + i;
      cell.style.background = textColor(i);
      cell.addEventListener("click", () => {
        insertText(state.insertTarget, "\\c[" + i + "]");
        closeModals();
      });
      els.colorGrid.appendChild(cell);
    }
  } else {
    Array.from(els.colorGrid.children).forEach((cell, index) => {
      cell.style.background = textColor(index);
    });
  }
}

function openDbPicker(kind, title) {
  state.dbKind = kind;
  closeModals();
  els.dbModal.classList.remove("hidden");
  els.dbModalTitle.textContent = title;
  els.dbSearch.value = "";
  renderDbList();
  els.dbSearch.focus();
}

function dbCode(kind, id) {
  if (kind === "items") return "\\ii[" + id + "]";
  if (kind === "weapons") return "\\iw[" + id + "]";
  if (kind === "armors") return "\\ia[" + id + "]";
  return "\\N[" + id + "]";
}

function renderDbList() {
  const query = els.dbSearch.value.trim().toLowerCase();
  const rows = state.database[state.dbKind] || [];
  els.dbList.innerHTML = "";
  rows.forEach((row) => {
    const haystack = (row.id + " " + (row.name || "")).toLowerCase();
    if (query && !haystack.includes(query)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "db-row";
    button.innerHTML =
      (row.iconIndex !== undefined ? iconHtml(row.iconIndex) : "") +
      "<span>#" +
      row.id +
      " " +
      escapeHtml(row.name || "Untitled") +
      "</span>";
    button.addEventListener("click", () => {
      insertText(state.insertTarget, dbCode(state.dbKind, row.id));
      closeModals();
    });
    els.dbList.appendChild(button);
  });
}

async function loadAll() {
  setStatus("Loading...", false);
  const [questRes, dbRes, wiringRes] = await Promise.all([
    fetch("/api/quests"),
    fetch("/api/database"),
    fetch("/api/quest-commands"),
    loadWindowColors(),
  ]);
  if (!questRes.ok) throw new Error("Could not load Quests.json");
  state.database = dbRes.ok ? await dbRes.json() : state.database;
  state.wiring = wiringRes.ok ? await wiringRes.json() : state.wiring;
  const payload = await questRes.json();
  state.quests = (payload.quests || []).map(normalizeQuest);
  state.dirty = false;
  if (!selectedQuest()) state.selectedId = state.quests[0] ? state.quests[0].id : null;
  setStatus("Loaded " + state.quests.length + " quests", false);
  renderList();
  renderEditor();
}

async function saveAll() {
  const ids = new Set();
  for (const quest of state.quests) {
    if (ids.has(quest.id)) {
      alert("Duplicate quest id " + quest.id);
      return;
    }
    ids.add(quest.id);
  }
  const payload = {
    quests: state.quests.map((quest) => ({
      id: quest.id,
      Title: quest.Title,
      Type: quest.Type,
      Difficulty: quest.Difficulty,
      From: quest.From,
      Location: quest.Location,
      Description: quest.Description.map(encodeDescriptionBreaks),
      "Objectives List": quest["Objectives List"],
      "Visible Objectives": quest["Visible Objectives"],
      "Rewards List": quest["Rewards List"],
      "Visible Rewards": quest["Visible Rewards"],
      Subtext: quest.Subtext,
    })),
  };
  const response = await fetch("/api/quests", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) {
    alert(result.error || "Save failed");
    return;
  }
  state.quests.forEach((quest) => {
    quest.Description = quest.Description.map(encodeDescriptionBreaks);
    quest.originalId = quest.id;
  });
  state.dirty = false;
  setStatus("Saved to data/Quests.json", false);
  renderEditor();
}

function addQuest() {
  const quest = emptyQuest(nextId());
  state.quests.push(quest);
  markDirty();
  selectQuest(quest.id);
}

function duplicateQuest() {
  const quest = selectedQuest();
  if (!quest) return;
  const copy = normalizeQuest(JSON.parse(JSON.stringify(quest)));
  copy.id = nextId();
  copy.originalId = copy.id;
  copy.Title = quest.Title + " Copy";
  state.quests.push(copy);
  markDirty();
  selectQuest(copy.id);
}

function deleteQuest() {
  const quest = selectedQuest();
  if (!quest) return;
  const wiring = wiringFor(quest);
  const extra = wiring.commands.length
    ? " Maps still contain " + wiring.commands.length + " command(s) for this quest."
    : "";
  if (!confirm("Delete quest #" + quest.id + "?" + extra)) return;
  state.quests = state.quests.filter((entry) => entry.id !== quest.id);
  state.selectedId = state.quests[0] ? state.quests[0].id : null;
  markDirty();
  renderList();
  renderEditor();
}

els.searchInput.addEventListener("input", renderList);
els.typeFilter.addEventListener("change", renderList);
els.addBtn.addEventListener("click", addQuest);
els.dupBtn.addEventListener("click", duplicateQuest);
els.deleteBtn.addEventListener("click", deleteQuest);
els.saveBtn.addEventListener("click", saveAll);
els.reloadBtn.addEventListener("click", () => {
  if (state.dirty && !confirm("Discard unsaved changes?")) return;
  loadAll().catch((error) => setStatus(error.message, false));
});
els.previewEntry.addEventListener("change", renderPreview);
els.previewMode.addEventListener("change", renderPreview);
els.previewSubtext.addEventListener("change", renderPreview);
els.closeIconModal.addEventListener("click", closeModals);
els.closeColorModal.addEventListener("click", closeModals);
els.closeDbModal.addEventListener("click", closeModals);
els.iconSearch.addEventListener("input", updateIconSearchPreview);
els.iconSearch.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const index = iconSearchIndex();
  if (index === null) return;
  insertIcon(index);
});
els.iconSearchPreview.addEventListener("click", () => {
  const index = iconSearchIndex();
  if (index === null) return;
  insertIcon(index);
});
els.dbSearch.addEventListener("input", renderDbList);
els.fieldId.addEventListener("change", commitIdChange);
els.fieldId.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  commitIdChange();
});

document.querySelectorAll("[data-add]").forEach((button) => {
  button.addEventListener("click", () => {
    const quest = selectedQuest();
    quest[button.dataset.add].push("");
    markDirty();
    renderEditor();
  });
});

bindField(els.fieldTitle, "Title");
bindField(els.fieldType, "Type");
bindField(els.fieldDifficulty, "Difficulty");
bindField(els.fieldFrom, "From");
bindField(els.fieldLocation, "Location");
els.fieldType.addEventListener("change", () => els.fieldType.dispatchEvent(new Event("input")));
els.fieldDifficulty.addEventListener("change", () => els.fieldDifficulty.dispatchEvent(new Event("input")));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModals();
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (state.dirty) saveAll();
  }
});

window.addEventListener("beforeunload", (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

fillStaticInsertTools();
loadAll().catch((error) => setStatus(error.message, false));
