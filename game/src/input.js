// Input: the keyboard and the mouse, read once a frame. `direction()` is held state (WASD or the
// arrows); everything else is an edge-triggered action the caller takes once, so a key tapped
// between two frames is never lost and a key held is never repeated.
export const ACTION_CONFIRM = 1;
export const ACTION_PAUSE = 2;
export const ACTION_SWING = 4;
export const ACTION_EAT = 8;
export const ACTION_WALL = 16;
export const ACTION_FIRE = 32;
export const ACTION_SPEAR = 64;

const LEFT = ['ArrowLeft', 'KeyA'];
const RIGHT = ['ArrowRight', 'KeyD'];
const UP = ['ArrowUp', 'KeyW'];
const DOWN = ['ArrowDown', 'KeyS'];

export function createInput(canvas) {
  const held = new Set();
  let pending = 0;
  let gatherHeld = false;
  let mouseGather = 0;

  function onKeyDown(event) {
    const code = event.code;
    if (LEFT.includes(code) || RIGHT.includes(code) || UP.includes(code) || DOWN.includes(code) || code === 'Space') {
      event.preventDefault();
    }
    if (event.repeat) {
      if (code === 'KeyE') gatherHeld = true;
      return;
    }
    held.add(code);
    switch (code) {
      case 'Space':
      case 'Enter':
        pending |= ACTION_CONFIRM;
        pending |= ACTION_SWING;
        break;
      case 'KeyE':
        gatherHeld = true;
        break;
      case 'KeyQ':
        pending |= ACTION_EAT;
        break;
      case 'Digit1':
        pending |= ACTION_WALL;
        break;
      case 'Digit2':
        pending |= ACTION_FIRE;
        break;
      case 'Digit3':
        pending |= ACTION_SPEAR;
        break;
      case 'KeyP':
      case 'Escape':
        pending |= ACTION_PAUSE;
        break;
      default:
        break;
    }
  }

  function onKeyUp(event) {
    held.delete(event.code);
    if (event.code === 'KeyE') gatherHeld = false;
  }

  function onBlur() {
    held.clear();
    gatherHeld = false;
  }

  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // A click wakes the game and works the nearest thing the same way E does.
  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    pending |= ACTION_CONFIRM;
    mouseGather = 0.28;
  });

  function direction() {
    let dx = 0;
    let dy = 0;
    for (const code of LEFT) if (held.has(code)) dx -= 1;
    for (const code of RIGHT) if (held.has(code)) dx += 1;
    for (const code of UP) if (held.has(code)) dy -= 1;
    for (const code of DOWN) if (held.has(code)) dy += 1;
    return { dx, dy };
  }

  /** Take the actions since the last call, once each. */
  function takeActions(dt) {
    const actions = pending;
    pending = 0;
    if (mouseGather > 0) mouseGather = Math.max(0, mouseGather - (dt || 0));
    return {
      confirm: Boolean(actions & ACTION_CONFIRM),
      pause: Boolean(actions & ACTION_PAUSE),
      swing: Boolean(actions & ACTION_SWING),
      eat: Boolean(actions & ACTION_EAT),
      buildWall: Boolean(actions & ACTION_WALL),
      buildFire: Boolean(actions & ACTION_FIRE),
      craftSpear: Boolean(actions & ACTION_SPEAR),
      gather: gatherHeld || mouseGather > 0,
    };
  }

  return { direction, takeActions };
}
