(() => {
  "use strict";

  const canvas = document.querySelector("#game");
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  const W = canvas.width;
  const H = canvas.height;
  const TILE = 32;
  const WORLD_W = 2560;
  const WORLD_H = 1440;
  const COLS = WORLD_W / TILE;
  const ROWS = WORLD_H / TILE;
  const SEARCH_PARAMS = new URLSearchParams(location.search);
  const FAST = SEARCH_PARAMS.has("fast");
  const REQUESTED_SEED = SEARCH_PARAMS.get("seed");

  const C = {
    void: "#050710", memory: "#182538", floor: "#222b3a", floorHi: "#2d394c",
    wallTop: "#30394b", wallSide: "#0d1220", amber: "#ffca61", brass: "#b98538",
    red: "#ff3f5f", purple: "#7b285f", ink: "#080b13", text: "#d8dfed", blue: "#80bfff"
  };

  // 外周だけが壁の、ひと続きの巨大な暗室。
  const floorRects = [[64, 64, 2432, 1312]];

  const floor = new Uint8Array(COLS * ROWS);
  for (const [rx, ry, rw, rh] of floorRects) {
    for (let y = ry / TILE; y < (ry + rh) / TILE; y++) {
      for (let x = rx / TILE; x < (rx + rw) / TILE; x++) floor[y * COLS + x] = 1;
    }
  }

  const MEM = 16;
  const MEM_COLS = WORLD_W / MEM;
  const MEM_ROWS = WORLD_H / MEM;
  const OPEN_ROOM = true;
  const COMPASS_DURATION = 1.1;
  const BASE_RADIUS = 230;
  const PURIFY_DISTANCE = 58;
  const CORRUPTION_RATE = .6;
  const CLEANSE_RATE = 24;
  const waveTimes = FAST ? [4, 8, 12, 16] : [40, 80, 120, 160];
  const totalTime = waveTimes[3];
  const keys = new Set();
  let touch = null;
  let uid = 1;
  let runNumber = 0;
  let game;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const norm = (x, y) => {
    const m = Math.hypot(x, y) || 1;
    return { x: x / m, y: y / m };
  };
  const hash = (x, y) => Math.abs(((x * 73856093) ^ (y * 19349663)) % 997);
  const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

  function hashSeed(value) {
    const text = String(value);
    if (/^-?\d+$/.test(text)) return Number(text) >>> 0;
    let result = 2166136261;
    for (let i = 0; i < text.length; i++) {
      result ^= text.charCodeAt(i);
      result = Math.imul(result, 16777619);
    }
    return result >>> 0;
  }

  function nextRunSeed() {
    if (REQUESTED_SEED !== null && REQUESTED_SEED !== "") return hashSeed(REQUESTED_SEED);
    runNumber++;
    return (Date.now() ^ Math.floor(Math.random() * 0xffffffff) ^ Math.imul(runNumber, 2654435761)) >>> 0;
  }

  function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ state >>> 15, 1 | state);
      value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  }

  function generateLayout(seed) {
    const rng = seededRandom(seed);
    const exit = { x: 160, y: 720, r: 28 };
    const random = (min, max) => min + rng() * (max - min);
    const pointClear = (point, occupied, spacing, wallRadius) =>
      !circleBlocked(point.x, point.y, wallRadius) &&
      occupied.every(other => Math.hypot(point.x - other.x, point.y - other.y) >= spacing);
    const sample = (factory, occupied, spacing, attempts = 1200, wallRadius = 34, accept = () => true) => {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const point = factory();
        if (accept(point) && pointClear(point, occupied, spacing, wallRadius)) return point;
      }
      throw new Error(`layout generation failed for seed ${seed}`);
    };

    const shrines = [];
    const first = sample(() => {
      const angle = random(-.58, .58);
      const radius = random(340, 445);
      return { x: exit.x + Math.cos(angle) * radius, y: exit.y + Math.sin(angle) * radius };
    }, [exit], 300, 1200, 300);
    shrines.push(first);

    shrines.push(sample(() => ({
      x: random(950, 1150),
      y: random(365, 470)
    }), [exit, ...shrines], 425, 1200, 300));

    shrines.push(sample(() => ({
      x: random(1230, 1510),
      y: random(970, 1070)
    }), [exit, ...shrines], 425, 1200, 300));

    const far = sample(() => ({
      x: random(2000, 2170),
      y: random(430, 1010)
    }), [exit, ...shrines], 425, 1200, 320,
    point => Math.hypot(point.x - exit.x, point.y - exit.y) >= 1650);
    shrines.push(far);

    const names = ["第一の祈壇", "第二の祈壇", "第三の祈壇", "宝殿の祈壇"];
    const purifiers = shrines.map((point, id) => ({
      id, x: Math.round(point.x), y: Math.round(point.y), radius: id === 3 ? 320 : 300,
      progress: 0, purified: false, name: names[id]
    }));
    const occupied = [exit, ...purifiers];

    const placeNear = (shrine, minRadius = 82, maxRadius = shrine.radius - 52, spacing = 68) =>
      sample(() => {
        const angle = random(0, Math.PI * 2);
        const radius = random(minRadius, maxRadius);
        return { x: shrine.x + Math.cos(angle) * radius, y: shrine.y + Math.sin(angle) * radius };
      }, occupied, spacing, 1200, 24,
      point => Math.hypot(point.x - exit.x, point.y - exit.y) >= BASE_RADIUS + 50);

    const farAngle = Math.atan2(purifiers[3].y - exit.y, purifiers[3].x - exit.x);
    const chestPoint = sample(() => {
      const angle = farAngle + random(-.72, .72);
      const radius = random(85, purifiers[3].radius - 55);
      return { x: purifiers[3].x + Math.cos(angle) * radius, y: purifiers[3].y + Math.sin(angle) * radius };
    }, occupied, 80, 1200, 24,
    point => Math.hypot(point.x - exit.x, point.y - exit.y) >= 1500);
    occupied.push(chestPoint);
    const chest = { x: Math.round(chestPoint.x), y: Math.round(chestPoint.y), opened: false, discovered: false };

    const itemTypes = ["chalk", "oil", "heal"];
    const items = itemTypes.map((type, shrine) => {
      const point = placeNear(purifiers[shrine], 90, purifiers[shrine].radius - 50, 72);
      occupied.push(point);
      return { x: Math.round(point.x), y: Math.round(point.y), type, shrine, got: false, discovered: false };
    });

    const lampCoins = [];
    for (const shrine of purifiers) {
      for (let i = 0; i < 2; i++) {
        const point = placeNear(shrine, 75, shrine.radius - 45, 62);
        occupied.push(point);
        lampCoins.push({ x: Math.round(point.x), y: Math.round(point.y), shrine: shrine.id, got: false });
      }
    }

    const trapSpecs = [
      { id: "spike", w: 96, h: 96, period: 3.5 },
      { id: "sticky", w: 128, h: 96, period: 1 },
      { id: "gust", w: 96, h: 96, period: 4.6 }
    ];
    const traps = trapSpecs.map(spec => {
      const center = sample(
        () => ({ x: random(150, WORLD_W - 150), y: random(150, WORLD_H - 150) }),
        occupied, 145, 1200, Math.max(spec.w, spec.h) / 2,
        point => Math.hypot(point.x - exit.x, point.y - exit.y) >= BASE_RADIUS + Math.max(spec.w, spec.h) / 2 + 35
      );
      occupied.push(center);
      return {
        ...spec, x: Math.round(center.x - spec.w / 2), y: Math.round(center.y - spec.h / 2),
        phase: 0, discovered: false, hits: new Map()
      };
    });
    return { exit, purifiers, chest, items, lampCoins, traps };
  }

  function resetGame(seedOverride = null) {
    const seed = seedOverride === null ? nextRunSeed() : hashSeed(seedOverride);
    const layout = generateLayout(seed);
    game = {
      seed,
      started: false, paused: false, over: false, won: false,
      phase: "explore", phaseTimer: 0, elapsed: 0, nextWave: 0,
      waveLabel: "探索開始", message: "青緑の床染みを辿り、最初の祈壇を探せ", messageTimer: 5,
      camera: { x: 0, y: 0 }, shake: 0, flash: 0,
      visited: new Uint8Array(MEM_COLS * MEM_ROWS),
      returnMemory: null,
      trail: [{ x: 320, y: 720 }],
      returnTrailLength: 0,
      compass: { active: 0, cooldown: 0, angle: 0 },
      clueClock: 0,
      spawnDistances: [],
      player: {
        id: 0, x: 320, y: 720, r: 12, speed: 145, hp: 100, maxHp: 100,
        fire: 0, iframe: 0, hitFlash: 0, facing: { x: 1, y: 0 }, step: 0,
        oil: 0, chalk: false, treasure: false, kills: 0, memoryX: 320, memoryY: 720,
        corruption: 0, corruptionPain: 0, lampCoins: 0, holyWater: 0,
        growth: { prayer: 1, movement: 1, purification: 1 }
      },
      enemies: [], shots: [], enemyShots: [], particles: [],
      spawnQueue: [], spawnClock: 0, bossDefeated: false,
      chest: layout.chest,
      exit: layout.exit,
      gates: [
        { x: 1480, y: 160, active: 0, discovered: false },
        { x: 2280, y: 1200, active: 0, discovered: false }
      ],
      items: layout.items,
      purifiers: layout.purifiers,
      lampCoins: layout.lampCoins,
      traps: layout.traps,
      stats: {
        damage: 0, distance: 0, compassUses: 0, returnSamples: 0, returnTrailHits: 0,
        purified: 0, lampCoins: 0, maxCorruption: 0
      }
    };
    revealMemory();
    updateCamera(1);
  }

  function tileFloor(tx, ty) {
    return tx >= 0 && ty >= 0 && tx < COLS && ty < ROWS && floor[ty * COLS + tx] === 1;
  }

  function boundaryWall(tx, ty) {
    if (tileFloor(tx, ty)) return false;
    return tileFloor(tx + 1, ty) || tileFloor(tx - 1, ty) || tileFloor(tx, ty + 1) || tileFloor(tx, ty - 1);
  }

  function circleBlocked(x, y, r) {
    const minX = Math.floor((x - r) / TILE), maxX = Math.floor((x + r) / TILE);
    const minY = Math.floor((y - r) / TILE), maxY = Math.floor((y + r) / TILE);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        if (tileFloor(tx, ty)) continue;
        const nx = clamp(x, tx * TILE, (tx + 1) * TILE);
        const ny = clamp(y, ty * TILE, (ty + 1) * TILE);
        if ((x - nx) ** 2 + (y - ny) ** 2 < r ** 2) return true;
      }
    }
    return false;
  }

  function moveEntity(e, dx, dy) {
    if (!circleBlocked(e.x + dx, e.y, e.r)) e.x += dx;
    if (!circleBlocked(e.x, e.y + dy, e.r)) e.y += dy;
  }

  function lineOfSight(x0, y0, x1, y1) {
    if (OPEN_ROOM) return true;
    const d = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.ceil(d / 12);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (!tileFloor(Math.floor(lerp(x0, x1, t) / TILE), Math.floor(lerp(y0, y1, t) / TILE))) return false;
    }
    return true;
  }

  function revealMemory() {
    const p = game.player;
    const radius = game.player.chalk ? 52 : 38;
    const minX = Math.floor((p.x - radius) / MEM), maxX = Math.floor((p.x + radius) / MEM);
    const minY = Math.floor((p.y - radius) / MEM), maxY = Math.floor((p.y + radius) / MEM);
    for (let my = minY; my <= maxY; my++) {
      for (let mx = minX; mx <= maxX; mx++) {
        if (mx < 0 || my < 0 || mx >= MEM_COLS || my >= MEM_ROWS) continue;
        const cx = mx * MEM + MEM / 2, cy = my * MEM + MEM / 2;
        if (Math.hypot(cx - p.x, cy - p.y) <= radius) game.visited[my * MEM_COLS + mx] = 1;
      }
    }
  }

  function recordTrail(x, y) {
    const trail = game.trail;
    const last = trail[trail.length - 1];
    const d = Math.hypot(x - last.x, y - last.y);
    if (d < 10) return;
    trail.push({ x: Math.round(x), y: Math.round(y), break: d > 32 });
  }

  function memoryAt(x, y) {
    const mx = Math.floor(x / MEM), my = Math.floor(y / MEM);
    return mx >= 0 && my >= 0 && mx < MEM_COLS && my < MEM_ROWS && game.visited[my * MEM_COLS + mx];
  }

  function atBase(x, y) {
    return Math.hypot(x - game.exit.x, y - game.exit.y) <= BASE_RADIUS;
  }

  function shrineById(id) {
    return game.purifiers.find(shrine => shrine.id === id);
  }

  function sanctifiedAt(x, y) {
    if (atBase(x, y)) return true;
    return game.purifiers.some(shrine => shrine.purified && Math.hypot(x - shrine.x, y - shrine.y) <= shrine.radius);
  }

  function lanternAt(x, y, extra = 0) {
    const p = game.player;
    const radius = (p.oil > 0 ? 205 : 165) + extra;
    return Math.hypot(x - p.x, y - p.y) <= radius && lineOfSight(p.x, p.y, x, y);
  }

  function returnMemoryAt(x, y) {
    if (!game.returnMemory) return false;
    const mx = Math.floor(x / MEM), my = Math.floor(y / MEM);
    return mx >= 0 && my >= 0 && mx < MEM_COLS && my < MEM_ROWS && game.returnMemory[my * MEM_COLS + mx];
  }

  function tileRemembered(tx, ty) {
    const mx = tx * 2, my = ty * 2;
    for (let y = my; y <= my + 1; y++) for (let x = mx; x <= mx + 1; x++) {
      if (x >= 0 && y >= 0 && x < MEM_COLS && y < MEM_ROWS && game.visited[y * MEM_COLS + x]) return true;
    }
    return false;
  }

  function visibleAt(x, y, extra = 0) {
    return lanternAt(x, y, extra) || sanctifiedAt(x, y);
  }

  function crossName(level) {
    return ["聖水", "祈り珠", "数珠", "銀の十字架", "聖十字架"][clamp(level, 0, 4)];
  }

  function growthCost(level) {
    return level;
  }

  function buyGrowth(kind) {
    const p = game.player;
    if (!game.started || game.over || game.paused || !atBase(p.x, p.y)) return;
    if (game.phase === "combat" || game.phase === "warning") {
      toast("襲来中は鍛錬できない", 2);
      return;
    }
    const labels = { prayer: "いのり", movement: "移動", purification: "浄化" };
    const level = p.growth[kind];
    if (level >= 4) { toast(`${labels[kind]}は最大段階`, 2); return; }
    const cost = growthCost(level);
    if (p.lampCoins < cost) { toast(`${labels[kind]}の強化には灯貨${cost}が必要`, 2); return; }
    p.lampCoins -= cost;
    p.growth[kind]++;
    toast(`${labels[kind]}が段階${p.growth[kind]}へ（灯貨-${cost}）`, 3);
  }

  function purificationDuration() {
    return 3 - (game.player.growth.purification - 1) * .3;
  }

  function updateSanctification(dt) {
    const p = game.player;
    if (atBase(p.x, p.y)) p.corruption = Math.max(0, p.corruption - CLEANSE_RATE * dt);
    else if (!sanctifiedAt(p.x, p.y)) p.corruption = Math.min(100, p.corruption + CORRUPTION_RATE * dt);
    game.stats.maxCorruption = Math.max(game.stats.maxCorruption, p.corruption);
    if (p.corruption >= 100) {
      p.corruptionPain += dt;
      if (p.corruptionPain >= 1) {
        p.corruptionPain -= 1;
        p.hp -= 2;
        p.hitFlash = .18;
        game.flash = Math.max(game.flash, .05);
        if (p.hp <= 0) loseGame();
      }
    } else p.corruptionPain = 0;

    const canPurify = game.phase !== "combat" && game.phase !== "warning";
    for (const shrine of game.purifiers) {
      if (shrine.purified) continue;
      const close = Math.hypot(p.x - shrine.x, p.y - shrine.y) <= PURIFY_DISTANCE;
      const threatened = game.enemies.some(e => !e.dead && Math.hypot(e.x - shrine.x, e.y - shrine.y) < 135);
      if (close && canPurify && !threatened) {
        shrine.progress += dt;
        if (shrine.progress >= purificationDuration()) {
          shrine.purified = true;
          shrine.progress = purificationDuration();
          p.holyWater = Math.min(4, p.holyWater + 1);
          game.stats.purified++;
          burst(shrine.x, shrine.y, "#a7e8dc", 32);
          toast(`${shrine.name}を浄化。聖水を得て ${crossName(p.holyWater)} へ`, 4);
        }
      } else {
        shrine.progress = Math.max(0, shrine.progress - dt * .35);
      }
    }
  }

  function updatePlayer(dt) {
    const p = game.player;
    if (Math.hypot(p.x - p.memoryX, p.y - p.memoryY) > .1) {
      revealMemory();
      p.memoryX = p.x;
      p.memoryY = p.y;
    }
    p.iframe = Math.max(0, p.iframe - dt);
    p.hitFlash = Math.max(0, p.hitFlash - dt);
    p.oil = Math.max(0, p.oil - dt);
    let rawX = 0, rawY = 0;
    if (keys.has("a") || keys.has("arrowleft")) rawX--;
    if (keys.has("d") || keys.has("arrowright")) rawX++;
    if (keys.has("w") || keys.has("arrowup")) rawY--;
    if (keys.has("s") || keys.has("arrowdown")) rawY++;
    if (touch) { rawX += touch.x; rawY += touch.y; }
    const moving = Math.abs(rawX) + Math.abs(rawY) > 0.05;
    if (moving) {
      const oldX = p.x, oldY = p.y;
      const v = norm(rawX, rawY);
      p.facing = v;
      let mult = 1;
      const sticky = game.traps.find(t => t.id === "sticky");
      if (inRect(p, sticky)) mult = .6;
      const movementBonus = 1 + (p.growth.movement - 1) * .06;
      const darkPenalty = sanctifiedAt(p.x, p.y) ? 1 : .72 + (p.growth.movement - 1) * .04;
      mult *= movementBonus * darkPenalty;
      moveEntity(p, v.x * p.speed * mult * dt, v.y * p.speed * mult * dt);
      p.step += dt * 9;
      const moved = Math.hypot(p.x - oldX, p.y - oldY);
      if (moved > .1) {
        game.stats.distance += moved;
        if (game.phase === "return") {
          game.stats.returnSamples++;
          if (returnMemoryAt(p.x, p.y)) game.stats.returnTrailHits++;
        }
        revealMemory();
        p.memoryX = p.x;
        p.memoryY = p.y;
        recordTrail(p.x, p.y);
      }
    }
    collectObjects();
    autoAttack(dt);
  }

  function objectiveTarget() {
    if (game.phase === "return" && game.player.treasure) {
      const limit = game.returnTrailLength || game.trail.length;
      let nearest = 0, nearestDistance = Infinity;
      for (let i = 0; i < limit; i++) {
        const point = game.trail[i];
        const d = Math.hypot(point.x - game.player.x, point.y - game.player.y);
        if (d < nearestDistance) { nearestDistance = d; nearest = i; }
      }
      return game.trail[Math.max(0, nearest - 18)] || game.exit;
    }
    return game.chest;
  }

  function activateCompass() {
    if (!game.started || game.over || game.paused || game.compass.cooldown > 0) return;
    const target = objectiveTarget();
    const base = Math.atan2(target.y - game.player.y, target.x - game.player.x);
    const uncertainty = game.phase === "return" && game.player.treasure ? .08 : .28;
    game.compass.angle = base + Math.sin(game.elapsed * 1.7 + game.player.x * .013) * uncertainty;
    game.compass.active = COMPASS_DURATION;
    game.compass.cooldown = 14;
    game.stats.compassUses++;
    toast(game.phase === "return" && game.player.treasure ? "ランタンが古い足跡の続きに反応した" : "ランタンが宝のおおよその気配に反応した", 1.4);
  }

  function collectObjects() {
    const p = game.player;
    const chest = game.chest;
    if (dist(p, chest) < 60) chest.discovered = true;
    if (!chest.opened && dist(p, chest) < 28) {
      if (!sanctifiedAt(chest.x, chest.y)) {
        if (game.messageTimer <= 0) toast("宝冠は闇に封じられている。近くの祈壇を浄化せよ", 2);
      } else {
        chest.opened = true; p.treasure = true;
        toast("古い宝冠を手に入れた。襲来を越えて帰還せよ", 5);
        burst(chest.x, chest.y, C.amber, 16);
      }
    }
    for (const item of game.items) {
      if (dist(p, item) < 65) item.discovered = true;
      if (!item.got && dist(p, item) < 22) {
        const shrine = shrineById(item.shrine);
        if (!shrine || !shrine.purified) {
          if (game.messageTimer <= 0) toast("アイテムは闇に封じられている。祈壇を浄化せよ", 2);
          continue;
        }
        item.got = true;
        if (item.type === "heal") { p.hp = Math.min(p.maxHp, p.hp + 35); toast("月雫：HPを35回復", 3); }
        if (item.type === "oil") { p.oil = 24; toast("星油：灯りの範囲が広がった", 3); }
        if (item.type === "chalk") { p.chalk = true; toast("記憶の白墨：歩いた道が太く残る", 3); }
        burst(item.x, item.y, item.type === "heal" ? "#72e6a1" : C.amber, 10);
      }
    }
    for (const coin of game.lampCoins) {
      if (coin.got || !shrineById(coin.shrine)?.purified || dist(p, coin) >= 22) continue;
      coin.got = true;
      p.lampCoins++;
      game.stats.lampCoins++;
      burst(coin.x, coin.y, "#8fe6d4", 12);
      toast(`灯貨を拾った（所持${p.lampCoins}）。拠点で1/2/3キーから鍛錬`, 3);
    }
    if (dist(p, game.exit) < game.exit.r + p.r) {
      if (game.bossDefeated && p.treasure) winGame();
      else if (game.messageTimer <= 0) toast(p.treasure ? "まだ闇の主が道を塞いでいる" : "宝を持たずには帰れない", 2);
    }
  }

  function autoAttack(dt) {
    const p = game.player;
    p.fire -= dt;
    if (p.fire > 0) return;
    let best = null, bestD = 171 + p.holyWater * 8;
    for (const e of game.enemies) {
      if (e.dead || e.spawnLock > 0) continue;
      const d = dist(p, e);
      if (d < bestD && lineOfSight(p.x, p.y, e.x, e.y)) { best = e; bestD = d; }
    }
    if (!best) return;
    const v = norm(best.x - p.x, best.y - p.y);
    const damage = 15 + (p.growth.prayer - 1) * 2 + p.holyWater * 1.5;
    game.shots.push({ x: p.x + v.x * 15, y: p.y + v.y * 15, vx: v.x * 420, vy: v.y * 420, r: 4, life: .7, damage });
    p.fire = Math.max(.42, .55 - p.holyWater * .025) * (p.corruption >= 80 ? 1.12 : 1);
    burst(p.x + v.x * 18, p.y + v.y * 18, C.amber, 3);
  }

  function damagePlayer(amount, sx, sy) {
    const p = game.player;
    if (p.iframe > 0 || game.over || game.phase === "post") return false;
    p.hp -= amount; p.iframe = .7; p.hitFlash = .18;
    game.stats.damage += amount; game.shake = 8; game.flash = .12;
    const v = norm(p.x - sx, p.y - sy);
    moveEntity(p, v.x * 28, v.y * 28);
    burst(p.x, p.y, C.red, 9);
    if (p.hp <= 0) loseGame();
    return true;
  }

  function damageEnemy(e, amount) {
    if (e.dead || e.spawnLock > 0) return;
    e.hp -= amount; e.hitFlash = .12;
    burst(e.x, e.y, C.red, 4);
    if (e.hp <= 0) {
      e.dead = true; game.player.kills++;
      burst(e.x, e.y, e.type === "boss" ? C.amber : C.purple, e.type === "boss" ? 35 : 14);
    }
  }

  function pathStep(e) {
    const sx = Math.floor(e.x / TILE), sy = Math.floor(e.y / TILE);
    const gx = Math.floor(game.player.x / TILE), gy = Math.floor(game.player.y / TILE);
    if (sx === gx && sy === gy) return { x: game.player.x, y: game.player.y };
    const start = sy * COLS + sx, goal = gy * COLS + gx;
    const prev = new Int32Array(COLS * ROWS); prev.fill(-2); prev[start] = -1;
    const queue = new Int32Array(COLS * ROWS); let head = 0, tail = 0; queue[tail++] = start;
    const dirs = [1, -1, COLS, -COLS];
    while (head < tail && prev[goal] === -2) {
      const cur = queue[head++], cx = cur % COLS, cy = Math.floor(cur / COLS);
      for (const d of dirs) {
        const n = cur + d, nx = n % COLS, ny = Math.floor(n / COLS);
        if (n < 0 || n >= floor.length || Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
        if (!floor[n] || prev[n] !== -2) continue;
        prev[n] = cur; queue[tail++] = n;
      }
    }
    if (prev[goal] === -2) return { x: game.player.x, y: game.player.y };
    let at = goal;
    while (prev[at] !== start && prev[at] >= 0) at = prev[at];
    return { x: (at % COLS) * TILE + 16, y: Math.floor(at / COLS) * TILE + 16 };
  }

  function seekPlayer(e, dt, speedMult = 1) {
    // 巨大な一室では直接追跡し、将来内壁を戻す場合だけ下のBFS経路を使う。
    if (OPEN_ROOM) {
      const v = norm(game.player.x - e.x, game.player.y - e.y);
      moveEntity(e, v.x * e.speed * speedMult * dt, v.y * e.speed * speedMult * dt);
      return;
    }
    e.pathClock -= dt;
    if (e.pathClock <= 0 || !e.waypoint) { e.waypoint = pathStep(e); e.pathClock = .45 + (e.id % 5) * .04; }
    if (dist(e, e.waypoint) < 12) { e.waypoint = pathStep(e); e.pathClock = .15; }
    const v = norm(e.waypoint.x - e.x, e.waypoint.y - e.y);
    moveEntity(e, v.x * e.speed * speedMult * dt, v.y * e.speed * speedMult * dt);
  }

  function relativeSpawnPoint(gateIndex, ordinal) {
    const p = game.player;
    const gate = game.gates[gateIndex];
    const base = Math.atan2(gate.y - p.y, gate.x - p.x);
    const offsets = [0, -.32, .32, -.62, .62, -.92, .92, -1.08, 1.08];
    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = base + offsets[(ordinal + attempt) % offsets.length] + Math.floor(attempt / offsets.length) * .31;
      const radius = 208 + ((ordinal * 7 + attempt * 3) % 10);
      const x = p.x + Math.cos(angle) * radius;
      const y = p.y + Math.sin(angle) * radius;
      if (!circleBlocked(x, y, 18)) return { x, y };
    }
    for (const angle of [base, 0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const fallback = {
        x: clamp(p.x + Math.cos(angle) * 212, 90, WORLD_W - 90),
        y: clamp(p.y + Math.sin(angle) * 212, 90, WORLD_H - 90)
      };
      if (!circleBlocked(fallback.x, fallback.y, 18)) return fallback;
    }
    return { x: p.x, y: p.y };
  }

  function bossSpawnPoint(gateIndex) {
    const p = game.player;
    const gate = game.gates[gateIndex];
    const base = Math.atan2(gate.y - p.y, gate.x - p.x);
    for (const offset of [0, -.3, .3, -.6, .6]) {
      const x = p.x + Math.cos(base + offset) * 310;
      const y = p.y + Math.sin(base + offset) * 310;
      if (!circleBlocked(x, y, 32)) return { x, y };
    }
    return relativeSpawnPoint(gateIndex, 0);
  }

  function spawnEnemy(type, gateIndex = 0, scale = 1) {
    const g = game.gates[gateIndex];
    const isBoss = type === "boss";
    const point = isBoss
      ? bossSpawnPoint(gateIndex)
      : relativeSpawnPoint(gateIndex, game.spawnDistances.length);
    const stats = {
      chaser: [35, 78, 11], charger: [50, 58, 13], shooter: [30, 52, 11], boss: [700, 55, 28]
    }[type];
    const e = {
      id: uid++, type, x: point.x, y: point.y,
      hp: stats[0] * scale, maxHp: stats[0] * scale, speed: stats[1], r: stats[2],
      dead: false, spawnLock: 1, hitFlash: 0, pathClock: 0, waypoint: null,
      attack: 1 + (uid % 4) * .2, state: "idle", stateTimer: 0, dir: { x: 1, y: 0 }, summoned: false
    };
    game.enemies.push(e); g.active = 1;
    if (!isBoss) game.spawnDistances.push(Math.round(dist(game.player, e)));
  }

  function updateEnemies(dt) {
    const p = game.player;
    for (const e of game.enemies) {
      e.hitFlash = Math.max(0, e.hitFlash - dt);
      if (e.dead) continue;
      e.spawnLock = Math.max(0, e.spawnLock - dt);
      e.attack -= dt;
      e.contact = Math.max(0, (e.contact || 0) - dt);
      e.stateTimer -= dt;
      if (e.spawnLock > 0) continue;

      if (e.type === "chaser") seekPlayer(e, dt);

      if (e.type === "charger") {
        if (e.state === "warn") {
          if (e.stateTimer <= 0) { e.state = "charge"; e.stateTimer = .45; }
        } else if (e.state === "charge") {
          moveEntity(e, e.dir.x * 220 * dt, e.dir.y * 220 * dt);
          if (e.stateTimer <= 0) { e.state = "idle"; e.attack = 1.3; }
        } else {
          seekPlayer(e, dt);
          if (e.attack <= 0 && dist(e, p) < 230 && lineOfSight(e.x, e.y, p.x, p.y)) {
            e.state = "warn"; e.stateTimer = .9; e.dir = norm(p.x - e.x, p.y - e.y);
          }
        }
      }

      if (e.type === "shooter") {
        const d = dist(e, p);
        if (d > 205) seekPlayer(e, dt);
        else if (d < 130) {
          const v = norm(e.x - p.x, e.y - p.y); moveEntity(e, v.x * e.speed * dt, v.y * e.speed * dt);
        }
        if (e.state === "warn" && e.stateTimer <= 0) {
          fireEnemyVector(e, e.dir, 150, 12); e.state = "idle"; e.attack = 2.2;
        } else if (e.state === "idle" && e.attack <= 0 && d < 300 && lineOfSight(e.x, e.y, p.x, p.y)) {
          e.state = "warn"; e.stateTimer = .5; e.dir = norm(p.x - e.x, p.y - e.y);
        }
      }

      if (e.type === "boss") updateBoss(e, dt);

      if (dist(e, p) < e.r + p.r + 2) {
        const amount = e.type === "boss" && e.state === "bossCharge" ? 24 : e.type === "boss" ? 15 : e.type === "charger" && e.state === "charge" ? 18 : 10;
        if (e.contact <= 0 && damagePlayer(amount, e.x, e.y)) e.contact = 1;
        const apart = norm(p.x - e.x, p.y - e.y);
        moveEntity(e, -apart.x * 7, -apart.y * 7);
      }
    }
    separateEnemies();
    game.enemies = game.enemies.filter(e => !e.dead || e.hitFlash > 0);
  }

  function updateBoss(e, dt) {
    const p = game.player;
    const ratio = e.hp / e.maxHp;
    if (!e.summoned && ratio <= .5) {
      e.summoned = true;
      for (let i = 0; i < 3; i++) spawnEnemy("chaser", 1, 1.1);
      toast("闇の主が眷属を呼び寄せた", 3);
    }
    if (e.state === "swingWarn" && e.stateTimer <= 0) {
      const toward = norm(p.x - e.x, p.y - e.y);
      if (dist(e, p) < 88 && toward.x * e.dir.x + toward.y * e.dir.y > .5 && lineOfSight(e.x, e.y, p.x, p.y)) damagePlayer(20, e.x, e.y);
      e.state = "idle"; e.attack = 1.3; game.shake = 9;
    } else if (e.state === "burstWarn" && e.stateTimer <= 0) {
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        game.enemyShots.push({ x: e.x, y: e.y, vx: Math.cos(a) * 135, vy: Math.sin(a) * 135, r: 5, life: 3, damage: 12 });
      }
      e.state = "idle"; e.attack = 1.5;
    } else if (e.state === "chargeWarn" && e.stateTimer <= 0) {
      e.state = "bossCharge"; e.stateTimer = .5;
    } else if (e.state === "bossCharge") {
      moveEntity(e, e.dir.x * 260 * dt, e.dir.y * 260 * dt);
      if (e.stateTimer <= 0) { e.state = "idle"; e.attack = 1.4; }
    } else if (e.state === "idle") {
      seekPlayer(e, dt, ratio < .35 ? 1.15 : 1);
      if (e.attack <= 0) {
        if (ratio < .35) { e.state = "chargeWarn"; e.stateTimer = 1; e.dir = norm(p.x - e.x, p.y - e.y); }
        else if (ratio < .7) { e.state = "burstWarn"; e.stateTimer = .7; }
        else { e.state = "swingWarn"; e.stateTimer = .8; e.dir = norm(p.x - e.x, p.y - e.y); }
      }
    }
  }

  function fireEnemyVector(e, v, speed, damage) {
    game.enemyShots.push({ x: e.x, y: e.y, vx: v.x * speed, vy: v.y * speed, r: 5, life: 3, damage });
  }

  function separateEnemies() {
    const live = game.enemies.filter(e => !e.dead);
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j], dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1, min = a.r + b.r + 3;
      if (d < min) {
        const push = (min - d) * .25, nx = dx / d, ny = dy / d;
        moveEntity(a, -nx * push, -ny * push); moveEntity(b, nx * push, ny * push);
      }
    }
  }

  function updateProjectiles(dt) {
    for (const s of game.shots) {
      s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt;
      if (circleBlocked(s.x, s.y, s.r)) s.life = 0;
      for (const e of game.enemies) {
        if (!e.dead && e.spawnLock <= 0 && Math.hypot(s.x - e.x, s.y - e.y) < s.r + e.r) {
          damageEnemy(e, s.damage); s.life = 0; break;
        }
      }
    }
    for (const s of game.enemyShots) {
      s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt;
      if (circleBlocked(s.x, s.y, s.r)) s.life = 0;
      if (Math.hypot(s.x - game.player.x, s.y - game.player.y) < s.r + game.player.r) {
        damagePlayer(s.damage, s.x, s.y); s.life = 0;
      }
    }
    game.shots = game.shots.filter(s => s.life > 0);
    game.enemyShots = game.enemyShots.filter(s => s.life > 0);
  }

  function updateTraps(dt) {
    for (const t of game.traps) {
      t.phase = (t.phase + dt) % t.period;
      if (Math.hypot(game.player.x - (t.x + t.w / 2), game.player.y - (t.y + t.h / 2)) < 95) t.discovered = true;
      for (const [id, time] of t.hits) if (time <= 0) t.hits.delete(id); else t.hits.set(id, time - dt);
      if (t.id === "spike" && t.phase >= .9 && t.phase < 1.2) trapHit(t, 20, 30);
      if (t.id === "gust" && t.phase >= .8 && t.phase < 1.02) trapHit(t, 10, 15, true);
    }
  }

  function trapHit(t, playerDamage, enemyDamage, gust = false) {
    const targets = [game.player, ...game.enemies.filter(e => !e.dead)];
    for (const e of targets) {
      if (!inRect(e, t) || t.hits.has(e.id)) continue;
      t.hits.set(e.id, 1.2);
      if (e === game.player) damagePlayer(playerDamage, t.x + t.w / 2, t.y + t.h / 2);
      else damageEnemy(e, enemyDamage);
      if (gust) moveEntity(e, -72, 0);
    }
  }

  function beginWarning(index) {
    game.phase = "warning"; game.phaseTimer = index === 3 ? 4 : 3;
    game.waveLabel = index === 3 ? "BOSS!!" : `襲来 ${index + 1}`;
    game.gates[index === 0 ? 0 : 1].active = 1;
    toast(index === 3 ? "BOSS!! 闇の主が来る" : `襲来 ${index + 1}：赤い亀裂に備えろ`, game.phaseTimer);
  }

  function startWave(index) {
    game.phase = "combat";
    const groups = [
      ["chaser", "chaser", "chaser", "chaser", "chaser", "charger"],
      ["chaser", "chaser", "chaser", "chaser", "charger", "charger", "shooter", "shooter"],
      ["chaser", "chaser", "chaser", "chaser", "charger", "charger", "shooter", "shooter", "shooter"],
      ["boss"]
    ];
    game.spawnQueue = groups[index].map(type => ({ type, gate: index === 0 ? 0 : 1, scale: index === 2 ? 1.15 : 1 }));
    game.spawnClock = 0;
  }

  function updateWave(dt) {
    if (game.phase === "explore") {
      game.elapsed += dt;
      if (game.nextWave < waveTimes.length && game.elapsed >= waveTimes[game.nextWave]) beginWarning(game.nextWave);
    } else if (game.phase === "warning") {
      game.phaseTimer -= dt;
      if (game.phaseTimer <= 0) startWave(game.nextWave);
    } else if (game.phase === "combat") {
      game.spawnClock -= dt;
      if (game.spawnQueue.length && game.spawnClock <= 0) {
        const s = game.spawnQueue.shift(); spawnEnemy(s.type, s.gate, s.scale); game.spawnClock = .35;
      }
      if (!game.spawnQueue.length && game.enemies.every(e => e.dead)) {
        if (game.nextWave === 3) {
          game.bossDefeated = true; game.phase = "return"; game.waveLabel = "帰還";
          game.returnMemory = game.visited.slice();
          game.returnTrailLength = game.trail.length;
          game.enemyShots.length = 0;
          toast(game.player.treasure ? "闇の主を倒した。青い足跡を辿り帰還せよ" : "闇の主を倒した。宝を探し、足跡を辿り帰還せよ", 6);
        } else {
          game.phase = "post"; game.phaseTimer = FAST ? 1 : 4;
          game.enemyShots.length = 0;
          game.player.hp = Math.min(game.player.maxHp, game.player.hp + 10);
          game.waveLabel = "襲来撃退"; toast("襲来撃退：HPを10回復", 3);
        }
        game.nextWave++;
        for (const g of game.gates) g.active = 0;
      }
    } else if (game.phase === "post") {
      game.phaseTimer -= dt;
      if (game.phaseTimer <= 0) { game.phase = "explore"; game.waveLabel = "探索再開"; }
    }
  }

  function burst(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * .5;
      const speed = 22 + Math.random() * 65;
      game.particles.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: .35 + Math.random() * .45, max: .8, color, size: 2 + Math.random() * 3 });
    }
  }

  function updateParticles(dt) {
    for (const p of game.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= .96; p.vy *= .96; p.life -= dt; }
    game.particles = game.particles.filter(p => p.life > 0);
  }

  function updateTreasureClues(dt) {
    if (game.chest.opened || game.phase === "combat" || game.phase === "warning") return;
    game.clueClock -= dt;
    if (game.clueClock > 0) return;
    const p = game.player;
    const d = dist(p, game.chest);
    const strength = clamp(1 - d / 2200, .12, 1);
    game.clueClock = 1.25 - strength * .75;
    const toward = norm(game.chest.x - p.x, game.chest.y - p.y);
    const side = { x: -toward.y, y: toward.x };
    const jitter = (Math.random() - .5) * 95;
    game.particles.push({
      x: p.x + toward.x * 130 + side.x * jitter,
      y: p.y + toward.y * 130 + side.y * jitter,
      vx: -toward.x * (10 + strength * 10) + side.x * (Math.random() - .5) * 5,
      vy: -toward.y * (10 + strength * 10) + side.y * (Math.random() - .5) * 5,
      life: 1.4, max: 1.4, color: "#91a38d", size: 2
    });
  }

  function toast(text, seconds = 3) { game.message = text; game.messageTimer = seconds; }

  function winGame() {
    if (game.over) return;
    game.over = true; game.won = true; game.phase = "won";
    saveRun(true);
  }

  function loseGame() {
    if (game.over) return;
    game.over = true; game.won = false; game.phase = "dead";
    saveRun(false);
  }

  function saveRun(won) {
    try {
      const runs = JSON.parse(localStorage.getItem("darkPathRuns") || "[]");
      runs.unshift({
        won, time: Math.round(game.elapsed), kills: game.player.kills, treasure: game.player.treasure,
        compassUses: game.stats.compassUses,
        returnTrailRate: game.stats.returnSamples ? Math.round(game.stats.returnTrailHits / game.stats.returnSamples * 100) : 0,
        at: Date.now()
      });
      localStorage.setItem("darkPathRuns", JSON.stringify(runs.slice(0, 10)));
    } catch (_) { /* private mode */ }
  }

  function updateCamera(dt) {
    const targetX = clamp(game.player.x - W / 2, 0, WORLD_W - W);
    const targetY = clamp(game.player.y - H / 2, 0, WORLD_H - H);
    const t = Math.min(1, dt * 7);
    game.camera.x = lerp(game.camera.x, targetX, t);
    game.camera.y = lerp(game.camera.y, targetY, t);
  }

  function update(dt) {
    if (!game.started || game.paused || game.over) return;
    dt = Math.min(dt, .05);
    game.messageTimer = Math.max(0, game.messageTimer - dt);
    game.flash = Math.max(0, game.flash - dt);
    game.shake = Math.max(0, game.shake - 30 * dt);
    game.compass.active = Math.max(0, game.compass.active - dt);
    game.compass.cooldown = Math.max(0, game.compass.cooldown - dt);
    updatePlayer(dt);
    updateSanctification(dt);
    updateWave(dt);
    updateEnemies(dt);
    updateProjectiles(dt);
    updateTraps(dt);
    updateTreasureClues(dt);
    updateParticles(dt);
    updateCamera(dt);
  }

  function worldToScreen(x, y) { return { x: Math.round(x - game.camera.x), y: Math.round(y - game.camera.y) }; }

  function drawWorld() {
    ctx.fillStyle = C.void; ctx.fillRect(0, 0, W, H);
    const cam = game.camera;
    const minX = Math.max(0, Math.floor(cam.x / TILE) - 1), maxX = Math.min(COLS - 1, Math.ceil((cam.x + W) / TILE) + 1);
    const minY = Math.max(0, Math.floor(cam.y / TILE) - 1), maxY = Math.min(ROWS - 1, Math.ceil((cam.y + H) / TILE) + 1);
    for (let ty = minY; ty <= maxY; ty++) for (let tx = minX; tx <= maxX; tx++) {
      const isFloor = tileFloor(tx, ty), isWall = boundaryWall(tx, ty);
      if (!isFloor && !isWall) continue;
      const cx = tx * TILE + 16, cy = ty * TILE + 16;
      const lantern = lanternAt(cx, cy, 24);
      const sanctified = sanctifiedAt(cx, cy);
      if (!lantern && !sanctified) continue;
      const d = Math.hypot(cx - game.player.x, cy - game.player.y);
      const lightR = game.player.oil > 0 ? 215 : 175;
      const light = lantern ? clamp(1 - d / lightR, .12, 1) : 0;
      const alpha = lantern ? .35 + light * .65 : .76;
      const sx = Math.round(tx * TILE - cam.x), sy = Math.round(ty * TILE - cam.y);
      ctx.globalAlpha = alpha;
      if (isFloor) drawFloorTile(sx, sy, tx, ty, lantern || sanctified);
      else drawWallTile(sx, sy, lantern || sanctified);
    }
    ctx.globalAlpha = 1;
  }

  function drawFloorTile(x, y, tx, ty, bright) {
    ctx.fillStyle = bright ? C.floor : C.memory; ctx.fillRect(x, y, TILE, TILE);
    ctx.fillStyle = bright ? "#1c2635" : "#101622";
    ctx.fillRect(x, y + 30, 32, 2); ctx.fillRect(x + 30, y, 2, 32);
    const h = hash(tx, ty);
    ctx.fillStyle = bright ? C.floorHi : "#18202e";
    if (h % 3 === 0) { ctx.fillRect(x + 7, y + 11, 8, 2); ctx.fillRect(x + 13, y + 13, 2, 5); }
    if (h % 5 === 0) ctx.fillRect(x + 23, y + 7, 3, 3);
    if (bright && !game.chest.opened) {
      const wx = tx * TILE + 16, wy = ty * TILE + 16;
      const signal = clamp(1 - Math.hypot(game.chest.x - wx, game.chest.y - wy) / 2200, .05, 1);
      if (h % 100 < signal * 24) {
        const v = norm(game.chest.x - wx, game.chest.y - wy);
        ctx.strokeStyle = signal > .65 ? "#7f876f" : "#50584d";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 16 - v.x * 4, y + 16 - v.y * 4);
        ctx.lineTo(x + 16 + v.x * 6, y + 16 + v.y * 6);
        ctx.stroke();
      }
    }
  }

  function drawTrail() {
    if (game.trail.length < 2) return;
    const cam = game.camera;
    const drawPass = (color, width, alpha) => {
      ctx.beginPath();
      let drawing = false;
      for (const point of game.trail) {
        const x = point.x - cam.x, y = point.y - cam.y;
        const nearby = x >= -40 && x <= W + 40 && y >= -40 && y <= H + 40;
        if (!nearby) { drawing = false; continue; }
        if (!drawing || point.break) { ctx.moveTo(Math.round(x), Math.round(y)); drawing = true; }
        else ctx.lineTo(Math.round(x), Math.round(y));
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    };
    drawPass("#263d56", game.player.chalk ? 10 : 8, .58);
    drawPass("#6f91ad", game.player.chalk ? 4 : 3, .82);
    ctx.globalAlpha = 1;
  }

  function drawPurificationFields() {
    const fields = [{ x: game.exit.x, y: game.exit.y, radius: BASE_RADIUS, base: true },
      ...game.purifiers.filter(shrine => shrine.purified)];
    for (const field of fields) {
      const s = worldToScreen(field.x, field.y);
      const radius = field.radius;
      if (s.x + radius < 0 || s.x - radius > W || s.y + radius < 72 || s.y - radius > H) continue;
      const glow = ctx.createRadialGradient(s.x, s.y, radius * .15, s.x, s.y, radius);
      glow.addColorStop(0, field.base ? "rgba(255,202,97,.07)" : "rgba(126,225,207,.08)");
      glow.addColorStop(.75, field.base ? "rgba(255,202,97,.025)" : "rgba(126,225,207,.025)");
      glow.addColorStop(1, "rgba(126,225,207,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(s.x, s.y, radius, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = .24;
      ctx.strokeStyle = field.base ? C.amber : "#7ed7c8";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, radius, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function drawFirstShrineClues() {
    const shrine = game.purifiers[0];
    if (!shrine || shrine.purified) return;
    const pulse = .55 + Math.sin(performance.now() * .004) * .18;
    const marks = [.61, .74, .86, .96];
    const dx = shrine.x - game.exit.x, dy = shrine.y - game.exit.y;
    for (let i = 0; i < marks.length; i++) {
      const t = marks[i];
      const point = worldToScreen(game.exit.x + dx * t, game.exit.y + dy * t);
      if (point.x < -20 || point.x > W + 20 || point.y < 60 || point.y > H + 20) continue;
      ctx.globalAlpha = pulse * (.42 + i * .1);
      ctx.fillStyle = "#478b82";
      ctx.fillRect(point.x - 5, point.y - 2, 10, 4);
      ctx.fillStyle = "#79c8b9";
      ctx.fillRect(point.x - 1, point.y - 4, 3, 3);
    }
    ctx.globalAlpha = 1;
  }

  function drawPurifiers() {
    const now = performance.now();
    const pulse = .5 + Math.sin(now * .006) * .5;
    for (const shrine of game.purifiers) {
      const inLantern = lanternAt(shrine.x, shrine.y, 45);
      const distanceToPlayer = Math.hypot(game.player.x - shrine.x, game.player.y - shrine.y);
      const distantBeat = !shrine.purified && !inLantern && distanceToPlayer <= 320 &&
        Math.sin(now * Math.PI / 2000) > .72;
      if (!shrine.purified && !inLantern && !distantBeat) continue;
      const s = worldToScreen(shrine.x, shrine.y);
      if (distantBeat) {
        ctx.globalAlpha = .18;
        ctx.fillStyle = "#866a86";
        ctx.fillRect(s.x - 3, s.y - 12, 6, 24);
        ctx.fillRect(s.x - 11, s.y - 3, 22, 6);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.globalAlpha = shrine.purified ? 1 : .72;
      ctx.strokeStyle = shrine.purified ? "#a7e8dc" : "#73516d";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, 18 + pulse * 3, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = shrine.purified ? "#8fe6d4" : "#3b2039";
      ctx.fillRect(s.x - 4, s.y - 14, 8, 28);
      ctx.fillRect(s.x - 13, s.y - 5, 26, 8);
      if (!shrine.purified) {
        const ratio = clamp(shrine.progress / purificationDuration(), 0, 1);
        drawHealthBar(s.x - 24, s.y + 27, 48, 5, ratio, "#8fe6d4");
        if (Math.hypot(game.player.x - shrine.x, game.player.y - shrine.y) <= PURIFY_DISTANCE) {
          ctx.fillStyle = "#c8fff5"; ctx.font = "bold 9px monospace"; ctx.textAlign = "center";
          ctx.fillText(game.phase === "combat" || game.phase === "warning" ? "襲来中は浄化不可" : "浄化中…", s.x, s.y + 44);
          ctx.textAlign = "left";
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  function drawLampCoins() {
    const bobTime = performance.now() * .005;
    for (const coin of game.lampCoins) {
      if (coin.got || !shrineById(coin.shrine)?.purified) continue;
      const s = worldToScreen(coin.x, coin.y);
      const bob = Math.round(Math.sin(bobTime + coin.x) * 2);
      ctx.fillStyle = "#386e68"; ctx.fillRect(s.x - 7, s.y - 5 + bob, 14, 10);
      ctx.fillStyle = "#8fe6d4"; ctx.fillRect(s.x - 5, s.y - 4 + bob, 10, 8);
      ctx.fillStyle = "#d6fff6"; ctx.fillRect(s.x - 1, s.y - 3 + bob, 2, 6);
    }
  }

  function drawWallTile(x, y, bright) {
    ctx.fillStyle = bright ? C.wallSide : "#090e18"; ctx.fillRect(x, y, 32, 32);
    ctx.fillStyle = bright ? C.wallTop : "#171e2b"; ctx.fillRect(x, y, 32, 10);
    ctx.fillStyle = bright ? "#59657a" : "#252d3c"; ctx.fillRect(x, y, 32, 2);
    ctx.fillStyle = "#050710"; ctx.fillRect(x, y + 30, 32, 2);
  }

  function drawTrap(t) {
    const remembered = t.discovered && memoryAt(t.x + t.w / 2, t.y + t.h / 2);
    const visible = visibleAt(t.x + t.w / 2, t.y + t.h / 2, 30);
    if (!remembered && !visible) return;
    const s = worldToScreen(t.x, t.y), alpha = visible ? 1 : .3;
    ctx.globalAlpha = alpha;
    if (t.id === "spike") {
      const active = t.phase >= .9 && t.phase < 1.2, warn = t.phase >= .25 && t.phase < .9;
      ctx.strokeStyle = warn ? C.red : "#596274"; ctx.lineWidth = 2; ctx.strokeRect(s.x + 6, s.y + 6, t.w - 12, t.h - 12);
      ctx.fillStyle = active ? C.red : "#3b4558";
      for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) {
        const px = s.x + 18 + x * 14, py = s.y + 21 + y * 22;
        ctx.beginPath(); ctx.moveTo(px - 4, py + 6); ctx.lineTo(px, py - (active ? 8 : 1)); ctx.lineTo(px + 4, py + 6); ctx.fill();
      }
    } else if (t.id === "sticky") {
      ctx.fillStyle = "rgba(74, 93, 70, .5)"; ctx.fillRect(s.x + 7, s.y + 8, t.w - 14, t.h - 16);
      ctx.fillStyle = "#637a58";
      for (let i = 0; i < 7; i++) ctx.fillRect(s.x + 12 + (i * 19) % (t.w - 20), s.y + 13 + (i * 13) % (t.h - 20), 4, 3);
    } else {
      const active = t.phase >= .8 && t.phase < 1.02, warn = t.phase >= .45 && t.phase < .8;
      ctx.strokeStyle = active ? C.red : warn ? C.amber : "#596274"; ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(s.x + t.w - 12, s.y + 25 + i * 17); ctx.lineTo(s.x + 18, s.y + 25 + i * 17); ctx.lineTo(s.x + 27, s.y + 17 + i * 17); ctx.moveTo(s.x + 18, s.y + 25 + i * 17); ctx.lineTo(s.x + 27, s.y + 33 + i * 17); ctx.stroke(); }
    }
    ctx.globalAlpha = 1;
  }

  function drawGate(g) {
    if (visibleAt(g.x, g.y, 35)) g.discovered = true;
    const s = worldToScreen(g.x, g.y), pulse = .5 + Math.sin(performance.now() * .008) * .5;
    const onScreen = s.x >= 14 && s.x <= W - 14 && s.y >= 82 && s.y <= H - 14;
    if (g.active && !onScreen) { drawEdgeArrow(s, "襲来", C.red); return; }
    if (g.active) g.discovered = true;
    if (!g.discovered || (!visibleAt(g.x, g.y, 35) && !memoryAt(g.x, g.y))) return;
    ctx.globalAlpha = visibleAt(g.x, g.y, 35) ? 1 : .3;
    ctx.strokeStyle = g.active ? C.red : C.purple; ctx.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4, r = 12 + (i % 3) * 3;
      ctx.beginPath(); ctx.moveTo(s.x + Math.cos(a) * 3, s.y + Math.sin(a) * 3); ctx.lineTo(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r); ctx.stroke();
    }
    ctx.fillStyle = g.active ? C.red : "#35152f"; ctx.beginPath(); ctx.arc(s.x, s.y, g.active ? 7 + pulse * 4 : 5, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }

  function drawChest() {
    const c = game.chest;
    const visible = visibleAt(c.x, c.y, 30);
    if (visible) c.discovered = true;
    if (!c.discovered || (!visible && !memoryAt(c.x, c.y))) return;
    const s = worldToScreen(c.x, c.y);
    const unlocked = sanctifiedAt(c.x, c.y);
    ctx.globalAlpha = unlocked ? (visible ? 1 : .35) : .5;
    if (!c.opened) {
      ctx.fillStyle = "#3f2519"; ctx.fillRect(s.x - 10, s.y - 4, 20, 13);
      ctx.fillStyle = "#6b3e24"; ctx.fillRect(s.x - 9, s.y - 8, 18, 6);
      ctx.fillStyle = C.brass; ctx.fillRect(s.x - 10, s.y, 20, 2); ctx.fillRect(s.x - 2, s.y - 3, 4, 7);
      if (visibleAt(c.x, c.y)) { ctx.fillStyle = C.amber; ctx.fillRect(s.x + 6, s.y - 7, 2, 2); }
      if (!unlocked) { ctx.fillStyle = "#875077"; ctx.fillRect(s.x - 2, s.y - 13, 4, 7); }
    } else {
      ctx.fillStyle = "#3f2519"; ctx.fillRect(s.x - 10, s.y - 3, 20, 12); ctx.fillStyle = C.brass; ctx.fillRect(s.x - 10, s.y + 1, 20, 2);
      ctx.strokeStyle = C.brass; ctx.lineWidth = 3; ctx.strokeRect(s.x - 9, s.y - 12, 18, 7);
    }
    ctx.globalAlpha = 1;
  }

  function drawItems() {
    for (const item of game.items) {
      if (item.got) continue;
      if (visibleAt(item.x, item.y, 28)) item.discovered = true;
      if (!item.discovered) continue;
      const visible = visibleAt(item.x, item.y, 28);
      if (!visible && !memoryAt(item.x, item.y)) continue;
      const s = worldToScreen(item.x, item.y), bob = Math.round(Math.sin(performance.now() * .005 + item.x) * 2);
      const unlocked = shrineById(item.shrine)?.purified;
      ctx.globalAlpha = unlocked ? (visible ? 1 : .32) : .45;
      if (item.type === "heal") {
        ctx.fillStyle = "#72e6a1"; ctx.fillRect(s.x - 4, s.y - 7 + bob, 8, 13); ctx.fillStyle = "#d9fff0"; ctx.fillRect(s.x - 2, s.y - 5 + bob, 4, 5);
      } else if (item.type === "oil") {
        ctx.fillStyle = C.amber; ctx.fillRect(s.x - 4, s.y - 5 + bob, 8, 11); ctx.fillStyle = C.brass; ctx.fillRect(s.x - 2, s.y - 9 + bob, 4, 4);
      } else {
        ctx.fillStyle = "#d8dfed"; ctx.fillRect(s.x - 7, s.y - 2 + bob, 14, 5); ctx.fillStyle = "#7f8ba3"; ctx.fillRect(s.x + 5, s.y - 1 + bob, 3, 3);
      }
      if (!unlocked) { ctx.fillStyle = "#875077"; ctx.fillRect(s.x - 1, s.y - 12 + bob, 3, 7); }
      ctx.globalAlpha = 1;
    }
  }

  function drawExit() {
    const e = game.exit;
    if (!visibleAt(e.x, e.y, 40) && !memoryAt(e.x, e.y)) return;
    const s = worldToScreen(e.x, e.y), open = game.bossDefeated && game.player.treasure;
    ctx.globalAlpha = visibleAt(e.x, e.y, 40) ? 1 : .3;
    ctx.strokeStyle = open ? C.amber : "#526078"; ctx.lineWidth = 3;
    ctx.strokeRect(s.x - 19, s.y - 24, 38, 48);
    ctx.fillStyle = open ? "rgba(255,202,97,.22)" : "rgba(5,7,16,.65)"; ctx.fillRect(s.x - 16, s.y - 21, 32, 42);
    if (open) { ctx.fillStyle = C.amber; ctx.fillRect(s.x - 2, s.y - 17, 4, 27); ctx.fillRect(s.x - 7, s.y + 5, 14, 4); }
    ctx.globalAlpha = 1;
  }

  function drawEnemy(e) {
    if (e.dead) return;
    const fullyVisible = visibleAt(e.x, e.y, 20);
    const p = game.player, darkEdge = Math.hypot(e.x - p.x, e.y - p.y) <= (p.oil > 0 ? 260 : 220) && lineOfSight(p.x, p.y, e.x, e.y);
    if (!fullyVisible && !darkEdge) return;
    const s = worldToScreen(e.x, e.y), blink = e.hitFlash > 0;
    if (!fullyVisible) {
      ctx.globalAlpha = .32;
      ctx.fillStyle = C.red;
      const w = e.type === "boss" ? 8 : 4;
      ctx.fillRect(s.x - w / 2, s.y - 3, w, e.type === "boss" ? 5 : 2);
      ctx.globalAlpha = 1;
      return;
    }
    ctx.globalAlpha = e.spawnLock > 0 ? .35 + Math.sin(performance.now() * .02) * .2 : 1;
    ctx.fillStyle = blink ? "#e8d7ee" : e.type === "boss" ? "#211126" : "#171124";
    if (e.type === "chaser") {
      ctx.fillRect(s.x - 10, s.y - 5, 18, 9); ctx.fillRect(s.x - 7, s.y + 4, 4, 5); ctx.fillRect(s.x + 3, s.y + 4, 4, 5);
      ctx.beginPath(); ctx.moveTo(s.x - 10, s.y - 3); ctx.lineTo(s.x - 16, s.y); ctx.lineTo(s.x - 10, s.y + 3); ctx.fill();
    } else if (e.type === "charger") {
      ctx.fillRect(s.x - 12, s.y - 7, 24, 14); ctx.fillRect(s.x - 10, s.y + 7, 7, 8); ctx.fillRect(s.x + 4, s.y + 7, 7, 8);
      ctx.beginPath(); ctx.moveTo(s.x - 9, s.y - 7); ctx.lineTo(s.x - 5, s.y - 13); ctx.lineTo(s.x - 1, s.y - 7); ctx.moveTo(s.x + 2, s.y - 7); ctx.lineTo(s.x + 7, s.y - 13); ctx.lineTo(s.x + 10, s.y - 7); ctx.fill();
      if (e.state === "warn") drawAimLine(e, e.dir, C.red);
    } else if (e.type === "shooter") {
      ctx.beginPath(); ctx.moveTo(s.x, s.y - 5); ctx.lineTo(s.x - 15, s.y + 8); ctx.lineTo(s.x - 4, s.y + 3); ctx.lineTo(s.x, s.y + 8); ctx.lineTo(s.x + 4, s.y + 3); ctx.lineTo(s.x + 15, s.y + 8); ctx.closePath(); ctx.fill();
      if (e.state === "warn") { ctx.strokeStyle = C.red; ctx.strokeRect(s.x - 11, s.y - 11, 22, 22); drawAimLine(e, e.dir, C.red); }
    } else {
      ctx.fillRect(s.x - 18, s.y - 18, 36, 37); ctx.fillRect(s.x - 28, s.y - 15, 10, 33); ctx.fillRect(s.x + 18, s.y - 15, 10, 33);
      if (e.state.includes("Warn") || e.state.includes("warn")) { ctx.strokeStyle = C.red; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(s.x, s.y, 38, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.fillStyle = C.red;
    const eyeW = e.type === "boss" ? 8 : 5; ctx.fillRect(s.x - eyeW / 2, s.y - 4, eyeW, e.type === "boss" ? 5 : 3);
    if (e.type === "boss") drawHealthBar(s.x - 45, s.y - 43, 90, 6, e.hp / e.maxHp, C.red);
    ctx.globalAlpha = 1;
  }

  function drawAimLine(e, v, color) {
    const s = worldToScreen(e.x, e.y);
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([5, 6]);
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + v.x * 90, s.y + v.y * 90); ctx.stroke(); ctx.setLineDash([]);
  }

  function drawPlayerGlow() {
    const p = game.player, s = worldToScreen(p.x, p.y);
    const pulse = .5 + Math.sin(performance.now() * .004) * .5;
    const glow = ctx.createRadialGradient(s.x, s.y, 8, s.x, s.y, p.oil > 0 ? 122 : 92);
    glow.addColorStop(0, `rgba(255,202,97,${.18 + pulse * .04})`); glow.addColorStop(.45, "rgba(255,172,71,.07)"); glow.addColorStop(1, "rgba(255,172,71,0)");
    ctx.fillStyle = glow; ctx.fillRect(s.x - 130, s.y - 130, 260, 260);
  }

  function drawPlayer() {
    const p = game.player, s = worldToScreen(p.x, p.y), walk = Math.sin(p.step) > 0 ? 1 : -1;
    ctx.globalAlpha = p.iframe > 0 && Math.floor(performance.now() / 70) % 2 ? .35 : 1;
    ctx.fillStyle = "#a77b36"; ctx.beginPath(); ctx.moveTo(s.x - 5, s.y + 2); ctx.lineTo(s.x + 10, s.y + 14); ctx.lineTo(s.x - 10, s.y + 14); ctx.fill();
    ctx.fillStyle = "#345b3b"; ctx.fillRect(s.x - 5, s.y + 2, 10, 10); ctx.fillRect(s.x - 10, s.y + 9 + walk, 7, 5); ctx.fillRect(s.x + 3, s.y + 9 - walk, 7, 5);
    ctx.fillStyle = p.hitFlash > 0 ? "#f2d9df" : "#477a4e"; ctx.fillRect(s.x - 8, s.y - 7, 16, 9);
    ctx.fillStyle = "#cfe8bc"; ctx.fillRect(s.x - 6, s.y - 10, 4, 5); ctx.fillRect(s.x + 2, s.y - 10, 4, 5);
    ctx.fillStyle = "#111923"; ctx.fillRect(s.x - 5, s.y - 9, 1, 2); ctx.fillRect(s.x + 4, s.y - 9, 1, 2);
    ctx.fillStyle = C.brass; ctx.fillRect(s.x + 8, s.y - 1, 8, 10); ctx.fillStyle = C.amber; ctx.fillRect(s.x + 10, s.y + 1, 4, 6);
    ctx.globalAlpha = 1;
  }

  function drawProjectiles() {
    for (const s of game.shots) if (visibleAt(s.x, s.y, 10)) {
      const p = worldToScreen(s.x, s.y); ctx.fillStyle = C.amber; ctx.fillRect(p.x - 3, p.y - 3, 6, 6); ctx.fillStyle = "#fff3bf"; ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
    }
    for (const s of game.enemyShots) if (visibleAt(s.x, s.y, 10)) {
      const p = worldToScreen(s.x, s.y); ctx.fillStyle = C.red; ctx.beginPath(); ctx.arc(p.x, p.y, s.r, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawParticles() {
    for (const p of game.particles) if (visibleAt(p.x, p.y, 25)) {
      const s = worldToScreen(p.x, p.y); ctx.globalAlpha = clamp(p.life / p.max, 0, 1); ctx.fillStyle = p.color; ctx.fillRect(s.x, s.y, p.size, p.size);
    }
    ctx.globalAlpha = 1;
  }

  function drawFogVignette() {
    const p = worldToScreen(game.player.x, game.player.y);
    const g = ctx.createRadialGradient(p.x, p.y, 55, p.x, p.y, 310);
    const safe = sanctifiedAt(game.player.x, game.player.y);
    g.addColorStop(0, "rgba(5,7,16,0)");
    g.addColorStop(.48, safe ? "rgba(5,7,16,.04)" : "rgba(5,7,16,.13)");
    g.addColorStop(1, safe ? "rgba(2,3,8,.42)" : "rgba(2,3,8,.72)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }

  function drawHealthBar(x, y, w, h, ratio, color) {
    ctx.fillStyle = "#080b13"; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color; ctx.fillRect(x + 1, y + 1, Math.max(0, (w - 2) * ratio), h - 2);
    ctx.strokeStyle = "#3d485b"; ctx.lineWidth = 1; ctx.strokeRect(x, y, w, h);
  }

  function drawEdgeArrow(targetScreen, label, color) {
    const cx = W / 2, cy = H / 2 + 20;
    const a = Math.atan2(targetScreen.y - cy, targetScreen.x - cx);
    const marginX = 38, top = 92, bottom = H - 35;
    const dx = Math.cos(a), dy = Math.sin(a);
    const candidates = [];
    if (Math.abs(dx) > .001) {
      candidates.push(((marginX - cx) / dx), ((W - marginX - cx) / dx));
    }
    if (Math.abs(dy) > .001) candidates.push(((top - cy) / dy), ((bottom - cy) / dy));
    const t = Math.min(...candidates.filter(v => v > 0));
    const x = cx + dx * t, y = cy + dy * t;
    ctx.save(); ctx.translate(x, y); ctx.rotate(a);
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-7, -7); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = color; ctx.font = "bold 9px monospace"; ctx.textAlign = "center"; ctx.fillText(label, x, y + 19); ctx.textAlign = "left";
  }

  function drawCompassPulse() {
    if (game.compass.active <= 0) return;
    const p = worldToScreen(game.player.x, game.player.y);
    const v = { x: Math.cos(game.compass.angle), y: Math.sin(game.compass.angle) };
    const progress = 1 - game.compass.active / COMPASS_DURATION;
    const radius = 24 + progress * 76;
    const alpha = clamp(game.compass.active / COMPASS_DURATION, 0, 1);
    ctx.globalAlpha = alpha * .75;
    ctx.strokeStyle = "#7295b2";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    const x = p.x + v.x * radius, y = p.y + v.y * radius;
    const a = Math.atan2(v.y, v.x);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = "#9ab4c9";
    ctx.beginPath();
    ctx.moveTo(9, 0);
    ctx.lineTo(-5, -5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawUI() {
    const p = game.player;
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(5,7,16,.84)"; ctx.fillRect(0, 0, W, 72);
    ctx.fillStyle = C.text; ctx.font = "bold 10px monospace"; ctx.fillText("LANTERN FROG", 20, 19);
    drawHealthBar(20, 27, 150, 10, p.hp / p.maxHp, p.hp < 30 ? C.red : "#72e6a1");
    ctx.fillStyle = C.text; ctx.font = "9px monospace"; ctx.fillText(`HP ${Math.ceil(p.hp)} / ${p.maxHp}`, 20, 49);
    ctx.fillStyle = p.treasure ? C.amber : "#58647a"; ctx.fillText(p.treasure ? "◆ 宝冠" : "◇ 宝冠", 111, 49);
    ctx.fillStyle = "#171e2b"; ctx.fillRect(20, 57, 150, 6);
    const corruptionColor = p.corruption >= 80 ? C.red : p.corruption >= 50 ? "#d88a58" : "#765173";
    ctx.fillStyle = corruptionColor; ctx.fillRect(21, 58, 148 * p.corruption / 100, 4);
    ctx.strokeStyle = "#4a566c"; ctx.strokeRect(20, 57, 150, 6);
    ctx.fillStyle = corruptionColor; ctx.font = "bold 8px monospace"; ctx.fillText(`汚染 ${Math.ceil(p.corruption)}%`, 174, 63);

    const bx = 214, by = 27, bw = 600, bh = 10;
    ctx.fillStyle = "#171e2b"; ctx.fillRect(bx, by, bw, bh);
    const progress = clamp(game.elapsed / totalTime, 0, 1);
    const remaining = 1 - progress;
    ctx.fillStyle = game.phase === "warning" ? C.red : C.amber; ctx.fillRect(bx + bw * progress, by, bw * remaining, bh);
    ctx.strokeStyle = "#4a566c"; ctx.strokeRect(bx, by, bw, bh);
    for (let i = 0; i < waveTimes.length; i++) {
      const x = bx + bw * (waveTimes[i] / totalTime);
      const passed = game.nextWave > i;
      ctx.fillStyle = passed ? "#4e5a6e" : i === 3 ? C.red : "#f0a94a";
      ctx.beginPath(); ctx.moveTo(x, by - 7); ctx.lineTo(x - 5, by - 13); ctx.lineTo(x + 5, by - 13); ctx.closePath(); ctx.fill();
      ctx.fillRect(x - 1, by - 7, 2, 18);
      if (i === 3) { ctx.fillStyle = C.red; ctx.font = "bold 9px monospace"; ctx.fillText("BOSS!!", x - 18, by + 25); }
    }
    const next = game.nextWave < waveTimes.length ? Math.max(0, waveTimes[game.nextWave] - game.elapsed) : 0;
    ctx.fillStyle = game.phase === "warning" ? C.red : C.text; ctx.font = "bold 10px monospace";
    const timerText = game.phase === "combat" ? "襲来中 — 時間停止" : game.phase === "warning" ? `${game.waveLabel}  ${Math.ceil(game.phaseTimer)}s` : game.phase === "return" ? "青い足跡を辿って帰還" : `${game.waveLabel}  ${Math.ceil(next)}s`;
    ctx.fillText(timerText, bx, 53);
    if (FAST) { ctx.fillStyle = C.red; ctx.fillText("FAST TEST", 744, 53); }

    ctx.fillStyle = "rgba(5,7,16,.78)"; ctx.fillRect(W - 121, 12, 105, 48);
    ctx.fillStyle = C.text; ctx.font = "9px monospace"; ctx.fillText(`敵 ${game.enemies.filter(e => !e.dead).length}`, W - 108, 29);
    ctx.fillText(`撃破 ${p.kills}`, W - 108, 43);
    ctx.fillStyle = p.oil > 0 ? C.amber : p.chalk ? "#d8dfed" : "#657087";
    ctx.fillText(p.oil > 0 ? `星油 ${Math.ceil(p.oil)}s` : p.chalk ? "白墨 ACTIVE" : "LIGHT NORMAL", W - 108, 56);
    ctx.fillStyle = game.compass.cooldown <= 0 ? "#8fb0c9" : "#59687b";
    ctx.fillText(game.compass.cooldown <= 0 ? "Q 方角感知 READY" : `Q 再使用 ${Math.ceil(game.compass.cooldown)}s`, W - 230, 68);

    ctx.fillStyle = "rgba(5,7,16,.82)"; ctx.fillRect(16, 78, 276, 45);
    ctx.strokeStyle = "#314458"; ctx.strokeRect(16, 78, 276, 45);
    ctx.fillStyle = "#bfeee5"; ctx.font = "bold 9px monospace";
    ctx.fillText(`いのり ${p.growth.prayer}　移動 ${p.growth.movement}　浄化 ${p.growth.purification}`, 27, 95);
    ctx.fillStyle = "#8fe6d4";
    ctx.fillText(`灯貨 ${p.lampCoins}（取得${game.stats.lampCoins}/8）　聖水 ${p.holyWater}/4 → ${crossName(p.holyWater)}`, 27, 110);
    ctx.fillStyle = sanctifiedAt(p.x, p.y) ? "#9dd9c7" : "#a7799f";
    const costs = `${growthCost(p.growth.prayer)}/${growthCost(p.growth.movement)}/${growthCost(p.growth.purification)}`;
    ctx.fillText(atBase(p.x, p.y) ? `拠点鍛錬 1/2/3（必要灯貨 ${costs}）` : sanctifiedAt(p.x, p.y) ? "浄化域：移動正常" : "未浄化域：移動低下・汚染上昇", 27, 120);

    if (game.messageTimer > 0) {
      ctx.font = "bold 11px monospace";
      const mw = Math.min(650, ctx.measureText(game.message).width + 34);
      ctx.fillStyle = "rgba(5,7,16,.88)"; ctx.fillRect(W / 2 - mw / 2, H - 51, mw, 27);
      ctx.strokeStyle = game.phase === "warning" ? C.red : C.brass; ctx.strokeRect(W / 2 - mw / 2, H - 51, mw, 27);
      ctx.fillStyle = game.phase === "warning" ? "#ffe1e6" : C.text; ctx.textAlign = "center"; ctx.fillText(game.message, W / 2, H - 34); ctx.textAlign = "left";
    }
  }

  function drawTouch() {
    if (!touch) return;
    ctx.globalAlpha = .65; ctx.strokeStyle = "#8390a8"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(touch.ox, touch.oy, 35, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#39465a"; ctx.beginPath(); ctx.arc(touch.ox + touch.x * 25, touch.oy + touch.y * 25, 12, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
  }

  function drawOverlay() {
    if (game.started && !game.paused && !game.over) return;
    ctx.fillStyle = "rgba(3,4,10,.82)"; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    if (!game.started) {
      ctx.fillStyle = C.amber; ctx.font = "bold 14px monospace"; ctx.fillText("PLAYABLE VERTICAL SLICE", W / 2, 177);
      ctx.fillStyle = "#eef3ff"; ctx.font = "bold 43px monospace"; ctx.fillText("DARK PATH", W / 2, 230);
      ctx.fillStyle = "#9ba7bc"; ctx.font = "13px monospace"; ctx.fillText("闇を浄化し、汚染を清め、足跡を頼りに宝を持ち帰れ。", W / 2, 267);
      ctx.fillStyle = C.text; ctx.font = "bold 12px monospace"; ctx.fillText("クリック / ENTER で開始", W / 2, 327);
      ctx.fillStyle = "#68748a"; ctx.font = "10px monospace"; ctx.fillText("移動：WASD / 矢印｜祈壇のそばで浄化｜Qで方角感知｜攻撃は自動", W / 2, 354);
    } else if (game.paused) {
      ctx.fillStyle = C.text; ctx.font = "bold 32px monospace"; ctx.fillText("PAUSED", W / 2, H / 2 - 5);
      ctx.font = "11px monospace"; ctx.fillStyle = "#8b97ad"; ctx.fillText("P で再開", W / 2, H / 2 + 27);
    } else if (game.over) {
      ctx.fillStyle = game.won ? C.amber : C.red; ctx.font = "bold 16px monospace"; ctx.fillText(game.won ? "EXPEDITION COMPLETE" : "THE DARKNESS TOOK YOU", W / 2, 191);
      ctx.fillStyle = "#eef3ff"; ctx.font = "bold 38px monospace"; ctx.fillText(game.won ? "帰還成功" : "探索失敗", W / 2, 240);
      ctx.fillStyle = C.text; ctx.font = "12px monospace"; ctx.fillText(`探索 ${Math.round(game.elapsed)}秒　撃破 ${game.player.kills}体　宝 ${game.player.treasure ? "回収" : "未回収"}`, W / 2, 282);
      if (game.won) {
        const trailRate = game.stats.returnSamples ? Math.round(game.stats.returnTrailHits / game.stats.returnSamples * 100) : 0;
        ctx.fillStyle = "#7895ad"; ctx.font = "10px monospace";
        ctx.fillText(`帰路の足跡一致 ${trailRate}%　方角感知 ${game.stats.compassUses}回`, W / 2, 305);
      }
      ctx.fillStyle = "#9ba7bc"; ctx.fillText("R / ENTER でもう一度", W / 2, 342);
    }
    ctx.textAlign = "left";
  }

  function render() {
    ctx.save();
    if (game.shake > 0) ctx.translate(Math.round((Math.random() - .5) * game.shake), Math.round((Math.random() - .5) * game.shake));
    drawWorld(); drawPurificationFields(); drawFirstShrineClues(); drawTrail(); drawPlayerGlow();
    for (const t of game.traps) drawTrap(t);
    for (const g of game.gates) drawGate(g);
    drawPurifiers(); drawChest(); drawItems(); drawLampCoins(); drawExit();
    for (const e of game.enemies) drawEnemy(e);
    drawProjectiles(); drawPlayer(); drawParticles(); drawFogVignette();
    ctx.restore();
    drawCompassPulse(); drawUI(); drawTouch();
    if (game.flash > 0) { ctx.fillStyle = `rgba(255,63,95,${game.flash * 1.7})`; ctx.fillRect(0, 0, W, H); }
    drawOverlay();
  }

  function startOrRestart() {
    if (game.over) { resetGame(); game.started = true; }
    else game.started = true;
    canvas.focus();
  }

  window.addEventListener("keydown", (ev) => {
    const key = ev.key.toLowerCase();
    if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(key)) ev.preventDefault();
    if (key === "enter" && (!game.started || game.over)) startOrRestart();
    else if (key === "r") { resetGame(); game.started = true; }
    else if (key === "p" && game.started && !game.over) game.paused = !game.paused;
    else if (key === "q" && !ev.repeat) activateCompass();
    else if (key === "1" && !ev.repeat) buyGrowth("prayer");
    else if (key === "2" && !ev.repeat) buyGrowth("movement");
    else if (key === "3" && !ev.repeat) buyGrowth("purification");
    keys.add(key);
  });
  window.addEventListener("keyup", ev => keys.delete(ev.key.toLowerCase()));
  window.addEventListener("blur", () => { keys.clear(); if (game.started && !game.over) game.paused = true; });
  canvas.addEventListener("click", () => { if (!game.started || game.over) startOrRestart(); });

  function pointerPos(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left) * W / r.width, y: (ev.clientY - r.top) * H / r.height };
  }
  canvas.addEventListener("pointerdown", ev => {
    const p = pointerPos(ev);
    if (!game.started || game.over) { startOrRestart(); return; }
    if (p.x < W * .55) { touch = { ox: p.x, oy: p.y, x: 0, y: 0, id: ev.pointerId }; canvas.setPointerCapture(ev.pointerId); }
    else if (ev.pointerType === "touch") activateCompass();
  });
  canvas.addEventListener("pointermove", ev => {
    if (!touch || touch.id !== ev.pointerId) return;
    const p = pointerPos(ev), v = { x: p.x - touch.ox, y: p.y - touch.oy }, m = Math.hypot(v.x, v.y);
    touch.x = clamp(v.x / 35, -1, 1); touch.y = clamp(v.y / 35, -1, 1);
    if (m > 35) { const n = norm(touch.x, touch.y); touch.x = n.x; touch.y = n.y; }
  });
  const endTouch = ev => { if (touch && touch.id === ev.pointerId) touch = null; };
  canvas.addEventListener("pointerup", endTouch); canvas.addEventListener("pointercancel", endTouch);

  resetGame();
  if (FAST) {
    window.__darkPathDebug = {
      start() { game.started = true; },
      restartWithSeed(seed) { resetGame(seed); game.started = true; return game.seed; },
      step(seconds) {
        const frames = Math.ceil(seconds * 60);
        for (let i = 0; i < frames; i++) update(1 / 60);
        render();
      },
      defeatAll() { for (const e of game.enemies) if (!e.dead) damageEnemy(e, 99999); },
      teleport(x, y) { game.player.x = x; game.player.y = y; revealMemory(); updateCamera(1); collectObjects(); },
      setCorruption(value) { game.player.corruption = clamp(Number(value) || 0, 0, 100); },
      purifyAll() {
        for (const shrine of game.purifiers) {
          if (shrine.purified) continue;
          shrine.purified = true;
          shrine.progress = purificationDuration();
          game.player.holyWater = Math.min(4, game.player.holyWater + 1);
          game.stats.purified++;
        }
      },
      snapshot() {
        const layout = {
          exit: { x: game.exit.x, y: game.exit.y },
          purifiers: game.purifiers.map(shrine => ({ id: shrine.id, x: shrine.x, y: shrine.y, radius: shrine.radius })),
          chest: { x: game.chest.x, y: game.chest.y },
          items: game.items.map(item => ({ type: item.type, shrine: item.shrine, x: item.x, y: item.y })),
          lampCoins: game.lampCoins.map(coin => ({ shrine: coin.shrine, x: coin.x, y: coin.y })),
          traps: game.traps.map(trap => ({ id: trap.id, x: trap.x, y: trap.y, w: trap.w, h: trap.h }))
        };
        return {
          seed: game.seed,
          phase: game.phase, elapsed: Number(game.elapsed.toFixed(2)), nextWave: game.nextWave,
          x: Number(game.player.x.toFixed(1)), y: Number(game.player.y.toFixed(1)),
          hp: Math.ceil(game.player.hp), enemies: game.enemies.filter(e => !e.dead).length,
          enemyStates: game.enemies.map(e => `${e.type}:${e.dead ? "dead" : Math.ceil(e.hp)}`),
          trailPoints: game.trail.length,
          visitedCount: game.visited.reduce((sum, value) => sum + value, 0),
          compassCooldown: Number(game.compass.cooldown.toFixed(2)),
          spawnDistances: game.spawnDistances.slice(),
          corruption: Number(game.player.corruption.toFixed(1)),
          lampCoins: game.player.lampCoins,
          collectedLampCoins: game.stats.lampCoins,
          holyWater: game.player.holyWater,
          growth: { ...game.player.growth },
          purified: game.purifiers.map(shrine => shrine.purified),
          purificationProgress: game.purifiers.map(shrine => Number(shrine.progress.toFixed(2))),
          items: game.items.map(item => ({ type: item.type, got: item.got })),
          layout,
          placement: layout,
          enemyShots: game.enemyShots.length,
          queue: game.spawnQueue.length, bossDefeated: game.bossDefeated,
          treasure: game.player.treasure, over: game.over, won: game.won
        };
      }
    };
  }
  let last = performance.now(), acc = 0;
  function frame(now) {
    const delta = Math.min(.1, (now - last) / 1000); last = now; acc += delta;
    const step = 1 / 60;
    while (acc >= step) { update(step); acc -= step; }
    render(); requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
