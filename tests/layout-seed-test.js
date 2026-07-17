const fs = require("fs");
const path = require("path");
const vm = require("vm");

const noop = () => {};
const gradient = { addColorStop: noop };
const ctx = new Proxy({
  imageSmoothingEnabled: false,
  createRadialGradient: () => gradient,
  measureText: text => ({ width: String(text).length * 7 })
}, {
  get: (target, key) => key in target ? target[key] : noop,
  set: (target, key, value) => (target[key] = value, true)
});

const canvas = {
  width: 960,
  height: 540,
  getContext: () => ctx,
  addEventListener: noop,
  focus: noop,
  setPointerCapture: noop,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 })
};

const sandbox = {
  document: { querySelector: () => canvas },
  window: { addEventListener: noop },
  location: { search: "?fast&seed=layout-test" },
  localStorage: { getItem: () => null, setItem: noop },
  performance: { now: () => 1000 },
  requestAnimationFrame: noop,
  URLSearchParams,
  Uint8Array,
  Int32Array,
  Math,
  JSON,
  console,
  setTimeout,
  clearTimeout
};
sandbox.globalThis = sandbox;

const source = fs.readFileSync(path.join(__dirname, "..", "game.js"), "utf8");
vm.runInNewContext(source, sandbox, { filename: "game.js" });
const debug = sandbox.window.__darkPathDebug;
if (!debug) throw new Error("debug interface unavailable");

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const errors = [];
const metrics = {
  nearestShrine: [],
  chestFromExit: [],
  chestFromStart: [],
  shrineTour: []
};

function fail(seed, message) {
  errors.push(`seed ${seed}: ${message}`);
}

function insideCircle(point, circle, inset = 0) {
  return distance(point, circle) <= circle.radius - inset;
}

function assertFloorPoint(seed, label, point, margin = 24) {
  if (
    point.x < 64 + margin ||
    point.x > 2496 - margin ||
    point.y < 64 + margin ||
    point.y > 1376 - margin
  ) {
    fail(seed, `${label} is outside floor margin: ${JSON.stringify(point)}`);
  }
}

function shortestShrineTour(start, shrines) {
  const indexes = shrines.map((_, index) => index);
  let best = Infinity;
  function visit(order, remaining) {
    if (!remaining.length) {
      let total = distance(start, shrines[order[0]]);
      for (let i = 1; i < order.length; i++) {
        total += distance(shrines[order[i - 1]], shrines[order[i]]);
      }
      best = Math.min(best, total);
      return;
    }
    for (let i = 0; i < remaining.length; i++) {
      visit([...order, remaining[i]], [...remaining.slice(0, i), ...remaining.slice(i + 1)]);
    }
  }
  visit([], indexes);
  return best;
}

