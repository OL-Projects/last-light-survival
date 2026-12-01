// main.ts — the hand-in program for the Last Light entry.
//
// Written in this session from the competition's own text, not adapted from the kit starter:
//   RULES.txt  "The task" (what a hand-in is), "The gate" (five rows and their numbers),
//              "The dossier: what the judge reads" (what dossier.json must be),
//              "Grade locally" (the scorer stays on the server), "Before you submit".
//   competition.yaml  deliverable list and gate rows.
//   vendor/makefun-game.ts  the exported `buildDossier` / `DossierCaps` contract.
//
// What it does, in order, and why each step exists:
//   1. locate the output root (MAKEFUN_OUTPUT_DIR outside the grader, /output inside it);
//   2. prove that root is nobody's source tree — it may not be this repository, hold it, or sit
//      inside it — BEFORE anything is removed, because step 4 empties it;
//   3. measure game/ and screenshots/ against the gate's caps from the rules' own words, so a
//      refusal names the row and the number rather than leaving the server to say "invalid";
//   4. empty the root and copy both trees into it, byte for byte, refusing symlinks;
//   5. write dossier.json with the kit's own buildDossier, under the caps the gate applies;
//   6. re-measure the output root against the platform's own 1,000-entry / 64 MiB cap, since
//      game/, screenshots/ and dossier.json share it.
//
// A refusal exits 1 and prints one line per reason. A success exits 0 and prints a short report.
// Two runs on the same input produce byte-identical output; the grader runs it twice and compares.

import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, INDEX_HTML_MAX_BYTES, GAME_PATH_MAX_BYTES } from './vendor/makefun-game.ts';

// ---------------------------------------------------------------- the numbers, from RULES.txt

const GATE = {
  // game_files row
  gameMaxEntries: 993,
  gameMaxBytes: 48 * 1024 * 1024,
  gamePathMaxBytes: GAME_PATH_MAX_BYTES, // 1,000 UTF-8 bytes per path
  indexHtmlMaxBytes: INDEX_HTML_MAX_BYTES, // 1 MiB
  // screenshots row
  screenshotsMin: 3,
  screenshotsMax: 4,
  screenshotMaxBytes: 256 * 1024,
  screenshotLongSideMax: 1280,
  screenshotShortSideMin: 480,
  // dossier_matches row
  dossierTextMaxBytes: 160 * 1024,
  dossierMaxBytes: 1536 * 1024,
  // the platform's own cap the whole of /output shares
  outputMaxEntries: 1000,
  outputMaxBytes: 64 * 1024 * 1024,
};

const KIT = {
  // the library's own exported ceilings, checked against the record above before any measuring
  dossierLibraryMaxBytes: DOSSIER_MAX_BYTES,
  dossierLibraryMaxImages: DOSSIER_MAX_IMAGES,
};

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)));
const failures: string[] = [];
const refusals = (what: string, why: string) => failures.push(`${what}: ${why}`);

// ---------------------------------------------------------------- step 1: the output root

/**
 * Where the hand-in goes. Outside the grader MAKEFUN_OUTPUT_DIR stands in for /output.
 * The path is resolved through symlinks as far as it exists: a symlinked alias of this
 * repository must be caught as this repository, not slip past a string comparison.
 */
function outputRoot(): string {
  const named = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const absolute = resolve(named);
  if (existsSync(absolute)) return realpathSync(absolute);
  // The root may not exist yet: resolve the deepest ancestor that does, then re-attach the rest,
  // so a symlink anywhere above it is still followed.
  let rest: string[] = [];
  let cursor = absolute;
  while (!existsSync(cursor) && cursor !== dirname(cursor)) {
    rest = [cursor.slice(cursor.lastIndexOf(sep) + 1), ...rest];
    cursor = dirname(cursor);
  }
  return resolve(realpathSync(cursor), ...rest);
}

// ---------------------------------------------------------------- step 2: is it someone's tree?

