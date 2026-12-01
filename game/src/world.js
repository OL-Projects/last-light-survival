// The game's rules and state, with no drawing and no browser in it: a seeded tile world, the player,
// the resource nodes, the walls and campfires the player builds, the day-night clock, hunger, the
// hollows that come at night, and the thieves that come for the berries by day. step() advances one
// fixed step and returns what happened as bit flags, so the caller reacts without the world knowing
// about screens or sound.
import {
  BUILD,
  DAY,
  HOLLOW,
  MAP,
  NODE,
  PLAYER,
  SPEAR,
  STEP,
  SURVIVAL,
  THIEF,
  TILE,
  WORLD,
} from './config.js';

export const GROUND_GRASS = 0;
export const GROUND_GRASS_LIGHT = 1;
export const GROUND_GRASS_DARK = 2;
export const GROUND_DIRT = 3;
export const GROUND_SAND = 4;
export const GROUND_WATER = 5;

export const NODE_TREE = 0;
export const NODE_ROCK = 1;
export const NODE_BUSH = 2;

export const RES_WOOD = 0;
export const RES_STONE = 1;
export const RES_BERRY = 2;
export const RES_SPEAR = 3;

export const EVENT_HIT = 1;
export const EVENT_GATHER = 2;
export const EVENT_OVER = 4;
export const EVENT_KILL = 8;
export const EVENT_BUILD = 16;
export const EVENT_SWING = 32;
export const EVENT_CRAFT = 64;
export const EVENT_THEFT = 128;

