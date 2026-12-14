// ---- Sprout Fields: core game (state, loop, UI) ----
"use strict";

const SAVE_KEY = "sproutfields-save-v1";
// Legacy key from the first build, which shipped with a corrupted (ellipsis) key name.
const LEGACY_SAVE_KEY = "sproutfield" + String.fromCharCode(0x2026) + "e.v1";

const Game = {
  S: null,            // player state
  selectedSeed: "carrot",
  town: null,         // town garden state (set by Net when in a room)
  isHost: false,
};

// ---------- state ----------
function freshState() {
  return {
    name: "",
    coins: 30,
    xp: 0,
    level: 1,
    seeds: { carrot: 6 },
    barn: {},
    plots: new Array(PLOT.start).fill(null), // {crop, at, dur}
    workers: [], // {id, name, role: 'plant'|'harvest'|'off', xp, level, acc}
    up: { water: 0, fert: 0, hands: 0 },
    stats: { harvested: 0, earned: 0, planted: 0, trades: 0 },
  };
}

// ---------- persistence ----------
let storageOk = true;

function storageProbe() {
  try {
    localStorage.setItem(SAVE_KEY + "-probe", "1");
    localStorage.removeItem(SAVE_KEY + "-probe");
    return true;
  } catch (e) { return false; }
}

function showStorageWarning() {
  const b = $("#storage-warning");
  if (b) b.classList.remove("hidden");
}

function save() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(Game.S));
    if (!storageOk) {
      storageOk = true;
      const b = $("#storage-warning");
      if (b) b.classList.add("hidden");
    }
  } catch (e) {
    if (storageOk) {
      storageOk = false;
      showStorageWarning();
    }
  }
}

function saveNow() { // manual save with feedback
  save();
  if (storageOk) toast("💾 Saved");
  else showStorageWarning();
}

function migrateLegacySave() {
  try {
    const legacy = localStorage.getItem(LEGACY_SAVE_KEY);
    if (legacy !== null) {
      if (localStorage.getItem(SAVE_KEY) === null) localStorage.setItem(SAVE_KEY, legacy);
      localStorage.removeItem(LEGACY_SAVE_KEY);
    }
  } catch (e) { /* ignore */ }
}

// Crop IDs renamed in 2026-12; migrate any old inventories so nothing is lost.
const CROP_ID_MIGRATIONS = { pumpkin: "watermelon", goldroot: "mango", starfruit: "pineapple" };

function migrateCropIds(obj) {
  for (const [oldId, newId] of Object.entries(CROP_ID_MIGRATIONS)) {
    if (obj && obj[oldId] !== undefined) {
      obj[newId] = (obj[newId] || 0) + obj[oldId];
      delete obj[oldId];
    }
  }
}

function load() {
  migrateLegacySave();
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return freshState();
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object") return freshState();
    // Saved values win wholesale; keys missing from the save keep fresh defaults.
    const state = Object.assign(freshState(), s);
    migrateCropIds(state.seeds);
    migrateCropIds(state.barn);
    return state;
  } catch (e) { return freshState(); }
}

// ---------- economy helpers (used by Net too) ----------
function canAfford(n) { return Game.S.coins >= n; }

function spendCoins(n) {
  if (Game.S.coins < n) return false;
  Game.S.coins -= n;
  renderHud();
  return true;
}

function gainCoins(n) {
  Game.S.coins += n;
  Game.S.stats.earned += n;
  renderHud();
}

function addCrop(id, n) {
  Game.S.barn[id] = (Game.S.barn[id] || 0) + n;
}

function removeCrop(id, n) {
  if ((Game.S.barn[id] || 0) < n) return false;
  Game.S.barn[id] -= n;
  if (Game.S.barn[id] <= 0) delete Game.S.barn[id];
  return true;
}

function addSeed(id, n) { Game.S.seeds[id] = (Game.S.seeds[id] || 0) + n; }

function removeSeed(id, n) {
  if ((Game.S.seeds[id] || 0) < n) return false;
  Game.S.seeds[id] -= n;
  if (Game.S.seeds[id] <= 0) delete Game.S.seeds[id];
  return true;
}

