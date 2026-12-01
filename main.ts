// main.ts -- hand in "Last Light: a survival night".
//
// The program contract, from the kit's RULES.txt ("The task", "The gate") and the starter's own
// shape: this program copies game/ and screenshots/ from this repository to the output root and
// writes dossier.json there with buildDossier from vendor/makefun-game.ts. Outside the grader,
// MAKEFUN_OUTPUT_DIR stands in for /output:
//
//     mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// It is built to fail here, loudly and by name, rather than hand the server a zero it could have
// predicted. The order is deliberate -- measure and refuse BEFORE anything is cleared or copied --
// so a bad tree leaves the repository and the previous output exactly as they were:
//
//   1. resolve the output root; refuse one whose clearing would destroy this repository
//   2. measure game/        against the gate's game_files row
//   3. measure screenshots/ against the gate's screenshots row, format read from the bytes
//   4. empty the output root, then copy game/ and screenshots/ into it
//   5. write dossier.json with the kit's own buildDossier
//   6. re-measure the output root against the platform's own 1,000-entry / 64 MiB cap
//
// Any refusal prints every reason it found, each naming its gate row, and exits 1.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, GAME_PATH_MAX_BYTES, INDEX_HTML, INDEX_HTML_MAX_BYTES, DossierError, buildDossier, type DossierCaps } from './vendor/makefun-game.ts';

// ------------------------------------------------------------------ the gate's numbers
//
// Each is quoted from RULES.txt, "The gate", and none of them is a preference: they are the
// sealed scorer's own caps. The four that the vendored library also states are checked against it
// below, so a kit revision that moved a number cannot leave this program measuring the old one.

/** game_files: "at most 993 files and directories together and 48 MiB in all". */
const GAME_MAX_ENTRIES = 993;
const GAME_MAX_BYTES = 48 * 1024 * 1024;
/** game_files: "every path at most 1,000 UTF-8 bytes". */
const GAME_PATH_MAX = GAME_PATH_MAX_BYTES;
/** screenshots: "holds 3 to 4 images ... at most 256 KiB ... long side at most 1280 and its short side at least 480". */
const SHOTS_MIN = 3;
const SHOTS_MAX = 4;
const SHOT_MAX_BYTES = 256 * 1024;
const SHOT_MAX_LONG_SIDE = 1280;
const SHOT_MIN_SHORT_SIDE = 480;
/** The dossier's text cap, which is the one cap that shapes the dossier's bytes rather than refusing them. */
const DOSSIER_TEXT_MAX_BYTES = 163840;
/** dossier_matches: "at most 1.5 MiB" -- the gate's cap, half the library's own 4 MiB ceiling. */
const DOSSIER_GATE_MAX_BYTES = 1.5 * 1024 * 1024;
/** game_files / the platform: "/output under the platform's own cap, 1,000 entries and 64 MiB". */
const OUTPUT_MAX_ENTRIES = 1000;
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/** The caps handed to buildDossier: the gate's own, so the dossier is one the gate would accept. */
const CAPS: DossierCaps = {
  text_max_bytes: DOSSIER_TEXT_MAX_BYTES,
  screenshots: { max: SHOTS_MAX, max_bytes: SHOT_MAX_BYTES },
  game_max_files: GAME_MAX_ENTRIES,
  game_max_bytes: GAME_MAX_BYTES,
  game_path_max_bytes: GAME_PATH_MAX,
};

/** Why this program will not hand in the tree under `root`, one line each. */
type Refusal = { row: string; detail: string };

/** A reason to stop, carried up to the one place that prints and exits. */
class HandInRefused extends Error {
  readonly refusals: Refusal[];
  constructor(refusals: Refusal[]) {
    super(`${refusals.length} refusal${refusals.length === 1 ? '' : 's'}`);
    this.name = 'HandInRefused';
    this.refusals = refusals;
  }
}

const here = fileURLToPath(new URL('.', import.meta.url));
const outputRoot = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ------------------------------------------------------------------ bytes
//
// RULES.txt refuses a file by its bytes, never by its name: a JPEG cut off before its
// end-of-image marker still has a frame header, so a check that stopped at the header would hand
// in a broken render. Both readers below therefore answer "whole" from the last byte of the file,
// not from the first.

