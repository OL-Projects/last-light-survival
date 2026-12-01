// Last Light — the hand-in program for make.fun's
// best-survival-game-20261130-2200 bounty.
//
// Authored here, in this session (mission m-66daae862c00 resumed on
// 2026-12-01), from the competition's own spec as it was read from
// kit-best-survival-game-20261130-2200:
//
//   competition.yaml  "The task", "The gate", "The dossier: what the judge reads"
//   RULES.txt         "The gate", "Grade locally", "Before you submit"
//
// What those files require of this program, restated as the contract it keeps:
//
//   1. main.ts is the entrypoint at the repository root and runs under Node 22
//      (Node executes its TypeScript as-is from 22.18), standard library only,
//      in a container with no network, /bot read-only and /output writable,
//      inside ten seconds.
//   2. It copies game/ and screenshots/ into /output and writes exactly one
//      generated file, /output/dossier.json, with buildDossier from
//      vendor/makefun-game.ts — the kit's copy, unchanged — because the gate
//      rebuilds that dossier from the handed-in tree and compares the two byte
//      for byte.
//   3. The grader runs the program twice and compares the two /output trees
//      byte for byte, so every run must be identical: no clocks, no ordering
//      left to the filesystem, no residue from an earlier run.
//
// Outside the grader MAKEFUN_OUTPUT_DIR stands in for /output:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The kit publishes no local scorer for this competition (`RULES.txt`,
// "Grade locally": the scorer and reference data stay on the server), so the
// check this repository ships — tools/grade.mjs — re-derives the gate's five
// rows from the rules' own words, runs this program twice, and prints
// GRADE=<total>. It is a re-derivation, never the sealed server verdict.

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
  type DossierCaps,
} from './vendor/makefun-game.ts';

/** This file's directory: the repository root that holds game/ and screenshots/. */
const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));

/** The hand-in root: /output under the grader, overridable for a local run. */
const OUT_ROOT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** The scorer's caps, restated so a local run refuses what the server would. */
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 48 * 1024 * 1024,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

/** "screenshots/ holds 3 to 4 images" (competition.yaml, "The gate", screenshots). */
const SHOTS_MIN = 3;
const SHOTS_MAX = CAPS.screenshots!.max;

/** The platform's cap on all of /output, shared by game/, screenshots/ and the dossier. */
const OUTPUT_MAX_ENTRIES = 1000;
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/** A refusal this program makes before buildDossier is consulted. */
class Refusal extends Error {
  readonly lines: readonly string[];
  constructor(lines: readonly string[]) {
    super(lines.join('; '));
    this.lines = lines;
  }
}

const amount = (value: number): string => value.toLocaleString('en-US');

/** True when `path` exists and is a directory; a missing path is not an error here. */
function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Every entry under `dir` (files and directories), recursively, as posix paths. */
function walkEntries(dir: string, base = ''): string[] {
  const here = base === '' ? dir : join(dir, base);
  const out: string[] = [];
  for (const entry of readdirSync(here, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    out.push(relative);
    if (entry.isDirectory()) out.push(...walkEntries(dir, relative));
  }
  return out;
}

/** The regular files under `dir` with their sizes; a symlink is never followed. */
function walkFiles(dir: string): Array<{ path: string; bytes: number }> {
  const files: Array<{ path: string; bytes: number }> = [];
  for (const relative of walkEntries(dir)) {
    const stat = lstatSync(join(dir, relative));
    if (stat.isFile()) files.push({ path: relative, bytes: stat.size });
  }
  return files;
}

/**
 * The gate takes "plain files and directories only (no symlinks)" and cpSync
 * would dereference a link, so every link is named before the copy.
 */
function symlinksUnder(dir: string, base = ''): string[] {
  const here = base === '' ? dir : join(dir, base);
  const links: string[] = [];
  for (const entry of readdirSync(here, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isSymbolicLink()) links.push(relative);
    else if (entry.isDirectory()) links.push(...symlinksUnder(dir, relative));
  }
  return links;
}

/**
 * The image files a browser could be shown, by name, dotfiles skipped and the
 * order fixed by sort so two runs can never disagree. The first by name is the
 * dossier's cover.
 */
function shotNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(join(dir, name)).isFile())
    .sort();
}

/**
 * The first bytes of a file, used to tell a JPEG from a PNG without decoding
 * either. A file with nothing in it matches neither.
 */
