// Last Light — hand-in program for make.fun's "best survival game" bounty
// (competition best-survival-game-20261130-2200).
//
// Authored in an agent session from the kit's own words: RULES.txt "The task", "The gate" (all five
// rows), "The dossier: what the judge reads", "Grade locally" and "Before you submit", plus
// competition.yaml's deliverables/requirements, and the exported contract of
// vendor/makefun-game.ts (DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, INDEX_HTML_MAX_BYTES,
// GAME_PATH_MAX_BYTES, DossierCaps, buildDossier).
//
// What it does, in this order, and each step refuses rather than handing in something the gate
// would score 0:
//   1. resolve the output root and refuse one that is, or contains, this repository (compared by
//      REAL path, before anything is deleted, so a symlinked alias cannot empty the repo);
//   2. measure game/ against the gate's game_files row — plain files only, no symlinks, at most
//      993 entries and 48 MiB, every path at most 1,000 UTF-8 bytes, index.html a regular file of
//      at most 1 MiB;
//   3. measure screenshots/ against the gate's screenshots row — 3 to 4 whole PNG or JPEG images,
//      name shape and extension, each at most 256 KiB, long side at most 1280, short side at least
//      480, and the bytes actually decoded enough to prove the image is whole (IHDR/IEND for PNG,
//      a segment walk to the EOI marker for JPEG);
//   4. assert this program's own numeric caps agree with the vendored library's exported constants
//      before trusting either;
//   5. clear the output root, copy game/ and screenshots/, and write dossier.json with the kit's
//      own buildDossier, so the gate's byte-for-byte comparison cannot be lost to a re-implementation;
//   6. check the finished /output against the platform's own cap (1,000 entries, 64 MiB), which
//      game/, screenshots/ and dossier.json share.
//
// Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { copyFileSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, closeSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES } from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

// ------------------------------------------------------------------- the gate's own numbers
// RULES.txt "The gate", quoted number for number. game_files: 993 entries, 48 MiB, 1,000-byte
// paths, index.html <= 1 MiB. screenshots: 3 to 4, 256 KiB each, long side <= 1280, short side
// >= 480. dossier_matches: the library's own text cap (160 KiB) and 1.5 MiB of dossier. The
// platform cap on /output as a whole: 1,000 entries and 64 MiB.
const GATE = {
  gameMaxEntries: 993,
  gameMaxBytes: 48 * 1024 * 1024,
  gamePathMaxBytes: 1000,
  indexHtmlMaxBytes: 1024 * 1024,
  shotsMin: 3,
  shotsMax: 4,
  shotMaxBytes: 256 * 1024,
  shotLongSideMax: 1280,
  shotShortSideMin: 480,
  dossierTextMaxBytes: 163_840,
  outputMaxEntries: 1000,
  outputMaxBytes: 64 * 1024 * 1024,
} as const;

const CAPS: DossierCaps = {
  text_max_bytes: GATE.dossierTextMaxBytes,
  screenshots: { max: GATE.shotsMax, max_bytes: GATE.shotMaxBytes },
  game_max_files: GATE.gameMaxEntries,
  game_max_bytes: GATE.gameMaxBytes,
  game_path_max_bytes: GATE.gamePathMaxBytes,
};

const here = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(here);

class Refusal extends Error {}

function refuse(why: string): never {
  throw new Refusal(why);
}

// ------------------------------------------------------------------- 1. the output root
/** The real path of `p`, or of its nearest existing ancestor with the rest appended, so a path that
 *  does not exist yet still compares honestly against the repository. */
function realPathOf(p: string): string {
  let head = resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(head);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = resolve(head, '..');
      if (parent === head) return resolve(p);
      tail.push(head.slice(parent.length).replace(/^[\\/]/, ''));
      head = parent;
    }
  }
}

function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

/** Refuse an output root that is the repository, lives inside it, or contains it: emptying any of
 *  those deletes the entry it is meant to hand in. */