/** True when `child` is `parent` or sits beneath it, compared as paths with a trailing separator. */
function within(child: string, parent: string): boolean {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function guardOutputRoot(root: string): void {
  const repo = realpathSync(repoRoot);
  if (within(root, repo)) {
    refusals('output root', `is ${root === repo ? 'this repository' : 'inside this repository'}; refusing to empty it`);
  }
  if (within(repo, root)) {
    refusals('output root', `holds this repository; refusing to empty it`);
  }
  if (root === resolve(sep)) {
    refusals('output root', 'is the filesystem root; refusing to empty it');
  }
}

// ---------------------------------------------------------------- step 3: measure the sources

type TreeMeasure = { entries: number; files: number; bytes: number; longestPath: number; longestPathName: string };

/** Walk a tree without following symlinks, counting what the gate counts. */
function measureTree(dir: string, where: 'game' | 'screenshots'): TreeMeasure {
  const measure: TreeMeasure = { entries: 0, files: 0, bytes: 0, longestPath: 0, longestPathName: '' };
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const absolute = rel === '' ? dir : join(dir, rel);
    for (const name of readdirSync(absolute)) {
      const childRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(join(dir, childRel));
      measure.entries += 1;
      const pathBytes = Buffer.byteLength(childRel, 'utf8');
      if (pathBytes > measure.longestPath) {
        measure.longestPath = pathBytes;
        measure.longestPathName = childRel;
      }
      if (stat.isSymbolicLink()) {
        refusals(`${where}/${childRel}`, 'is a symlink; the gate takes plain files and directories only');
        continue; // never descend through it
      }
      if (stat.isDirectory()) {
        stack.push(childRel);
        continue;
      }
      if (!stat.isFile()) {
        refusals(`${where}/${childRel}`, 'is not a regular file');
        continue;
      }
      measure.files += 1;
      measure.bytes += stat.size;
    }
  }
  return measure;
}

function checkGameTree(measure: TreeMeasure): void {
  if (measure.entries > GATE.gameMaxEntries) {
    refusals('game/', `${measure.entries} files and directories, over the gate's ${GATE.gameMaxEntries}`);
  }
  if (measure.bytes > GATE.gameMaxBytes) {
    refusals('game/', `${measure.bytes} bytes, over the gate's ${GATE.gameMaxBytes}`);
  }
  if (measure.longestPath > GATE.gamePathMaxBytes) {
    refusals(`game/${measure.longestPathName}`, `a path of ${measure.longestPath} UTF-8 bytes, over the gate's ${GATE.gamePathMaxBytes}`);
  }
  const index = join(repoRoot, 'game', 'index.html');
  if (!existsSync(index) || !lstatSync(index).isFile()) {
    refusals('game/index.html', 'is not a regular file; the gate needs one');
    return;
  }
  const indexBytes = statSync(index).size;
  if (indexBytes > GATE.indexHtmlMaxBytes) {
    refusals('game/index.html', `${indexBytes} bytes, over the gate's ${GATE.indexHtmlMaxBytes}`);
  }
  const first = readFileSync(index, 'utf8').trimStart().toLowerCase();
  if (!first.startsWith('<!doctype html') && !first.startsWith('<html')) {
    refusals('game/index.html', 'does not begin as an HTML document');
  }
}

// ---------------------------------------------------------------- the image readers

type ImageSize = { kind: 'png' | 'jpeg'; width: number; height: number; whole: boolean; why?: string };

/**
 * A PNG's size, read from its IHDR, with IEND looked for as a real chunk rather than as bytes
 * somewhere in the file: a cut-off PNG keeps its header, so the header alone proves nothing.
 */
function readPng(buf: Buffer): ImageSize | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 8 || signature.some((byte, i) => buf[i] !== byte)) return null;
  if (buf.length < 33) return { kind: 'png', width: 0, height: 0, whole: false, why: 'shorter than an IHDR' };
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (buf.toString('latin1', 12, 16) !== 'IHDR') {
    return { kind: 'png', width, height, whole: false, why: 'its first chunk is not IHDR' };
  }
  // Walk the chunk list from IHDR to IEND, honouring each length, and stop at the first chunk
  // that runs past the end of the file.
  let at = 8;
  let sawIend = false;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const next = at + 12 + length;
    if (next > buf.length) return { kind: 'png', width, height, whole: false, why: `chunk ${type} runs past the file's end` };
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
    at = next;
  }
  return {
    kind: 'png',
    width,
    height,
    whole: sawIend,
    why: sawIend ? undefined : 'no IEND chunk',
  };
}

/**
 * A JPEG's size from its first SOFn frame, and whether the file reaches its end-of-image.
 * The walk has to skip scan data correctly: inside an entropy-coded segment 0xFF is byte-stuffed
 * as 0xFF00 and restart markers 0xFFD0..0xFFD7 stand unescaped, and neither is a segment header.
 * Stopping at the first SOS the way a naive reader does would call any truncated frame whole.
 */
