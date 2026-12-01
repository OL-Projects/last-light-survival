// Last Light — the entrypoint that hands this entry in to make.fun's
// best-survival-game-20261130-2200 bounty.
//
// Authored in this session from the competition's own spec, read from
// kit-best-survival-game-20261130-2200: competition.yaml ("What to build",
// "The gate", "The judge reads the dossier") and RULES.txt ("The gate",
// "Grade locally", "Before you submit"). The contract those files state:
//
//   * main.ts sits at the repository root and runs on Node 22.18+ with the
//     standard library only, in a fresh container with no network, a read-only
//     /bot and a writable /output, inside 10 seconds;
//   * it copies game/ and screenshots/ to /output, then writes
//     /output/dossier.json with buildDossier from vendor/makefun-game.ts —
//     the kit's own copy, unchanged — because the gate rebuilds that dossier
//     from the handed-in tree and compares the two byte for byte;
//   * the grader runs the program twice and compares the two /output trees
//     byte for byte, so the run must be deterministic: read the repository,
//     empty /output of anything left from an earlier run, copy, write exactly
//     one generated file, and print one informative line.
//
// Outside the grader MAKEFUN_OUTPUT_DIR stands in for /output:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The kit publishes no local scorer for this competition (RULES.txt, "Grade
// locally": the scorer and reference data stay on the server), so the check
// this repository ships, tools/grade.mjs, re-derives the gate's five rows from
// RULES.txt and applies the same two-runs-identical rule. It prints
// GRADE=<total> and exits non-zero when the entry would be refused.

import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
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

/** The repository root — this file's own directory, holding game/ and screenshots/. */
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

/** Where the hand-in is assembled: /output under the grader, overridable locally. */
const outRoot = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The scorer's caps, restated so a local run refuses exactly what the server
 * would: the dossier text budget, the screenshot caps and the game-tree caps
 * (tree caps in bytes, files and path length). Only the text cap shapes the
 * dossier's bytes; the rest are the gate's limits on what may be handed in.
 */
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 48 * 1024 * 1024,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

/** The gate's own floor: "screenshots/ holds 3 to 4 images" (competition.yaml). */
const SHOTS_MIN = 3;

/** The platform's cap on all of /output, shared by game/, screenshots/ and dossier.json. */
const OUTPUT_MAX_ENTRIES = 1000;
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/** A refusal raised by this program before buildDossier is consulted. */
class EntryRefusal extends Error {
  lines: string[];
  constructor(lines: string[]) {
    super(lines.join('; '));
    this.lines = lines;
  }
}

/** Every entry under `dir` (files and directories), recursively, as posix paths. */
function walkEntries(dir: string, base = ''): string[] {
  const at = base === '' ? dir : join(dir, base);
  const found: string[] = [];
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    found.push(relative);
    if (entry.isDirectory()) found.push(...walkEntries(dir, relative));
  }
  return found;
}

/** The regular files under `dir` with their sizes; a symlink is named, never followed. */
function walkFiles(dir: string): Array<{ path: string; bytes: number }> {
  const files: Array<{ path: string; bytes: number }> = [];
  for (const relative of walkEntries(dir)) {
    const stat = lstatSync(join(dir, relative));
    if (stat.isFile()) files.push({ path: relative, bytes: stat.size });
  }
  return files;
}

/**
 * The gate takes "plain files and directories only (no symlinks)"; cpSync would
 * dereference a link, so the fault is named here before the copy.
 */
function symlinksUnder(dir: string, base = ''): string[] {
  const at = base === '' ? dir : join(dir, base);
  const links: string[] = [];
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isSymbolicLink()) links.push(relative);
    else if (entry.isDirectory()) links.push(...symlinksUnder(dir, relative));
  }
  return links;
}

/** Image files a browser could be shown, by name, skipping dotfiles. */
function shotNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(join(dir, name)).isFile())
    .sort();
}

/**
 * Empty `root`, creating it when absent, so the hand-in is exactly what this
 * run writes — a file left from an earlier run would make the grader's two
 * runs disagree. Destructive, so it refuses the two roots it must never empty.
 */
function emptyOutput(root: string): void {
  const absolute = resolve(root);
  if ([resolve('/'), resolve(repoRoot)].includes(absolute)) {
    throw new EntryRefusal([
      `entry: refusing to empty ${absolute} — it is the filesystem root or this repository; ` +
        'MAKEFUN_OUTPUT_DIR must name a directory of the hand-in\'s own',
    ]);
  }
  mkdirSync(absolute, { recursive: true });
  for (const name of readdirSync(absolute)) {
    rmSync(join(absolute, name), { recursive: true, force: true });
  }
}

/**
 * Every refusal buildDossier might make of the copied tree, one line each:
 * a cap with the path over it and what was measured. It reads directory
 * listings and the first 8 bytes of each screenshot only.
 */