function cropCount(kind, id) { // kind: "seed" | "crop"
  return (kind === "seed" ? Game.S.seeds[id] : Game.S.barn[id]) || 0;
}

function takeItems(kind, id, n) {
  return kind === "seed" ? removeSeed(id, n) : removeCrop(id, n);
}

function giveItems(kind, id, n) {
  if (kind === "seed") addSeed(id, n); else addCrop(id, n);
}

// ---------- progression ----------
function grantXp(n) {
  Game.S.xp += n;
  let need = xpForLevel(Game.S.level);
  while (Game.S.xp >= need) {
    Game.S.xp -= need;
    Game.S.level++;
    const unlocked = CROP_IDS.filter(c => CROPS[c].lvl === Game.S.level);
    toast(`⭐ Level ${Game.S.level}!` + (unlocked.length ? ` Unlocked ${unlocked.map(c => CROPS[c].icon + " " + CROPS[c].name).join(", ")}` : ""));
    need = xpForLevel(Game.S.level);
    if (typeof Net !== "undefined") Net.sendSelf({ t: "who" }); // refresh roster level
  }
  renderHud();
}

function growthMult() { return 1 - 0.12 * Game.S.up.water; }

function rollYield() {
  let n = 1;
  const bonusChance = 0.20 * Game.S.up.fert;
  if (Math.random() < bonusChance) n++;
  if (Game.S.up.fert >= 3 && Math.random() < 0.10) n++;
  return n;
}

// ---------- farm actions ----------
function seedForPlanting() {
  const sel = Game.selectedSeed;
  if ((Game.S.seeds[sel] || 0) > 0 && CROPS[sel].lvl <= Game.S.level) return sel;
  for (const id of CROP_IDS) // fallback: any seed in hand, best crop first
    if ((Game.S.seeds[id] || 0) > 0 && CROPS[id].lvl <= Game.S.level) return id;
  return null;
}

function doPlant(i, id) {
  if (Game.S.plots[i] || !id || (Game.S.seeds[id] || 0) < 1) return false;
  removeSeed(id, 1);
  Game.S.plots[i] = { crop: id, at: Date.now(), dur: Math.round(CROPS[id].grow * 1000 * growthMult()) };
  Game.S.stats.planted++;
  return true;
}

function doHarvest(i) {
  const plot = Game.S.plots[i];
  if (!plot || Date.now() - plot.at < plot.dur) return 0;
  const c = CROPS[plot.crop];
  const n = rollYield();
  addCrop(plot.crop, n);
  Game.S.stats.harvested += n;
  grantXp(c.xp);
  Game.S.plots[i] = null;
  return n;
}

function plantAt(i) {
  if (Game.S.plots[i]) return;
  const id = Game.selectedSeed;
  if (!CROPS[id]) return;
  if (CROPS[id].lvl > Game.S.level) return toast(`🔒 ${id} unlocks at level ${CROPS[id].lvl}`);
  if ((Game.S.seeds[id] || 0) < 1) return toast(`No ${CROPS[id].name} seeds! Buy some in the Shop.`);
  doPlant(i, id);
  renderFarm(); renderSeeds(); save();
}

function harvestAt(i) {
  const plot = Game.S.plots[i];
  if (!plot) return;
  const remain = plot.dur - (Date.now() - plot.at);
  if (remain > 0) return;
  const c = CROPS[plot.crop];
  const n = doHarvest(i);
  toast(`${c.icon} +${n} ${c.name}${n > 1 ? "s" : ""} (+${c.xp} xp)`);
  renderFarm(); renderBarn(); save();
}

function clickPlot(i) {
  const plot = Game.S.plots[i];
  if (!plot) return plantAt(i);
  if (Date.now() - plot.at >= plot.dur) return harvestAt(i);
}

function buySeed(id, n) {
  const cost = CROPS[id].seedCost * n;
  if (CROPS[id].lvl > Game.S.level) return toast(`🔒 Unlocks at level ${CROPS[id].lvl}`);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  addSeed(id, n);
  renderShop(); renderSeeds(); save();
}

