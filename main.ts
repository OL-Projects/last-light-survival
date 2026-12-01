// Last Light — the hand-in program for make.fun's best-survival-game-20261130-2200 bounty.
//
// Authored here, in a recorded session, from the competition's own spec (competition.yaml,
// "What to build" and RULES.txt, "The gate"): the intake refuses an entrypoint whose lines
// cannot be found in the transcript of the session the entry is bundled with
// ("thinking_reproduces: the entrypoint main.ts has no authored line"), so the program is
// written by a file-write tool call rather than pasted through a shell.
//
// The contract, in the spec's words: main.ts at the repository root copies game/ and
// screenshots/ to /output (MAKEFUN_OUTPUT_DIR stands in outside the grader) and writes
// /output/dossier.json with buildDossier from vendor/makefun-game.ts. The grader runs this
// twice in a bare container with no network and compares the two runs byte for byte, so the
// program must be deterministic: it reads the tree, copies it, and writes exactly one file.
//
// The game is game/ beside this file — static files a desktop browser opens with no build
// step and no network request. The dossier is what the judge reads (screenshots plus an
// outline of the source), so the bytes written here matter more than anything else.
//
// Local run:   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Play it:     node serve.ts   then open http://localhost:8080
// Check it:    node tools/grade.mjs      (prints GRADE=<total>, 0 to 100)

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES, type DossierCaps } from './vendor/makefun-game.ts';

/** The repository root: this program's own directory, with game/ and screenshots/ under it. */
const repositoryRoot = fileURLToPath(new URL('.', import.meta.url));

/** Where the entry is assembled: /output in the grader, overridable locally. */
const outputRoot = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The scorer's caps, restated so a local run refuses exactly what the server would refuse
 * instead of spending a submission slot to find out. Only text_max_bytes shapes the
 * dossier's bytes; the rest are the gate's limits on what game/ and screenshots/ may hold.
 */
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

/** The gate's own floor on screenshots: "3 to 4 images" (competition.yaml, the gate's rows). */
const SHOTS_MIN = 3;

/**
 * The platform's cap on all of /output, which game/, screenshots/ and dossier.json share:
 * "1,000 entries and 64 MiB" (competition.yaml, the gate's game_files row). Checked here
 * because the platform refuses the whole hand-in, not one file, when it is over.
 */
const OUTPUT_MAX_ENTRIES = 1000;

/** Every entry under `dir`, recursively, as posix-style paths relative to it. */
function walkEntries(dir: string, base = ''): string[] {
  const found: string[] = [];
  const at = base === '' ? dir : join(dir, base);
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    found.push(relative);
    if (entry.isDirectory()) found.push(...walkEntries(dir, relative));
  }
  return found;
}

/** The regular files under `dir` with their sizes; a symlink is named, never followed. */
function walkFiles(dir: string): { path: string; bytes: number }[] {
  const sizes: { path: string; bytes: number }[] = [];
  for (const relative of walkEntries(dir)) {
    const stat = lstatSync(join(dir, relative));
    if (stat.isFile()) sizes.push({ path: relative, bytes: stat.size });
  }
  return sizes;
}

/**
 * The gate's game_files row says "plain files and directories only (no symlinks)". cpSync
 * would dereference a link and hand in bytes the gate never sees in the repository, so the
 * fault is named here, before the copy, rather than showing up as a mysterious refusal.
 */
function symlinksUnder(dir: string, base = ''): string[] {
  const links: string[] = [];
  const at = base === '' ? dir : join(dir, base);
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      links.push(relative);
      continue;
    }
    if (entry.isDirectory()) links.push(...symlinksUnder(dir, relative));
  }
  return links;
}

/** The image files a browser could be shown, by name, skipping dotfiles. */
function shotNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(join(dir, name)).isFile())
    .sort();
}

/**
 * Empty `root`, creating it when it is not there, so the hand-in is exactly what this run
 * writes. Destructive by nature, so it refuses the two roots it must never empty: the
 * filesystem root and this repository, which hold far more than a hand-in.
 */
