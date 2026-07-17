const fs = require("fs");
const path = require("path");
const vm = require("vm");

const noop = () => {};
const gradient = { addColorStop: noop };
const ctx = new Proxy({
  imageSmoothingEnabled: false,
  createRadialGradient: () => gradient,
  measureText: text => ({ width: String(text).length * 7 })
}, { get: (target, key) => key in target ? target[key] : noop, set: (target, key, value) => (target[key] = value, true) });

const listeners = {};
const canvasListeners = {};
const canvas = {
  width: 960, height: 540,
  getContext: () => ctx,
  addEventListener: (type, fn) => { canvasListeners[type] = fn; },
  focus: noop, setPointerCapture: noop,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 })
};
const storage = new Map();
let raf = null;
const sandbox = {
  document: { querySelector: () => canvas },
  window: { addEventListener: (type, fn) => { listeners[type] = fn; } },
  location: { search: "?fast&seed=123" },
  localStorage: { getItem: key => storage.get(key) || null, setItem: (key, val) => storage.set(key, val) },
  performance: { now: () => 1000 },
  requestAnimationFrame: fn => { raf = fn; return 1; },
  URLSearchParams, Uint8Array, Int32Array, Math, JSON, console, setTimeout, clearTimeout
};
sandbox.globalThis = sandbox;

const source = fs.readFileSync(path.join(__dirname, "..", "game.js"), "utf8");
vm.runInNewContext(source, sandbox, { filename: "game.js" });
const debug = sandbox.window.__darkPathDebug;
if (!debug) throw new Error("debug interface unavailable");

const requireNumber = (snapshot, key) => {
  if (typeof snapshot[key] !== "number" || !Number.isFinite(snapshot[key])) {
    throw new Error(`debug snapshot.${key} must be a finite number`);
  }
};