function guardOutputRoot(out: string): void {
  const realOut = realPathOf(out);
  const realRepo = realPathOf(REPO);
  if (realOut === realRepo) refuse(`refusing to empty ${out}: it is this repository (${realRepo})`);
  if (isWithin(realOut, realRepo)) refuse(`refusing to empty ${out}: it is inside this repository (${realRepo})`);
  if (isWithin(realRepo, realOut)) refuse(`refusing to empty ${out}: it contains this repository (${realRepo})`);
}

// ------------------------------------------------------------------- 2. game/ against the gate
interface Walked {
  entries: number;
  bytes: number;
}

/** Walk game/ with lstat only: a symlink is refused rather than followed, since the gate's first
 *  row takes plain files and directories only. */
function measureGame(root: string): Walked {
  let entries = 0;
  let bytes = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const abs = rel === '' ? root : join(root, rel);
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) refuse(`game/: ${rel || '.'} is a symlink, which the gate refuses as not a plain file`);
    entries += 1;
    if (stat.isDirectory()) {
      for (const name of readdirSync(abs)) stack.push(rel === '' ? name : join(rel, name));
    } else if (stat.isFile()) {
      bytes += stat.size;
      const pathBytes = Buffer.byteLength(rel, 'utf8');
      if (pathBytes > GATE.gamePathMaxBytes) refuse(`game/: path ${rel} is ${pathBytes} UTF-8 bytes (max ${GATE.gamePathMaxBytes})`);
    } else {
      refuse(`game/: ${rel} is neither a regular file nor a directory`);
    }
    if (entries > GATE.gameMaxEntries) refuse(`game/: more than ${GATE.gameMaxEntries} files and directories`);
    if (bytes > GATE.gameMaxBytes) refuse(`game/: more than ${GATE.gameMaxBytes} bytes of files`);
  }
  const index = join(root, 'index.html');
  const indexStat = lstatSync(index);
  if (!indexStat.isFile()) refuse('game/index.html is not a regular file');
  if (indexStat.size > GATE.indexHtmlMaxBytes) refuse(`game/index.html is ${indexStat.size} bytes (max ${GATE.indexHtmlMaxBytes})`);
  return { entries, bytes };
}

// ------------------------------------------------------------------- 3. screenshots/ against the gate
interface Image {
  width: number;
  height: number;
  kind: 'png' | 'jpeg';
}

const SHOT_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const SHOT_EXT = /\.(png|jpe?g)$/i;

