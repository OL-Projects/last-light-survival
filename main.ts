// Last Light — main.ts, the hand-in program for make.fun's
// best-survival-game-20261130-2200 bounty.
//
// Written in this session from the competition's own words, read out of
// artifacts/kit-best-survival-game-20261130-2200:
//
//   competition.yaml  "The task", "The gate" (its five rows), "The dossier"
//   RULES.txt         "The gate", "Grade locally", "Before you submit"
//
// The contract those files put on this file:
//
//   * main.ts sits at the repository root and runs on Node 22, which executes
//     the TypeScript as written. Standard library plus the vendored kit only:
//     the grader's sandbox has no network.
//   * It copies game/ and screenshots/ to /output and writes /output/dossier.json
//     with buildDossier from vendor/makefun-game.ts — the kit's copy, unchanged —
//     because the gate rebuilds the dossier from what was handed in and compares
//     the bytes (row dossier_matches). MAKEFUN_OUTPUT_DIR stands in for /output
//     outside the grader.
//   * The grader runs it twice and requires the two /output trees to be equal,
//     so a run may not depend on a clock, on directory order, or on anything an
//     earlier run left behind.
//
// The five gate rows decide validity, and the first four decide it alone:
//   game_files       plain files only, 993 entries and 48 MiB at most, paths at
//                    most 1,000 UTF-8 bytes, index.html a regular file <= 1 MiB
//   references       nothing loaded from outside game/ (checked by the gate on
//                    the source; this program does not re-run it, it must not
//                    create such a reference in the first place)
//   screenshots      3 or 4 images, safe names, <= 256 KiB, a whole PNG or JPEG
//   dossier_matches  exactly buildDossier's bytes
//   js_parses        shown, never held against the entry
//
// Every fault below is checked BEFORE a submission slot is spent, and named in
// the gate's own vocabulary, so a bad run fails here with a readable reason
// instead of failing silently on the server.
//
// Local use:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//   node tools/grade.mjs     -> GRADE=<0..100>; a local re-derivation of the
//                                 gate's rows, never the sealed server scorer
//                                 (RULES.txt, "Grade locally": the scorer and
//                                 its reference data stay on the server).

import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DOSSIER_MAX_BYTES,
  DOSSIER_MAX_IMAGES,
  DossierError,
  GAME_PATH_MAX_BYTES,
  INDEX_HTML_MAX_BYTES,
  buildDossier,
} from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

/** The repository this file sits in: it holds game/ and screenshots/. */
const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** Where the entry is assembled. The grader mounts it at /output. */
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The scorer's caps, restated here so a local run refuses what the server
 * would. These exact values also shape the dossier's bytes, so they are part of
 * the entry: changing one changes the file the judge reads.
 */
const LIMITS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

/** competition.yaml, "The gate", screenshots: "3 to 4 images". */
const SHOTS_MIN = 3;
const SHOTS_MAX = LIMITS.screenshots?.max ?? 4;

/** The platform's cap on all of /output, shared by game/, screenshots/ and the dossier. */
const OUT_MAX_ENTRIES = 1000;
const OUT_MAX_BYTES = 67108864;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A fault this program found itself, one line per fault, each naming its cap. */
class HandInFault extends Error {
  readonly lines: readonly string[];
  constructor(lines: readonly string[]) {
    super(lines.join('; '));
    this.lines = lines;
  }
}

const count = (n: number): string => n.toLocaleString('en-US');

/** True when the path exists and is a directory; a missing path is ordinary here. */
function isDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Everything below `dir`, files and directories, as posix paths relative to it.
 * readdirSync's order is left to the filesystem, so callers that compare or
 * print must sort; the walk itself only needs completeness.
 */
function tree(dir: string, base = ''): string[] {
  const at = base === '' ? dir : join(dir, base);
  const names: string[] = [];
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const path = base === '' ? entry.name : `${base}/${entry.name}`;
    names.push(path);
    if (entry.isDirectory()) names.push(...tree(dir, path));
  }
  return names;
}

/** The regular files under `dir` with their sizes. A symlink is listed, never followed. */
function files(dir: string): Array<{ path: string; bytes: number }> {
  const found: Array<{ path: string; bytes: number }> = [];
  for (const path of tree(dir)) {
    const stat = lstatSync(join(dir, path));
    if (stat.isFile()) found.push({ path, bytes: stat.size });
  }
  return found;
}

/** The symlinks under `dir`, which the gate refuses: "plain files and directories only". */
function symlinks(dir: string, base = ''): string[] {
  const at = base === '' ? dir : join(dir, base);
  const links: string[] = [];
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const path = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isSymbolicLink()) links.push(path);
    else if (entry.isDirectory()) links.push(...symlinks(dir, path));
  }
  return links;
}

/**
 * The image files a browser could see, sorted by name so two runs agree and the
 * cover is fixed: the first by name. A dotfile is skipped, as the gate skips it.
 */