function buyUpgrade(id) {
  const u = UPGRADES.find(u => u.id === id);
  const lvl = Game.S.up[id];
  if (lvl >= u.max) return;
  const cost = u.cost(lvl);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  Game.S.up[id]++;
  toast(`${u.icon} ${u.name} → level ${Game.S.up[id]}`);
  renderShop(); save();
}

function buyPlot() {
  const n = Game.S.plots.length;
  if (n >= PLOT.max) return toast("Land fully expanded! 🎉");
  const cost = PLOT.cost(n);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  Game.S.plots.push(null);
  toast(`🚜 New plot! (${n + 1}/${PLOT.max})`);
  renderFarm(); renderShop(); save();
}

function sellCrop(id) {
  if (!removeCrop(id, 1)) return;
  gainCoins(CROPS[id].sell);
  renderBarn(); save();
}

// ---------- crew (NPC farmers) ----------
function hireWorker() {
  const n = Game.S.workers.length;
  if (n >= WORKERS.max) return toast("Crew is full!");
  const cost = WORKERS.hireCost(n);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  const taken = new Set(Game.S.workers.map(w => w.name));
  const pool = WORKERS.names.filter(name => !taken.has(name));
  const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : "Helper-" + (n + 1);
  Game.S.workers.push({ id: "w" + Date.now(), name, role: "plant", xp: 0, level: 1, acc: 0 });
  toast(`🤠 Hired ${name}!`);
  renderCrew(); save();
}

function setWorkerRole(wid, role) {
  const w = Game.S.workers.find(w => w.id === wid);
  if (!w) return;
  w.role = role;
  renderCrew(); save();
}

function workerXpCheck(w) {
  let need = WORKERS.xpForLevel(w.level);
  let leveled = false;
  while (w.xp >= need) {
    w.xp -= need;
    w.level++;
    leveled = true;
    need = WORKERS.xpForLevel(w.level);
  }
  if (leveled) toast(`🧑‍🌾 ${w.name} reached level ${w.level} — works faster!`);
}

function workerAct(w) {
  if (w.role === "plant") {
    const i = Game.S.plots.findIndex(p => !p);
    if (i < 0) return false;
    const id = seedForPlanting();
    if (!id) return false;
    return doPlant(i, id);
  }
  if (w.role === "harvest") {
    const i = Game.S.plots.findIndex(p => p && Date.now() - p.at >= p.dur);
    if (i < 0) return false;
    return doHarvest(i) > 0;
  }
  return false; // off duty
}

function sellAll() {
  let total = 0;
  for (const id of Object.keys(Game.S.barn)) {
    total += Game.S.barn[id] * CROPS[id].sell;
    delete Game.S.barn[id];
  }
  if (total) { gainCoins(total); toast(`Sold everything for 🪙 ${total}`); }
  renderBarn(); save();
}

// ---------- rendering ----------
const $ = sel => document.querySelector(sel);

function renderHud() {
  $("#hud-coins").textContent = fmtNum(Game.S.coins);
  $("#hud-level").textContent = Game.S.level;
  const need = xpForLevel(Game.S.level);
  $("#hud-xpfill").style.width = Math.min(100, (Game.S.xp / need) * 100) + "%";
  $("#hud-xptext").textContent = `${Game.S.xp} / ${need} xp`;
}

function renderSeeds() {
  const bar = $("#seedbar");
  bar.innerHTML = "";
  for (const id of CROP_IDS) {
    const c = CROPS[id];
    const locked = c.lvl > Game.S.level;
    const cnt = Game.S.seeds[id] || 0;
    const el = document.createElement("div");
    el.className = "seedchip" + (id === Game.selectedSeed ? " selected" : "") + (locked ? " locked" : "");
    el.innerHTML = `${c.icon} ${c.name} <span class="cnt">×${cnt}</span>`;
    el.title = locked ? `Unlocks at level ${c.lvl}` : `Plant ${c.name} (${fmtTime(c.grow * 1000 * growthMult())})`;
    el.onclick = () => { Game.selectedSeed = id; renderSeeds(); };
    bar.appendChild(el);
  }
}

