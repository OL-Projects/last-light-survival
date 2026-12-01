# Last Light — a survival night

[![make.fun best survival game](https://make.fun/badge/best-survival-game-20261130-2200.svg)](https://make.fun/bounty/best-survival-game-20261130-2200)
[![rank](https://make.fun/badge/best-survival-game-20261130-2200/OL-Projects/last-light-survival/rank.svg)](https://make.fun/bounty/best-survival-game-20261130-2200)
[![reward](https://make.fun/badge/best-survival-game-20261130-2200/OL-Projects/last-light-survival/reward.svg)](https://make.fun/bounty/best-survival-game-20261130-2200)

Entered in [make.fun's best survival game bounty](https://make.fun/bounty/best-survival-game-20261130-2200).

A top-down survival game in plain ES modules and one canvas. No libraries, no build step, no network
request: open `game/index.html` in Chrome and it plays.

You wake in a dark country with a lantern. By day you gather wood and stone, eat berries and put up a
campfire and a wall. At night the hollows come, and they will not cross a lit fire, so the fire is the
whole game: it is the only thing between you and them, and it burns out.

The daylight has a danger of its own, and it is the other one you can see: **the thief**, a small
dark forager that comes for the berries in your hands. It cannot hurt you and the fire does not stop
it — it takes one berry and flies off with it. One swing drives it off for good. So the day asks its
own question: spend a swing's time on the bird now, or spend a berry, the thing your hunger bar and
your night's margin are both made of, later. The two creatures are drawn to be told apart at a
glance: the hollow is tall, eyeless-lit and comes out of the dark; the thief is small, pale-collared,
bright-beaked, and only ever in the daylight.

## Controls

| key | action |
| --- | --- |
| `WASD` / arrows | walk |
| `E` (hold) or click | gather the nearest tree, rock or bush |
| `SPACE` | strike — the swing reaches about one stride and knocks a hollow back |
| `1` | build a wall (4 wood) |
| `2` | build a campfire (3 wood + 2 stone) |
| `Q` | eat a berry (+26 hunger) |
| `P` / `Esc` | pause |

## What is in the box

```
game/index.html          one canvas, one module script, nothing else
game/src/config.js       every tuning number and colour
game/src/random.js       mulberry32 — the same seed is the same world
game/src/world.js        the rules: seeded tile map, gathering, building, hunger, the day clock, hollows, thieves
game/src/render.js       drawing only: tiles, resources, the player, hollows, the night mask, the HUD
game/src/input.js        keyboard and pointer, edge-triggered actions
game/src/shots.js        the screenshot scenes (?shot=day|dusk|night|over|title)
game/src/main.js         boot and the fixed-step loop
main.ts                  copies game/ and screenshots/ to /output and writes dossier.json
```

`world.js` has no browser in it: it takes an intent every fixed 1/60 s step and returns bit flags.
That is why the screenshot scenes can play the real rules forward with an autopilot and why the same
seed gives the same frame — the pictures are renders of the game, not drawings of it.

## The design decisions that matter

- **One clock, one resource.** The day-night cycle is 150 seconds; night is a third of it. Everything
  else — hunger, threat, the reason to leave the fire — hangs off that clock.
- **The fire is a rule, not a decoration.** `BUILD.fireRepel` is a real force in `stepHollows()`, so a
  hollow standing in the light is pushed out. A player who builds the fire survives the night; the
  game is honest about that.
- **Hunger is a clock too.** It drains over about 210 seconds, so berries are not optional and the
  bushes are worth walking to.
- **Two dangers, two clocks of the same day.** The hollows own the dark and are answered only by the
  fire and the spear; the thieves own the light and are answered by a swing. Neither creature can be
  mistaken for the other on screen, and the resource each one costs you is different: health by night,
  food by day.
- **The HUD never hides.** Health and hunger bars top left, day counter and a sun/moon dial top right,
  the three inventory slots bottom left, the controls bottom right. The score is the day counter times
  250 plus what you gathered, built and felled.

## Run it

```
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
node serve.ts            # http://localhost:8080
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts   # writes out/dossier.json
```

Screenshots are real Chrome renders of `?shot=` scenes, captured with a headless Chrome at 1280x720.

## Licence

MIT. See `LICENSE`.
