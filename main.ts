// Last Light — the hand-in program for make.fun's
// best-survival-game-20261130-2200 competition.
//
// Authored in the mission m-66daae862c00 session on 2026-12-01, from the competition's
// own words as they sit in artifacts/kit-best-survival-game-20261130-2200:
//
//   RULES.txt        "The task", "The gate" (its five rows), "The dossier: what the
//                    judge reads", "Grade locally", "Before you submit"
//   competition.yaml "The task", "Deliverables", "Requirements", "The gate"
//
// What those words require of this program, and so what it does:
//
//   1. Deterministic. The harness runs it twice over the same repository and compares
//      the two /output writes byte for byte, so the run reads nothing but the tree:
//      no clock, no locale, no filesystem ordering (every listing is sorted).
//   2. The hand-in itself. game/ and screenshots/ go to the output root, and
//      /output/dossier.json is written with buildDossier from the kit's own
//      vendor/makefun-game.ts — the gate rebuilds that dossier from the handed-in
//      tree, and its dossier_matches row compares the two byte for byte.
//   3. Refusal before damage. Every gate row that reads a file is measured here
//      FIRST, and a tree the gate would list with a 0 is refused with one named
//      reason instead of being handed in. Because the output root is cleared before
//      writing, a root that is, or contains, this repository is refused by REAL path
//      before a single byte is deleted — a symlinked alias is the same directory.
//   4. Room to spare. The whole of /output is measured against the platform's own cap
//      (1,000 entries, 64 MiB) after writing, because game/, screenshots/ and
//      dossier.json all spend out of it.
//
// The screenshots row is measured whole, dimensions included: the gate takes 3 or 4
// images, each at most 256 KiB, long side at most 1280 and short side at least 480.
// The images here are 1280x720, so they sit exactly on the long-side cap; a frame over
// it, or a truncated file, is named here rather than costing the entry its validity.
// The format is read from the bytes, never trusted from the extension.
//
// Outside the grader's sandbox the output root is named by MAKEFUN_OUTPUT_DIR:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//   node tools/grade.mjs        # re-derives the gate rows locally; prints GRADE=<0..100>
//
// "Grade locally" says the sealed scorer and its reference data stay on the server, so
// tools/grade.mjs is a pre-flight that refuses an invalid entry. It is never the
// server's verdict.

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

/** The gate's numbers, quoted from RULES.txt "The gate" and competition.yaml's gate rows. */
const MAX = {
  text: 163840,            // the dossier's source text: 160 KiB
  shots: 4,                // "3 to 4 images"
  shotBytes: 256 * 1024,   // each at most 256 KiB
  shotLong: 1280,          // long side at most 1280
  shotShort: 480,          // short side at least 480
  gameEntries: 993,        // game/: files and directories together
  gameBytes: 48 * 1024 * 1024, // 48 MiB in all
  gamePath: 1000,          // every path, in UTF-8 bytes
  indexHtmlBytes: 1024 * 1024, // game/index.html at most 1 MiB
  outputEntries: 1000,     // /output's own cap, which game/, screenshots/ and the dossier share
  outputBytes: 64 * 1024 * 1024,
} as const;

const CAPS: DossierCaps = {
  text_max_bytes: MAX.text,
  screenshots: { max: MAX.shots, max_bytes: MAX.shotBytes },
  game_max_files: MAX.gameEntries,
  game_max_bytes: MAX.gameBytes,
  game_path_max_bytes: MAX.gamePath,
};

const REPO = fileURLToPath(new URL('.', import.meta.url));
const OUTPUT = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

/** One named reason on stderr, exit 1. Never a stack trace for a refusal. */
function refuse(reason: string): never {
  console.error(`main.ts: refusing to hand in: ${reason}`);
  process.exit(1);
}

/** The real path where it exists; an absolute resolve where it does not yet. */
function settle(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

interface Entry {
  rel: string;
  dir: boolean;
  link: boolean;
  size: number;
}

/** Every entry under `root`, relative posix paths, in sorted order. */
function inventory(root: string): Entry[] {
  const found: Entry[] = [];
  const visit = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      const stat = lstatSync(abs);
      found.push({ rel, dir: stat.isDirectory(), link: stat.isSymbolicLink(), size: stat.isFile() ? stat.size : 0 });
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(abs, rel);
    }
  };
  visit(root, '');
  return found;
}

interface Shape {
  width: number;
  height: number;
  whole: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** A whole PNG, or null: the signature, IHDR's width and height, and an IEND chunk. */
function pngShape(buf: Buffer): Shape | null {
  if (buf.length < 24 || !PNG_SIGNATURE.every((byte, at) => buf[at] === byte)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), whole: buf.includes(PNG_IEND) };
}

/** A JPEG carrying a frame header, or null: SOF0-SOF15 (minus DHT/JPG/DAC) gives the size. */
function jpegShape(buf: Buffer): Shape | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let at = 2;
  let width = 0;
  let height = 0;
  while (at + 3 < buf.length) {
    if (buf[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = buf[at + 1];
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI, or the image data after a frame header
    if (at + 4 > buf.length) break;
    const length = buf.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = buf.readUInt16BE(at + 5);
      width = buf.readUInt16BE(at + 7);
    }
    at += 2 + length;
  }
  // The gate's row is satisfied by a frame header, so a file cut off mid-scan still passes
  // it. This is deliberately stricter: it refuses one that stops before its end-of-image
  // marker, because a truncated render would cost the entry the judge's first criterion
  // while the gate still called it valid.
  const whole = buf.length >= 2 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
  return width > 0 && height > 0 ? { width, height, whole } : null;
}