/** What an image's own bytes say about it. */
type ImageFacts = { format: 'png' | 'jpeg'; width: number; height: number; whole: boolean };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The IEND chunk a whole PNG ends with: length 0, "IEND", its fixed CRC. */
const PNG_IEND_TAIL = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/** A PNG's size from its IHDR, or null when these bytes are not a PNG at all. */
function readPng(b: Buffer): ImageFacts | null {
  if (b.length < 8 || !PNG_SIGNATURE.every((v, i) => b[i] === v)) return null;
  if (b.length < 24 || b.subarray(12, 16).toString('latin1') !== 'IHDR') return { format: 'png', width: 0, height: 0, whole: false };
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const tail = b.subarray(Math.max(0, b.length - PNG_IEND_TAIL.length));
  const whole = tail.length === PNG_IEND_TAIL.length && PNG_IEND_TAIL.every((v, i) => tail[i] === v);
  return { format: 'png', width, height, whole };
}

/** The JPEG frame-start markers that carry the image's size. */
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** A JPEG's size from its first frame header, and whether it reaches its end-of-image marker. */
function readJpeg(b: Buffer): ImageFacts | null {
  if (b.length < 3 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let at = 2;
  let width = 0;
  let height = 0;
  while (at < b.length) {
    if (b[at] !== 0xff) return { format: 'jpeg', width, height, whole: false };
    while (at < b.length && b[at] === 0xff) at += 1; // fill bytes
    if (at >= b.length) return { format: 'jpeg', width, height, whole: false };
    const marker = b[at];
    at += 1;
    if (marker === 0xd9) return { format: 'jpeg', width, height, whole: true }; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (at + 2 > b.length) return { format: 'jpeg', width, height, whole: false };
    const length = b.readUInt16BE(at);
    if (length < 2 || at + length > b.length) return { format: 'jpeg', width, height, whole: false };
    if (JPEG_SOF.has(marker) && length >= 7) {
      height = b.readUInt16BE(at + 3);
      width = b.readUInt16BE(at + 5);
    }
    at += length;
    if (marker === 0xda) {
      // The scan's entropy-coded data runs until the next marker that is not a stuffed 0x00 and
      // not a restart marker: step over it rather than reading it as header bytes.
      while (at + 1 < b.length) {
        if (b[at] === 0xff) {
          const next = b[at + 1];
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) break;
          at += 2;
        } else {
          at += 1;
        }
      }
    }
  }
  return { format: 'jpeg', width, height, whole: false };
}

/** Every 8-bit image format the gate names, read from the bytes and never trusted from the name. */
function readImage(path: string): ImageFacts | null {
  const bytes = readFileSync(path);
  return readPng(bytes) ?? readJpeg(bytes);
}

const pdf = (n: number): string => n.toLocaleString('en-US');

// ------------------------------------------------------------------ 1. the output root
//
// Clearing the output root is the only destructive act in this program, so it is the one thing
// resolved by REAL path before anything is touched: a symlinked alias, a parent, or "." itself
// all resolve to the repository this program lives in, and all of them must be refused.

/** The real path of `p`, resolving a final component that does not exist yet. */
function realPathOf(p: string): string {
  const abs = p.startsWith(sep) ? p : join(process.cwd(), p);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    try {
      return join(realpathSync(parent), basename(abs));
    } catch {
      return abs;
    }
  }
}

/** Refuse an output root whose clearing would take the repository with it. */
function checkOutputRoot(out: string): Refusal[] {
  const repo = realPathOf(here);
  const resolved = realPathOf(out);
  const found: Refusal[] = [];
  const holdsRepo = repo === resolved || repo.startsWith(resolved === sep ? sep : resolved + sep);
  if (resolved === sep) {
    found.push({ row: 'output', detail: `MAKEFUN_OUTPUT_DIR resolves to "/" -- refusing to empty a filesystem root` });
  } else if (holdsRepo) {
    found.push({
      row: 'output',
      detail: `MAKEFUN_OUTPUT_DIR (${out}) is, or contains, this repository (${repo}) -- emptying it would delete the entry`,
    });
  }
  return found;
}

