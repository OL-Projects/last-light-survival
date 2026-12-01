// The screenshot scenes behind ?shot=day|dusk|night|over|title. Each scene plays the real rules
// forward from a fresh world with a deterministic autopilot: it walks a real path to the nearest
// thing worth taking, gathers it, builds when there is enough, and keeps clear of the hollows. So
// the frame is what a short run really looks like and the same seed always gives the same frame.
import { BUILD, MAP, PLAYER, SPEAR, STEP, TILE } from './config.js';
import { NODE_BUSH, NODE_ROCK, NODE_TREE, RES_BERRY, RES_STONE, RES_WOOD } from './world.js';
import { SCREEN_OVER, SCREEN_PLAY, SCREEN_TITLE } from './render.js';

const KIND_OF = { [RES_WOOD]: NODE_TREE, [RES_STONE]: NODE_ROCK, [RES_BERRY]: NODE_BUSH };

/** The node the autopilot is walking to, so it does not flip between two neighbours each step. */
let targetRef = null;

function centre(state) {
  const p = state.player;
  return { x: p.x + p.width / 2, y: p.y + p.height / 2 };
}

function playerTile(state) {
  const p = state.player;
  return {
    tx: Math.floor((p.x + p.width / 2) / TILE),
    ty: Math.floor((p.y + p.height / 2) / TILE),
  };
}

function nodeDistance(state, node) {
  const c = centre(state);
  return Math.hypot(node.tx * TILE + TILE / 2 - c.x, node.ty * TILE + TILE / 2 - c.y);
}

function nearestOfKind(state, kind) {
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < state.nodes.length; i += 1) {
    const node = state.nodes[i];
    if (!node.active || node.kind !== kind) continue;
    const d = nodeDistance(state, node);
    if (d < bestDist) {
      bestDist = d;
      best = node;
    }
  }
  return best === null ? null : { node: best, dist: bestDist };
}

function nearestHollow(state) {
  const c = centre(state);
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < state.hollows.length; i += 1) {
    const hollow = state.hollows[i];
    if (!hollow.active) continue;
    const d = Math.hypot(hollow.x - c.x, hollow.y - c.y);
    if (d < bestDist) {
      bestDist = d;
      best = hollow;
    }
  }
  return best === null ? null : { hollow: best, dist: bestDist };
}

/** The nearest daylight thief, as {thief, dist}, or null when the day is clear. */
function nearestThief(state) {
  let best = null;
  let bestDist = Infinity;
  const c = centre(state);
  for (let i = 0; i < state.thieves.length; i += 1) {
    const thief = state.thieves[i];
    if (!thief.active) continue;
    const d = Math.hypot(thief.x - c.x, thief.y - c.y);
    if (d < bestDist) {
      bestDist = d;
      best = thief;
    }
  }
  return best === null ? null : { thief: best, dist: bestDist };
}

function stepToward(state, tx, ty) {
  const c = centre(state);
  const dx = tx - c.x;
  const dy = ty - c.y;
  const out = { dx: 0, dy: 0 };
  if (Math.abs(dx) > 6) out.dx = dx > 0 ? 1 : -1;
  if (Math.abs(dy) > 6) out.dy = dy > 0 ? 1 : -1;
  return out;
}

const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Shortest walkable route to a tile next to `target`, as the direction of the first step. A breadth
 * first search over the tile grid, because a greedy walk wedges itself on trees. Returns null when
 * the player is already next to the target or no route exists.
 */
