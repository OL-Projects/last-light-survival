// Last Light — the hand-in program for make.fun's best-survival-game-20261130-2200.
//
// Authored in this session (mission m-66daae862c00, 2026-12-01) from the kit's own words, read out
// of artifacts/kit-best-survival-game-20261130-2200 before a line of this file was written:
//
//   RULES.txt         "The gate" (its five rows, and which of them decide validity),
//                     "The dossier: what the judge reads", "Grade locally", "Before you submit"
//   competition.yaml  "The task", "Deliverables", "The gate", the requirements block
//
// What those words require of this file, and nothing else:
//
//   * main.ts sits at the repository root, runs on Node 22 (which executes this TypeScript as
//     written) and uses only the standard library and the vendored kit — the grading sandbox has
//     no network.
//   * It assembles /output: game/ and screenshots/ copied in, and dossier.json written by
//     buildDossier from vendor/makefun-game.ts, the kit's unchanged copy. The gate rebuilds the
//     dossier from the handed-in tree and compares bytes (row dossier_matches), so the dossier
//     must be built from the COPY under /output, never from the repository it came from.
//   * The grader runs the program twice and requires the two /output trees to be equal, so no run
//     may depend on a clock, on readdir order, or on anything a previous run left behind: the
//     hand-in root is emptied first, and every list that is compared or printed is sorted.
//   * Every fault is found before a submission slot is spent, and named in the gate's vocabulary.
//
// The gate's five rows, of which the first four decide validity:
//
//   game_files       plain files and directories only (no symlinks), at most 993 entries and
//                    48 MiB together, every path at most 1,000 UTF-8 bytes, game/index.html a
//                    regular file of at most 1 MiB
//   references       nothing loaded from outside game/ or a data: URI — the gate reads the source
//                    for this; this program does not re-derive it, it simply never creates such a
//                    reference, and the game's own files are what the gate reads
//   screenshots      3 or 4 images, names of letters/digits/._-, at most 256 KiB each, each a
//                    whole PNG or JPEG
//   dossier_matches  dossier.json byte for byte what buildDossier writes
//   js_parses        shown and never decisive (weight 0)
//
// The platform caps /output as a whole at 1,000 entries and 64 MiB, shared by game/, screenshots/
// and the dossier, so that is checked last, on the finished tree.
//
// Local use, exactly as RULES.txt "Before you submit" gives it:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//   node tools/grade.mjs        -> a local re-derivation of the five rows, GRADE=<0..100>
//                                  (RULES.txt "Grade locally": the sealed scorer and its
//                                  reference data stay on the server, so this is never the
//                                  server's verdict — it only refuses what would be invalid)

import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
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

/** The repository holding game/ and screenshots/: the directory this file sits in. */
const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** Where the hand-in is assembled. The grader mounts its scratch directory here as /output. */
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The scorer's caps, restated in the competition's own numbers (RULES.txt "The gate"). They also
 * shape the dossier's bytes, so each is part of the entry: changing one changes the file the judge
 * reads and the gate would refuse the hand-in.
 */
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

/** Screenshots: "3 to 4 images" — the floor is the rules', the ceiling buildDossier's tightest. */
const SHOTS_MIN = 3;
const SHOTS_MAX = Math.min(CAPS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);

/** The platform's cap on the whole of /output, which game/, screenshots/ and the dossier share. */
const OUT_MAX_ENTRIES = 1000;
const OUT_MAX_BYTES = 67108864;

/** A whole PNG's first eight bytes; a JPEG's first three are checked separately. */
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A fault found by this program, one line each, every line naming the cap it broke. */
class HandInFault extends Error {
  readonly lines: readonly string[];
  constructor(lines: readonly string[]) {
    super(lines.join('; '));
    this.lines = lines;
  }
}

const count = (n: number): string => n.toLocaleString('en-US');

/** True when the path exists and is a directory; a missing path is ordinary, not a crash. */
function isDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The names directly under `at`, or none when it cannot be read. */
function namesIn(at: string): string[] {
  try {
    return readdirSync(at);
  } catch {
    return [];
  }
}

/**
 * Everything below `dir`, files and directories, as posix paths relative to it. readdir order is
 * the filesystem's, so callers that compare or print must sort; the walk itself needs only
 * completeness.
 */
function walk(dir: string, base = ''): string[] {
  const found: string[] = [];
  for (const name of namesIn(base === '' ? dir : join(dir, base))) {
    const path = base === '' ? name : `${base}/${name}`;
    found.push(path);
    if (isDir(join(dir, path))) found.push(...walk(dir, path));
  }
  return found;
}

/** The regular files under `dir` with their sizes. A symlink is listed by walk, never followed. */
function regularFiles(dir: string): Array<{ path: string; bytes: number }> {
  const found: Array<{ path: string; bytes: number }> = [];
  for (const path of walk(dir)) {
    const stat = lstatSync(join(dir, path));
    if (stat.isFile()) found.push({ path, bytes: stat.size });
  }
  return found;
}