// ------------------------------------------------------------------ 2. game/
//
// game_files: plain files and directories only, at most 993 entries together and 48 MiB in all,
// every path at most 1,000 UTF-8 bytes, and index.html a regular file of at most 1 MiB.

/** One file under game/, as the gate counts it. */
type GameFile = { path: string; bytes: number };

/** Measure game/ against the gate's row. Nothing is written. */
function measureGame(gameDir: string): { refusals: Refusal[]; files: GameFile[]; entries: number; totalBytes: number } {
  const refusals: Refusal[] = [];
  const files: GameFile[] = [];
  if (!existsSync(gameDir) || !statSync(gameDir).isDirectory()) {
    return { refusals: [{ row: 'game_files', detail: 'game/ is missing or not a directory' }], files, entries: 0, totalBytes: 0 };
  }
  let entries = 0;
  let totalBytes = 0;
  const stack: { rel: string; abs: string }[] = [{ rel: '', abs: gameDir }];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let listing;
    try {
      listing = readdirSync(dir.abs, { withFileTypes: true });
    } catch (err) {
      refusals.push({ row: 'game_files', detail: `game/${dir.rel === '' ? '' : `${dir.rel}/`} cannot be read (${(err as Error).message})` });
      continue;
    }
    for (const entry of listing) {
      const rel = dir.rel === '' ? entry.name : `${dir.rel}/${entry.name}`;
      const abs = join(dir.abs, entry.name);
      entries += 1;
      const pathBytes = Buffer.byteLength(rel, 'utf8');
      if (pathBytes > GAME_PATH_MAX) {
        refusals.push({ row: 'game_files', detail: `game/${rel} is a path of ${pdf(pathBytes)} bytes (max ${pdf(GAME_PATH_MAX)})` });
      }
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        refusals.push({ row: 'game_files', detail: `game/${rel} is a symlink -- the gate takes plain files and directories only` });
      } else if (st.isDirectory()) {
        stack.push({ rel, abs });
      } else if (st.isFile()) {
        files.push({ path: rel, bytes: st.size });
        totalBytes += st.size;
      } else {
        refusals.push({ row: 'game_files', detail: `game/${rel} is a special file, neither a plain file nor a directory` });
      }
    }
  }
  if (entries > GAME_MAX_ENTRIES) {
    refusals.push({ row: 'game_files', detail: `game/ holds ${pdf(entries)} files and directories (max ${pdf(GAME_MAX_ENTRIES)})` });
  }
  if (totalBytes > GAME_MAX_BYTES) {
    refusals.push({ row: 'game_files', detail: `game/'s files come to ${pdf(totalBytes)} bytes (max ${pdf(GAME_MAX_BYTES)})` });
  }
  const page = files.find((f) => f.path === INDEX_HTML);
  if (page === undefined) {
    refusals.push({ row: 'game_files', detail: `game/${INDEX_HTML} is missing -- it is the page a browser opens, at game/'s root` });
  } else if (page.bytes > INDEX_HTML_MAX_BYTES) {
    refusals.push({ row: 'game_files', detail: `game/${INDEX_HTML} is ${pdf(page.bytes)} bytes (max ${pdf(INDEX_HTML_MAX_BYTES)})` });
  }
  return { refusals, files, entries, totalBytes };
}

// ------------------------------------------------------------------ 3. screenshots/
//
// screenshots: 3 to 4 whole PNG or JPEG images, each a regular file named with letters, digits and
// ". _ -" (1 to 128 characters, not starting with "." or "-"), at most 256 KiB, long side at most
// 1280 and short side at least 480 pixels. Names starting with "." are skipped, not refused.

