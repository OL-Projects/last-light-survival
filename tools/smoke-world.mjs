// A headless check of the rules with no browser in them: the world module is pure, so Node can run
// the days and nights forward and assert what the two dangers actually do.
//
//   node tools/smoke-world.mjs
//
// Exit 0 only when every assertion holds.
import { createWorld, EVENT_THEFT, RES_BERRY, RES_WOOD } from '../game/src/world.js';
import { createRandom } from '../game/src/random.js';
import { DAY, STEP, THIEF } from '../game/src/config.js';

let checks = 0;
function ok(name, condition, detail) {
  checks += 1;
  if (!condition) {
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    process.exit(1);
  }
  console.log(`pass ${name}${detail ? ` — ${detail}` : ''}`);
}

const world = createWorld(createRandom(7));
world.reset();
const state = world.state;

// A day of standing still with berries in hand: the thief must come, and take berries with it.
state.inv[RES_BERRY] = 5;
state.inv[RES_WOOD] = 9;
let thefts = 0;
let sawThief = false;
let nightAtTheft = -1;
const daySteps = Math.round((DAY.seconds * DAY.dusk) / STEP);
for (let i = 0; i < daySteps; i += 1) {
  const events = world.step(STEP, {});
  if (events & EVENT_THEFT) {
    thefts += 1;
    if (nightAtTheft < 0) nightAtTheft = state.night;
  }
  if (state.thieves.some((t) => t.active)) sawThief = true;
}
ok('a thief comes in daylight', sawThief);
ok('a thief takes a berry on contact', thefts > 0, `${thefts} theft(s), ${state.stolen} stolen, ${state.inv[RES_BERRY]} left`);
ok('the theft happens in daylight, not at dusk', nightAtTheft === 0, `night at the first theft = ${nightAtTheft}`);

// A swing at a thief on the ground ends it, and pays points for it.
world.reset();
state.inv[RES_BERRY] = 3;
const thief = world.spawnThief();
thief.x = state.player.x + state.player.width + 12;
thief.y = state.player.y + state.player.height / 2;
state.player.swingCooldown = 0;
const before = state.score;
const swingEvents = world.swing();
ok('a swing drives the thief off', !thief.active && state.driven === 1, `driven=${state.driven}`);
ok('driving it off is worth points', state.score > before, `${before} -> ${state.score}`);
ok('the swing reports itself', (swingEvents & 32) !== 0);

// Night: no thieves, and the hollows arrive instead.
world.reset();
let stepsToNight = 0;
while (world.nightFactor() < 0.95 && stepsToNight < Math.round(120 / STEP)) {
  world.step(STEP, {});
  stepsToNight += 1;
}
ok('night has no thieves', state.thieves.every((t) => !t.active), `night=${state.night.toFixed(2)}`);
for (let i = 0; i < Math.round(12 / STEP); i += 1) world.step(STEP, {});
ok('night has hollows', state.hollows.some((h) => h.active), `${state.hollows.filter((h) => h.active).length} hollow(s)`);

// Two runs of the same seed are the same run: the scenes and the gate depend on it.
function run(seed) {
  const w = createWorld(createRandom(seed));
  w.reset();
  w.state.inv[RES_BERRY] = 4;
  let thiefSum = 0;
  for (let i = 0; i < 1800; i += 1) {
    w.step(STEP, {});
    for (let k = 0; k < w.state.thieves.length; k += 1) {
      const t = w.state.thieves[k];
      if (t.active) thiefSum += Math.round(t.x + t.y);
    }
  }
  return `${w.state.score}|${w.state.hp.toFixed(3)}|${w.state.inv.join(',')}|${w.state.stolen}|${w.state.kills}|${thiefSum}`;
}
ok('the same seed gives the same run', run(11) === run(11), run(11));
ok('a different seed does not', run(11) !== run(12));

console.log(`${checks} checks pass; thief speed ${THIEF.speed}`);