function pathStep(world, state, target) {
  const cols = MAP.cols;
  const rows = MAP.rows;
  const start = playerTile(state);
  const startIndex = start.ty * cols + start.tx;
  const goalIndex = target.ty * cols + target.tx;
  if (startIndex === goalIndex) return null;
  const queue = new Int32Array(cols * rows);
  const prev = new Int32Array(cols * rows).fill(-2);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIndex;
  prev[startIndex] = -1;
  let reached = -1;
  while (head < tail) {
    const current = queue[head++];
    const cx = current % cols;
    const cy = (current - cx) / cols;
    if (Math.abs(cx - target.tx) + Math.abs(cy - target.ty) === 1) {
      reached = current;
      break;
    }
    for (let i = 0; i < NEIGHBOURS.length; i += 1) {
      const nx = cx + NEIGHBOURS[i][0];
      const ny = cy + NEIGHBOURS[i][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const index = ny * cols + nx;
      if (prev[index] !== -2) continue;
      if (index !== goalIndex && !world.isOpen(nx, ny)) continue;
      if (index === goalIndex) continue;
      prev[index] = current;
      queue[tail++] = index;
    }
  }
  if (reached < 0) return null;
  let node = reached;
  while (prev[node] !== startIndex && prev[node] !== -1) node = prev[node];
  const nx = node % cols;
  const ny = (node - nx) / cols;
  return { dx: Math.sign(nx - start.tx), dy: Math.sign(ny - start.ty) };
}

/** Walk to the nearest node of the wanted resource and hold the gather until it gives. */
function gatherRun(world, wanted) {
  const state = world.state;
  const kind = KIND_OF[wanted];
  if (targetRef === null || !targetRef.active || targetRef.kind !== kind) {
    const found = nearestOfKind(state, kind);
    if (found === null) return { dx: 0, dy: 0 };
    targetRef = found.node;
  }
  const dist = nodeDistance(state, targetRef);
  if (dist < PLAYER.reach) return { dx: 0, dy: 0, gather: true };
  const route = pathStep(world, state, targetRef);
  if (route !== null && (route.dx !== 0 || route.dy !== 0)) return route;
  return stepToward(state, targetRef.tx * TILE + TILE / 2, targetRef.ty * TILE + TILE / 2);
}

/**
 * What the autopilot does on a normal day: eat when hungry, stock wood and stone, and put up the
 * fire and then a wall the moment there is enough for them (the same calls the player's keys make).
 */
function dayPolicy(world) {
  const state = world.state;
  if (state.hunger < 40 && state.inv[RES_BERRY] > 0) return { eat: true };
  if (state.hunger < 34) return gatherRun(world, RES_BERRY);
  if (state.fires.length === 0 && state.inv[RES_WOOD] >= BUILD.fire.wood && state.inv[RES_STONE] >= BUILD.fire.stone) {
    return { build: 'fire' };
  }
  if (state.walls.length === 0 && state.inv[RES_WOOD] >= BUILD.wall.wood) return { build: 'wall' };
  const goal = state.fires.length === 0 ? { wood: 6, stone: 3 } : { wood: 13, stone: 4 };
  if (state.inv[RES_WOOD] < goal.wood) return gatherRun(world, RES_WOOD);
  if (state.inv[RES_STONE] < goal.stone) return gatherRun(world, RES_STONE);
  if (state.inv[RES_BERRY] < 3) return gatherRun(world, RES_BERRY);
  return { dx: 0, dy: 0 };
}

/** At night: stay near the fire, strike anything that comes inside arm's reach. */
function nightPolicy(world) {
  const state = world.state;
  const near = nearestHollow(state);
  if (state.hunger < 30 && state.inv[RES_BERRY] > 0) return { eat: true };
  if (near !== null && near.dist < PLAYER.swingRange) {
    const c = centre(state);
    return { dx: near.hollow.x > c.x ? 1 : -1, dy: 0, swing: true };
  }
  if (near !== null && near.dist < 120) {
    const c = centre(state);
    return { dx: near.hollow.x > c.x ? -1 : 1, dy: near.hollow.y > c.y ? -1 : 1 };
  }
  if (state.fires.length > 0) {
    const fire = state.fires[0];
    const fx = fire.tx * TILE + TILE / 2;
    const fy = fire.ty * TILE + TILE / 2;
    const c = centre(state);
    if (Math.hypot(fx - c.x, fy - c.y) > 34) return stepToward(state, fx, fy);
  }
  return { dx: 0, dy: 0 };
}

/**
 * At night, hunt rather than keep clear: close on the nearest hollow and strike it. This is the same
 * rules a player plays with the same keys — the only thing changed is that this autopilot does not
 * run away. Used for the one frame that must show the danger answered rather than merely present.
 */
function engagePolicy(world) {
  const state = world.state;
  const near = nearestHollow(state);
  if (state.hunger < 30 && state.inv[RES_BERRY] > 0) return { eat: true };
  if (near === null) return nightPolicy(world);
  if (near.dist < PLAYER.swingRange + SPEAR.reach - 8) {
    const c = centre(state);
    return {
      dx: Math.abs(near.hollow.x - c.x) > 4 ? (near.hollow.x > c.x ? 1 : -1) : 0,
      dy: Math.abs(near.hollow.y - c.y) > 4 ? (near.hollow.y > c.y ? 1 : -1) : 0,
      swing: true,
    };
  }
  return stepToward(state, near.hollow.x, near.hollow.y);
}

/**
 * Run `seconds` of play, stopping early when `stopWhen` says so or the player dies. When the
 * autopilot presses into something and the body does not move, the intent is turned a quarter turn
 * for a moment and then the other way, which is what a player does with the same two keys.
 */
function run(world, seconds, policy, stopWhen) {
  const state = world.state;
  const limit = Math.round(seconds / STEP);
  let lastX = state.player.x;
  let lastY = state.player.y;
  let stuckFor = 0;
  let deflectFor = 0;
  let deflectTurn = 1;
  for (let i = 0; i < limit; i += 1) {
    let intent = policy(world) || {};
    if (deflectFor > 0 && (intent.dx || intent.dy) && !intent.gather) {
      const turn = deflectTurn;
      intent = { ...intent, dx: intent.dy * turn, dy: -intent.dx * turn };
      deflectFor -= 1;
    }
    const events = world.step(STEP, intent);
    const moved = Math.hypot(state.player.x - lastX, state.player.y - lastY);
    if ((intent.dx || intent.dy) && moved < 0.2) {
      stuckFor += 1;
      if (stuckFor > 10) {
        deflectFor = 34;
        deflectTurn = -deflectTurn;
        stuckFor = 0;
      }
    } else {
      stuckFor = 0;
    }
    lastX = state.player.x;
    lastY = state.player.y;
    if (events & 4) return events;
    if (stopWhen && stopWhen(state, i)) return events;
  }
  return 0;
}

/**
 * Set `world` to the named scene and return the screen to draw over it and the best score to show.
 */
export function stageShot(name, world) {
  targetRef = null;
  world.reset();
  const state = world.state;
  if (name === 'title') {
    world.step(STEP, {});
    return { screen: SCREEN_TITLE, best: 0 };
  }
  if (name === 'day') {
    // The day as it is played: gather, put up the fire, raise the wall — 60 s of the 150 s day.
    run(world, 60, () => dayPolicy(world));
    // Then stand and let the day's own danger walk in. The frame is taken the moment a thief is close
    // enough to read as a threat and still coming for the berries, so the day frame carries a threat
    // as plainly as the night frame does, and the daylight stays daylight.
    run(world, 26, () => dayPolicy(world), (s) => {
      const near = nearestThief(s);
      return near !== null && near.dist < 250 && !near.thief.carry;
    });
    return { screen: SCREEN_PLAY, best: 0 };
  }
  if (name === 'dusk') {
    run(world, 72, () => dayPolicy(world));
    // Dusk is a ~9 s ramp in a 150 s day, so the frame is taken at the first step inside it rather
    // than after a fixed number of seconds. The ramp opens before any hollow can exist (they spawn
    // only once it is properly dark), so this frame's job is the light itself: the warm half-gone
    // hour, which is also the moment the fire starts to matter.
    run(world, 150, (w) => nightPolicy(w), (s) => (s.night || 0) >= 0.45);
    return { screen: SCREEN_PLAY, best: 0 };
  }
  if (name === 'night') {
    // The cover: the fire is lit, the wall stands, and the spear has already answered one hollow —
    // so the frame shows the fight, not just the danger.
    run(world, 72, () => dayPolicy(world));
    run(world, 260, (w) => engagePolicy(w), (s) => {
      if ((s.night || 0) < 0.85) return false;
      if (s.kills < 1) return false;
      if (s.hp > 92 || s.hp < 38) return false;
      const near = nearestHollow(s);
      return near !== null && near.dist < 300;
    });
    return { screen: SCREEN_PLAY, best: 0 };
  }
  if (name === 'over') {
    run(world, 72, () => dayPolicy(world));
    run(world, 300, () => ({ dx: 0, dy: 0 }));
    return { screen: SCREEN_OVER, best: state.score };
  }
  world.step(STEP, {});
  return { screen: SCREEN_TITLE, best: 0 };
}