function readJpeg(buf: Buffer): ImageSize | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let at = 2;
  let width = 0;
  let height = 0;
  let sawEoi = false;
  while (at + 1 < buf.length) {
    if (buf[at] !== 0xff) {
      // Outside a scan, padding bytes between segments are legal.
      at += 1;
      continue;
    }
    // 0xFF may be followed by fill bytes; skip them.
    let markerAt = at + 1;
    while (markerAt < buf.length && buf[markerAt] === 0xff) markerAt += 1;
    if (markerAt >= buf.length) break;
    const marker = buf[markerAt];
    at = markerAt + 1;
    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
    if (at + 1 >= buf.length) break;
    const length = buf.readUInt16BE(at);
    if (length < 2 || at + length > buf.length) {
      return { kind: 'jpeg', width, height, whole: false, why: 'a segment runs past the file\'s end' };
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame && length >= 7) {
      height = buf.readUInt16BE(at + 3);
      width = buf.readUInt16BE(at + 5);
    }
    if (marker === 0xda) {
      // Entropy-coded data follows the scan header: advance past it to the next real marker.
      let scan = at + length;
      while (scan + 1 < buf.length) {
        if (buf[scan] !== 0xff) {
          scan += 1;
          continue;
        }
        const next = buf[scan + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
          scan += next === 0xff ? 1 : 2;
          continue;
        }
        break;
      }
      at = scan;
      continue;
    }
    at += length;
  }
  if (width === 0 || height === 0) {
    return { kind: 'jpeg', width, height, whole: false, why: 'no frame header was found' };
  }
  return {
    kind: 'jpeg',
    width,
    height,
    whole: sawEoi,
    why: sawEoi ? undefined : 'no end-of-image marker',
  };
}

// ---------------------------------------------------------------- the screenshots row

type Shot = { name: string; bytes: number; kind: string; width: number; height: number };

function checkScreenshots(dir: string): Shot[] {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) {
    refusals('screenshots/', 'is missing; the gate takes 3 to 4 images');
    return [];
  }
  const names = readdirSync(dir)
    .filter((name) => !name.startsWith('.'))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (names.length < GATE.screenshotsMin || names.length > GATE.screenshotsMax) {
    refusals('screenshots/', `${names.length} images; the gate takes ${GATE.screenshotsMin} to ${GATE.screenshotsMax}`);
  }
  const shots: Shot[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) {
      refusals(`screenshots/${name}`, 'is not a regular file');
      continue;
    }
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
      refusals(`screenshots/${name}`, 'a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -');
    }
    if (stat.size > GATE.screenshotMaxBytes) {
      refusals(`screenshots/${name}`, `${stat.size} bytes, over the gate's ${GATE.screenshotMaxBytes}`);
    }
    const buf = readFileSync(path);
    const size = readPng(buf) ?? readJpeg(buf);
    if (size === null) {
      refusals(`screenshots/${name}`, 'is neither a PNG nor a JPEG by its own bytes (the extension proves nothing)');
      continue;
    }
    if (!size.whole) {
      // Stricter than the gate on purpose: the gate accepts a frame header, but a frame cut off
      // before its end marker reaches the judge as a broken render, so it is refused here.
      refusals(`screenshots/${name}`, `is a truncated ${size.kind} (${size.why})`);
    }
    const long = Math.max(size.width, size.height);
    const short = Math.min(size.width, size.height);
    if (long > GATE.screenshotLongSideMax) {
      refusals(`screenshots/${name}`, `long side ${long}, over the gate's ${GATE.screenshotLongSideMax}`);
    }
    if (short < GATE.screenshotShortSideMin) {
      refusals(`screenshots/${name}`, `short side ${short}, under the gate's ${GATE.screenshotShortSideMin}`);
    }
    shots.push({ name, bytes: stat.size, kind: size.kind, width: size.width, height: size.height });
  }
  return shots;
}

// ---------------------------------------------------------------- step 4: the copy

/** Every file under `dir`, as posix relative paths in byte order: the order the gate walks. */
function listFiles(dir: string, base = ''): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(dir, base))) {
    const rel = base === '' ? name : `${base}/${name}`;
    const stat = lstatSync(join(dir, rel));
    if (stat.isDirectory()) found.push(...listFiles(dir, rel));
    else found.push(rel);
  }
  return found.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

function copyTree(from: string, to: string): number {
  let copied = 0;
  for (const rel of listFiles(from)) {
    const source = join(from, rel);
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) {
      refusals(`${relative(repoRoot, source)}`, 'is a symlink; refusing to copy it');
      continue;
    }
    if (!stat.isFile()) continue;
    const target = join(to, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(source));
    copied += 1;
  }
  return copied;
}