function renderFarm() {
  const grid = $("#farm-grid");
  grid.innerHTML = "";
  Game.S.plots.forEach((plot, i) => {
    const el = document.createElement("div");
    el.className = "plot";
    el.dataset.i = i;
    if (!plot) {
      el.innerHTML = `<div class="plus">＋</div>`;
    } else {
      const remain = plot.dur - (Date.now() - plot.at);
      const ready = remain <= 0;
      if (ready) el.classList.add("ready");
      const pct = Math.min(100, ((plot.dur - remain) / plot.dur) * 100);
      el.innerHTML = `
        <div class="crop">${CROPS[plot.crop].icon}</div>
        <div class="timer">${ready ? "harvest!" : fmtTime(remain)}</div>
        ${ready ? "" : `<div class="growbar"><div style="width:${pct}%"></div></div>`}`;
    }
    el.onclick = () => clickPlot(i);
    grid.appendChild(el);
  });
}

function renderTown() {
  const grid = $("#town-grid");
  if (!grid) return;
  grid.innerHTML = "";
  const plots = (Game.town && Game.town.plots) || new Array(TOWN_PLOTS).fill(null);
  plots.forEach((plot, i) => {
    const el = document.createElement("div");
    el.className = "plot";
    if (!plot) {
      el.innerHTML = `<div class="plus">＋</div>`;
      el.title = "Plant a seed here (costs your coins & seeds)";
      el.onclick = () => Net.townPlant(i);
    } else {
      const remain = plot.dur - (Date.now() - plot.at);
      const ready = remain <= 0;
      if (ready) el.classList.add("ready");
      el.innerHTML = `<div class="crop">${CROPS[plot.crop].icon}</div><div class="timer">${ready ? "!" : fmtTime(remain)}</div>`;
      el.title = ready ? "Harvest!" : `${CROPS[plot.crop].name} — ${fmtTime(remain)}`;
      el.onclick = () => Net.townHarvest(i);
    }
    grid.appendChild(el);
  });
}

function renderShop() {
  const seedBox = $("#shop-seeds");
  seedBox.innerHTML = "";
  for (const id of CROP_IDS) {
    const c = CROPS[id];
    const locked = c.lvl > Game.S.level;
    const row = document.createElement("div");
    row.className = "shoprow";
    row.innerHTML = `
      <div class="info"><b>${c.icon} ${c.name}</b>
        <small>${locked ? `🔒 level ${c.lvl}` : `seed 🪙${c.seedCost} · sells 🪙${c.sell} · grows ${fmtTime(c.grow * 1000 * growthMult())} · ${c.xp} xp`}</small></div>`;
    if (!locked) {
      const b1 = document.createElement("button");
      b1.className = "btn small"; b1.textContent = `Buy 🪙${c.seedCost}`;
      b1.onclick = () => buySeed(id, 1);
      const b10 = document.createElement("button");
      b10.className = "btn small ghost"; b10.style.marginLeft = "6px"; b10.textContent = `×10`;
      b10.onclick = () => buySeed(id, 10);
      row.appendChild(b1); row.appendChild(b10);
    }
    seedBox.appendChild(row);
  }

  const upBox = $("#shop-upgrades");
  upBox.innerHTML = "";
  for (const u of UPGRADES) {
    if (u.id === "hands") continue; // Farmhands live in the Crew tab now
    const lvl = Game.S.up[u.id];
    const row = document.createElement("div");
    row.className = "shoprow";
    row.innerHTML = `<div class="info"><b>${u.icon} ${u.name}</b>
      <small>level ${lvl}/${u.max} · ${u.desc(Math.max(1, lvl + 1))}${lvl >= u.max ? " (maxed)" : ""}</small></div>`;
    if (lvl < u.max) {
      const b = document.createElement("button");
      b.className = "btn small"; b.textContent = `🪙${fmtNum(u.cost(lvl))}`;
      b.onclick = () => buyUpgrade(u.id);
      row.appendChild(b);
    }
    upBox.appendChild(row);
  }

  const landBox = $("#shop-land");
  landBox.innerHTML = "";
  const n = Game.S.plots.length;
  const row = document.createElement("div");
  row.className = "shoprow";
  row.innerHTML = `<div class="info"><b>🚜 Farmland</b><small>${n}/${PLOT.max} plots owned</small></div>`;
  if (n < PLOT.max) {
    const b = document.createElement("button");
    b.className = "btn small"; b.textContent = `Buy plot 🪙${fmtNum(PLOT.cost(n))}`;
    b.onclick = buyPlot;
    row.appendChild(b);
  } else {
    row.innerHTML += `<span>🎉 max</span>`;
  }
  landBox.appendChild(row);
}

