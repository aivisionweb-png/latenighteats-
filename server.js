const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
app.get("/health", (_req, res) => res.json({ ok: true, service: "gully-gang-server", rooms: rooms.size }));
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(",") : "*", methods: ["GET", "POST"] },
  transports: ["websocket", "polling"]
});

const rooms = new Map();
const WORLD = { width: 1200, height: 760 };
const MAX_PLAYERS = 8;
const MATCH_MS = 90000;
const TICK_MS = 50;
const COLORS = 8;

function makeCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do { code = Array.from(crypto.randomBytes(6), b => alphabet[b % alphabet.length]).join(""); }
  while (rooms.has(code));
  return code;
}
function cleanName(value) {
  return String(value || "Player").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 16) || "Player";
}
function publicRoom(room, socketId) {
  return { code: room.code, status: room.status, isHost: room.hostId === socketId,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, host: p.id === room.hostId, ready: true })) };
}
function updateRoom(room) {
  io.to(room.code).emit("room:update", publicRoom(room, null));
  for (const p of room.players.values()) {
    if (p.id === room.hostId) io.to(p.id).emit("player:host");
  }
}
function spawnPickup() {
  return { id: crypto.randomUUID(), x: 70 + Math.random() * (WORLD.width - 140), y: 70 + Math.random() * (WORLD.height - 140) };
}
function freshPlayer(id, name, index) {
  return { id, name, x: 120 + Math.random() * 960, y: 120 + Math.random() * 520, score: 0,
    colorIndex: index % COLORS, input: { x: 0, y: 0, dash: false }, dashUntil: 0, lastDash: 0, lastBump: 0 };
}
function sendState(room, now) {
  const timeLeft = room.status === "running" ? Math.max(0, (room.endsAt - now) / 1000) : 90;
  io.to(room.code).emit("game:state", {
    timeLeft,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, x: p.x, y: p.y, score: p.score,
      colorIndex: p.colorIndex, dashing: p.dashUntil > now })),
    pickups: room.pickups
  });
}
function startMatch(room) {
  room.status = "countdown";
  room.pickups = Array.from({ length: 24 }, spawnPickup);
  for (const p of room.players.values()) {
    p.score = 0; p.x = 100 + Math.random() * 1000; p.y = 100 + Math.random() * 560;
    p.input = { x: 0, y: 0, dash: false }; p.lastDash = 0; p.lastBump = 0;
  }
  room.countdownEndsAt = Date.now() + 3000;
  io.to(room.code).emit("game:countdown", { seconds: 3 });
  updateRoom(room);
}
function finishMatch(room) {
  room.status = "finished";
  const players = [...room.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score);
  io.to(room.code).emit("game:over", { players });
  updateRoom(room);
}
function tickRoom(room, now, dt) {
  if (room.status === "countdown" && now >= room.countdownEndsAt) {
    room.status = "running"; room.startedAt = now; room.endsAt = now + MATCH_MS;
    io.to(room.code).emit("game:started", { duration: MATCH_MS / 1000 });
  }
  if (room.status !== "running") return;
  if (now >= room.endsAt) { finishMatch(room); return; }
  const speed = 235;
  for (const p of room.players.values()) {
    let x = p.input.x, y = p.input.y;
    const mag = Math.hypot(x, y) || 1;
    x /= mag; y /= mag;
    const dashing = p.dashUntil > now;
    const moveSpeed = speed * (dashing ? 2.15 : 1);
    p.x = Math.max(38, Math.min(WORLD.width - 38, p.x + x * moveSpeed * dt));
    p.y = Math.max(38, Math.min(WORLD.height - 38, p.y + y * moveSpeed * dt));
    if (p.input.dash && now - p.lastDash > 1700) {
      p.lastDash = now; p.dashUntil = now + 230;
    }
    p.input.dash = false;
  }
  for (const p of room.players.values()) {
    for (let i = room.pickups.length - 1; i >= 0; i--) {
      const orb = room.pickups[i];
      if (Math.hypot(p.x - orb.x, p.y - orb.y) < 29) {
        p.score += 10; room.pickups.splice(i, 1);
        room.pickups.push(spawnPickup());
      }
    }
  }
  const list = [...room.players.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 31 && now - a.lastBump > 1300 && now - b.lastBump > 1300) {
      const thief = a.dashUntil > now ? a : b.dashUntil > now ? b : null;
      if (thief) {
        const victim = thief === a ? b : a;
        const stolen = Math.min(5, victim.score);
        victim.score -= stolen; thief.score += stolen;
        thief.lastBump = victim.lastBump = now;
      }
    }
  }
  sendState(room, now);
}
function removePlayer(socket, room) {
  if (!room) return;
  room.players.delete(socket.id);
  socket.leave(room.code);
  if (room.players.size === 0) { clearInterval(room.timer); rooms.delete(room.code); return; }
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
    io.to(room.hostId).emit("player:host");
  }
  updateRoom(room);
}
io.on("connection", socket => {
  socket.on("room:create", (data, ack = () => {}) => {
    if (socket.data.roomCode) return ack({ ok: false, error: "Leave your current room first." });
    const code = makeCode();
    const room = { code, hostId: socket.id, players: new Map(), pickups: [], status: "waiting", timer: null };
    room.players.set(socket.id, freshPlayer(socket.id, cleanName(data?.name), 0));
    rooms.set(code, room); socket.data.roomCode = code; socket.join(code);
    room.timer = setInterval(() => tickRoom(room, Date.now(), TICK_MS / 1000), TICK_MS);
    ack({ ok: true, code }); updateRoom(room);
  });
  socket.on("room:join", (data, ack = () => {}) => {
    const code = String(data?.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: "Room not found. Check the code with your friend." });
    if (room.status !== "waiting") return ack({ ok: false, error: "This match has already started." });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: "Room is full (8 players maximum)." });
    if (socket.data.roomCode) return ack({ ok: false, error: "Leave your current room first." });
    room.players.set(socket.id, freshPlayer(socket.id, cleanName(data?.name), room.players.size));
    socket.data.roomCode = code; socket.join(code);
    ack({ ok: true, code }); updateRoom(room);
  });
  socket.on("player:input", data => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || room.status !== "running") return;
    const x = Number(data?.x), y = Number(data?.y);
    p.input.x = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
    p.input.y = Number.isFinite(y) ? Math.max(-1, Math.min(1, y)) : 0;
    p.input.dash = data?.dash === true;
  });
  socket.on("room:start", (_data, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return ack({ ok: false, error: "Only the host can start the match." });
    if (room.status !== "waiting") return ack({ ok: false, error: "This room is not waiting for a match." });
    if (room.players.size < 2) return ack({ ok: false, error: "Invite at least one friend first." });
    startMatch(room); ack({ ok: true });
  });
  socket.on("room:rematch", (_data, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return ack({ ok: false, error: "Only the host can start a rematch." });
    if (room.status !== "finished") return ack({ ok: false, error: "The current match is not finished." });
    startMatch(room); ack({ ok: true });
  });
  socket.on("room:leave", () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code); socket.data.roomCode = null;
    removePlayer(socket, room);
  });
  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.roomCode);
    removePlayer(socket, room);
  });
});
const port = Number(process.env.PORT) || 3001;
server.listen(port, () => console.log("Gully Gang multiplayer server listening on " + port));
