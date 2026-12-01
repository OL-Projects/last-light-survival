// Last Light — the hand-in program for make.fun's best-survival-game-20261130-2200.
//
// Written in this session (2026-12-01, mission m-66daae862c00) from the competition's own
// words, read here at artifacts/kit-best-survival-game-20261130-2200:
//
//   RULES.txt — "The task", "The gate" (its five rows), "The dossier: what the judge
//               reads", "Grade locally", "Before you submit"
//   competition.yaml — "The task", "Deliverables", "The gate", "The judge"
//   starter/vendor/makefun-game.ts — buildDossier and DossierCaps, the functions the gate
//               rebuilds this hand-in with, so they are imported and never re-implemented.
//
// What the rules ask of this file, in the order this program performs it:
//
//   1. It is the repository's entrypoint at main.ts, runs on Node 22 with the standard
//      library only, and finishes far inside the grader's ten seconds.
//   2. The output root must not be, or contain, the repository: this program empties the
//      output root before writing, so a mistyped MAKEFUN_OUTPUT_DIR must not be able to
//      delete the entry. Both paths are compared after realpath, so a symlinked alias of
//      the repository counts as the repository.
//   3. game/ is walked once and measured against the gate's game_files row before a byte
//      is copied: plain files and directories only, every path at most 1,000 UTF-8 bytes,
//      at most 993 entries and 48 MiB in all, and game/index.html a regular file of at
//      most 1 MiB.
//   4. screenshots/ is measured against the screenshots row: 3 or 4 images, each a regular
//      file whose name is letters, digits and . _ - at most 128 characters, at most 256 KiB.
//   5. game/ and screenshots/ are copied to the output root and dossier.json is written
//      there by buildDossier with the caps below — the dossier_matches row compares those
//      bytes with the library's own output, so they are the library's, written once.
//   6. The whole of the output root is counted against the platform's /output cap, 1,000
//      entries and 64 MiB, shared by game/, screenshots/ and dossier.json.
//
// The run is a pure function of the repository: the grader runs the program twice and
// compares the two output trees byte for byte, so nothing here reads a clock, depends on
// directory order, or leaves residue from an earlier run.
//
// Serve the game locally with `node serve.ts` and open http://localhost:8080.
// Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//   node tools/grade.mjs        # a local re-derivation of the gate's five rows

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

// The gate's numbers, quoted from RULES.txt "The gate" and "The dossier".
const TEXT_MAX_BYTES = 163_840; // the dossier shows the game's source up to 160 KiB
const SHOTS_MIN = 3; // 3 or 4 screenshots, the first by name the cover
const SHOTS_MAX = 4;
const SHOT_MAX_BYTES = 262_144; // 256 KiB each
const SHOT_MAX_LONG_SIDE = 1_280; // the gate's pixel limits, longest and shortest side
const SHOT_MIN_SHORT_SIDE = 480;
const GAME_MAX_ENTRIES = 993; // files and directories together
const GAME_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB of game files, directories costing none
const GAME_PATH_MAX_BYTES = 1_000; // each path, in UTF-8 bytes
const INDEX_MAX_BYTES = 1024 * 1024; // game/index.html, 1 MiB
const OUTPUT_MAX_ENTRIES = 1_000; // /output's own cap, shared with game/ and screenshots/
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

const CAPS: DossierCaps = {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: { max: SHOTS_MAX, max_bytes: SHOT_MAX_BYTES },
  game_max_files: GAME_MAX_ENTRIES,
  game_max_bytes: GAME_MAX_BYTES,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

const REPO_DIR = fileURLToPath(new URL('.', import.meta.url));
const OUT_DIR = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const SHOT_FILE = /\.(?:png|jpe?g)$/i;

/** One entry under a directory this program measured. */
interface Entry {
  /** Absolute path on disk. */
  abs: string;
  /** POSIX path relative to the directory that was walked. */
  rel: string;
  /** Its size in bytes: a directory's is 0, as the gate counts it. */
  bytes: number;
  dir: boolean;
  link: boolean;
}

/** Stop with one named reason on stderr and a non-zero status; never a stack trace. */
function refuse(reason: string): never {
  console.error(`main.ts: refusing to hand in: ${reason}`);
  process.exit(1);
}

/** The real path where the path exists, an absolute path where it does not yet. */
function settle(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return isAbsolute(path) ? path : resolve(path);
  }
}

