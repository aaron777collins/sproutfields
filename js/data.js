// ---- Sprout Fields: static game data ----

const CROPS = {
  carrot:   { name: "Carrot",   icon: "🥕", seedCost: 5,   sell: 12,   grow: 20,  xp: 2,   lvl: 1 },
  potato:   { name: "Potato",   icon: "🥔", seedCost: 12,  sell: 30,   grow: 45,  xp: 5,   lvl: 2 },
  corn:     { name: "Corn",     icon: "🌽", seedCost: 30,  sell: 82,   grow: 90,  xp: 12,  lvl: 4 },
  tomato:   { name: "Tomato",   icon: "🍅", seedCost: 60,  sell: 170,  grow: 140, xp: 24,  lvl: 6 },
  pumpkin:  { name: "Watermelon", icon: "🍉", seedCost: 140, sell: 420,  grow: 240, xp: 55,  lvl: 8 },
  goldroot: { name: "Mango",      icon: "🥭", seedCost: 350, sell: 1100, grow: 400, xp: 130, lvl: 11 }, // ids kept for save compatibility
  starfruit:{ name: "Pineapple",  icon: "🍍", seedCost: 900, sell: 3000, grow: 640, xp: 320, lvl: 14 }, // ids kept for save compatibility
};

const CROP_IDS = Object.keys(CROPS);

const UPGRADES = [
  { id: "water", name: "Watering Can", icon: "🚿", max: 5,
    desc: l => `Crops grow ${12 * l}% faster`,
    cost: l => Math.round(120 * Math.pow(2.3, l)) },
  { id: "fert", name: "Fertilizer", icon: "✨", max: 5,
    desc: l => `+${20 * l}% chance of bonus crops per harvest`,
    cost: l => Math.round(200 * Math.pow(2.4, l)) },
  { id: "hands", name: "Farmhands", icon: "🧑‍🌾", max: 5,
    desc: l => `Auto-sells ${l} crop${l > 1 ? "s" : ""}/sec from the barn`,
    cost: l => Math.round(350 * Math.pow(2.6, l)) },
];

const PLOT = {
  start: 4,
  max: 16,
  cost: n => Math.round(150 * Math.pow(2.2, n - PLOT.start)), // cost of plot #n (0-indexed count owned)
};

const TOWN_PLOTS = 8;

const WORKERS = {
  max: 6,
  hireCost: n => Math.round(400 * Math.pow(2.8, n)), // n = farmers already hired
  baseInterval: 6000,      // ms between actions at level 1
  intervalPerLevel: 450,   // ms faster per level
  minInterval: 2500,
  xpForLevel: l => Math.floor(20 * Math.pow(l, 1.5)), // xp needed for level l → l+1
  names: ["Gramps Tiller", "Marge Sprouts", "Big Jim", "Petal", "Rooty",
          "Hollis", "Fern", "C.B.", "Dusty", "Marigold", "Stonewall", "Pip"],
};

function workerInterval(w) {
  return Math.max(WORKERS.minInterval, WORKERS.baseInterval - (w.level - 1) * WORKERS.intervalPerLevel);
}

// XP needed to go from `level` to level+1
function xpForLevel(level) {
  return Math.floor(40 * Math.pow(level, 1.6));
}

function fmtTime(ms) {
  if (ms <= 0) return "ready!";
  const s = Math.ceil(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  return m + "m " + (s % 60) + "s";
}

function fmtNum(n) {
  return n >= 10000 ? (n / 1000).toFixed(1) + "k" : String(Math.floor(n));
}