// ---- 0. The one mistake that must never be made: clearing the entry itself ----

const repoReal = settle(REPO);
const outputReal = settle(OUTPUT);
if (outputReal === repoReal || repoReal.startsWith(outputReal + sep)) {
  refuse(`the output root ${OUTPUT} is, or contains, this repository (${REPO})`);
}

// ---- 1. game/: plain files, inside the gate's caps, with a regular index.html ----

const gameDir = join(REPO, 'game');
if (!existsSync(gameDir) || !lstatSync(gameDir).isDirectory() || lstatSync(gameDir).isSymbolicLink()) {
  refuse('game/ is missing, is not a directory, or is a symlink');
}

let gameEntries = 0;
let gameFiles = 0;
let gameBytes = 0;
for (const entry of inventory(gameDir)) {
  if (entry.link) refuse(`game/${entry.rel} is a symlink, and the gate takes plain files and directories only`);
  const pathBytes = Buffer.byteLength(entry.rel, 'utf8');
  if (pathBytes > MAX.gamePath) {
    refuse(`game/${entry.rel} is a path of ${pathBytes} UTF-8 bytes (the gate takes ${MAX.gamePath})`);
  }
  gameEntries += 1;
  if (!entry.dir) {
    gameFiles += 1;
    gameBytes += entry.size;
  }
}
if (gameEntries > MAX.gameEntries) refuse(`game/ holds ${gameEntries} files and directories (the gate takes ${MAX.gameEntries})`);
if (gameBytes > MAX.gameBytes) refuse(`game/ holds ${gameBytes} bytes (the gate takes ${MAX.gameBytes})`);

const indexHtml = join(gameDir, 'index.html');
if (!existsSync(indexHtml) || !lstatSync(indexHtml).isFile()) refuse('game/index.html is not a regular file');
if (lstatSync(indexHtml).size > MAX.indexHtmlBytes) {
  refuse(`game/index.html is ${lstatSync(indexHtml).size} bytes (the gate takes ${MAX.indexHtmlBytes})`);
}

// ---- 2. screenshots/: the whole row, so a frame the gate would refuse is named here ----

const shotsDir = join(REPO, 'screenshots');
const shotName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
let shotCount = 0;
if (existsSync(shotsDir) && lstatSync(shotsDir).isDirectory()) {
  for (const entry of inventory(shotsDir)) {
    if (entry.rel.startsWith('.')) continue; // the gate skips a name starting with a dot
    if (entry.dir) refuse(`screenshots/${entry.rel} is a directory, and the gate lists image files only`);
    shotCount += 1;
    if (!shotName.test(entry.rel)) {
      refuse(`screenshots/${entry.rel} is not a name of 1 to 128 letters, digits and . _ -`);
    }
    if (entry.size > MAX.shotBytes) refuse(`screenshots/${entry.rel} is ${entry.size} bytes (the gate takes ${MAX.shotBytes})`);
    const shape = pngShape(readFileSync(join(shotsDir, entry.rel))) ?? jpegShape(readFileSync(join(shotsDir, entry.rel)));
    if (shape === null) refuse(`screenshots/${entry.rel} is neither a PNG nor a JPEG`);
    if (!shape.whole) refuse(`screenshots/${entry.rel} is a truncated ${shape.width}x${shape.height} image`);
    const long = Math.max(shape.width, shape.height);
    const short = Math.min(shape.width, shape.height);
    if (long > MAX.shotLong) refuse(`screenshots/${entry.rel} is ${shape.width}x${shape.height}: its long side ${long} is over the gate's ${MAX.shotLong}`);
    if (short < MAX.shotShort) refuse(`screenshots/${entry.rel} is ${shape.width}x${shape.height}: its short side ${short} is under the gate's ${MAX.shotShort}`);
  }
}
if (shotCount < 3 || shotCount > MAX.shots) {
  refuse(`screenshots/ holds ${shotCount} image file(s), and the gate takes 3 to ${MAX.shots} — another count is listed 0 with no rate`);
}

// ---- 3. Clear the output root, then copy the two handed-in trees ----

mkdirSync(OUTPUT, { recursive: true });
for (const name of readdirSync(OUTPUT)) rmSync(join(OUTPUT, name), { recursive: true, force: true });

cpSync(gameDir, join(OUTPUT, 'game'), { recursive: true });
cpSync(shotsDir, join(OUTPUT, 'screenshots'), { recursive: true });

// ---- 4. The dossier the judge reads, written by the kit's own library ----

let dossier: Uint8Array;
try {
  dossier = buildDossier(OUTPUT, CAPS);
} catch (error) {
  if (error instanceof DossierError) refuse(`buildDossier refused the tree: ${error.message}`);
  throw error;
}
writeFileSync(join(OUTPUT, 'dossier.json'), dossier);

// ---- 5. What is left must still fit under /output's own cap ----

const written = inventory(OUTPUT);
const outputBytes = written.reduce((sum, entry) => sum + entry.size, 0);
if (written.length > MAX.outputEntries) refuse(`/output holds ${written.length} entries (the platform takes ${MAX.outputEntries})`);
if (outputBytes > MAX.outputBytes) refuse(`/output holds ${outputBytes} bytes (the platform takes ${MAX.outputBytes})`);

console.log(
  `handed in ${gameFiles} game file(s) and ${shotCount} screenshot(s) from ${REPO} -> ${OUTPUT}:` +
    ` dossier.json ${dossier.length} bytes, /output ${written.length} entries`,
);
