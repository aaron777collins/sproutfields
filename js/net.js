// ---- Sprout Fields: peer-to-peer multiplayer (PeerJS / WebRTC) ----
"use strict";

const Net = {
  peer: null,
  isHost: false,
  code: null,
  hostConn: null,          // joiner → host
  conns: new Map(),        // host: id → DataConnection
  roster: new Map(),       // host: id → {name, level}; joiner: mirror
  pendingTrades: new Map,// receiver: oid → {offer, ask, fromName}
  myTrades: new Map(),     // sender: oid → {offer, ask}
};

const PEER_PREFIX = "sproutfields-v1-";
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function makeCode() {
  let c = "";
  for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return c;
}

function myName() {
  let n = ($("#mp-name").value || "").trim();
  if (!n) n = "Farmer-" + Math.floor(Math.random() * 999);
  $("#mp-name").value = n;
  Game.S.name = n;
  save();
  return n;
}

// ---------- outgoing ----------
function rawSend(conn, msg) {
  try { conn.send(msg); } catch (e) { /* peer gone */ }
}

// Send a message. `to` (optional) targets one peer via host relay; otherwise broadcast (host) or to host (joiner).
function send(msg, to) {
  if (!Net.peer) return;
  if (Net.isHost) {
    if (to) {
      const conn = Net.conns.get(to);
      if (conn && conn.open) rawSend(conn, { ...msg, from: "host", fromName: myName() });
    } else {
      for (const [, conn] of Net.conns) if (conn.open) rawSend(conn, msg);
    }
  } else if (Net.hostConn && Net.hostConn.open) {
    rawSend(Net.hostConn, msg);
  }
}

// Called by game.js when the player levels up, etc.
Net.sendSelf = function (msg) {
  if (!Net.peer) return;
  if (Net.isHost) {
    Net.roster.set("host", { name: myName(), level: Game.S.level });
    broadcastRoster();
  } else {
    send({ ...msg, t: "who" });
  }
};

// ---------- host side ----------
function broadcastRoster() {
  const players = [];
  Net.roster.forEach((p, id) => players.push({ id, name: p.name, level: p.level, host: id === "host" }));
  send({ t: "roster", players });
  renderRoster(players);
}

function broadcastTown() {
  send({ t: "town", plots: Game.town.plots });
  renderTown();
}

function hostHandleConn(conn) {
  conn.on("open", () => {
    Net.conns.set(conn.peer, conn);
  });
  conn.on("data", msg => {
    if (!msg || typeof msg !== "object") return;
    const from = conn.peer;

    switch (msg.t) {
      case "hello":
        Net.roster.set(from, { name: String(msg.name).slice(0, 16), level: msg.level || 1 });
        toast(`🚜 ${msg.name} joined the room`);
        rawSend(conn, { t: "town", plots: Game.town.plots });
        broadcastRoster();
        break;

      case "who": {
        const p = Net.roster.get(from);
        if (p) { p.level = msg.level || p.level; }
        broadcastRoster();
        break;
      }

      case "chat": {
        const p = Net.roster.get(from);
        const text = String(msg.text).slice(0, 200);
        send({ t: "chat", fromName: p ? p.name : "???", text });
        appendChat(p ? p.name : "???", text);
        break;
      }

      case "act":
        hostTownAction(from, msg.i, msg.action, msg.crop);
        break;

      case "trade:offer":
      case "trade:accept":
      case "trade:decline": {
        // forward to the intended recipient, tagging the sender
        const p = Net.roster.get(from);
        const tagged = { ...msg, from, fromName: p ? p.name : "???" };
        if (msg.to === "host") {
          if (tagged.t === "trade:offer") receiveTradeOffer(tagged);
          else if (tagged.t === "trade:accept") receiveTradeAccept(tagged);
        } else {
          const target = Net.conns.get(msg.to);
          if (target && target.open) rawSend(target, tagged);
        }
        break;
      }
    }
  });
  conn.on("close", () => {
    const p = Net.roster.get(conn.peer);
    Net.conns.delete(conn.peer);
    Net.roster.delete(conn.peer);
    if (p) toast(`${p.name} left`);
    broadcastRoster();
  });
  conn.on("error", () => {});
}

