// Every tuning number and colour in one place. The view is a fixed 1280x720 logical area; the world
// is a tile map larger than the view and the camera follows the player.
//
// The game's one arc: daylight is for gathering wood, stone and berries; the fire keeps the hollows
// off you at night; the spear is the only thing that lets you answer them, and it costs the wood and
// stone a wall would have taken. Every resource below is spent on one of those three, so a choice for
// one is a choice against the other two.

export const TILE = 32;
export const MAP = { cols: 100, rows: 70 };
export const FIELD = { width: 1280, height: 720 };
export const WORLD = { width: MAP.cols * TILE, height: MAP.rows * TILE };

/** The simulation's fixed step, in seconds: 60 updates a second whatever the display's rate. */
export const STEP = 1 / 60;

export const PLAYER = {
  width: 22,
  height: 26,
  speed: 190,
  reach: 40,
  gatherSeconds: 0.45,
  swingSeconds: 0.32,
  swingCooldown: 0.42,
  swingRange: 54,
  swingDamage: 1,
  invulnerable: 0.9,
};

/** What a spear adds to the swing: twice the reach of a fist and one more point of damage. */
export const SPEAR = {
  wood: 3,
  stone: 1,
  reach: 18,
  damage: 1,
  max: 1,
};

/** One full day-night cycle, in seconds of play. Night runs from DUSK to DAWN. */
export const DAY = { seconds: 150, dusk: 0.58, dawn: 0.94 };

export const SURVIVAL = {
  hungerDrain: 100 / 210,
  hungerStarve: 2.2,
  berryFood: 26,
  nightDamage: 16,
  dayPoints: 250,
  gatherPoints: 5,
  buildPoints: 25,
  craftPoints: 40,
  killPoints: 75,
  thiefPoints: 55,
};

/**
 * Daylight's own danger. A thief comes for the berries you picked: it cannot hurt you, the fire does
 * not keep it off, and a single swing drives it away. What it costs is food — the same berries your
 * hunger bar burns and your night's margin is made of — so the day has a choice of its own: spend a
 * swing's time on it now, or spend a berry later.
 */
export const THIEF = {
  max: 2,
  speed: 104,
  hp: 1,
  senseRange: 640,
  hitRange: 24,
  spawnFirst: 10,
  spawnEvery: 14,
  fleeSeconds: 9,
  peekSeconds: 2.2,
};

export const NODE = {
  treeWood: 4,
  rockStone: 3,
  bushBerries: 2,
  respawnSeconds: 0,
};

export const BUILD = {
  wall: { wood: 4, stone: 0 },
  fire: { wood: 3, stone: 2 },
  fireBurn: 105,
  fireLight: 235,
  fireRepel: 118,
};

export const HOLLOW = {
  max: 7,
  speed: 66,
  speedJitter: 18,
  hp: 3,
  senseRange: 560,
  hitRange: 20,
  spawnStart: 0.6,
  spawnEnd: 0.97,
  spawnEvery: 3.4,
};

/** The four slots the HUD shows: what you carry, and the spear you made. */
export const INVENTORY_SLOTS = 4;

export const PALETTE = {
  night: '#080b12',
  grass: '#2f4a33',
  grassLight: '#39593c',
  grassDark: '#263c2a',
  dirt: '#4a3b2d',
  sand: '#5c5240',
  water: '#1f3a52',
  waterLight: '#2a4c69',
  trunk: '#4a3524',
  canopy: '#2c5136',
  canopyLight: '#3a6a45',
  rock: '#5a6070',
  rockLight: '#767d8e',
  berry: '#3d6b45',
  berryFruit: '#c8433c',
  wood: '#9c6b3f',
  stone: '#8f97a8',
  player: '#e8d9b5',
  playerCloak: '#b5533f',
  hollow: '#141822',
  hollowEye: '#ff7a4d',
  thief: '#2a2431',
  thiefMark: '#e7dcc4',
  thiefBeak: '#e8b64c',
  fire: '#ffb347',
  fireCore: '#ffe08a',
  spearShaft: '#a8794a',
  spearHead: '#d8e2ef',
  hudPanel: 'rgba(10,13,20,0.72)',
  text: '#f1ece0',
  muted: '#9aa39b',
  hp: '#d94f45',
  hunger: '#e0a13c',
  accent: '#7fd1c8',
};

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

/** Where the best run is kept between visits (this browser only). */
export const BEST_KEY = 'last-light.best';