/** True when `outer` is `inner` or a directory above it, by component, never by prefix. */
function covers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const base = outer.endsWith(sep) ? outer : outer + sep;
  return inner.startsWith(base);
}

/** One image's size, and whether its bytes are a whole file. null when it is neither PNG nor JPEG. */
function imageFacts(bytes: Buffer): { width: number; height: number; whole: boolean } | null {
  // PNG: the 8-byte signature, IHDR's width and height, and an IEND chunk closing the file.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(png)) {
    const iend = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    const whole = bytes.length >= 12 && bytes.subarray(bytes.length - 12).equals(iend);
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), whole };
  }
  // JPEG: SOI, a start-of-frame segment holding the size, and EOI closing the file.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const whole = bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
    let at = 2;
    while (at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      const segment = bytes.readUInt16BE(at + 2);
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7), whole };
      at += 2 + segment;
    }
    return { width: 0, height: 0, whole };
  }
  return null;
}

/** Every entry under `root`, depth first, paths relative to it in code-unit order. */
function walkTree(root: string): Entry[] {
  const found: Entry[] = [];
  const descend = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(childAbs);
      found.push({
        abs: childAbs,
        rel: childRel,
        bytes: stat.isFile() ? stat.size : 0,
        dir: stat.isDirectory(),
        link: stat.isSymbolicLink(),
      });
      if (stat.isDirectory()) descend(childAbs, childRel);
    }
  };
  descend(root, '');
  return found;
}

// ---- 1. The output root: the one mistake that must never be made ----

// The output root is emptied below. Compare real paths first, so neither the repository
// itself nor a directory above it (nor a symlinked alias of either) can be emptied.
if (covers(settle(OUT_DIR), settle(REPO_DIR))) {
  refuse(`the output root ${OUT_DIR} is, or contains, this repository (${REPO_DIR})`);
}

// ---- 2. game/: the game_files row, measured before anything is copied ----

const gameDir = join(REPO_DIR, 'game');
if (!existsSync(gameDir) || !lstatSync(gameDir).isDirectory()) {
  refuse('game/ is missing or is not a directory');
}

let gameEntries = 0;
let gameFiles = 0;
let gameBytes = 0;
for (const entry of walkTree(gameDir)) {
  if (entry.link) {
    refuse(`game/${entry.rel} is a symlink, and the gate takes plain files and directories only`);
  }
  const pathBytes = Buffer.byteLength(entry.rel, 'utf8');
  if (pathBytes > GAME_PATH_MAX_BYTES) {
    refuse(`game/${entry.rel} is a path of ${pathBytes} UTF-8 bytes (max ${GAME_PATH_MAX_BYTES})`);
  }
  gameEntries += 1;
  if (!entry.dir) {
    gameFiles += 1;
    gameBytes += entry.bytes;
  }
}
if (gameEntries > GAME_MAX_ENTRIES) {
  refuse(`game/ holds ${gameEntries} files and directories (max ${GAME_MAX_ENTRIES})`);
}
if (gameBytes > GAME_MAX_BYTES) {
  refuse(`game/ holds ${gameBytes} bytes (max ${GAME_MAX_BYTES})`);
}

const indexHtml = join(gameDir, 'index.html');
if (!existsSync(indexHtml) || !lstatSync(indexHtml).isFile()) {
  refuse('game/index.html is not a regular file');
}
const indexBytes = lstatSync(indexHtml).size;
if (indexBytes > INDEX_MAX_BYTES) {
  refuse(`game/index.html is ${indexBytes} bytes (max ${INDEX_MAX_BYTES})`);
}

// ---- 3. screenshots/: the screenshots row ----

const shotsDir = join(REPO_DIR, 'screenshots');
if (!existsSync(shotsDir) || !lstatSync(shotsDir).isDirectory()) {
  refuse('screenshots/ is missing, and the gate takes 3 or 4 images of the game there');
}