function hostTownAction(from, i, action, crop) {
  if (!Game.town || !Number.isInteger(i) || i < 0 || i >= TOWN_PLOTS) return;
  const plot = Game.town.plots[i];

  if (action === "plant") {
    if (plot || !CROPS[crop]) return;
    Game.town.plots[i] = { crop, at: Date.now(), dur: CROPS[crop].grow * 1000 };
    broadcastTown();
  } else if (action === "harvest") {
    if (!plot || Date.now() - plot.at < plot.dur) return;
    const n = 1 + (Math.random() < 0.15 ? 1 : 0);
    Game.town.plots[i] = null;
    if (from === "host") {
      const c = CROPS[plot.crop];
      addCrop(plot.crop, n);
      grantXp(c.xp);
      save();
      toast(`${c.icon} Town garden: +${n} ${c.name}${n > 1 ? "s" : ""}`);
      renderBarn();
    } else {
      const conn = Net.conns.get(from);
      if (conn) rawSend(conn, { t: "town:yield", crop: plot.crop, n });
    }
    broadcastTown();
  }
}

// ---------- joiner side ----------
function joinerHandleData(msg) {
  if (!msg || typeof msg !== "object") return;
  switch (msg.t) {
    case "roster":
      renderRoster(msg.players);
      break;
    case "town":
      Game.town = { plots: msg.plots };
      renderTown();
      break;
    case "chat":
      appendChat(msg.fromName, msg.text);
      break;
    case "town:yield": {
      const c = CROPS[msg.crop];
      if (!c) break;
      addCrop(msg.crop, msg.n);
      grantXp(c.xp);
      save();
      toast(`${c.icon} Town garden: +${msg.n} ${c.name}${msg.n > 1 ? "s" : ""}`);
      renderBarn();
      break;
    }
    case "trade:offer":
      receiveTradeOffer(msg);
      break;
    case "trade:accept":
      receiveTradeAccept(msg);
      break;
    case "trade:decline": {
      const pend = Net.myTrades.get(msg.oid);
      Net.myTrades.delete(msg.oid);
      if (pend) toast(`${msg.fromName} declined the trade`);
      break;
    }
  }
}

// ---------- host / join ----------
function setOnlineUI(online, roleText) {
  $("#mp-offline").classList.toggle("hidden", online);
  $("#mp-online").classList.toggle("hidden", !online);
  if (online) {
    $("#mp-roomcode").textContent = Net.code;
    $("#mp-role").textContent = roleText;
  }
}

function netError(e) {
  toast("⚠️ " + (e && e.type ? e.type : "network error"));
  Net.leave(true);
}

function hostRoom() {
  const code = makeCode().toUpperCase();
  const peer = new Peer(PEER_PREFIX + code, { debug: 0 });
  Net.peer = peer;
  Net.isHost = true;
  Net.code = code;
  Net.roster.set("host", { name: myName(), level: Game.S.level });
  Game.town = { plots: new Array(TOWN_PLOTS).fill(null) };

  peer.on("open", () => setOnlineUI(true, "You are hosting. Share the code — friends join from the Multiplayer tab."));
  peer.on("connection", hostHandleConn);
  peer.on("error", netError);
  peer.on("disconnected", () => toast("⚠️ signaling disconnected — new joins unavailable"));
}

function joinRoom(codeRaw) {
  const code = String(codeRaw || "").trim().toUpperCase();
  if (code.length !== 5) return toast("Room codes are 5 letters");
  const peer = new Peer({ debug: 0 });
  Net.peer = peer;
  Net.isHost = false;
  Net.code = code;

  peer.on("open", () => {
    const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
    Net.hostConn = conn;
    conn.on("open", () => {
      setOnlineUI(true, `Joined room ${code}.`);
      send({ t: "hello", name: myName(), level: Game.S.level });
    });
    conn.on("data", joinerHandleData);
    conn.on("close", () => { toast("Room closed — the host left."); Net.leave(true); });
    conn.on("error", () => {});
    setTimeout(() => {
      if (!conn.open) { toast("⚠️ Couldn't reach that room. Check the code?"); Net.leave(true); }
    }, 12000);
  });
  peer.on("error", netError);
}

Net.leave = function (silent) {
  try { if (Net.peer) Net.peer.destroy(); } catch (e) {}
  Net.peer = null;
  Net.isHost = false;
  Net.code = null;
  Net.hostConn = null;
  Net.conns.clear();
  Net.roster.clear();
  Net.pendingTrades.clear();
  Net.myTrades.clear();
  Game.town = null;
  $("#mp-roster").innerHTML = "";
  $("#mp-chatlog").innerHTML = "";
  setOnlineUI(false);
  if (!silent) toast("Left the room");
};