function readHead(path: string, want: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(want);
    const got = readSync(fd, buf, 0, want, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A whole PNG: magic, then chunks that add up to exactly the file, ending at IEND. */
function readPng(bytes: Buffer, size: number, name: string): Image {
  if (bytes.length < 26 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) refuse(`screenshots/${name}: not a whole PNG (bad signature)`);
  let at = 8;
  let width = 0;
  let height = 0;
  let sawHeader = false;
  let sawEnd = false;
  while (at + 8 <= size) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('ascii', at + 4, at + 8);
    if (!sawHeader) {
      if (type !== 'IHDR' || length !== 13) refuse(`screenshots/${name}: PNG's first chunk is not a 13-byte IHDR`);
      width = bytes.readUInt32BE(at + 8);
      height = bytes.readUInt32BE(at + 12);
      sawHeader = true;
    }
    const next = at + 12 + length;
    if (next > size) refuse(`screenshots/${name}: truncated png (chunk ${type} runs past the end of the file)`);
    if (type === 'IEND') {
      if (next !== size) refuse(`screenshots/${name}: png has ${size - next} byte(s) after IEND`);
      sawEnd = true;
      break;
    }
    at = next;
  }
  if (!sawHeader) refuse(`screenshots/${name}: png has no IHDR`);
  if (!sawEnd) refuse(`screenshots/${name}: truncated png (no IEND)`);
  return { width, height, kind: 'png' };
}

/** A whole JPEG: SOI, a segment walk that steps over entropy-coded scan data, then EOI. A scan's
 *  data is not segments — 0xFF inside it is byte-stuffed as FF00 and RSTn markers are legal — so the
 *  walk skips to the next real marker instead of reading 0xFF as a length. */
function readJpeg(bytes: Buffer, size: number, name: string): Image {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) refuse(`screenshots/${name}: not a whole JPEG (no SOI marker)`);
  let at = 2;
  let width = 0;
  let height = 0;
  const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  for (;;) {
    while (at < size && bytes[at] !== 0xff) at += 1;
    while (at < size && bytes[at] === 0xff) at += 1;
    if (at >= size) refuse(`screenshots/${name}: truncated jpeg (no end-of-image marker)`);
    const marker = bytes[at];
    at += 1;
    if (marker === 0xd9) {
      if (at !== size) refuse(`screenshots/${name}: jpeg has ${size - at} byte(s) after the end-of-image marker`);
      if (width === 0) refuse(`screenshots/${name}: jpeg has no frame header`);
      return { width, height, kind: 'jpeg' };
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (at + 2 > size) refuse(`screenshots/${name}: truncated jpeg (segment header runs past the end of the file)`);
    const length = bytes.readUInt16BE(at);
    if (length < 2) refuse(`screenshots/${name}: jpeg segment 0x${marker.toString(16)} has no length`);
    const body = at + 2;
    const next = at + length;
    if (next > size) refuse(`screenshots/${name}: truncated jpeg (segment 0x${marker.toString(16)} runs past the end of the file)`);
    if (SOF.has(marker)) {
      if (length < 7) refuse(`screenshots/${name}: jpeg frame header 0x${marker.toString(16)} is too short`);
      height = bytes.readUInt16BE(body + 1);
      width = bytes.readUInt16BE(body + 3);
    }
    at = next;
    if (marker === 0xda) {
      // Start of scan: skip entropy-coded data to the next marker that is not a stuffed byte or a
      // restart marker. That is where the segment walk resumes.
      for (;;) {
        while (at < size && bytes[at] !== 0xff) at += 1;
        if (at + 1 >= size) refuse(`screenshots/${name}: truncated jpeg (scan data runs to the end of the file with no end-of-image marker)`);
        const nxt = bytes[at + 1];
        if (nxt === 0x00 || (nxt >= 0xd0 && nxt <= 0xd7) || nxt === 0xff) { at += nxt === 0xff ? 1 : 2; continue; }
        break;
      }
    }
  }
}

function measureScreenshots(root: string): number[] {
  const names = readdirSync(root).filter((n) => !n.startsWith('.')).sort();
  const files: string[] = [];
  for (const name of names) {
    const abs = join(root, name);
    const stat = lstatSync(abs);
    if (stat.isDirectory()) refuse(`screenshots/${name}: a directory in screenshots/`);
    if (stat.isSymbolicLink()) refuse(`screenshots/${name}: a symlink, which the gate refuses as not a plain file`);
    if (!stat.isFile()) refuse(`screenshots/${name}: not a regular file`);
    files.push(name);
  }
  if (files.length < GATE.shotsMin || files.length > GATE.shotsMax) {
    refuse(`screenshots/: ${files.length} image file(s); the gate takes ${GATE.shotsMin} to ${GATE.shotsMax}`);
  }
  const sizes: number[] = [];
  for (const name of files) {
    if (!SHOT_NAME.test(name)) refuse(`screenshots/${name}: the name is not 1-128 of letters, digits and "._-" (not starting with "." or "-")`);
    if (!SHOT_EXT.test(name)) refuse(`screenshots/${name}: not a .png, .jpg or .jpeg`);
    const abs = join(root, name);
    const size = lstatSync(abs).size;
    if (size > GATE.shotMaxBytes) refuse(`screenshots/${name}: ${size} bytes (max ${GATE.shotMaxBytes})`);
    const whole = readFileSync(abs);
    const image = /\.png$/i.test(name) ? readPng(whole, size, name) : readJpeg(whole, size, name);
    const long = Math.max(image.width, image.height);
    const short = Math.min(image.width, image.height);
    if (long > GATE.shotLongSideMax) refuse(`screenshots/${name}: long side ${long} (max ${GATE.shotLongSideMax})`);
    if (short < GATE.shotShortSideMin) refuse(`screenshots/${name}: short side ${short} (min ${GATE.shotShortSideMin})`);
    sizes.push(size);
  }
  return sizes;
}

// ------------------------------------------------------------------- 4. this program's caps vs the kit's
/** Assert the numbers this program enforces agree with the vendored library's own exported
 *  constants, so a kit update cannot silently move a cap out from under this program. */
function checkCapsAgainstKit(): void {
  const problems: string[] = [];
  if (CAPS.screenshots === undefined || CAPS.screenshots.max !== GATE.shotsMax) problems.push('screenshots.max');
  if (CAPS.screenshots !== undefined && CAPS.screenshots.max > DOSSIER_MAX_IMAGES) problems.push('screenshots.max above DOSSIER_MAX_IMAGES');
  if (CAPS.screenshots !== undefined && CAPS.screenshots.max_bytes > DOSSIER_MAX_BYTES) problems.push('screenshots.max_bytes above DOSSIER_MAX_BYTES');
  if (CAPS.game_path_max_bytes !== GAME_PATH_MAX_BYTES) problems.push(`game_path_max_bytes ${CAPS.game_path_max_bytes} vs kit ${GAME_PATH_MAX_BYTES}`);
  if (GATE.indexHtmlMaxBytes !== INDEX_HTML_MAX_BYTES) problems.push(`index.html cap ${GATE.indexHtmlMaxBytes} vs kit ${INDEX_HTML_MAX_BYTES}`);
  if (problems.length > 0) refuse(`caps disagree with vendor/makefun-game.ts: ${problems.join(', ')}`);
}

// ------------------------------------------------------------------- 5. write /output
function clearDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    const stat = lstatSync(src);
    if (stat.isDirectory()) copyTree(src, dst);
    else copyFileSync(src, dst);
  }
}