/** The symlinks under `dir`: the gate takes "plain files and directories only". */
function symlinksIn(dir: string, base = ''): string[] {
  const found: string[] = [];
  for (const name of namesIn(base === '' ? dir : join(dir, base))) {
    const path = base === '' ? name : `${base}/${name}`;
    const stat = lstatSync(join(dir, path));
    if (stat.isSymbolicLink()) found.push(path);
    else if (stat.isDirectory()) found.push(...symlinksIn(dir, path));
  }
  return found;
}

/** The image files the gate counts: dotfiles skipped, sorted so two runs agree on the cover. */
function images(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return namesIn(dir)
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
 * Row game_files, measured on game/ itself: no symlinks, within the tree caps, index.html a
 * regular file within its own cap. Every fault is collected, not just the first.
 */
function gameFaults(dir: string): string[] {
  if (!isDir(dir)) {
    return ["game/: missing, or not a directory (the game's static files, index.html at its root)"];
  }
  const faults: string[] = [];

  const links = symlinksIn(dir);
  if (links.length > 0) {
    const named = links.slice(0, 5).join(', ') + (links.length > 5 ? `, and ${links.length - 5} more` : '');
    faults.push(`game/: holds symlinks, which the gate refuses as not plain files: ${named}`);
  }

  const entries = walk(dir);
  const contained = regularFiles(dir);
  const maxEntries = CAPS.game_max_files ?? Infinity;
  const maxBytes = CAPS.game_max_bytes ?? Infinity;
  const maxPath = CAPS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;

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
 * Row screenshots, measured before buildDossier: 3 or 4 images, each a regular file with a safe
 * name, at most 256 KiB, a whole PNG or JPEG. White-box pixel bounds (long side <= 1280, short
 * side >= 480) need a decoder; tools/inspect-shots.py reads them separately, and this file says
 * so rather than pretend to have read them.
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

  const maxBytes = Math.min(CAPS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  const maxImages = Math.min(CAPS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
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
 * Empty the hand-in root so /output holds exactly what this run writes and the grader's two runs
 * can match. Destructive, so it refuses a root that is or contains this repository — compared by
 * REAL path, because /tmp/x and /private/tmp/x are one directory and a lexical check would empty
 * the copy this program is running from. A root that does not exist holds nothing to destroy.
 */
function emptyHandInRoot(root: string): void {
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
  for (const name of namesIn(absolute)) rmSync(join(absolute, name), { recursive: true, force: true });
}

/**
 * buildDossier stops at its first refusal; measure the copied tree and report every cap it is over
 * instead, so one run names everything worth fixing.
 */
function dossierCapFaults(dir: string): string[] {
  const faults: string[] = [];

  const gameDir = join(dir, 'game');
  if (!isDir(gameDir)) {
    faults.push('dossier: game/ is missing or not a directory');
  } else {
    const entries = walk(gameDir);
    const contained = regularFiles(gameDir);
    const maxEntries = CAPS.game_max_files ?? Infinity;
    const maxBytes = CAPS.game_max_bytes ?? Infinity;
    const maxPath = CAPS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;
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
    const maxImages = Math.min(CAPS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
    const maxBytes = Math.min(CAPS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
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
 * The hand-in, in the order the gate implies: refuse what would make the entry invalid, empty
 * /output, copy game/ and screenshots/, build the dossier from the COPY (the tree the gate reads,
 * not the repository it came from), then confirm the platform's cap on all of /output still holds.
 */
function handIn(): void {
  const gameDir = join(ROOT, 'game');
  const shotsDir = join(ROOT, 'screenshots');

  const faults = [...gameFaults(gameDir), ...screenshotFaults(shotsDir)];
  if (faults.length > 0) throw new HandInFault(faults);

  emptyHandInRoot(OUT);
  mkdirSync(join(OUT, 'screenshots'), { recursive: true });
  cpSync(gameDir, join(OUT, 'game'), { recursive: true });
  cpSync(shotsDir, join(OUT, 'screenshots'), { recursive: true });

  let dossier: Uint8Array;
  try {
    dossier = buildDossier(OUT, CAPS);
  } catch (error) {
    if (!(error instanceof DossierError)) throw error;
    const measured = dossierCapFaults(OUT);
    if (measured.length === 0) measured.push(`dossier: buildDossier refused — ${error.message}`);
    throw new HandInFault(measured);
  }
  writeFileSync(join(OUT, 'dossier.json'), dossier);

  const entries = walk(OUT);
  const bytes = regularFiles(OUT).reduce((sum, file) => sum + file.bytes, 0);
  if (entries.length > OUT_MAX_ENTRIES || bytes > OUT_MAX_BYTES) {
    throw new HandInFault([
      `/output: ${count(entries.length)} files and directories and ${count(bytes)} bytes; ` +
        `the platform takes ${count(OUT_MAX_ENTRIES)} entries and ${count(OUT_MAX_BYTES)} bytes`,
    ]);
  }

  const gameFiles = regularFiles(join(OUT, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = images(join(OUT, 'screenshots'));
  const digest = createHash('sha256').update(Buffer.from(dossier)).digest('hex');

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