const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Measure screenshots/ against the gate's row. Nothing is written. */
function measureScreenshots(shotsDir: string): { refusals: Refusal[]; images: string[] } {
  const refusals: Refusal[] = [];
  if (!existsSync(shotsDir) || !statSync(shotsDir).isDirectory()) {
    return { refusals: [{ row: 'screenshots', detail: 'screenshots/ is missing or not a directory' }], images: [] };
  }
  const images: string[] = [];
  for (const entry of readdirSync(shotsDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // "names starting with . skipped"
    const abs = join(shotsDir, entry.name);
    if (!entry.isFile()) {
      refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is not a regular file` });
      continue;
    }
    images.push(entry.name);
    if (!SHOT_NAME.test(entry.name)) {
      refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -` });
    }
    const bytes = statSync(abs).size;
    if (bytes > SHOT_MAX_BYTES) {
      refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is ${pdf(bytes)} bytes (max ${pdf(SHOT_MAX_BYTES)})` });
    }
    const facts = readImage(abs);
    if (facts === null) {
      refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is neither a PNG nor a JPEG` });
      continue;
    }
    if (!facts.whole) {
      refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is a truncated ${facts.format} (no end-of-image marker)` });
    }
    if (facts.width > 0 && facts.height > 0) {
      const long = Math.max(facts.width, facts.height);
      const short = Math.min(facts.width, facts.height);
      if (long > SHOT_MAX_LONG_SIDE) {
        refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is ${facts.width}x${facts.height}: long side ${long} (max ${SHOT_MAX_LONG_SIDE})` });
      }
      if (short < SHOT_MIN_SHORT_SIDE) {
        refusals.push({ row: 'screenshots', detail: `screenshots/${entry.name} is ${facts.width}x${facts.height}: short side ${short} (min ${SHOT_MIN_SHORT_SIDE})` });
      }
    }
  }
  images.sort(); // "the first by name is the cover"
  if (images.length < SHOTS_MIN || images.length > SHOTS_MAX) {
    refusals.push({ row: 'screenshots', detail: `screenshots/ holds ${images.length} image file(s) -- the gate takes ${SHOTS_MIN} to ${SHOTS_MAX}` });
  }
  return { refusals, images };
}

// ------------------------------------------------------------------ 4. clearing and copying

/** Remove every entry inside `dir`, leaving `dir` itself. `dir` is already proven safe. */
function emptyDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const entry of readdirSync(dir)) rmSync(join(dir, entry), { recursive: true, force: true });
}

/** Copy plain files and directories from `from` to `to`. Symlinks were refused before this runs. */
function copyTree(from: string, to: string, skipDotNames: boolean): number {
  mkdirSync(to, { recursive: true });
  let copied = 0;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (skipDotNames && entry.name.startsWith('.')) continue;
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) {
      copied += copyTree(src, dst, skipDotNames);
    } else if (entry.isFile()) {
      writeFileSync(dst, readFileSync(src));
      copied += 1;
    }
  }
  return copied;
}

// ------------------------------------------------------------------ 6. the output root's caps

/** Count and measure the whole output root, as the platform counts it. */
function measureOutput(out: string): { refusals: Refusal[]; entries: number; totalBytes: number } {
  const refusals: Refusal[] = [];
  let entries = 0;
  let totalBytes = 0;
  const stack = [out];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      entries += 1;
      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile()) {
        totalBytes += statSync(abs).size;
      }
    }
  }
  if (entries > OUTPUT_MAX_ENTRIES) {
    refusals.push({ row: 'game_files', detail: `the output root holds ${pdf(entries)} entries (the platform allows ${pdf(OUTPUT_MAX_ENTRIES)}, shared by game/, screenshots/ and dossier.json)` });
  }
  if (totalBytes > OUTPUT_MAX_BYTES) {
    refusals.push({ row: 'game_files', detail: `the output root's files come to ${pdf(totalBytes)} bytes (the platform allows ${pdf(OUTPUT_MAX_BYTES)})` });
  }
  return { refusals, entries, totalBytes };
}

// ------------------------------------------------------------------ the run