function renderCrew() {
  const hireBox = $("#crew-hire");
  const list = $("#crew-list");
  if (!hireBox || !list) return;
  const n = Game.S.workers.length;
  hireBox.innerHTML = "";
  if (n < WORKERS.max) {
    const b = document.createElement("button");
    b.className = "btn";
    b.textContent = `Hire a farmer 🪙${fmtNum(WORKERS.hireCost(n))}`;
    b.onclick = hireWorker;
    hireBox.appendChild(b);
  } else {
    hireBox.innerHTML = `<span class="hint">Crew is full (${WORKERS.max}/${WORKERS.max}) 🎉</span>`;
  }

  const handsBox = $("#crew-hands");
  if (handsBox) {
    handsBox.innerHTML = "";
    const u = UPGRADES.find(u => u.id === "hands");
    const lvl = Game.S.up.hands;
    const row = document.createElement("div");
    row.className = "shoprow";
    row.innerHTML = `<div class="info"><b>${u.icon} ${u.name}</b>
      <small>level ${lvl}/${u.max} · ${u.desc(Math.max(1, lvl + 1))}${lvl >= u.max ? " (maxed)" : ""}<br>These helpers sell crops from your barn automatically — no field work, just the cash register.</small></div>`;
    if (lvl < u.max) {
      const b = document.createElement("button");
      b.className = "btn small"; b.textContent = `Buy 🪙${fmtNum(u.cost(lvl))}`;
      b.onclick = () => { buyUpgrade("hands"); renderCrew(); };
      row.appendChild(b);
    }
    handsBox.appendChild(row);
  }

  list.innerHTML = "";
  if (!n) list.innerHTML = `<p class="hint">No farmers yet. They plant your selected seed automatically (and grab any other seeds you have when it runs out), or harvest ripe crops for you. Farmers earn XP and work faster as they level up.</p>`;
  for (const w of Game.S.workers) {
    const card = document.createElement("div");
    card.className = "shoprow";
    card.style.flexDirection = "column";
    card.style.alignItems = "stretch";

    const top = document.createElement("div");
    top.className = "row spread";
    top.style.margin = "0";
    const info = document.createElement("div");
    const need = WORKERS.xpForLevel(w.level);
    info.innerHTML = `<b>🧑‍🌾 ${w.name}</b> <small class="hint">Lv ${w.level} · ${w.xp}/${need} xp · acts every ${Math.round(workerInterval(w) / 1000)}s</small>`;
    top.appendChild(info);

    const roles = document.createElement("div");
    for (const [role, icon, label] of [["plant", "🌱", "Plant"], ["harvest", "🌾", "Harvest"], ["off", "💤", "Off"]]) {
      const rb = document.createElement("button");
      rb.className = "btn small" + (w.role === role ? "" : " ghost");
      rb.textContent = `${icon} ${label}`;
      rb.onclick = () => setWorkerRole(w.id, role);
      rb.style.marginLeft = "4px";
      roles.appendChild(rb);
    }
    top.appendChild(roles);
    card.appendChild(top);

    const xpbar = document.createElement("div");
    xpbar.className = "growbar";
    xpbar.style.cssText = "position:static;width:100%;height:4px;margin-top:6px";
    xpbar.innerHTML = `<div style="width:${Math.min(100, (w.xp / need) * 100)}%"></div>`;
    card.appendChild(xpbar);

    list.appendChild(card);
  }
}