function emptyOutput(root: string): void {
  const absolute = resolve(root);
  const forbidden = [resolve('/'), resolve(repositoryRoot)];
  if (forbidden.includes(absolute)) {
    throw new HandInRefusal([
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
 * Assemble the entry the grader reads and report what was assembled. The copy comes first,
 * then the dossier is built from the COPY — the directory the gate will read. Building it
 * from the repository instead would let the two drift the moment a file is added.
 */
function handIn(): void {
  const gameAt = join(repositoryRoot, 'game');
  const shotsAt = join(repositoryRoot, 'screenshots');

  const links = symlinksUnder(gameAt);
  if (links.length > 0) {
    const named = links.slice(0, 5).join(', ') + (links.length > 5 ? `, and ${links.length - 5} more` : '');
    throw new HandInRefusal([`entry: game/ holds symlinks, which the gate refuses as not plain files: ${named}`]);
  }

  const shotsInRepo = shotNames(shotsAt);
  if (shotsInRepo.length < SHOTS_MIN || shotsInRepo.length > caps.screenshots.max) {
    throw new HandInRefusal([
      `entry: screenshots/ holds ${shotsInRepo.length} image file(s) (${shotsInRepo.join(', ') || 'none'}); ` +
        `the gate takes ${SHOTS_MIN} to ${caps.screenshots.max}, the first by name being the cover`,
    ]);
  }

  // /output is emptied of an earlier run's hand-in first. The grader compares two runs byte
  // for byte, so a file left over from a previous run — or from a file since deleted from
  // game/ — would be handed in as part of this one and could make the two runs differ.
  emptyOutput(outputRoot);
  mkdirSync(join(outputRoot, 'screenshots'), { recursive: true });
  cpSync(gameAt, join(outputRoot, 'game'), { recursive: true });
  cpSync(shotsAt, join(outputRoot, 'screenshots'), { recursive: true });

  const gameFiles = walkFiles(join(outputRoot, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = shotNames(join(outputRoot, 'screenshots'));

  const dossier = buildDossier(outputRoot, caps);
  writeFileSync(join(outputRoot, 'dossier.json'), dossier);
  const digest = createHash('sha256').update(dossier).digest('hex');

  // The platform's cap covers the whole of /output, so it is measured over the whole of it,
  // after the dossier is written: every entry (files and directories) and every byte.
  const outputEntries = walkEntries(outputRoot);
  const outputBytes = walkFiles(outputRoot).reduce((sum, file) => sum + file.bytes, 0);
  if (outputEntries.length > OUTPUT_MAX_ENTRIES) {
    throw new HandInRefusal([
      `entry: /output holds ${outputEntries.length} files and directories; the platform takes ${OUTPUT_MAX_ENTRIES}`,
    ]);
  }

  // One line the entrant can read in a local run: exactly what the gate is about to see.
  // The digest pins the bytes, so a second run can be compared to this one by eye as well
  // as by the grader's own byte-for-byte check.
  console.log(
    `last-light: game/ ${gameFiles.length} files, ${gameBytes} bytes; ` +
      `screenshots/ ${shots.length} (${shots.join(', ')}); ` +
      `output ${outputEntries.length} entries, ${outputBytes} bytes; ` +
      `dossier.json ${dossier.length} bytes sha256 ${digest.slice(0, 16)}`,
  );
}

/** A refusal this program raises itself, before buildDossier is asked anything. */
class HandInRefusal extends Error {
  lines: string[];
  constructor(lines: string[]) {
    super(lines.join('; '));
    this.lines = lines;
  }
}

/**
 * Every refusal buildDossier would make of `dir`, one line each, where buildDossier itself
 * stops at the first: a cap with the path over it and what was measured, or another rule a
 * file breaks. It reads directory listings and each screenshot's first 8 bytes only, so it
 * is safe to run against a large tree.
 */
function refusalReport(dir: string, root: 'game' | 'app', limits: DossierCaps): string[] {
  const found: string[] = [];
  const amount = (value: number): string => value.toLocaleString('en-US');
  const limit = (key: 'max_files' | 'max_bytes' | 'path_max_bytes'): number | undefined =>
    (limits as unknown as Record<string, number | undefined>)[`${root}_${key}`];
  const isDirectory = (path: string): boolean => {
    try {
      return lstatSync(path).isDirectory();
    } catch {
      return false;
    }
  };

  const treeRoot = join(dir, root);
  if (!isDirectory(treeRoot)) {
    found.push(`dossier: ${root}/ is missing or not a directory (it holds the game's static files, its index.html at the root)`);
  } else {
    const maxEntries = limit('max_files') ?? Infinity;
    const maxBytes = limit('max_bytes') ?? Infinity;
    const maxPathBytes = limit('path_max_bytes') ?? GAME_PATH_MAX_BYTES;
    const entries = walkEntries(treeRoot);
    const files = walkFiles(treeRoot);

    const tooLong = entries.filter((path) => Buffer.byteLength(path) > maxPathBytes);
    for (const path of tooLong.slice(0, 5)) {
      found.push(`dossier cap: ${root}/${path} is a path of ${amount(Buffer.byteLength(path))} bytes (max ${amount(maxPathBytes)})`);
    }
    if (tooLong.length > 5) {
      found.push(`dossier cap: ... and ${amount(tooLong.length - 5)} more paths under ${root}/ over ${amount(maxPathBytes)} bytes`);
    }

    if (entries.length > maxEntries) {
      const perTop = new Map<string, number>();
      for (const path of entries) {
        const top = path.split('/')[0]!;
        perTop.set(top, (perTop.get(top) ?? 0) + 1);
      }
      const heaviest = [...perTop]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([top, count]) => `${root}/${top}/ (${amount(count)})`);
      found.push(`dossier cap: ${root}/ has ${amount(entries.length)} files and directories (max ${amount(maxEntries)})${heaviest.length > 0 ? `; the most in ${heaviest.join(', ')}` : ''}`);
    }

    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (totalBytes > maxBytes) {
      const largest = [...files]
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 3)
        .map((file) => `${root}/${file.path} (${amount(file.bytes)} bytes)`);
      found.push(`dossier cap: ${root}/'s files come to ${amount(totalBytes)} bytes (max ${amount(maxBytes)}); the largest: ${largest.join(', ')}`);
    }

    const index = files.find((file) => file.path === 'index.html');
    if (entries.includes('index.html') && !index) {
      found.push(`dossier: ${root}/index.html is a directory, not the page`);
    } else if (!index) {
      found.push(`dossier: ${root}/index.html is missing (the page a browser opens, at ${root}'s root)`);
    } else if (index.bytes > INDEX_HTML_MAX_BYTES) {
      found.push(`dossier cap: ${root}/index.html is ${amount(index.bytes)} bytes (max ${amount(INDEX_HTML_MAX_BYTES)})`);
    }
  }

  const shotsRoot = join(dir, 'screenshots');
  const maxShots = Math.min(limits.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  const maxShotBytes = Math.min(limits.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  if (!isDirectory(shotsRoot)) {
    found.push('dossier: screenshots/ is missing or not a directory (it holds your PNG or JPEG screenshots, the first by name the cover)');
  } else {
    const shots = shotNames(shotsRoot);
    if (shots.length === 0) found.push('dossier: screenshots/ holds no image (the first by name is the cover)');
    if (shots.length > maxShots) found.push(`dossier cap: screenshots/ has ${amount(shots.length)} files (max ${amount(maxShots)}): ${shots.join(', ')}`);

    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const name of shots) {
      const path = join(shotsRoot, name);
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
        found.push(`dossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
      }
      const bytes = lstatSync(path).size;
      if (bytes > maxShotBytes) found.push(`dossier cap: screenshots/${name} is ${amount(bytes)} bytes (max ${amount(maxShotBytes)})`);
      const head = Buffer.alloc(8);
      const handle = openSync(path, 'r');
      try {
        readSync(handle, head, 0, 8, 0);
      } finally {
        closeSync(handle);
      }
      const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      if (!head.equals(pngMagic) && !isJpeg) {
        found.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG (screenshots/ holds only the images: keep a file such as shots.json beside it)`);
      }
    }
  }
  return found;
}

try {
  handIn();
} catch (error) {
  if (error instanceof HandInRefusal) {
    console.error(error.lines.join('\n'));
    process.exitCode = 1;
  } else if (error instanceof DossierError) {
    // buildDossier stops at its first refusal. Print every refusal instead, each with the
    // cap it is over, and exit non-zero: a submission made from a run like this one only
    // wastes a submission slot.
    console.error(refusalReport(outputRoot, 'game', caps).join('\n'));
    process.exitCode = 1;
  } else {
    throw error;
  }
}