debug.start();
const initial = debug.snapshot();
requireNumber(initial, "trailPoints");
requireNumber(initial, "visitedCount");
requireNumber(initial, "compassCooldown");
if (!Array.isArray(initial.spawnDistances)) {
  throw new Error("debug snapshot.spawnDistances must be an array");
}
const states = [initial];
if (initial.seed !== 123) throw new Error(`expected reproducible seed 123, got ${initial.seed}`);
const placement = initial.placement;
if (!placement || placement.purifiers.length !== 4 || placement.lampCoins.length !== 8 || placement.items.length !== 3) {
  throw new Error("debug placement snapshot is incomplete");
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
if (distance(placement.exit, placement.purifiers[0]) > 450) {
  throw new Error("first shrine is farther than 450px from base");
}
for (let i = 0; i < placement.purifiers.length; i++) {
  for (let j = i + 1; j < placement.purifiers.length; j++) {
    if (distance(placement.purifiers[i], placement.purifiers[j]) < 420) {
      throw new Error(`shrines ${i} and ${j} are too close`);
    }
  }
}
if (distance(placement.exit, placement.chest) < 1500) throw new Error("chest is too close to base");
if (!placement.purifiers.some(shrine => distance(shrine, placement.chest) <= shrine.radius)) {
  throw new Error("chest is not inside a shrine purification area");
}
for (const item of placement.items) {
  const shrine = placement.purifiers[item.shrine];
  if (distance(item, shrine) > shrine.radius) throw new Error(`${item.type} is outside its shrine area`);
}
for (const coin of placement.lampCoins) {
  const shrine = placement.purifiers[coin.shrine];
  if (distance(coin, shrine) > shrine.radius) throw new Error("lamp coin is outside its shrine area");
}

const oil = placement.items.find(item => item.type === "oil");
debug.teleport(oil.x, oil.y);
const sealedItem = debug.snapshot();
if (sealedItem.items.find(item => item.type === "oil")?.got) {
  throw new Error("unpurified item was collected");
}

const firstShrine = placement.purifiers[0];
debug.teleport(firstShrine.x, firstShrine.y);
debug.step(3.1);
const firstPurified = debug.snapshot();
if (!firstPurified.purified[0] || firstPurified.holyWater !== 1) {
  throw new Error("standing near the first shrine did not purify it or grant holy water");
}

const firstCoin = placement.lampCoins.find(coin => coin.shrine === 0);
debug.teleport(firstCoin.x, firstCoin.y);
const coinCollected = debug.snapshot();
if (coinCollected.lampCoins !== 1 || coinCollected.collectedLampCoins !== 1) {
  throw new Error("unlocked lamp coin was not collected");
}

debug.teleport(placement.exit.x, placement.exit.y);
listeners.keydown({ key: "1", repeat: false, preventDefault: noop });
listeners.keyup({ key: "1" });
const growthPurchased = debug.snapshot();
if (growthPurchased.growth.prayer !== 2 || growthPurchased.lampCoins !== 0) {
  throw new Error("base prayer purchase did not spend one lamp coin");
}

const beforeMove = debug.snapshot();
listeners.keydown({ key: "d", preventDefault: noop });
debug.step(.5);
listeners.keyup({ key: "d" });
const moved = debug.snapshot();
if (moved.x < beforeMove.x + 50) throw new Error("smooth movement did not advance the player");
if (moved.trailPoints <= beforeMove.trailPoints) {
  throw new Error(`trail did not grow after movement (${beforeMove.trailPoints} -> ${moved.trailPoints})`);
}
if (moved.visitedCount <= beforeMove.visitedCount) {
  throw new Error(`visited memory did not grow after movement (${beforeMove.visitedCount} -> ${moved.visitedCount})`);
}
listeners.keydown({ key: "a", preventDefault: noop });
debug.step(.5);
listeners.keyup({ key: "a" });

listeners.keydown({ key: "q", preventDefault: noop });
debug.step(.05);
listeners.keyup({ key: "q" });
const compassUsed = debug.snapshot();
if (compassUsed.compassCooldown <= 0) {
  throw new Error("Q input did not start the compass cooldown");
}
states.push(compassUsed);

const darkShrine = placement.purifiers[2];
debug.teleport(darkShrine.x, darkShrine.y);
debug.setCorruption(100);
const beforeErosion = debug.snapshot();
debug.step(1.1);
const eroded = debug.snapshot();
if (eroded.hp >= beforeErosion.hp) throw new Error("100% corruption caused no dark erosion damage");
debug.teleport(placement.exit.x, placement.exit.y);
debug.step(1);
const cleansedAtBase = debug.snapshot();
if (cleansedAtBase.corruption >= eroded.corruption) throw new Error("base did not reduce corruption");
states.push(cleansedAtBase);

const NORMAL_SPAWN_MIN = 185;
const NORMAL_SPAWN_MAX = 440;
let checkedSpawnDistances = 0;
for (let wave = 0; wave < 4; wave++) {
  for (let guard = 0; guard < 80; guard++) {
    debug.step(.25);
    const s = debug.snapshot();
    if (s.phase === "combat" && s.queue === 0) break;
  }
  const spawned = debug.snapshot();
  if (spawned.phase !== "combat" || spawned.queue !== 0) {
    throw new Error(`wave ${wave + 1} did not finish spawning`);
  }
  if (wave < 3) {
    const distances = spawned.spawnDistances.slice(checkedSpawnDistances);
    if (!distances.length) throw new Error(`wave ${wave + 1} recorded no spawn distances`);
    const invalid = distances.find(value =>
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < NORMAL_SPAWN_MIN ||
      value > NORMAL_SPAWN_MAX
    );
    if (invalid !== undefined) {
      throw new Error(
        `wave ${wave + 1} enemy spawned at ${invalid}px; expected ${NORMAL_SPAWN_MIN}-${NORMAL_SPAWN_MAX}px`
      );
    }
    checkedSpawnDistances = spawned.spawnDistances.length;
  }
  debug.step(1.1);
  states.push(debug.snapshot());
  debug.defeatAll();
  debug.step(1.25);
  const cleared = debug.snapshot();
  if (wave === 3) {
    requireNumber(cleared, "enemyShots");
    if (cleared.enemyShots !== 0) {
      throw new Error(`boss defeat left ${cleared.enemyShots} enemy projectiles active`);
    }
  }
  states.push(cleared);
}

debug.purifyAll();
debug.teleport(placement.chest.x, placement.chest.y);
states.push(debug.snapshot());
debug.teleport(placement.exit.x, placement.exit.y);
states.push(debug.snapshot());

const final = states[states.length - 1];
if (!final.bossDefeated) throw new Error("boss defeat state was not reached");
if (!final.treasure) throw new Error("treasure pickup state was not reached");
if (!final.won || !final.over) throw new Error("return/win state was not reached");
console.log(JSON.stringify({ ok: true,
  movement: {
    fromX: beforeMove.x,
    toX: moved.x,
    trailPoints: [beforeMove.trailPoints, moved.trailPoints],
    visitedCount: [beforeMove.visitedCount, moved.visitedCount]
  },
  sanctification: {
    firstPurified: firstPurified.purified,
    holyWater: firstPurified.holyWater,
    collectedLampCoins: coinCollected.collectedLampCoins,
    prayerLevel: growthPurchased.growth.prayer,
    erosionHp: [beforeErosion.hp, eroded.hp],
    corruptionAfterBase: cleansedAtBase.corruption
  },
  compassCooldown: compassUsed.compassCooldown,
  normalSpawnDistances: final.spawnDistances.slice(0, checkedSpawnDistances),
  final,
  phases: states.map(s => `${s.phase}@${s.elapsed}`) }, null, 2));