/** Empty a directory, keeping the directory itself. */
function emptyDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- step 6: the platform's cap

function measureOutput(root: string): { entries: number; bytes: number } {
  let entries = 0;
  let bytes = 0;
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() as string;
    for (const name of readdirSync(rel === '' ? root : join(root, rel))) {
      const childRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(join(root, childRel));
      entries += 1;
      if (stat.isDirectory()) stack.push(childRel);
      else bytes += stat.size;
    }
  }
  return { entries, bytes };
}

// ---------------------------------------------------------------- the run

function main(): number {
  // The caps this program measures against are the gate's, not this file's guesses: check the
  // library's own exported ceilings against the record above before trusting either.
  if (KIT.dossierLibraryMaxBytes !== 4 * 1024 * 1024) {
    refusals('kit', `vendor exports DOSSIER_MAX_BYTES=${KIT.dossierLibraryMaxBytes}; this program was written against 4194304`);
  }
  if (KIT.dossierLibraryMaxImages !== 8) {
    refusals('kit', `vendor exports DOSSIER_MAX_IMAGES=${KIT.dossierLibraryMaxImages}; this program was written against 8`);
  }

  const root = outputRoot();
  guardOutputRoot(root);
  if (failures.length > 0) return report(root, [], null);

  const gameDir = join(repoRoot, 'game');
  const shotsDir = join(repoRoot, 'screenshots');
  if (!existsSync(gameDir)) {
    refusals('game/', 'is missing from the repository');
    return report(root, [], null);
  }

  const game = measureTree(gameDir, 'game');
  checkGameTree(game);
  const shots = checkScreenshots(shotsDir);
  if (failures.length > 0) return report(root, shots, null);

  // -- everything measured and within its cap: now, and only now, clear the root
  emptyDir(root);
  const gameFiles = copyTree(gameDir, join(root, 'game'));
  const shotFiles = copyTree(shotsDir, join(root, 'screenshots'));

  const dossier = buildDossier(root, {
    text_max_bytes: GATE.dossierTextMaxBytes,
    screenshots: { max: GATE.screenshotsMax, max_bytes: GATE.screenshotMaxBytes },
    game_max_files: GATE.gameMaxEntries,
    game_max_bytes: GATE.gameMaxBytes,
    game_path_max_bytes: GATE.gamePathMaxBytes,
  });
  if (dossier.length > GATE.dossierMaxBytes) {
    refusals('dossier.json', `${dossier.length} bytes, over the gate's ${GATE.dossierMaxBytes}`);
  }
  writeFileSync(join(root, 'dossier.json'), dossier);

  const output = measureOutput(root);
  if (output.entries > GATE.outputMaxEntries) {
    refusals('/output', `${output.entries} entries, over the platform's ${GATE.outputMaxEntries}`);
  }
  if (output.bytes > GATE.outputMaxBytes) {
    refusals('/output', `${output.bytes} bytes, over the platform's ${GATE.outputMaxBytes}`);
  }

  return report(root, shots, { game, gameFiles, shotFiles, dossierBytes: dossier.length, output });
}

function report(root: string, shots: Shot[], done: null | {
  game: TreeMeasure;
  gameFiles: number;
  shotFiles: number;
  dossierBytes: number;
  output: { entries: number; bytes: number };
}): number {
  if (failures.length > 0) {
    for (const line of failures) console.error(`refused  ${line}`);
    console.error(`\n${failures.length} refusal(s); /output was left as it was${failures.some((f) => f.startsWith('output root')) ? '' : ' (or emptied after a clean measurement)'}`);
    return 1;
  }
  if (done === null) return 1;
  console.log(`output root      ${root}`);
  console.log(`game/            ${done.game.files} files in ${done.game.entries} entries, ${done.game.bytes} bytes, longest path ${done.game.longestPath} bytes`);
  console.log(`screenshots/     ${shots.length} images, cover ${shots[0]?.name}`);
  for (const shot of shots) {
    console.log(`  ${shot.name.padEnd(16)} ${shot.kind} ${shot.width}x${shot.height} ${shot.bytes} bytes`);
  }
  console.log(`copied           ${done.gameFiles} game file(s), ${done.shotFiles} screenshot(s)`);
  console.log(`dossier.json     ${done.dossierBytes} bytes`);
  console.log(`/output          ${done.output.entries} entries, ${done.output.bytes} bytes`);
  console.log('hand-in written');
  return 0;
}

process.exitCode = main();