/** The platform's cap on /output, which game/, screenshots/ and dossier.json share. */
function measureOutput(root: string): Walked {
  let entries = 0;
  let bytes = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const abs = rel === '' ? root : join(root, rel);
    const stat = lstatSync(abs);
    entries += 1;
    if (stat.isDirectory()) for (const name of readdirSync(abs)) stack.push(rel === '' ? name : join(rel, name));
    else if (stat.isFile()) bytes += stat.size;
    if (entries > GATE.outputMaxEntries) refuse(`/output: more than ${GATE.outputMaxEntries} entries`);
    if (bytes > GATE.outputMaxBytes) refuse(`/output: more than ${GATE.outputMaxBytes} bytes`);
  }
  return { entries, bytes };
}

function handIn(out: string): { entries: number; bytes: number; dossier: number } {
  const outRoot = resolve(out);
  guardOutputRoot(outRoot);

  const gameDir = join(REPO, 'game');
  const shotsDir = join(REPO, 'screenshots');
  const game = measureGame(gameDir);
  const shotSizes = measureScreenshots(shotsDir);
  checkCapsAgainstKit();

  clearDir(outRoot);
  copyTree(gameDir, join(outRoot, 'game'));
  copyTree(shotsDir, join(outRoot, 'screenshots'));

  let dossierBytes: Uint8Array;
  try {
    dossierBytes = buildDossier(outRoot, CAPS);
  } catch (error) {
    if (error instanceof DossierError) refuse(`buildDossier refused this entry: ${error.message}${error.limit === null ? '' : ` (limit ${error.limit})`}`);
    throw error;
  }
  writeFileSync(join(outRoot, 'dossier.json'), dossierBytes);

  const output = measureOutput(outRoot);
  return { entries: output.entries, bytes: output.bytes, dossier: dossierBytes.length };
}

// ------------------------------------------------------------------- run
const target = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
try {
  const result = handIn(target);
  console.log(
    `handed in to ${resolve(target)}: ${result.entries} entries, ${result.bytes} bytes, dossier.json ${result.dossier} bytes ` +
      `(game/ ${lstatSync(join(REPO, 'game')).isDirectory() ? 'measured' : 'missing'})`,
  );
} catch (error) {
  if (error instanceof Refusal) {
    console.error(`refused: ${error.message}`);
    process.exit(1);
  }
  throw error;
}