function refusalReport(dir: string, limits: DossierCaps): string[] {
  const found: string[] = [];
  const amount = (value: number): string => value.toLocaleString('en-US');
  const isDirectory = (path: string): boolean => {
    try {
      return lstatSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  const gameRoot = join(dir, 'game');
  if (!isDirectory(gameRoot)) {
    found.push('dossier: game/ is missing or not a directory (it holds the game\'s static files, its index.html at the root)');
  } else {
    const entries = walkEntries(gameRoot);
    const files = walkFiles(gameRoot);
    const maxFiles = limits.game_max_files ?? Infinity;
    const maxBytes = limits.game_max_bytes ?? Infinity;
    const pathMax = limits.game_path_max_bytes ?? GAME_PATH_MAX_BYTES;

    for (const path of entries) {
      if (Buffer.byteLength(path) > pathMax) {
        found.push(`dossier cap: game/${path} is a path of ${amount(Buffer.byteLength(path))} bytes (max ${amount(pathMax)})`);
      }
    }
    if (entries.length > maxFiles) {
      found.push(`dossier cap: game/ has ${amount(entries.length)} files and directories (max ${amount(maxFiles)})`);
    }
    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (totalBytes > maxBytes) {
      const largest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 3)
        .map((file) => `game/${file.path} (${amount(file.bytes)} bytes)`);
      found.push(`dossier cap: game/'s files come to ${amount(totalBytes)} bytes (max ${amount(maxBytes)}); the largest: ${largest.join(', ')}`);
    }
    const index = files.find((file) => file.path === 'index.html');
    if (!index && entries.includes('index.html')) {
      found.push('dossier: game/index.html is a directory, not the page');
    } else if (!index) {
      found.push('dossier: game/index.html is missing (the page a browser opens, at game\'s root)');
    } else if (index.bytes > INDEX_HTML_MAX_BYTES) {
      found.push(`dossier cap: game/index.html is ${amount(index.bytes)} bytes (max ${amount(INDEX_HTML_MAX_BYTES)})`);
    }
  }

  const shotsRoot = join(dir, 'screenshots');
  const maxShots = Math.min(limits.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  const maxShotBytes = Math.min(limits.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  if (!isDirectory(shotsRoot)) {
    found.push('dossier: screenshots/ is missing or not a directory (it holds the game\'s screenshots, the first by name the cover)');
  } else {
    const shots = shotNames(shotsRoot);
    if (shots.length === 0) found.push('dossier: screenshots/ holds no image (the first by name is the cover)');
    if (shots.length > maxShots) {
      found.push(`dossier cap: screenshots/ has ${amount(shots.length)} files (max ${amount(maxShots)}): ${shots.join(', ')}`);
    }
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const name of shots) {
      const path = join(shotsRoot, name);
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
        found.push(`dossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
      }
      const bytes = lstatSync(path).size;
      if (bytes > maxShotBytes) {
        found.push(`dossier cap: screenshots/${name} is ${amount(bytes)} bytes (max ${amount(maxShotBytes)})`);
      }
      const head = Buffer.alloc(8);
      const handle = openSync(path, 'r');
      try {
        readSync(handle, head, 0, 8, 0);
      } finally {
        closeSync(handle);
      }
      const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      if (!head.equals(pngMagic) && !isJpeg) {
        found.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG (keep shots.json beside the images, not among them)`);
      }
    }
  }
  return found;
}

/**
 * Assemble the hand-in the grader reads: copy first, then build the dossier
 * from the COPY — the tree the gate will read — so the two can never drift.
 */
function handIn(): void {
  const gameAt = join(repoRoot, 'game');
  const shotsAt = join(repoRoot, 'screenshots');

  const links = symlinksUnder(gameAt);
  if (links.length > 0) {
    const named = links.slice(0, 5).join(', ') + (links.length > 5 ? `, and ${links.length - 5} more` : '');
    throw new EntryRefusal([`entry: game/ holds symlinks, which the gate refuses as not plain files: ${named}`]);
  }

  const shotsInRepo = shotNames(shotsAt);
  if (shotsInRepo.length < SHOTS_MIN || shotsInRepo.length > CAPS.screenshots!.max) {
    throw new EntryRefusal([
      `entry: screenshots/ holds ${shotsInRepo.length} image file(s) (${shotsInRepo.join(', ') || 'none'}); ` +
        `the gate takes ${SHOTS_MIN} to ${CAPS.screenshots!.max}, the first by name being the cover`,
    ]);
  }

  emptyOutput(outRoot);
  mkdirSync(join(outRoot, 'screenshots'), { recursive: true });
  cpSync(gameAt, join(outRoot, 'game'), { recursive: true });
  cpSync(shotsAt, join(outRoot, 'screenshots'), { recursive: true });

  const gameFiles = walkFiles(join(outRoot, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = shotNames(join(outRoot, 'screenshots'));

  const dossier = buildDossier(outRoot, CAPS);
  writeFileSync(join(outRoot, 'dossier.json'), dossier);
  const digest = createHash('sha256').update(dossier).digest('hex');

  const outputEntries = walkEntries(outRoot);
  const outputBytes = walkFiles(outRoot).reduce((sum, file) => sum + file.bytes, 0);
  if (outputEntries.length > OUTPUT_MAX_ENTRIES || outputBytes > OUTPUT_MAX_BYTES) {
    throw new EntryRefusal([
      `entry: /output holds ${outputEntries.length} files and directories and ${outputBytes} bytes; ` +
        `the platform takes ${OUTPUT_MAX_ENTRIES} entries and ${OUTPUT_MAX_BYTES} bytes`,
    ]);
  }

  console.log(
    `last-light: game/ ${gameFiles.length} files, ${gameBytes} bytes; ` +
      `screenshots/ ${shots.length} (${shots.join(', ')}); ` +
      `output ${outputEntries.length} entries, ${outputBytes} bytes; ` +
      `dossier.json ${dossier.length} bytes sha256 ${digest.slice(0, 16)}`,
  );
}

try {
  handIn();
} catch (error) {
  if (error instanceof EntryRefusal) {
    console.error(error.lines.join('\n'));
    process.exitCode = 1;
  } else if (error instanceof DossierError) {
    // buildDossier stops at its first refusal; print every refusal instead,
    // with the cap it is over. Exit non-zero: a hand-in from this run would
    // only waste a submission slot.
    console.error(refusalReport(outRoot, CAPS).join('\n'));
    process.exitCode = 1;
  } else {
    throw error;
  }
}