function images(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(join(dir, name)).isFile())
    .sort();
}

/** The first bytes of a file: enough to tell a whole PNG from a JPEG. */
function head(path: string, length = 8): Buffer {
  const bytes = Buffer.alloc(length);
  const handle = openSync(path, 'r');
  try {
    readSync(handle, bytes, 0, length, 0);
  } finally {
    closeSync(handle);
  }
  return bytes;
}

const isJpeg = (b: Buffer): boolean => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * The game_files row, checked from game/ itself: plain files, within the tree
 * caps, index.html a regular file within its own cap.
 */
function gameFaults(dir: string): string[] {
  if (!isDir(dir)) {
    return ["game/: missing, or not a directory (the game's static files, index.html at its root)"];
  }
  const faults: string[] = [];

  const links = symlinks(dir);
  if (links.length > 0) {
    const named = links.slice(0, 5).join(', ') + (links.length > 5 ? `, and ${links.length - 5} more` : '');
    faults.push(`game/: holds symlinks, which the gate refuses as not plain files: ${named}`);
  }

  const entries = tree(dir);
  const contained = files(dir);
  const maxEntries = LIMITS.game_max_files ?? Infinity;
  const maxBytes = LIMITS.game_max_bytes ?? Infinity;
  const maxPath = LIMITS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;

  if (entries.length > maxEntries) {
    faults.push(`game/: ${count(entries.length)} files and directories (max ${count(maxEntries)})`);
  }
  for (const path of entries) {
    const bytes = Buffer.byteLength(path, 'utf8');
    if (bytes > maxPath) {
      faults.push(`game/${path}: path of ${count(bytes)} UTF-8 bytes (max ${count(maxPath)})`);
    }
  }

  const bytes = contained.reduce((sum, file) => sum + file.bytes, 0);
  if (bytes > maxBytes) {
    const largest = [...contained]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 3)
      .map((file) => `game/${file.path} (${count(file.bytes)} bytes)`);
    faults.push(`game/: ${count(bytes)} bytes (max ${count(maxBytes)}); largest: ${largest.join(', ')}`);
  }

  const index = contained.find((file) => file.path === 'index.html');
  if (!index) {
    faults.push('game/index.html: missing, or not a regular file (the page a browser opens)');
  } else if (index.bytes > INDEX_HTML_MAX_BYTES) {
    faults.push(`game/index.html: ${count(index.bytes)} bytes (max ${count(INDEX_HTML_MAX_BYTES)})`);
  }
  return faults;
}

/**
 * The screenshots row, checked before buildDossier: 3 or 4 images, each a
 * regular file with a safe name, at most 256 KiB, a whole PNG or JPEG. Pixel
 * dimensions (long side <= 1280, short side >= 480) need a decoder and are
 * verified separately by tools/inspect-shots.py; this program states that rather
 * than pretend to read them.
 */