function magicBytes(path: string, length = 8): Buffer {
  const head = Buffer.alloc(length);
  const handle = openSync(path, 'r');
  try {
    readSync(handle, head, 0, length, 0);
  } finally {
    closeSync(handle);
  }
  return head;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isJpeg(head: Buffer): boolean {
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
}

/**
 * Check game/ against the gate's game_files row before buildDossier ever looks
 * at it: plain files only, within the tree caps, with index.html a regular file
 * within its own cap. Returns one line per fault, none when the row passes.
 */
function gameFaults(gameDir: string): string[] {
  const faults: string[] = [];
  if (!isDirectory(gameDir)) {
    return ['game/: missing, or not a directory (it holds the game\'s static files, index.html at its root)'];
  }

  const links = symlinksUnder(gameDir);
  if (links.length > 0) {
    const shown = links.slice(0, 5).join(', ');
    const more = links.length > 5 ? `, and ${links.length - 5} more` : '';
    faults.push(`game/: holds symlinks, which the gate refuses as not plain files: ${shown}${more}`);
  }

  const entries = walkEntries(gameDir);
  const files = walkFiles(gameDir);
  const maxEntries = CAPS.game_max_files ?? Infinity;
  const maxBytes = CAPS.game_max_bytes ?? Infinity;
  const maxPath = CAPS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;

  if (entries.length > maxEntries) {
    faults.push(`game/: ${amount(entries.length)} files and directories (max ${amount(maxEntries)})`);
  }
  for (const path of entries) {
    const bytes = Buffer.byteLength(path, 'utf8');
    if (bytes > maxPath) {
      faults.push(`game/${path}: path of ${amount(bytes)} UTF-8 bytes (max ${amount(maxPath)})`);
    }
  }

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > maxBytes) {
    const largest = [...files]
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, 3)
      .map((file) => `game/${file.path} (${amount(file.bytes)} bytes)`);
    faults.push(
      `game/: files total ${amount(totalBytes)} bytes (max ${amount(maxBytes)}); largest: ${largest.join(', ')}`,
    );
  }

  const index = files.find((file) => file.path === 'index.html');
  if (!index) {
    faults.push('game/index.html: missing, or not a regular file (the page a browser opens)');
  } else if (index.bytes > INDEX_HTML_MAX_BYTES) {
    faults.push(`game/index.html: ${amount(index.bytes)} bytes (max ${amount(INDEX_HTML_MAX_BYTES)})`);
  }
  return faults;
}

/**
 * Check screenshots/ against the gate's screenshots row: 3 to 4 images, each a
 * regular file with a safe name, at most 256 KiB, a whole PNG or JPEG. The
 * image dimensions are the one thing this program cannot read without a
 * decoder; the repository's tools/inspect-shots.py checks those against the
 * 1280-by-480 rule separately.
 */