for (let requestedSeed = 1; requestedSeed <= 1000; requestedSeed++) {
  debug.restartWithSeed(requestedSeed);
  const first = debug.snapshot();
  const layout = first.layout;
  const canonical = JSON.stringify(layout);
  debug.restartWithSeed(requestedSeed);
  const repeated = debug.snapshot();

  if (JSON.stringify(repeated.layout) !== canonical) {
    fail(requestedSeed, "same seed produced a different layout");
  }
  if (repeated.seed !== first.seed) {
    fail(requestedSeed, "same seed produced a different normalized seed");
  }

  if (layout.purifiers.length !== 4) fail(requestedSeed, "purifier count is not 4");
  if (layout.lampCoins.length !== 8) fail(requestedSeed, "lamp coin count is not 8");
  if (layout.items.length !== 3) fail(requestedSeed, "item count is not 3");
  if (layout.traps.length !== 3) fail(requestedSeed, "trap count is not 3");

  assertFloorPoint(requestedSeed, "exit", layout.exit, 28);
  assertFloorPoint(requestedSeed, "chest", layout.chest, 24);
  layout.purifiers.forEach((point, index) =>
    assertFloorPoint(requestedSeed, `purifier ${index}`, point, point.radius)
  );
  layout.items.forEach((point, index) => assertFloorPoint(requestedSeed, `item ${index}`, point));
  layout.lampCoins.forEach((point, index) => assertFloorPoint(requestedSeed, `coin ${index}`, point));
  layout.traps.forEach((trap, index) => {
    const center = { x: trap.x + trap.w / 2, y: trap.y + trap.h / 2 };
    assertFloorPoint(requestedSeed, `trap ${index}`, center, Math.max(trap.w, trap.h) / 2);
    if (distance(center, layout.exit) < 230 + Math.max(trap.w, trap.h) / 2 + 35) {
      fail(requestedSeed, `trap ${index} intrudes into base safety area`);
    }
  });

  const firstShrineDistance = distance(layout.exit, layout.purifiers[0]);
  if (firstShrineDistance < 330 || firstShrineDistance > 450) {
    fail(requestedSeed, `first shrine distance ${firstShrineDistance.toFixed(1)} is outside 330-450`);
  }
  metrics.nearestShrine.push(Math.min(...layout.purifiers.map(point => distance(layout.exit, point))));

  for (let i = 0; i < layout.purifiers.length; i++) {
    for (let j = i + 1; j < layout.purifiers.length; j++) {
      const gap = distance(layout.purifiers[i], layout.purifiers[j]);
      if (gap < 420) fail(requestedSeed, `purifiers ${i}/${j} are only ${gap.toFixed(1)} apart`);
    }
  }

  const chestShrine = layout.purifiers[3];
  if (!insideCircle(layout.chest, chestShrine, 50)) {
    fail(requestedSeed, "chest is not safely inside the treasure shrine field");
  }
  const chestExitDistance = distance(layout.chest, layout.exit);
  if (chestExitDistance < 1500) {
    fail(requestedSeed, `chest is too close to exit: ${chestExitDistance.toFixed(1)}`);
  }
  metrics.chestFromExit.push(chestExitDistance);
  metrics.chestFromStart.push(distance(layout.chest, { x: 320, y: 720 }));

  for (const item of layout.items) {
    const shrine = layout.purifiers.find(candidate => candidate.id === item.shrine);
    if (!shrine) fail(requestedSeed, `item ${item.type} has missing shrine ${item.shrine}`);
    else if (!insideCircle(item, shrine, 45)) {
      fail(requestedSeed, `item ${item.type} is outside shrine ${item.shrine}`);
    }
    if (distance(item, layout.exit) < 275) fail(requestedSeed, `item ${item.type} is inside base`);
  }

  const coinsPerShrine = new Map();
  for (const coin of layout.lampCoins) {
    const shrine = layout.purifiers.find(candidate => candidate.id === coin.shrine);
    if (!shrine) fail(requestedSeed, `coin has missing shrine ${coin.shrine}`);
    else if (!insideCircle(coin, shrine, 40)) {
      fail(requestedSeed, `coin is outside shrine ${coin.shrine}`);
    }
    coinsPerShrine.set(coin.shrine, (coinsPerShrine.get(coin.shrine) || 0) + 1);
    if (distance(coin, layout.exit) < 275) fail(requestedSeed, "coin is inside base");
  }
  for (const shrine of layout.purifiers) {
    if (coinsPerShrine.get(shrine.id) !== 2) {
      fail(requestedSeed, `shrine ${shrine.id} does not own exactly 2 coins`);
    }
  }

  metrics.shrineTour.push(shortestShrineTour({ x: 320, y: 720 }, layout.purifiers));
}

if (errors.length) {
  console.error(errors.slice(0, 50).join("\n"));
  console.error(`layout validation failed with ${errors.length} error(s)`);
  process.exit(1);
}

const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = ratio => sorted[Math.floor((sorted.length - 1) * ratio)];
  return {
    min: Number(sorted[0].toFixed(1)),
    median: Number(at(.5).toFixed(1)),
    p95: Number(at(.95).toFixed(1)),
    max: Number(sorted[sorted.length - 1].toFixed(1))
  };
};

console.log(JSON.stringify({
  ok: true,
  seedsChecked: 1000,
  distributions: {
    nearestShrine: summarize(metrics.nearestShrine),
    chestFromExit: summarize(metrics.chestFromExit),
    chestFromStart: summarize(metrics.chestFromStart),
    shortestShrineTour: summarize(metrics.shrineTour)
  }
}, null, 2));