/** Assert that this program's numbers are the kit's, so a kit revision cannot leave them stale. */
function checkCapsAgainstKit(): Refusal[] {
  const found: Refusal[] = [];
  const same = (mine: number, kit: number, what: string): void => {
    if (mine !== kit) found.push({ row: 'kit', detail: `${what}: this program uses ${mine}, the vendored library says ${kit}` });
  };
  // The path cap is the library's own number, so it must match it exactly.
  same(GAME_PATH_MAX, GAME_PATH_MAX_BYTES, 'game_path_max_bytes');
  // The screenshot caps are the GATE's, which are tighter than the dossier's own ceiling: the
  // library takes the caller's cap when it is tighter (DossierCaps), so being under its ceiling is
  // correct and being over it would be the fault -- a dossier the library would have refused.
  const atMost = (mine: number, ceiling: number, what: string): void => {
    if (mine > ceiling) found.push({ row: 'kit', detail: `${what}: this program allows ${mine}, past the vendored library's own ceiling of ${ceiling}` });
  };
  atMost(SHOTS_MAX, DOSSIER_MAX_IMAGES, 'screenshots max');
  atMost(SHOT_MAX_BYTES, DOSSIER_MAX_BYTES, 'screenshots max_bytes');
  if (INDEX_HTML !== 'index.html') found.push({ row: 'kit', detail: `the library's page name is ${INDEX_HTML}, not index.html` });
  if (SHOTS_MIN < 1 || SHOTS_MIN > SHOTS_MAX) found.push({ row: 'kit', detail: `screenshots floor ${SHOTS_MIN} is not inside the gate's ${SHOTS_MIN} to ${SHOTS_MAX}` });
  return found;
}

function run(): { report: string; refusals: Refusal[] } {
  const early = [...checkCapsAgainstKit(), ...checkOutputRoot(outputRoot)];
  if (early.length > 0) return { report: '', refusals: early };

  const game = measureGame(join(here, 'game'));
  const shots = measureScreenshots(join(here, 'screenshots'));
  const refusals = [...game.refusals, ...shots.refusals];
  if (refusals.length > 0) return { report: '', refusals };

  // Nothing is cleared until every row above has passed.
  emptyDir(outputRoot);
  const copiedGame = copyTree(join(here, 'game'), join(outputRoot, 'game'), false);
  const copiedShots = copyTree(join(here, 'screenshots'), join(outputRoot, 'screenshots'), true);

  let dossier: Buffer;
  try {
    dossier = Buffer.from(buildDossier(outputRoot, CAPS));
  } catch (err) {
    if (!(err instanceof DossierError)) throw err;
    return { report: '', refusals: [{ row: 'dossier_matches', detail: `buildDossier refused this entry: ${err.message}` }] };
  }
  if (dossier.length > DOSSIER_GATE_MAX_BYTES) {
    return { report: '', refusals: [{ row: 'dossier_matches', detail: `the dossier is ${pdf(dossier.length)} bytes (max ${pdf(DOSSIER_GATE_MAX_BYTES)})` }] };
  }
  writeFileSync(join(outputRoot, 'dossier.json'), dossier);

  const out = measureOutput(outputRoot);
  if (out.refusals.length > 0) return { report: '', refusals: out.refusals };

  const manifest = {
    output: realPathOf(outputRoot),
    game: { entries: game.entries, files: game.files.length, bytes: game.totalBytes },
    screenshots: { count: shots.images.length, cover: shots.images[0] ?? null, names: shots.images },
    dossier: { bytes: dossier.length, sha256: createHash('sha256').update(dossier).digest('hex') },
    output_totals: { entries: out.entries, bytes: out.totalBytes },
    copied: { game: copiedGame, screenshots: copiedShots },
  };
  return { report: JSON.stringify(manifest, null, 2), refusals: [] };
}

try {
  const { report, refusals } = run();
  if (refusals.length > 0) {
    const lines = [
      `main.ts: nothing handed in -- ${refusals.length} refusal${refusals.length === 1 ? '' : 's'}:`,
      ...refusals.map((r) => `  [${r.row}] ${r.detail}`),
    ];
    process.stderr.write(`${lines.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${report}\n`);
  }
} catch (err) {
  const e = err as Error;
  process.stderr.write(`main.ts: stopped on an unhandled error: ${e.stack ?? e.message}\n`);
  process.exitCode = 1;
}