function screenshotFaults(shotsDir: string): string[] {
  const faults: string[] = [];
  if (!isDirectory(shotsDir)) {
    return ['screenshots/: missing, or not a directory (holds the game\'s screenshots, the first by name the cover)'];
  }

  const names = shotNames(shotsDir);
  if (names.length < SHOTS_MIN || names.length > SHOTS_MAX) {
    faults.push(
      `screenshots/: ${names.length} image file(s) (${names.join(', ') || 'none'}); ` +
        `the gate takes ${SHOTS_MIN} to ${SHOTS_MAX}, the first by name being the cover`,
    );
  }

  const maxBytes = Math.min(CAPS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  const maxImages = Math.min(CAPS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  for (const name of names.slice(0, maxImages + 4)) {
    const path = join(shotsDir, name);
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
      faults.push(
        `screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`,
      );
      continue;
    }
    const bytes = lstatSync(path).size;
    if (bytes > maxBytes) {
      faults.push(`screenshots/${name}: ${amount(bytes)} bytes (max ${amount(maxBytes)})`);
    }
    const head = magicBytes(path);
    if (!head.equals(PNG_MAGIC) && !isJpeg(head)) {
      faults.push(`screenshots/${name}: neither a whole PNG nor a JPEG (keep shots.json at the root, not among the images)`);
    }
  }
  return faults;
}

/**
 * Empty the hand-in root so it holds exactly what this run writes — residue
 * from an earlier run is what makes the grader's two runs disagree. This is
 * destructive, so it first refuses any root that is, or holds, this repository:
 * compared by REAL path, because `/tmp/x` and `/private/tmp/x` are one directory
 * and a lexical comparison would empty the copy the program is running from.
 * A root that does not exist yet holds nothing, so creating it cannot destroy.
 */
function emptyOutput(root: string): void {
  const absolute = resolve(root);
  const real = (() => {
    try {
      return realpathSync.native(absolute);
    } catch {
      return null;
    }
  })();
  if (real !== null) {
    const repoReal = realpathSync.native(REPO_ROOT);
    const holds = (parent: string, child: string): boolean =>
      child === parent || child.startsWith(parent === '/' ? parent : `${parent}/`);
    if (real === '/' || holds(real, repoReal)) {
      throw new Refusal([
        `entry: refusing to empty ${absolute} (${real}) — it is, or contains, this repository; ` +
          'MAKEFUN_OUTPUT_DIR must name a directory of the hand-in\'s own',
      ]);
    }
  }
  mkdirSync(absolute, { recursive: true });
  for (const name of readdirSync(absolute)) {
    rmSync(join(absolute, name), { recursive: true, force: true });
  }
}

/**
 * Turn a buildDossier refusal into the gate's own words, one line per cap that
 * is over, by measuring the copied tree the way the gate would. This runs only
 * after a DossierError, so its cost is paid once, on the failing path.
 */
function dossierFaults(treeDir: string): string[] {
  const found: string[] = [];
  const gameDir = join(treeDir, 'game');
  const shotsDir = join(treeDir, 'screenshots');

  if (!isDirectory(gameDir)) {
    found.push('dossier: game/ is missing or not a directory');
  } else {
    const entries = walkEntries(gameDir);
    const files = walkFiles(gameDir);
    const maxEntries = CAPS.game_max_files ?? Infinity;
    const maxBytes = CAPS.game_max_bytes ?? Infinity;
    const maxPath = CAPS.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;
    if (entries.length > maxEntries) {
      found.push(`dossier cap: game/ has ${amount(entries.length)} files and directories (max ${amount(maxEntries)})`);
    }
    for (const path of entries) {
      const bytes = Buffer.byteLength(path, 'utf8');
      if (bytes > maxPath) {
        found.push(`dossier cap: game/${path} is a path of ${amount(bytes)} bytes (max ${amount(maxPath)})`);
      }
    }
    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (totalBytes > maxBytes) {
      found.push(`dossier cap: game/ files total ${amount(totalBytes)} bytes (max ${amount(maxBytes)})`);
    }
  }

  if (!isDirectory(shotsDir)) {
    found.push('dossier: screenshots/ is missing or not a directory');
  } else {
    const names = shotNames(shotsDir);
    const maxImages = Math.min(CAPS.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
    const maxBytes = Math.min(CAPS.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
    if (names.length > maxImages) {
      found.push(`dossier cap: screenshots/ has ${amount(names.length)} files (max ${amount(maxImages)}): ${names.join(', ')}`);
    }
    for (const name of names) {
      const bytes = lstatSync(join(shotsDir, name)).size;
      if (bytes > maxBytes) {
        found.push(`dossier cap: screenshots/${name} is ${amount(bytes)} bytes (max ${amount(maxBytes)})`);
      }
    }
  }
  return found;
}

/**
 * The hand-in itself, in the order the gate implies: refuse what would make an
 * invalid entry, empty the output, copy, build the dossier from the copy (the
 * tree the gate will actually read), then confirm the platform's caps hold.
 */
function handIn(): void {
  const gameDir = join(REPO_ROOT, 'game');
  const shotsDir = join(REPO_ROOT, 'screenshots');

  const faults = [...gameFaults(gameDir), ...screenshotFaults(shotsDir)];
  if (faults.length > 0) {
    throw new Refusal(faults);
  }

  emptyOutput(OUT_ROOT);
  mkdirSync(join(OUT_ROOT, 'screenshots'), { recursive: true });
  cpSync(gameDir, join(OUT_ROOT, 'game'), { recursive: true });
  cpSync(shotsDir, join(OUT_ROOT, 'screenshots'), { recursive: true });

  let dossier: Buffer;
  try {
    dossier = buildDossier(OUT_ROOT, CAPS);
  } catch (error) {
    if (error instanceof DossierError) {
      const measured = dossierFaults(OUT_ROOT);
      // A DossierError always names its limit; keep that line even when the
      // measurement above finds nothing, so a refusal is never silent.
      if (measured.length === 0) measured.push(`dossier: buildDossier refused — ${error.message}`);
      throw new Refusal(measured);
    }
    throw error;
  }
  writeFileSync(join(OUT_ROOT, 'dossier.json'), dossier);

  const outputEntries = walkEntries(OUT_ROOT);
  const outputBytes = walkFiles(OUT_ROOT).reduce((sum, file) => sum + file.bytes, 0);
  if (outputEntries.length > OUTPUT_MAX_ENTRIES || outputBytes > OUTPUT_MAX_BYTES) {
    throw new Refusal([
      `/output: ${amount(outputEntries.length)} files and directories and ${amount(outputBytes)} bytes; ` +
        `the platform takes ${amount(OUTPUT_MAX_ENTRIES)} entries and ${amount(OUTPUT_MAX_BYTES)} bytes`,
    ]);
  }

  const gameFiles = walkFiles(join(OUT_ROOT, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = shotNames(join(OUT_ROOT, 'screenshots'));
  const digest = createHash('sha256').update(dossier).digest('hex');

  console.log(
    `last-light: game/ ${gameFiles.length} files ${amount(gameBytes)} bytes; ` +
      `screenshots/ ${shots.length} (${shots.join(', ')}); ` +
      `output ${amount(outputEntries.length)} entries ${amount(outputBytes)} bytes; ` +
      `dossier.json ${amount(dossier.length)} bytes sha256 ${digest.slice(0, 16)}`,
  );
}

try {
  handIn();
} catch (error) {
  if (error instanceof Refusal) {
    for (const line of error.lines) console.error(line);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