const RESOURCE_OF = [RES_WOOD, RES_STONE, RES_BERRY];
const GROUND_UNDER = [GROUND_GRASS, GROUND_GRASS, GROUND_GRASS];

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function hash2(x, y) {
  let h = x * 374761393 + y * 668265263;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

/** Value noise on the tile grid: `scale` is the cell size in tiles. */
function noise(rand, cols, rows, scale, seedOffset) {
  const gw = Math.ceil(cols / scale) + 2;
  const gh = Math.ceil(rows / scale) + 2;
  const grid = new Float32Array(gw * gh);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand() * 0.6 + hash2(i, seedOffset) * 0.4;
  return function sample(x, y) {
    const gx = x / scale;
    const gy = y / scale;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = smooth(gx - x0);
    const fy = smooth(gy - y0);
    const i00 = grid[y0 * gw + x0];
    const i10 = grid[y0 * gw + x0 + 1];
    const i01 = grid[(y0 + 1) * gw + x0];
    const i11 = grid[(y0 + 1) * gw + x0 + 1];
    return (i00 * (1 - fx) + i10 * fx) * (1 - fy) + (i01 * (1 - fx) + i11 * fx) * fy;
  };
}

export function createWorld(random) {
  const ground = new Uint8Array(MAP.cols * MAP.rows);
  const nodes = [];
  const nodeAt = new Map();
  const walls = [];
  const wallAt = new Map();
  const fires = [];
  const hollows = [];
  const thieves = [];

  const state = {
    player: {
      x: 0,
      y: 0,
      width: PLAYER.width,
      height: PLAYER.height,
      facing: 1,
      moving: false,
      walkPhase: 0,
      invulnerable: 0,
      swing: 0,
      swingCooldown: 0,
      gather: 0,
      gatherTarget: null,
    },
    inv: [0, 0, 0, 0],
    hp: 100,
    hunger: 100,
    day: 1,
    time: 0,
    score: 0,
    gathered: 0,
    builtCount: 0,
    craftedCount: 0,
    kills: 0,
    driven: 0,
    stolen: 0,
    fireTimer: 0,
    hollowTimer: 0,
    thiefTimer: 0,
    elapsed: 0,
    night: 0,
    rain: 0,
    weather: 'clear',
    phase: 0.12,
    camera: { x: 0, y: 0 },
    nodes,
    walls,
    fires,
    hollows,
    thieves,
  };

  function tileIndex(tx, ty) {
    return ty * MAP.cols + tx;
  }

  function inBounds(tx, ty) {
    return tx >= 0 && ty >= 0 && tx < MAP.cols && ty < MAP.rows;
  }

  function groundAt(tx, ty) {
    if (!inBounds(tx, ty)) return GROUND_WATER;
    return ground[tileIndex(tx, ty)];
  }

  /** Walkable ground: no water, no live tree or rock, no wall. */
  function isOpen(tx, ty) {
    if (!inBounds(tx, ty)) return false;
    if (ground[tileIndex(tx, ty)] === GROUND_WATER) return false;
    if (nodeAt.has(tileIndex(tx, ty))) return false;
    if (wallAt.has(tileIndex(tx, ty))) return false;
    return true;
  }

  function generate() {
    const rand = random;
    const elevation = noise(rand, MAP.cols, MAP.rows, 9, 11);
    const moisture = noise(rand, MAP.cols, MAP.rows, 12, 977);
    const detail = noise(rand, MAP.cols, MAP.rows, 3, 4241);

    for (let ty = 0; ty < MAP.rows; ty += 1) {
      for (let tx = 0; tx < MAP.cols; tx += 1) {
        const e = elevation(tx, ty);
        const m = moisture(tx, ty);
        const d = detail(tx, ty);
        let kind = GROUND_GRASS;
        if (e < 0.29 && m > 0.42) kind = GROUND_WATER;
        else if (e < 0.33) kind = GROUND_SAND;
        else if (m < 0.34) kind = GROUND_DIRT;
        else if (d > 0.66) kind = GROUND_GRASS_LIGHT;
        else if (d < 0.33) kind = GROUND_GRASS_DARK;
        ground[tileIndex(tx, ty)] = kind;
      }
    }

    // Trees in clumps, rocks on open high ground, berry bushes near the middle band.
    for (let ty = 2; ty < MAP.rows - 2; ty += 1) {
      for (let tx = 2; tx < MAP.cols - 2; tx += 1) {
        const g = ground[tileIndex(tx, ty)];
        if (g === GROUND_WATER || g === GROUND_SAND) continue;
        const r = hash2(tx * 7 + 3, ty * 13 + 5);
        const clump = detail(tx, ty);
        if (g !== GROUND_DIRT && clump > 0.56 && r < 0.42) addNode(tx, ty, NODE_TREE);
        else if (clump < 0.4 && r < 0.06) addNode(tx, ty, NODE_ROCK);
        else if (r > 0.972 && clump > 0.42 && clump < 0.56) addNode(tx, ty, NODE_BUSH);
      }
    }

    // A clearing in the middle so the player always starts on open ground.
    const cx = MAP.cols >> 1;
    const cy = MAP.rows >> 1;
    for (let ty = cy - 4; ty <= cy + 4; ty += 1) {
      for (let tx = cx - 6; tx <= cx + 6; tx += 1) {
        const i = tileIndex(tx, ty);
        if (ground[i] === GROUND_WATER) ground[i] = GROUND_SAND;
        const node = nodeAt.get(i);
        if (node) {
          nodeAt.delete(i);
          node.active = false;
        }
      }
    }
    state.player.x = cx * TILE;
    state.player.y = cy * TILE;
  }

  function addNode(tx, ty, kind) {
    const i = tileIndex(tx, ty);
    if (nodeAt.has(i)) return;
    const node = {
      tx, ty, kind,
      active: true,
      amount: kind === NODE_TREE ? NODE.treeWood : kind === NODE_ROCK ? NODE.rockStone : NODE.bushBerries,
      sway: hash2(tx, ty) * 6.28,
    };
    nodes.push(node);
    nodeAt.set(i, node);
  }

  function reset() {
    ground.fill(GROUND_GRASS);
    nodes.length = 0;
    nodeAt.clear();
    walls.length = 0;
    wallAt.clear();
    fires.length = 0;
    hollows.length = 0;
    thieves.length = 0;
    for (let slot = 0; slot < state.inv.length; slot += 1) state.inv[slot] = 0;
    state.hp = 100;
    state.hunger = 100;
    state.day = 1;
    state.time = DAY.seconds * 0.12;
    state.score = 0;
    state.gathered = 0;
    state.builtCount = 0;
    state.craftedCount = 0;
    state.kills = 0;
    state.driven = 0;
    state.stolen = 0;
    state.fireTimer = 0;
    state.hollowTimer = HOLLOW.spawnEvery;
    state.thiefTimer = THIEF.spawnFirst;
    state.elapsed = 0;
    // The clock's own readings are reset with it: a stale night factor would tell the first step after
    // a reset that it is dark (and empty the day of its thief).
    state.night = 0;
    state.rain = 0;
    state.weather = 'clear';
    state.phase = 0.12;
    const player = state.player;
    player.facing = 1;
    player.moving = false;
    player.walkPhase = 0;
    player.invulnerable = 0;
    player.swing = 0;
    player.swingCooldown = 0;
    player.gather = 0;
    player.gatherTarget = null;
    generate();
    updateCamera();
  }

  /** 0 in full day, 1 in deep night, smoothed across dusk and dawn. */
  function nightFactor() {
    const phase = (state.time % DAY.seconds) / DAY.seconds;
    if (phase < DAY.dusk) return 0;
    if (phase < DAY.dusk + 0.06) return (phase - DAY.dusk) / 0.06;
    if (phase < DAY.dawn) return 1;
    if (phase < Math.min(1, DAY.dawn + 0.05)) return 1 - (phase - DAY.dawn) / 0.05;
    return 0;
  }

  function isNight() {
    return nightFactor() > 0.55;
  }

  function dayPhase() {
    return (state.time % DAY.seconds) / DAY.seconds;
  }

  function addScore(points) {
    state.score += points;
  }

  function playerTile() {
    const p = state.player;
    return {
      tx: Math.floor((p.x + p.width / 2) / TILE),
      ty: Math.floor((p.y + p.height / 2) / TILE),
    };
  }

  function nearestNode(maxDistance) {
    const p = state.player;
    const px = p.x + p.width / 2;
    const py = p.y + p.height / 2;
    let best = null;
    let bestDist = maxDistance * maxDistance;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node.active) continue;
      const dx = node.tx * TILE + TILE / 2 - px;
      const dy = node.ty * TILE + TILE / 2 - py;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        best = node;
      }
    }
    return best;
  }

  function gatherNode(node) {
    if (!node || !node.active) return 0;
    const res = RESOURCE_OF[node.kind];
    const gain = node.kind === NODE_BUSH ? 1 : 1;
    state.inv[res] += gain;
    state.gathered += gain;
    node.amount -= 1;
    addScore(SURVIVAL.gatherPoints);
    if (node.amount <= 0) {
      node.active = false;
      nodeAt.delete(tileIndex(node.tx, node.ty));
    }
    return EVENT_GATHER;
  }

  function canAfford(cost) {
    return state.inv[RES_WOOD] >= cost.wood && state.inv[RES_STONE] >= cost.stone;
  }

  /**
   * Craft the spear. It is carried, not placed, so it needs no open ground and no spot search: the
   * wood and stone it costs are the ones a wall would have taken, and the hammering takes no time.
   */
  function craftSpear() {
    if (state.inv[RES_SPEAR] >= SPEAR.max) return 0;
    if (!canAfford({ wood: SPEAR.wood, stone: SPEAR.stone })) return 0;
    state.inv[RES_WOOD] -= SPEAR.wood;
    state.inv[RES_STONE] -= SPEAR.stone;
    state.inv[RES_SPEAR] += 1;
    state.craftedCount += 1;
    addScore(SURVIVAL.craftPoints);
    return EVENT_CRAFT;
  }

  function buildAt(kind) {
    if (kind === 'spear') return craftSpear();
    const p = state.player;
    const cx = p.x + p.width / 2;
    const cy = p.y + p.height / 2;
    const front = Math.floor((cx + p.facing * TILE * 1.1) / TILE);
    const back = Math.floor((cx - p.facing * TILE * 1.1) / TILE);
    const row = Math.floor(cy / TILE);
    // Behind first, then in front: you put a wall between yourself and what is coming, and a wall
    // dropped on the tile you are walking into only walls you in.
    const candidates = [
      [back, row - 1],
      [back, row],
      [back, row + 1],
      [front, row],
      [front, row - 1],
      [front, row + 1],
    ];
    let spot = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const [tx, ty] = candidates[i];
      if (isOpen(tx, ty)) {
        spot = { tx, ty };
        break;
      }
    }
    if (spot === null) return 0;
    const tx = spot.tx;
    const ty = spot.ty;
    if (kind === 'wall') {
      const cost = BUILD.wall;
      if (!canAfford(cost)) return 0;
      state.inv[RES_WOOD] -= cost.wood;
      const wall = { tx, ty, born: state.elapsed };
      walls.push(wall);
      wallAt.set(tileIndex(tx, ty), wall);
      state.builtCount += 1;
      addScore(SURVIVAL.buildPoints);
      return EVENT_BUILD;
    }
    const cost = BUILD.fire;
    if (!canAfford(cost)) return 0;
    state.inv[RES_WOOD] -= cost.wood;
    state.inv[RES_STONE] -= cost.stone;
    fires.push({ tx, ty, fuel: BUILD.fireBurn, born: state.elapsed, flicker: 0 });
    state.builtCount += 1;
    addScore(SURVIVAL.buildPoints * 2);
    return EVENT_BUILD;
  }

  function eatBerry() {
    if (state.inv[RES_BERRY] <= 0) return 0;
    if (state.hunger > 96) return 0;
    state.inv[RES_BERRY] -= 1;
    state.hunger = clamp(state.hunger + SURVIVAL.berryFood, 0, 100);
    return EVENT_GATHER;
  }

  function swing() {
    const p = state.player;
    if (p.swingCooldown > 0) return 0;
    p.swingCooldown = PLAYER.swingCooldown;
    p.swing = PLAYER.swingSeconds;
    const px = p.x + p.width / 2;
    const py = p.y + p.height / 2;
    const reach = PLAYER.swingRange + (state.inv[RES_SPEAR] > 0 ? SPEAR.reach : 0);
    const damage = PLAYER.swingDamage + (state.inv[RES_SPEAR] > 0 ? SPEAR.damage : 0);
    let killed = 0;
    for (let i = 0; i < hollows.length; i += 1) {
      const h = hollows[i];
      if (!h.active) continue;
      const dx = h.x - px;
      const dy = h.y - py;
      if (dx * dx + dy * dy > reach * reach) continue;
      if (dx * p.facing < -6) continue;
      h.hp -= damage;
      h.x += (dx > 0 ? 1 : -1) * 26;
      h.y += dy > 0 ? 10 : -10;
      if (h.hp <= 0) {
        h.active = false;
        killed += 1;
        state.kills += 1;
        addScore(SURVIVAL.killPoints);
      }
    }
    // The same swing answers a thief: one touch and it is off the field, and the berry it took with it
    // is gone — so hitting it before it reaches you is what a berry is worth.
    for (let i = 0; i < thieves.length; i += 1) {
      const t = thieves[i];
      if (!t.active) continue;
      const dx = t.x - px;
      const dy = t.y - py;
      if (dx * dx + dy * dy > reach * reach) continue;
      if (dx * p.facing < -6) continue;
      t.hp -= damage;
      if (t.hp <= 0) {
        t.active = false;
        state.driven += 1;
        addScore(SURVIVAL.thiefPoints);
        killed += 1;
      } else {
        t.flee = THIEF.fleeSeconds;
      }
    }
    return EVENT_SWING | (killed > 0 ? EVENT_KILL : 0);
  }

  /**
   * A thief comes out of the grass on a bright day, when nothing else is hunting: it makes for the
   * berries you picked. It is spindly and it flies, so one swing is enough to drive it off.
   */
  function spawnThief() {
    const active = thieves.filter((t) => t.active);
    if (active.length >= THIEF.max) return null;
    const p = state.player;
    const angle = random() * Math.PI * 2;
    const radius = 300 + random() * 180;
    const x = clamp(p.x + Math.cos(angle) * radius, TILE, WORLD.width - TILE * 2);
    const y = clamp(p.y + Math.sin(angle) * radius, TILE, WORLD.height - TILE * 2);
    let thief = thieves.find((t) => !t.active);
    if (!thief) {
      thief = { active: false, x: 0, y: 0, hp: 0, speed: 0, flap: 0, facing: 1, carry: false, flee: 0, hurt: 0 };
      thieves.push(thief);
    }
    thief.active = true;
    thief.x = x;
    thief.y = y;
    thief.hp = THIEF.hp;
    thief.speed = THIEF.speed * (0.9 + random() * 0.25);
    thief.flap = random() * 6.28;
    thief.facing = x > p.x ? -1 : 1;
    thief.carry = false;
    thief.flee = 0;
    thief.hurt = 0;
    return thief;
  }

  /**
   * Thieves live in the day and leave at dusk, so the two dangers never share the sky: the day takes
   * a berry off you, the night takes health. Touching the player costs one berry and the thief flies
   * off with it; a swing that lands first ends it and pays points. That is the day's choice: spend a
   * swing now, or spend a berry later.
   */
  function stepThieves(dt) {
    const p = state.player;
    const px = p.x + p.width / 2;
    const py = p.y + p.height / 2;
    let events = 0;
    for (let i = 0; i < thieves.length; i += 1) {
      const t = thieves[i];
      if (!t.active) continue;
      t.flap += dt * 11;
      if (t.hurt > 0) t.hurt -= dt;
      if (state.night > 0.2) {
        t.active = false;
        continue;
      }
      const dx = px - t.x;
      const dy = py - t.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (t.flee > 0) {
        t.flee -= dt;
        t.facing = t.x > px ? 1 : -1;
        t.x = clamp(t.x + (t.x > px ? 1 : -1) * t.speed * 1.5 * dt, 4, WORLD.width - 4);
        t.y = clamp(t.y - t.speed * 0.7 * dt, 4, WORLD.height - 4);
        if (t.flee <= 0 || dist > 780) t.active = false;
        continue;
      }
      const chase = dist < THIEF.senseRange ? 1 : 0.45;
      const vx = (dx / dist) * chase + Math.sin(t.flap * 0.7) * 0.25;
      const vy = (dy / dist) * chase + Math.cos(t.flap * 0.55) * 0.2;
      const norm = Math.hypot(vx, vy) || 1;
      t.x = clamp(t.x + (vx / norm) * t.speed * dt, 4, WORLD.width - 4);
      t.y = clamp(t.y + (vy / norm) * t.speed * dt, 4, WORLD.height - 4);
      t.facing = dx > 0 ? 1 : -1;
      if (dist < THIEF.hitRange) {
        if (state.inv[RES_BERRY] > 0) {
          state.inv[RES_BERRY] -= 1;
          state.stolen += 1;
          t.carry = true;
          t.flee = THIEF.fleeSeconds;
          events |= EVENT_THEFT;
        } else {
          // Nothing in your hands to take: it pecks at the empty air and goes.
          t.flee = THIEF.peekSeconds + THIEF.fleeSeconds;
        }
      }
    }
    return events;
  }

  function spawnHollow() {
    const active = hollows.filter((h) => h.active);
    if (active.length >= HOLLOW.max) return null;
    const p = state.player;
    const angle = random() * Math.PI * 2;
    const radius = 430 + random() * 130;
    const x = clamp(p.x + Math.cos(angle) * radius, TILE, WORLD.width - TILE * 2);
    const y = clamp(p.y + Math.sin(angle) * radius, TILE, WORLD.height - TILE * 2);
    let hollow = hollows.find((h) => !h.active);
    if (!hollow) {
      hollow = { active: false, x: 0, y: 0, hp: 0, speed: 0, wobble: 0, bob: 0, hurt: 0 };
      hollows.push(hollow);
    }
    hollow.active = true;
    hollow.x = x;
    hollow.y = y;
    hollow.hp = HOLLOW.hp;
    hollow.speed = HOLLOW.speed + random() * HOLLOW.speedJitter;
    hollow.wobble = random() * 6.28;
    hollow.bob = random() * 6.28;
    hollow.hurt = 0;
    return hollow;
  }

  /** Move the player with tile collision, one axis at a time so a wall never traps them. */
  function movePlayer(dx, dy) {
    const p = state.player;
    const stepX = dx * PLAYER.speed * STEP;
    const stepY = dy * PLAYER.speed * STEP;
    if (stepX !== 0) {
      const nx = p.x + stepX;
      const left = Math.floor(nx / TILE);
      const right = Math.floor((nx + p.width) / TILE);
      const top = Math.floor(p.y / TILE);
      const bottom = Math.floor((p.y + p.height) / TILE);
      let blocked = false;
      for (let ty = top; ty <= bottom && !blocked; ty += 1) {
        if (stepX > 0 ? !isOpen(right, ty) : !isOpen(left, ty)) blocked = true;
      }
      if (!blocked) p.x = clamp(nx, 0, WORLD.width - p.width);
    }
    if (stepY !== 0) {
      const ny = p.y + stepY;
      const left = Math.floor(p.x / TILE);
      const right = Math.floor((p.x + p.width) / TILE);
      const top = Math.floor(ny / TILE);
      const bottom = Math.floor((ny + p.height) / TILE);
      let blocked = false;
      for (let tx = left; tx <= right && !blocked; tx += 1) {
        if (stepY > 0 ? !isOpen(tx, bottom) : !isOpen(tx, top)) blocked = true;
      }
      if (!blocked) p.y = clamp(ny, 0, WORLD.height - p.height);
    }
    p.moving = dx !== 0 || dy !== 0;
    if (dx !== 0) p.facing = dx > 0 ? 1 : -1;
    if (p.moving) p.walkPhase += STEP * 9;
  }

  function updateCamera() {
    const p = state.player;
    const cam = state.camera;
    cam.x = clamp(p.x + p.width / 2 - 640, 0, WORLD.width - 1280);
    cam.y = clamp(p.y + p.height / 2 - 360, 0, WORLD.height - 720);
  }

  function stepHollows() {
    const p = state.player;
    const px = p.x + p.width / 2;
    const py = p.y + p.height / 2;
    let events = 0;
    for (let i = 0; i < hollows.length; i += 1) {
      const h = hollows[i];
      if (!h.active) continue;
      h.wobble += STEP * 2.4;
      h.bob += STEP * 4;
      if (h.hurt > 0) h.hurt -= STEP;
      const dx = px - h.x;
      const dy = py - h.y;
      const dist = Math.hypot(dx, dy) || 1;
      let pushX = 0;
      let pushY = 0;
      for (let f = 0; f < fires.length; f += 1) {
        const fire = fires[f];
        const fx = fire.tx * TILE + TILE / 2;
        const fy = fire.ty * TILE + TILE / 2;
        const fdx = h.x - fx;
        const fdy = h.y - fy;
        const fd = Math.hypot(fdx, fdy) || 1;
        if (fd < BUILD.fireRepel) {
          const force = (BUILD.fireRepel - fd) / BUILD.fireRepel;
          pushX += (fdx / fd) * force * 2.6;
          pushY += (fdy / fd) * force * 2.6;
        }
      }
      const chase = dist < HOLLOW.senseRange ? 1 : 0.35;
      const vx = (dx / dist) * chase + pushX + Math.cos(h.wobble) * 0.18;
      const vy = (dy / dist) * chase + pushY + Math.sin(h.wobble * 0.8) * 0.18;
      const norm = Math.hypot(vx, vy) || 1;
      h.x = clamp(h.x + (vx / norm) * h.speed * STEP, 4, WORLD.width - 4);
      h.y = clamp(h.y + (vy / norm) * h.speed * STEP, 4, WORLD.height - 4);
      if (dist < HOLLOW.hitRange && p.invulnerable <= 0) {
        state.hp -= SURVIVAL.nightDamage;
        p.invulnerable = PLAYER.invulnerable;
        p.x = clamp(p.x - (dx / dist) * 14, 0, WORLD.width - p.width);
        p.y = clamp(p.y - (dy / dist) * 14, 0, WORLD.height - p.height);
        events |= EVENT_HIT;
      }
    }
    return events;
  }

  /**
   * Advance one fixed step. `intent` is {dx, dy, gather, swing, eat, build, ambient}: gather asks to
   * work the nearest node, build is 'wall' | 'fire' | null, ambient true lets the clock run without
   * the player moving (used by the title and the screenshot scenes).
   */
  function step(dt, intent) {
    const p = state.player;
    const act = intent || {};
    let events = 0;
    state.elapsed += dt;
    state.time += dt;

    const phase = dayPhase();
    if (state.time >= DAY.seconds * state.day) {
      state.day += 1;
      addScore(SURVIVAL.dayPoints);
    }

    const dx = act.dx || 0;
    const dy = act.dy || 0;
    movePlayer(dx, dy, dt);

    state.hunger = Math.max(0, state.hunger - SURVIVAL.hungerDrain * dt);
    if (state.hunger <= 0) state.hp -= SURVIVAL.hungerStarve * dt;

    if (p.invulnerable > 0) p.invulnerable -= dt;
    if (p.swingCooldown > 0) p.swingCooldown -= dt;
    if (p.swing > 0) p.swing -= dt;

    if (act.gather) {
      const target = nearestNode(PLAYER.reach);
      if (target) {
        if (p.gatherTarget !== target) {
          p.gatherTarget = target;
          p.gather = 0;
        }
        p.gather += dt;
        if (p.gather >= PLAYER.gatherSeconds) {
          p.gather = 0;
          events |= gatherNode(target);
        }
      } else {
        p.gather = 0;
        p.gatherTarget = null;
      }
    } else {
      p.gather = 0;
      p.gatherTarget = null;
    }

    if (act.swing) events |= swing();
    if (act.eat) events |= eatBerry();
    if (act.build) events |= buildAt(act.build);

    for (let i = fires.length - 1; i >= 0; i -= 1) {
      const fire = fires[i];
      fire.fuel -= dt;
      fire.flicker += dt * 7;
      if (fire.fuel <= 0) fires.splice(i, 1);
    }

    const night = isNight();
    if (night) {
      state.hollowTimer -= dt;
      if (state.hollowTimer <= 0) {
        state.hollowTimer = HOLLOW.spawnEvery;
        spawnHollow();
      }
    } else {
      for (let i = 0; i < hollows.length; i += 1) {
        if (hollows[i].active && random() < 0.02) hollows[i].active = false;
      }
      // Daylight has its own visitor: the thief, on a slower clock and never more than a pair.
      state.thiefTimer -= dt;
      if (state.thiefTimer <= 0) {
        state.thiefTimer = THIEF.spawnEvery;
        spawnThief();
      }
    }
    events |= stepHollows();
    events |= stepThieves(dt);

    updateCamera();
    state.night = nightFactor();
    // The dark brings its own weather: cold rain builds as the light goes and is heaviest at deep
    // night. It costs nothing and hides nothing — it is the world's mood, and the reason the fire is
    // worth the wood.
    const dark = state.night;
    state.rain = dark >= 0.35 ? Math.min(1, dark / 0.6) : 0;
    state.weather = state.rain > 0.02 ? 'cold rain' : 'clear';
    state.phase = phase;
    if (state.hp <= 0) {
      state.hp = 0;
      events |= EVENT_OVER;
    }
    return events;
  }

  return {
    state,
    step,
    reset,
    isNight,
    nightFactor,
    dayPhase,
    nearestNode,
    buildAt,
    swing,
    eatBerry,
    spawnHollow,
    spawnThief,
    isOpen,
    groundAt,
  };
}