const shotEntries = walkTree(shotsDir).filter((entry) => !entry.rel.startsWith('.'));
for (const entry of shotEntries) {
  if (entry.dir) {
    refuse(`screenshots/${entry.rel} is a directory, and the gate lists image files only`);
  }
  if (!SHOT_NAME.test(entry.rel)) {
    refuse(`screenshots/${entry.rel} is not a name of 1 to 128 letters, digits and . _ -`);
  }
  if (!SHOT_FILE.test(entry.rel)) {
    refuse(`screenshots/${entry.rel} is not a .png, .jpg or .jpeg file`);
  }
  if (entry.bytes > SHOT_MAX_BYTES) {
    refuse(`screenshots/${entry.rel} is ${entry.bytes} bytes (max ${SHOT_MAX_BYTES})`);
  }
  // The gate reads each screenshot as a whole image and measures it, so this program does too:
  // a truncated file or one outside 1280 by 480 is refused here, never handed in to be listed 0.
  const facts = imageFacts(readFileSync(entry.abs));
  if (facts === null) {
    refuse(`screenshots/${entry.rel} is neither a PNG nor a JPEG`);
  }
  if (!facts.whole) {
    refuse(`screenshots/${entry.rel} is a truncated image, and the gate takes a whole PNG or JPEG`);
  }
  if (facts.width === 0 || facts.height === 0) {
    refuse(`screenshots/${entry.rel} names no frame size, so the gate cannot measure it`);
  }
  const longSide = Math.max(facts.width, facts.height);
  const shortSide = Math.min(facts.width, facts.height);
  if (longSide > SHOT_MAX_LONG_SIDE) {
    refuse(`screenshots/${entry.rel} is ${facts.width}x${facts.height}: long side ${longSide} (max ${SHOT_MAX_LONG_SIDE})`);
  }
  if (shortSide < SHOT_MIN_SHORT_SIDE) {
    refuse(`screenshots/${entry.rel} is ${facts.width}x${facts.height}: short side ${shortSide} (min ${SHOT_MIN_SHORT_SIDE})`);
  }
}
if (shotEntries.length < SHOTS_MIN || shotEntries.length > SHOTS_MAX) {
  refuse(
    `screenshots/ holds ${shotEntries.length} image file(s), and the gate takes ${SHOTS_MIN} to ${SHOTS_MAX}` +
      ' — an entry with another count is listed 0 with no rate',
  );
}

// ---- 4. Stage the two handed-in trees, and no third ----

mkdirSync(OUT_DIR, { recursive: true });
for (const name of readdirSync(OUT_DIR)) {
  rmSync(join(OUT_DIR, name), { recursive: true, force: true });
}

cpSync(gameDir, join(OUT_DIR, 'game'), { recursive: true });
mkdirSync(join(OUT_DIR, 'screenshots'), { recursive: true });
cpSync(shotsDir, join(OUT_DIR, 'screenshots'), { recursive: true });

// ---- 5. dossier.json: written by the kit's own library, once ----

let dossier: Uint8Array;
try {
  dossier = buildDossier(OUT_DIR, CAPS);
} catch (error) {
  if (error instanceof DossierError) {
    refuse(`buildDossier refused the handed-in tree: ${error.message}`);
  }
  throw error;
}
writeFileSync(join(OUT_DIR, 'dossier.json'), dossier);

// ---- 6. The platform's own cap on /output, which game/, screenshots/ and the dossier share ----

const staged = walkTree(OUT_DIR);
let stagedBytes = 0;
for (const entry of staged) stagedBytes += entry.bytes;
if (staged.length > OUTPUT_MAX_ENTRIES) {
  refuse(`/output holds ${staged.length} entries (max ${OUTPUT_MAX_ENTRIES})`);
}
if (stagedBytes > OUTPUT_MAX_BYTES) {
  refuse(`/output holds ${stagedBytes} bytes (max ${OUTPUT_MAX_BYTES})`);
}

const digest = createHash('sha256').update(dossier).digest('hex');
const shotCount = staged.filter((entry) => entry.rel.startsWith('screenshots/') && !entry.dir).length;
console.log(
  `handed in ${gameFiles} game file(s) and ${shotCount} screenshot(s); ` +
    `dossier ${dossier.length} bytes sha256 ${digest.slice(0, 16)}… -> ${OUT_DIR}`,
);