function screenshotFaults(dir: string): string[] {
  if (!isDir(dir)) {
    return ["screenshots/: missing, or not a directory (the game's screenshots, the first by name the cover)"];
  }
  const faults: string[] = [];

  const names = images(dir);
  if (names.length < SHOTS_MIN || names.length > SHOTS_MAX) {
    faults.push(
      `screenshots/: ${names.length} image file(s) (${names.join(', ') || 'none'}); ` +
        `the gate takes ${SHOTS_MIN} to ${SHOTS_MAX}, the first by name being the cover`,
    );
  }

  const maxBytes = Math.min(LIMITS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  const maxImages = Math.min(LIMITS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  for (const name of names.slice(0, maxImages + 4)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
      faults.push(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
      continue;
    }
    const path = join(dir, name);
    const bytes = lstatSync(path).size;
    if (bytes > maxBytes) {
      faults.push(`screenshots/${name}: ${count(bytes)} bytes (max ${count(maxBytes)})`);
    }
    const first = head(path);
    if (!first.equals(PNG_MAGIC) && !isJpeg(first)) {
      faults.push(`screenshots/${name}: neither a whole PNG nor a JPEG (keep shots.json at the root, not among the images)`);
    }
  }
  return faults;
}

/**
 * Empty the hand-in root, so /output holds exactly what this run writes and the
 * grader's two runs can match. Destructive, so it refuses a root that is or
 * contains this repository — compared by REAL path, since /tmp/x and
 * /private/tmp/x are one directory and a lexical check would empty the copy this
 * program is running from. A root that does not exist holds nothing to destroy.
 */
function empty(root: string): void {
  const absolute = resolve(root);
  let real: string | null = null;
  try {
    real = realpathSync.native(absolute);
  } catch {
    real = null;
  }
  if (real !== null) {
    const repo = realpathSync.native(ROOT);
    const inside = (parent: string, child: string): boolean =>
      child === parent || child.startsWith(parent === '/' ? parent : `${parent}/`);
    if (real === '/' || inside(real, repo)) {
      throw new HandInFault([
        `entry: refusing to empty ${absolute} (${real}) — it is, or contains, this repository; ` +
          "MAKEFUN_OUTPUT_DIR must name a directory of the hand-in's own",
      ]);
    }
  }
  mkdirSync(absolute, { recursive: true });
  for (const name of readdirSync(absolute)) rmSync(join(absolute, name), { recursive: true, force: true });
}

/**
 * buildDossier stops at its first refusal; measure the copied tree and report
 * every cap it is over instead, so one run names everything to fix.
 */
function dossierFaults(dir: string): string[] {
  const faults: string[] = [];

  const gameDir = join(dir, 'game');
  if (!isDir(gameDir)) {
    faults.push('dossier: game/ is missing or not a directory');
  } else {
    const entries = tree(gameDir);
    const contained = files(gameDir);
    const maxEntries = LIMITS.game_max_files ?? Infinity;
    const maxBytes = LIMITS.game_max_bytes ?? Infinity;
    const maxPath = LIMITS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;
    if (entries.length > maxEntries) {
      faults.push(`dossier cap: game/ has ${count(entries.length)} files and directories (max ${count(maxEntries)})`);
    }
    for (const path of entries) {
      const bytes = Buffer.byteLength(path, 'utf8');
      if (bytes > maxPath) {
        faults.push(`dossier cap: game/${path} is a path of ${count(bytes)} bytes (max ${count(maxPath)})`);
      }
    }
    const bytes = contained.reduce((sum, file) => sum + file.bytes, 0);
    if (bytes > maxBytes) {
      faults.push(`dossier cap: game/ files total ${count(bytes)} bytes (max ${count(maxBytes)})`);
    }
  }

  const shotsDir = join(dir, 'screenshots');
  if (!isDir(shotsDir)) {
    faults.push('dossier: screenshots/ is missing or not a directory');
  } else {
    const names = images(shotsDir);
    const maxImages = Math.min(LIMITS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
    const maxBytes = Math.min(LIMITS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
    if (names.length > maxImages) {
      faults.push(`dossier cap: screenshots/ has ${count(names.length)} files (max ${count(maxImages)}): ${names.join(', ')}`);
    }
    for (const name of names) {
      const bytes = lstatSync(join(shotsDir, name)).size;
      if (bytes > maxBytes) {
        faults.push(`dossier cap: screenshots/${name} is ${count(bytes)} bytes (max ${count(maxBytes)})`);
      }
    }
  }
  return faults;
}

/**
 * The hand-in, in the order the gate implies: refuse what would make the entry
 * invalid, empty /output, copy game/ and screenshots/, build the dossier from
 * the COPY (the tree the gate reads, not the repository it came from), then
 * confirm the platform's cap on all of /output still holds.
 */
function handIn(): void {
  const gameDir = join(ROOT, 'game');
  const shotsDir = join(ROOT, 'screenshots');

  const faults = [...gameFaults(gameDir), ...screenshotFaults(shotsDir)];
  if (faults.length > 0) throw new HandInFault(faults);

  empty(OUT);
  mkdirSync(join(OUT, 'screenshots'), { recursive: true });
  cpSync(gameDir, join(OUT, 'game'), { recursive: true });
  cpSync(shotsDir, join(OUT, 'screenshots'), { recursive: true });

  let dossier: Buffer;
  try {
    dossier = buildDossier(OUT, LIMITS);
  } catch (error) {
    if (!(error instanceof DossierError)) throw error;
    const measured = dossierFaults(OUT);
    if (measured.length === 0) measured.push(`dossier: buildDossier refused — ${error.message}`);
    throw new HandInFault(measured);
  }
  writeFileSync(join(OUT, 'dossier.json'), dossier);

  const entries = tree(OUT);
  const bytes = files(OUT).reduce((sum, file) => sum + file.bytes, 0);
  if (entries.length > OUT_MAX_ENTRIES || bytes > OUT_MAX_BYTES) {
    throw new HandInFault([
      `/output: ${count(entries.length)} files and directories and ${count(bytes)} bytes; ` +
        `the platform takes ${count(OUT_MAX_ENTRIES)} entries and ${count(OUT_MAX_BYTES)} bytes`,
    ]);
  }

  const gameFiles = files(join(OUT, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = images(join(OUT, 'screenshots'));
  const digest = createHash('sha256').update(dossier).digest('hex');

  console.log(
    `last-light: game/ ${gameFiles.length} files ${count(gameBytes)} bytes; ` +
      `screenshots/ ${shots.length} (${shots.join(', ')}); ` +
      `output ${count(entries.length)} entries ${count(bytes)} bytes; ` +
      `dossier.json ${count(dossier.length)} bytes sha256 ${digest.slice(0, 16)}`,
  );
}

try {
  handIn();
} catch (error) {
  if (error instanceof HandInFault) {
    for (const line of error.lines) console.error(line);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
