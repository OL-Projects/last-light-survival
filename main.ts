// Last Light — the hand-in program for best-survival-game-20261130-2200.
//
// What it does, in the order the gate reads it (RULES.txt, "The task" and "The gate"):
//   1. measure game/ against the game_files row before anything is copied: plain files and
//      directories only (no symlinks), at most 993 entries and 48 MiB, every path at most
//      1,000 UTF-8 bytes, index.html a regular file of at most 1 MiB;
//   2. measure screenshots/ against the screenshots row: 3 or 4 plainly named regular files of
//      at most 256 KiB, each a whole PNG or JPEG whose long side is at most 1280 and whose short
//      side is at least 480. The format and the dimensions are read from the file's own bytes,
//      never trusted from the name — a frame header that a cut-off file still carries would pass
//      the gate's own row and show the judge a broken render, so a file with no end-of-image
//      marker is refused here;
//   3. refuse an output root that is, or contains, this repository. The root is cleared before
//      it is filled, so this guard is checked against REAL paths (a symlinked alias or a parent
//      directory would otherwise delete the entry) and it runs before the first unlink;
//   4. clear the root, copy game/ and screenshots/ into it;
//   5. write dossier.json with the kit's own buildDossier, run on the copy that is handed in;
//   6. re-measure the root under the platform cap the whole of /output shares (1,000 entries,
//      64 MiB) so a hand-in that would overflow is refused here, not at the gate.
//
// Usage (RULES.txt, "The task"):   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Under the grader MAKEFUN_OUTPUT_DIR is unset and the root is /output.
// Exit 0 on a written hand-in; 1 on a refusal, with the row's own reason named; 2 on a fault.

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DossierError, buildDossier } from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

/** The repository this program sits in — the source of game/, screenshots/ and vendor/. */
const REPO = dirname(fileURLToPath(import.meta.url));

/** The gate's caps, read from RULES.txt "The gate" and competition.yaml's gate rows. */
const CAPS: DossierCaps = {
  text_max_bytes: 163_840,
  screenshots: { max: 4, max_bytes: 262_144 },
  game_max_files: 993,
  game_max_bytes: 48 * 1024 * 1024,
  game_path_max_bytes: 1_000,
};

/** game/index.html's own ceiling, one MiB, from the game_files row. */
const INDEX_HTML_MAX_BYTES = 1024 * 1024;
/** The screenshots row's floor, ceiling, file cap and pixel box. */
const SHOTS_MIN = 3;
const SHOTS_MAX = 4;
const SHOT_MAX_BYTES = 262_144;
const SHOT_LONG_SIDE_MAX = 1_280;
const SHOT_SHORT_SIDE_MIN = 480;
/** The platform cap the whole of /output shares: 1,000 entries and 64 MiB. */
const OUTPUT_MAX_ENTRIES = 1_000;
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
/** dossier_matches: dossier.json is at most 1.5 MiB. */
const DOSSIER_MAX_BYTES = 1.5 * 1024 * 1024;
/** A screenshot's name: letters, digits and . _ -, 1 to 128 characters, not starting with . or -. */
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** A refusal the gate itself would make — printed with its row's reason, exit 1. */
class Refusal extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'Refusal';
    this.reason = reason;
  }
}

/** Stop with the reason the gate would give. */
function refuse(reason: string): never {
  throw new Refusal(reason);
}