function renderBarn() {
  const box = $("#barn-list");
  box.innerHTML = "";
  const ids = Object.keys(Game.S.barn);
  if (!ids.length) box.innerHTML = `<p class="hint">Empty. Go harvest something!</p>`;
  for (const id of ids) {
    const c = CROPS[id];
    const row = document.createElement("div");
    row.className = "barnrow";
    row.innerHTML = `<span>${c.icon} ${c.name} ×${Game.S.barn[id]}</span>
      <span><small class="hint">🪙${c.sell} ea</small></span>`;
    const b = document.createElement("button");
    b.className = "btn small"; b.textContent = "Sell 1";
    b.onclick = () => sellCrop(id);
    row.appendChild(b);
    box.appendChild(row);
  }
  const st = Game.S.stats;
  $("#stats").innerHTML = `
    <div>🌾 Crops harvested: ${st.harvested}</div>
    <div>🪙 Coins earned lifetime: ${fmtNum(st.earned)}</div>
    <div>🌱 Seeds planted: ${st.planted}</div>
    <div>🤝 Trades completed: ${st.trades || 0}</div>`;
}

function renderAll() {
  renderHud(); renderSeeds(); renderFarm(); renderShop(); renderBarn(); renderCrew();
  if (!$("#mp-online").classList.contains("hidden")) renderTown();
}

// ---------- toasts & modal ----------
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

const UI = {
  open(title, bodyEl, actions) {
    $("#modal-title").textContent = title;
    const body = $("#modal-body");
    body.innerHTML = "";
    body.appendChild(bodyEl);
    const acts = $("#modal-actions");
    acts.innerHTML = "";
    for (const a of actions) {
      const b = document.createElement("button");
      b.className = "btn" + (a.danger ? " danger" : "") + (a.ghost ? " ghost" : "");
      b.textContent = a.label;
      b.onclick = a.onClick;
      acts.appendChild(b);
    }
    $("#modal-backdrop").classList.remove("hidden");
  },
  close() { $("#modal-backdrop").classList.add("hidden"); },
};

// ---------- main loop ----------
let autosellAcc = 0;
let lastSave = Date.now();
let lastTickT = Date.now();

function tick() {
  const now = Date.now();
  const dt = now - lastTickT;
  lastTickT = now;

  // auto-sell (Farmhands)
  const rate = Game.S.up.hands;
  if (rate > 0) {
    autosellAcc += rate * 0.25;
    while (autosellAcc >= 1) {
      autosellAcc -= 1;
      const id = Object.keys(Game.S.barn)[0];
      if (id) { removeCrop(id, 1); gainCoins(CROPS[id].sell); }
    }
  }

  // crew (NPC farmers)
  let crewActed = false;
  for (const w of Game.S.workers) {
    if (w.role === "off") continue;
    const iv = workerInterval(w);
    w.acc = Math.min((w.acc || 0) + dt, iv * 2); // cap so a sleeping tab doesn't fast-forward
    while (w.acc >= iv) {
      w.acc -= iv;
      if (workerAct(w)) { crewActed = true; workerXpCheck(w); }
      else break;
    }
  }
  if (crewActed) { renderSeeds(); renderBarn(); renderCrew(); save(); }

  renderFarm();
  if (Game.town) renderTown();
  if (now - lastSave > 15000) { save(); lastSave = now; }
  setTimeout(tick, 250);
}

// ---------- boot ----------
function initGame() {
  Game.S = load();
  $("#mp-name").value = Game.S.name || "";

  // tabs
  document.querySelectorAll("#tabs button").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll("#tabs button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab").forEach(t => t.classList.add("hidden"));
      $("#tab-" + btn.dataset.tab).classList.remove("hidden");
      if (btn.dataset.tab === "barn") renderBarn();
      if (btn.dataset.tab === "shop") renderShop();
    };
  });

  $("#sell-all").onclick = sellAll;

  // persistence hardening: probe storage, save on every exit path, manual save button
  storageOk = storageProbe();
  if (!storageOk) showStorageWarning();
  window.addEventListener("beforeunload", save);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  const saveBtn = $("#save-btn");
  if (saveBtn) saveBtn.onclick = saveNow;

  renderAll();
  tick();
}

document.addEventListener("DOMContentLoaded", initGame);