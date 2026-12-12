// ---- Sprout Fields: core game (state, loop, UI) ----
"use strict";

const SAVE_KEY = "sproutfield…e.v1";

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
    up: { water: 0, fert: 0, hands: 0 },
    stats: { harvested: 0, earned: 0, planted: 0, trades: 0 },
  };
}

function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(Game.S)); } catch (e) { /* private mode */ }
}

function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return freshState();
    const s = JSON.parse(raw);
    const base = freshState();
    // shallow-merge with defaults so old saves don't break
    return Object.assign(base, s, {
      seeds: Object.assign(base.seeds, s.seeds),
      up: Object.assign(base.up, s.up),
      stats: Object.assign(base.stats, s.stats),
    });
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
function plantAt(i) {
  const plot = Game.S.plots[i];
  if (plot) return;
  const id = Game.selectedSeed;
  if (!CROPS[id] || CROPS[id].lvl > Game.S.level) return toast(`🔒 ${id} unlocks at level ${CROPS[id].lvl}`);
  if (!removeSeed(id, 1)) return toast(`No ${CROPS[id].name} seeds! Buy some in the Shop.`);
  Game.S.plots[i] = { crop: id, at: Date.now(), dur: Math.round(CROPS[id].grow * 1000 * growthMult()) };
  Game.S.stats.planted++;
  renderFarm(); renderSeeds();
}

function harvestAt(i) {
  const plot = Game.S.plots[i];
  if (!plot || Date.now() - plot.at < plot.dur) return;
  const c = CROPS[plot.crop];
  const n = rollYield();
  addCrop(plot.crop, n);
  Game.S.stats.harvested += n;
  grantXp(c.xp);
  Game.S.plots[i] = null;
  toast(`${c.icon} +${n} ${c.name}${n > 1 ? "s" : ""} (+${c.xp} xp)`);
  renderFarm(); renderBarn();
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
  renderShop(); renderSeeds();
}

function buyUpgrade(id) {
  const u = UPGRADES.find(u => u.id === id);
  const lvl = Game.S.up[id];
  if (lvl >= u.max) return;
  const cost = u.cost(lvl);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  Game.S.up[id]++;
  toast(`${u.icon} ${u.name} → level ${Game.S.up[id]}`);
  renderShop();
}

function buyPlot() {
  const n = Game.S.plots.length;
  if (n >= PLOT.max) return toast("Land fully expanded! 🎉");
  const cost = PLOT.cost(n);
  if (!spendCoins(cost)) return toast("Not enough coins 🪙");
  Game.S.plots.push(null);
  toast(`🚜 New plot! (${n + 1}/${PLOT.max})`);
  renderFarm(); renderShop();
}

function sellCrop(id) {
  if (!removeCrop(id, 1)) return;
  gainCoins(CROPS[id].sell);
  renderBarn();
}

function sellAll() {
  let total = 0;
  for (const id of Object.keys(Game.S.barn)) {
    total += Game.S.barn[id] * CROPS[id].sell;
    delete Game.S.barn[id];
  }
  if (total) { gainCoins(total); toast(`Sold everything for 🪙 ${total}`); }
  renderBarn();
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
  renderHud(); renderSeeds(); renderFarm(); renderShop(); renderBarn();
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

function tick() {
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
  renderFarm();
  if (Game.town) renderTown();
  if (Date.now() - lastSave > 15000) { save(); lastSave = Date.now(); }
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
  window.addEventListener("beforeunload", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });

  renderAll();
  tick();
}

document.addEventListener("DOMContentLoaded", initGame);