/** Bytes as a short human figure, for the report only. */
function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MiB` : `${(bytes / 1024).toFixed(1)} KiB`;
}

/** One path under a tree, relative to it, in POSIX form. */
interface Walked {
  /** Files, relative, in code-unit path order (the walk sorts each directory). */
  files: { path: string; bytes: number }[];
  /** Directory paths, relative; the root itself is not listed. */
  dirs: string[];
  /** Paths that are neither a plain file nor a directory. */
  odd: string[];
}

/**
 * Walk a directory without following a symlink: every entry is lstat'ed, so a link is reported
 * as odd instead of being read through, and the size counted is the file's own.
 */
function walk(root: string): Walked {
  const out: Walked = { files: [], dirs: [], odd: [] };
  const visit = (dir: string, prefix: string): void => {
    const names = readdirSync(dir).sort();
    for (const name of names) {
      const full = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        out.odd.push(rel);
      } else if (stat.isDirectory()) {
        out.dirs.push(rel);
        visit(full, rel);
      } else if (stat.isFile()) {
        out.files.push({ path: rel, bytes: stat.size });
      } else {
        out.odd.push(rel);
      }
    }
  };
  visit(root, '');
  return out;
}

/** The UTF-8 byte length of a path, which is what the gate's 1,000-byte row counts. */
function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** Measure game/ against the game_files row; return what was measured. */
function measureGame(): { entries: number; bytes: number; files: number } {
  const gameDir = join(REPO, 'game');
  if (!existsSync(gameDir)) refuse('game/: no such directory — the entry hands in the game under game/');
  const gameStat = lstatSync(gameDir);
  if (!gameStat.isDirectory()) refuse('game/: not a directory');
  const tree = walk(gameDir);
  if (tree.odd.length > 0) {
    refuse(`game/: holds ${tree.odd.join(', ')}, which is not a plain file or directory (the gate refuses symlinks)`);
  }
  const entries = tree.files.length + tree.dirs.length;
  if (entries > CAPS.game_max_files!) {
    refuse(`game/: ${entries} files and directories, the gate takes at most ${CAPS.game_max_files}`);
  }
  const bytes = tree.files.reduce((sum, f) => sum + f.bytes, 0);
  if (bytes > CAPS.game_max_bytes!) {
    refuse(`game/: ${size(bytes)}, the gate takes at most ${size(CAPS.game_max_bytes!)}`);
  }
  for (const file of tree.files) {
    const n = utf8Bytes(file.path);
    if (n > CAPS.game_path_max_bytes!) refuse(`game/${file.path}: path is ${n} UTF-8 bytes, the gate takes at most ${CAPS.game_path_max_bytes}`);
  }
  const index = tree.files.find((f) => f.path === 'index.html');
  if (index === undefined) refuse('game/index.html: missing — the page the game opens');
  if (index.bytes > INDEX_HTML_MAX_BYTES) {
    refuse(`game/index.html: ${size(index.bytes)}, the gate takes at most ${size(INDEX_HTML_MAX_BYTES)}`);
  }
  return { entries, bytes, files: tree.files.length };
}

/** What a whole PNG or JPEG is, read from its own bytes: the format, the pixel box, and whether it ends properly. */
interface ImageFacts {
  kind: 'png' | 'jpeg';
  width: number;
  height: number;
  whole: boolean;
}

/** Read a PNG's IHDR and IEND, or a JPEG's SOF and EOI; null when the bytes are neither. */
function imageFacts(bytes: Buffer): ImageFacts | null {
  // PNG: the 8-byte signature, then IHDR (13 bytes: width and height as big-endian u32), and a
  // file is whole when its last chunk is IEND.
  const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const tail = bytes.toString('latin1', bytes.length - 8, bytes.length - 4);
    return { kind: 'png', width, height, whole: tail === 'IEND' };
  }
  // JPEG: SOI, then segments up to the first SOFn, which carries the height and width; a file is
  // whole when its last two bytes are EOI. An SOFn inside the entropy-coded data cannot be
  // mistaken for one because the walk stops at the first SOF.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 3 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) { at += 1; continue; }
      if (marker === 0xd8 || marker === 0xd9) return null;
      const length = bytes.readUInt16BE(at + 2);
      if (length < 2) return null;
      const SOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (SOF) {
        if (at + 9 > bytes.length) return null;
        const height = bytes.readUInt16BE(at + 5);
        const width = bytes.readUInt16BE(at + 7);
        const end = bytes.subarray(bytes.length - 2);
        return { kind: 'jpeg', width, height, whole: end[0] === 0xff && end[1] === 0xd9 };
      }
      at += 2 + length;
    }
    return null;
  }
  return null;
}

/** Measure screenshots/ against the screenshots row; return the names in the dossier's order. */
function measureScreenshots(): string[] {
  const shotsDir = join(REPO, 'screenshots');
  if (!existsSync(shotsDir)) refuse('screenshots/: no such directory — the entry hands in 3 or 4 renders of its game');
  if (!lstatSync(shotsDir).isDirectory()) refuse('screenshots/: not a directory');
  const names = readdirSync(shotsDir).filter((n) => !n.startsWith('.')).sort();
  if (names.length < SHOTS_MIN || names.length > SHOTS_MAX) {
    refuse(`screenshots/: ${names.length} image file(s), the gate takes ${SHOTS_MIN} to ${SHOTS_MAX}`);
  }
  for (const name of names) {
    if (!SHOT_NAME.test(name)) {
      refuse(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    }
    const full = join(shotsDir, name);
    const stat = lstatSync(full);
    if (!stat.isFile()) refuse(`screenshots/${name}: not a regular file`);
    if (stat.size > SHOT_MAX_BYTES) refuse(`screenshots/${name}: ${size(stat.size)}, the gate takes at most ${size(SHOT_MAX_BYTES)}`);
    const facts = imageFacts(readFileSync(full));
    if (facts === null) refuse(`screenshots/${name}: neither a PNG nor a JPEG by its own bytes`);
    if (!facts.whole) refuse(`screenshots/${name}: a truncated ${facts.kind} — it carries a frame header but no end-of-image marker`);
    const long = Math.max(facts.width, facts.height);
    const short = Math.min(facts.width, facts.height);
    if (long > SHOT_LONG_SIDE_MAX) refuse(`screenshots/${name}: long side ${long}, the gate takes at most ${SHOT_LONG_SIDE_MAX}`);
    if (short < SHOT_SHORT_SIDE_MIN) refuse(`screenshots/${name}: short side ${short}, the gate takes at least ${SHOT_SHORT_SIDE_MIN}`);
  }
  return names;
}

/**
 * Refuse an output root that is, or holds, this repository. Both sides are resolved to real
 * paths first: the root is emptied after this returns, so a symlinked alias of the repository,
 * or a parent of it, must be seen as the same place the entry lives.
 */
function guardOutputRoot(outRoot: string): void {
  mkdirSync(outRoot, { recursive: true });
  const realOut = realpathSync(outRoot);
  const realRepo = realpathSync(REPO);
  if (realOut === realRepo) refuse(`output root ${outRoot}: is this repository — clearing it would delete the entry`);
  if (realRepo === realOut || realRepo.startsWith(realOut + sep)) {
    refuse(`output root ${outRoot}: contains this repository — clearing it would delete the entry`);
  }
}

/** Empty a directory without removing the directory itself. */
function clearDir(dir: string): void {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** Copy one tree into another as plain files, creating directories as they are met. */
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from).sort()) {
    const src = join(from, name);
    const dst = join(to, name);
    const stat = lstatSync(src);
    if (stat.isSymbolicLink()) refuse(`${src}: is a symlink, and the gate takes plain files only`);
    if (stat.isDirectory()) copyTree(src, dst);
    else if (stat.isFile()) copyFileSync(src, dst);
    else refuse(`${src}: is not a plain file or directory`);
  }
}

/** Every entry and byte under the hand-in root, counted the way the platform counts them. */
function measureOutput(root: string): { entries: number; bytes: number } {
  const tree = walk(root);
  if (tree.odd.length > 0) refuse(`output: holds ${tree.odd.join(', ')}, which is not a plain file or directory`);
  // The platform counts the files and directories together, dossier.json among them.
  const entries = tree.files.length + tree.dirs.length;
  const bytes = tree.files.reduce((sum, f) => sum + f.bytes, 0);
  return { entries, bytes };
}

/** Run the hand-in. */
function main(): void {
  const outRoot = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  console.log(`Last Light — handing in from ${REPO} to ${outRoot}`);

  // Rows 1 and 2 are measured on the repository, before anything is written.
  const game = measureGame();
  console.log(`game/: ${game.files} files in ${game.entries} entries, ${size(game.bytes)}`);
  const shots = measureScreenshots();
  console.log(`screenshots/: ${shots.length} renders — ${shots.join(', ')}`);

  // The root is cleared and filled, so the guard runs before the first unlink.
  guardOutputRoot(outRoot);
  clearDir(outRoot);

  copyTree(join(REPO, 'game'), join(outRoot, 'game'));
  copyTree(join(REPO, 'screenshots'), join(outRoot, 'screenshots'));

  // Row 4: the dossier is built from the copy that is handed in, with the kit's own library.
  let dossier: Uint8Array;
  try {
    dossier = buildDossier(outRoot, CAPS);
  } catch (error) {
    if (error instanceof DossierError) refuse(`dossier: ${error.message}`);
    throw error;
  }
  if (dossier.byteLength > DOSSIER_MAX_BYTES) {
    refuse(`dossier.json: ${size(dossier.byteLength)}, the gate takes at most ${size(DOSSIER_MAX_BYTES)}`);
  }
  writeFileSync(join(outRoot, 'dossier.json'), dossier);

  // The platform cap the whole of the root shares.
  const out = measureOutput(outRoot);
  if (out.entries > OUTPUT_MAX_ENTRIES) {
    refuse(`output: ${out.entries} entries, the platform takes at most ${OUTPUT_MAX_ENTRIES}`);
  }
  if (out.bytes > OUTPUT_MAX_BYTES) {
    refuse(`output: ${size(out.bytes)}, the platform takes at most ${size(OUTPUT_MAX_BYTES)}`);
  }

  const digest = createHash('sha256').update(dossier).digest('hex');
  console.log(`dossier.json: ${dossier.byteLength} bytes, sha256 ${digest}`);
  console.log(`output: ${out.entries} entries, ${size(out.bytes)}`);
  console.log('hand-in written');
}

try {
  main();
} catch (error) {
  if (error instanceof Refusal) {
    console.error(`refusing: ${error.reason}`);
    process.exit(1);
  }
  console.error(`fault: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(2);
}
