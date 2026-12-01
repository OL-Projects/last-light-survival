// Boot and the one loop: input is read every frame, the world advances in fixed 1/60 s steps (several
// in a slow frame, none in a fast one), and the renderer paints what is there. Four screens: title,
// play, paused and over.
//
// ?seed=N fixes the world. ?shot=title|day|dusk|night|over (with &seed=N) stages that scene instead of
// running the loop, paints it twice and sets window.__shotReady for a screenshot.
import { BEST_KEY, STEP } from './config.js';
import { createRandom } from './random.js';
import { createWorld, EVENT_GATHER, EVENT_HIT, EVENT_KILL, EVENT_THEFT } from './world.js';
import { createInput } from './input.js';
import { createRenderer, SCREEN_OVER, SCREEN_PAUSED, SCREEN_PLAY, SCREEN_TITLE } from './render.js';
import { stageShot } from './shots.js';

/** The longest frame the loop catches up on; a longer stall (a hidden tab) is dropped, not replayed. */
const MAX_FRAME = 0.25;

const params = new URLSearchParams(window.location.search);
const shot = params.get('shot');
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
const seed = Number.isInteger(seedParam) ? seedParam : Math.floor(Math.random() * 4294967296);

const canvas = document.getElementById('game');
const status = document.getElementById('status');
const world = createWorld(createRandom(seed));
const renderer = createRenderer(canvas);
const api = { groundAt: world.groundAt };

function readBest() {
  try {
    return Number.parseInt(window.localStorage.getItem(BEST_KEY) ?? '0', 10) || 0;
  } catch {
    return 0;
  }
}

function saveBest(value) {
  try {
    window.localStorage.setItem(BEST_KEY, String(value));
  } catch {
    // Storage can be off (private windows): the best run then lasts this visit only.
  }
}

function runShot(name) {
  const scene = stageShot(name, world);
  const s = world.state;
  // A plain-text summary of the frame, so a headless run can be checked without looking at pixels
  // (and a screen reader hears the same thing).
  status.textContent = `shot ${name} screen=${scene.screen} hp=${Math.round(s.hp)} hunger=${Math.round(s.hunger)} `
    + `day=${s.day} night=${(s.night || 0).toFixed(2)} rain=${(s.rain || 0).toFixed(2)} score=${s.score} inv=${s.inv.join('/')} `
    + `walls=${s.walls.length} fires=${s.fires.length} hollows=${s.hollows.filter((h) => h.active).length} kills=${s.kills}`
    + ` thieves=${s.thieves.filter((t) => t.active).length} stolen=${s.stolen} driven=${s.driven}`;
  let painted = 0;
  function paint() {
    renderer.draw(world.state, scene.screen, scene.best, api);
    painted += 1;
    if (painted < 2) requestAnimationFrame(paint);
    else window.__shotReady = true;
  }
  requestAnimationFrame(paint);
}

function runGame() {
  const input = createInput(canvas);
  let screen = SCREEN_TITLE;
  let best = readBest();
  let accumulator = 0;
  let last = performance.now();

  function announce(message) {
    status.textContent = message;
  }

  function startGame() {
    world.reset();
    accumulator = 0;
    screen = SCREEN_PLAY;
    announce('Playing. Gather wood and stone, build a fire before dusk.');
  }

  function endGame() {
    screen = SCREEN_OVER;
    if (world.state.score > best) {
      best = world.state.score;
      saveBest(best);
    }
    announce(`The light went out. Score ${world.state.score}. Day ${world.state.day}.`);
  }

  function handle(actions) {
    if (actions.pause && screen === SCREEN_PLAY) {
      screen = SCREEN_PAUSED;
      announce('Paused.');
      return;
    }
    if (actions.pause && screen === SCREEN_PAUSED) {
      screen = SCREEN_PLAY;
      announce('Playing.');
      return;
    }
    if (actions.confirm && (screen === SCREEN_TITLE || screen === SCREEN_OVER)) startGame();
  }

  function frame(now) {
    requestAnimationFrame(frame);
    accumulator += Math.min((now - last) / 1000, MAX_FRAME);
    last = now;
    const actions = input.takeActions(accumulator);
    handle(actions);
    if (screen === SCREEN_TITLE) {
      world.step(STEP, {});
      accumulator = 0;
    } else if (screen === SCREEN_PLAY) {
      while (accumulator >= STEP) {
        const dir = input.direction();
        const events = world.step(STEP, {
          dx: dir.dx,
          dy: dir.dy,
          gather: actions.gather,
          swing: actions.swing,
          eat: actions.eat,
          build: actions.buildWall ? 'wall' : actions.buildFire ? 'fire' : null,
        });
        if (events & EVENT_HIT) announce(`Hit. ${Math.max(0, Math.round(world.state.hp))} health left.`);
        if (events & EVENT_KILL) announce(`A hollow falls. ${world.state.kills} felled.`);
        if (events & EVENT_THEFT) announce(`A thief took a berry. ${world.state.inv[2]} left.`);
        if (events & EVENT_GATHER) announce(`Wood ${world.state.inv[0]}, stone ${world.state.inv[1]}, berries ${world.state.inv[2]}.`);
        accumulator -= STEP;
        if (world.state.hp <= 0) {
          endGame();
          break;
        }
      }
    } else {
      accumulator = 0;
    }
    renderer.draw(world.state, screen, best, api);
  }

  window.addEventListener('resize', () => renderer.resize());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && screen === SCREEN_PLAY) {
      screen = SCREEN_PAUSED;
      announce('Paused.');
    }
  });

  announce('Last Light. Press Space or click to begin.');
  requestAnimationFrame(frame);
}

if (shot) runShot(shot);
else runGame();

window.addEventListener('error', (event) => {
  const line = document.getElementById('status');
  if (line) line.textContent = `ERROR ${event.message}`;
});