// ---------- roster / chat UI ----------
function renderRoster(players) {
  const box = $("#mp-roster");
  box.innerHTML = "";
  for (const p of players) {
    const row = document.createElement("div");
    row.className = "rrow";
    const label = document.createElement("span");
    label.textContent = `${p.host ? "🏡 " : ""}${p.name} — Lv ${p.level}`;
    row.appendChild(label);
    if (!p.host) {
      const b = document.createElement("button");
      b.className = "btn small ghost";
      b.textContent = "Trade";
      b.onclick = () => openTradeModal(p);
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

function appendChat(who, text) {
  const log = $("#mp-chatlog");
  const div = document.createElement("div");
  if (who === myName()) div.className = "me";
  div.textContent = `${who}: ${text}`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function sendChat() {
  const input = $("#mp-chatinput");
  const text = input.value.trim();
  if (!text || !Net.peer) return;
  input.value = "";
  send({ t: "chat", text });
  if (Net.isHost) appendChat(myName(), text); // host doesn't receive its own broadcast
}

// ---------- town garden ----------
Net.townPlant = function (i) {
  if (!Net.peer || !Game.town) return;
  const id = Game.selectedSeed;
  const c = CROPS[id];
  if (!c) return;
  if (c.lvl > Game.S.level) return toast(`🔒 ${c.name} unlocks at level ${c.lvl}`);
  if (!canAfford(c.seedCost)) return toast("Not enough coins 🪙");
  if (!removeSeed(id, 1)) return toast(`No ${c.name} seeds!`);
  spendCoins(c.seedCost);
  renderSeeds();
  save();
  send({ t: "act", action: "plant", i, crop: id });
  // optimistic local echo (host will broadcast authoritative state)
  Game.town.plots[i] = { crop: id, at: Date.now(), dur: c.grow * 1000 };
  renderTown();
};

Net.townHarvest = function (i) {
  if (!Net.peer || !Game.town) return;
  const plot = Game.town.plots[i];
  if (!plot || Date.now() - plot.at < plot.dur) return;
  send({ t: "act", action: "harvest", i });
  Game.town.plots[i] = null; // optimistic; host confirms via broadcast
  renderTown();
};

// ---------- trading ----------
function tradeCanFulfill(t) {
  if ((t.coins || 0) > Game.S.coins) return false;
  for (const [kind, id, qty] of (t.items || [])) {
    if (qty <= 0) continue;
    if (cropCount(kind, id) < qty) return false;
  }
  return true;
}

function tradeApply(t) { // deduct from self
  Game.S.coins -= (t.coins || 0);
  for (const [kind, id, qty] of (t.items || [])) {
    if (qty > 0) takeItems(kind, id, qty);
  }
  Game.S.stats.trades = (Game.S.stats.trades || 0) + 1;
}

function tradeReceive(t) { // add to self
  Game.S.coins += (t.coins || 0);
  for (const [kind, id, qty] of (t.items || [])) {
    if (qty > 0) giveItems(kind, id, qty);
  }
}

function openTradeModal(partner) {
  const state = { offer: { coins: 0, items: [] }, ask: { coins: 0, items: [] } };
  const body = document.createElement("div");

  function buildCol(titleText, side) {
    const col = document.createElement("div");
    const h = document.createElement("h3");
    h.textContent = titleText;
    col.appendChild(h);

    const coinRow = document.createElement("div");
    coinRow.className = "trade-item";
    coinRow.innerHTML = `<span>🪙 coins</span>`;
    const coinInput = document.createElement("input");
    coinInput.type = "number"; coinInput.min = "0"; coinInput.value = "0";
    coinInput.style.width = "80px"; coinInput.style.flex = "0 0 80px";
    coinInput.oninput = () => { state[side].coins = Math.max(0, parseInt(coinInput.value) || 0); };
    coinRow.appendChild(coinInput);
    col.appendChild(coinRow);

    const addRow = (kind, id, label) => {
      const row = document.createElement("div");
      row.className = "trade-item";
      const have = cropCount(kind, id);
      row.innerHTML = `<span>${label} <small class="hint">(have ${have})</small></span>`;
      const qty = document.createElement("span");
      qty.className = "qty";
      const minus = document.createElement("button"); minus.textContent = "−";
      const val = document.createElement("b"); val.textContent = "0";
      const plus = document.createElement("button"); plus.textContent = "+";
      const set = n => {
        n = Math.max(0, Math.min(have, n));
        val.textContent = n;
        const existing = state[side].items.find(it => it[0] === kind && it[1] === id);
        if (existing) existing[2] = n;
        else if (n > 0) state[side].items.push([kind, id, n]);
      };
      minus.onclick = () => set((parseInt(val.textContent) || 0) - 1);
      plus.onclick = () => set((parseInt(val.textContent) || 0) + 1);
      qty.appendChild(minus); qty.appendChild(val); qty.appendChild(plus);
      row.appendChild(qty);
      col.appendChild(row);
    };

    for (const id of CROP_IDS) {
      if (cropCount("seed", id) > 0) addRow("seed", id, `${CROPS[id].icon} ${CROPS[id].name} seed`);
      if (cropCount("crop", id) > 0) addRow("crop", id, `${CROPS[id].icon} ${CROPS[id].name}`);
    }
    return col;
  }

  const cols = document.createElement("div");
  cols.className = "trade-cols";
  cols.appendChild(buildCol(`You send → ${partner.name}`, "offer"));
  cols.appendChild(buildCol(`← You get from ${partner.name}`, "ask"));
  body.appendChild(cols);

  UI.open(`Trade with ${partner.name}`, body, [
    { label: "Cancel", ghost: true, onClick: () => UI.close() },
    {
      label: "Send offer", onClick: () => {
        const offer = { coins: state.offer.coins, items: state.offer.items.filter(i => i[2] > 0) };
        const ask = { coins: state.ask.coins, items: state.ask.items.filter(i => i[2] > 0) };
        if (!offer.coins && !offer.items.length && !ask.coins && !ask.items.length) return toast("Nothing to trade!");
        if (!tradeCanFulfill(offer)) return toast("You don't have everything you're offering");
        const oid = Math.random().toString(36).slice(2);
        Net.myTrades.set(oid, { offer, ask, toName: partner.name });
        send({ t: "trade:offer", to: partner.id, oid, offer, ask });
        UI.close();
        toast(`Offer sent to ${partner.name}`);
      },
    },
  ]);
}

function receiveTradeOffer(msg) {
  const { oid, offer, ask, fromName } = msg;
  Net.pendingTrades.set(oid, { offer, ask, fromName });

  const body = document.createElement("div");
  const fmt = t => {
    const parts = [];
    if (t.coins) parts.push(`🪙${t.coins}`);
    for (const [kind, id, qty] of (t.items || [])) {
      if (qty > 0) parts.push(`${qty}× ${CROPS[id].icon} ${CROPS[id].name}${kind === "seed" ? " seed" + (qty > 1 ? "s" : "") : ""}`);
    }
    return parts.length ? parts.join(", ") : "nothing";
  };
  body.innerHTML = `
    <p><b>${fromName}</b> offers:</p>
    <p>→ You receive: <b>${fmt(offer)}</b></p>
    <p>→ You send: <b>${fmt(ask)}</b></p>`;

  UI.open("Trade offer", body, [
    {
      label: "Decline", ghost: true, onClick: () => {
        Net.pendingTrades.delete(oid);
        send({ t: "trade:decline", to: msg.from, oid });
        UI.close();
      },
    },
    {
      label: "Accept", onClick: () => {
        if (!tradeCanFulfill(ask)) {
          toast("You no longer have everything you'd send!");
          Net.pendingTrades.delete(oid);
          send({ t: "trade:decline", to: msg.from, oid });
          UI.close();
          return;
        }
        tradeApply(ask);
        tradeReceive(offer);
        Net.pendingTrades.delete(oid);
        send({ t: "trade:accept", to: msg.from, oid });
        UI.close();
        renderAll();
        save();
        toast(`Trade with ${fromName} complete 🤝`);
      },
    },
  ]);
}

function receiveTradeAccept(msg) {
  const pend = Net.myTrades.get(msg.oid);
  if (!pend) return;
  Net.myTrades.delete(msg.oid);
  if (!tradeCanFulfill(pend.offer)) {
    toast("⚠️ Trade failed — you no longer have the offered items");
    send({ t: "trade:decline", to: msg.from, oid: msg.oid });
    return;
  }
  tradeApply(pend.offer);
  tradeReceive(pend.ask);
  renderAll();
  save();
  toast(`Trade with ${msg.fromName} complete 🤝`);
}

// ---------- boot ----------
document.addEventListener("DOMContentLoaded", () => {
  $("#mp-host").onclick = hostRoom;
  $("#mp-join").onclick = () => joinRoom($("#mp-code").value);
  $("#mp-code").addEventListener("keydown", e => { if (e.key === "Enter") joinRoom(e.target.value); });
  $("#mp-leave").onclick = () => Net.leave();
  $("#mp-chatsend").onclick = sendChat;
  $("#mp-chatinput").addEventListener("keydown", e => { if (e.key === "Enter") sendChat(); });
});