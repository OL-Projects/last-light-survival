// Last Light — the hand-in program for make.fun's best-survival-game-20261130-2200.
//
// Written in this session (2026-12-01, mission m-66daae862c00) from the competition's own words,
// read here at artifacts/kit-best-survival-game-20261130-2200:
//
//   RULES.txt "The task", "The gate" (its five rows), "The dossier: what the judge reads",
//             "Grade locally", "Before you submit"
//   competition.yaml gate/deliverables rows
//   starter/vendor/makefun-game.ts — buildDossier and the DossierCaps it is held to
//
// The rules make /output the only thing handed in, and this program is the only thing that writes
// it. So it runs in this order, and refuses rather than half-writes at every step:
//
//   1. Where /output really is. It is emptied before it is written, so a mistyped
//      MAKEFUN_OUTPUT_DIR must not be able to delete the entry: the resolved output is refused when
//      it is the repository, holds the repository, or sits inside it, and both sides of that
//      comparison are real paths so a symlinked alias counts as what it points at.
//   2. game/ measured against the gate's game_files row: plain files and directories only, at most
//      993 entries, 48 MiB, every path at most 1,000 UTF-8 bytes, and index.html a regular file of
//      at most 1 MiB.
//   3. screenshots/ measured against the screenshots row: 3 or 4 files, name shape, at most 256 KiB
//      each, and each one proved WHOLE and inside the frame bounds from its own bytes — PNG by
//      walking its chunk list to IEND, JPEG by walking its markers to EOI — rather than from its
//      extension. A frame cut off before its end-of-image marker still satisfies the gate's header
//      test, so refusing it here is deliberately stricter: the judge would otherwise be shown a
//      broken render.
//   4. Clear, copy, and write dossier.json with the kit's own buildDossier, never a re-implementation
//      of it — the gate rebuilds the dossier with that same library and compares byte for byte.
//   5. Re-measure the whole of /output against the platform cap it shares: 1,000 entries, 64 MiB.
//
// Node 22, standard library only, no build step, no network.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, copyFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildDossier, DossierError, INDEX_HTML_MAX_BYTES, GAME_PATH_MAX_BYTES } from './vendor/makefun-game.ts';

// ------------------------------------------------------------------ the gate's numbers

/** Every cap below is quoted from RULES.txt "The gate" (game_files, screenshots) and its /output note. */
const GATE = {
  gameMaxFiles: 993,
  gameMaxBytes: 48 * 1024 * 1024,
  gamePathMaxBytes: GAME_PATH_MAX_BYTES, // 1,000 UTF-8 bytes, the vendored library's own constant
  indexHtmlMaxBytes: INDEX_HTML_MAX_BYTES, // 1 MiB
  shotsMin: 3,
  shotsMax: 4,
  shotMaxBytes: 256 * 1024,
  shotLongMax: 1280,
  shotShortMin: 480,
  shotNameMax: 128,
  outputMaxEntries: 1000,
  outputMaxBytes: 64 * 1024 * 1024,
  dossierTextMaxBytes: 163840, // RULES.txt "The dossier": 163,840 UTF-8 bytes, 160 KiB
  dossierMaxBytes: 1536 * 1024, // dossier_matches row: at most 1.5 MiB
} as const;

const IMAGE_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const IMAGE_EXT = /\.(?:png|jpe?g)$/i;

/** A refusal: the reason is the message, never a bare status. */
class Refusal extends Error {}

const refuse = (why: string): never => {
  throw new Refusal(why);
};

const utf8Len = (s: string): number => Buffer.byteLength(s, 'utf8');

// ------------------------------------------------------------------ paths

/** The path as the filesystem really spells it, including a path that does not exist yet. */
function realPathOf(p: string): string {
  let here = path.resolve(p);
  const tail: string[] = [];
  while (!existsSync(here)) {
    const up = path.dirname(here);
    if (up === here) break;
    tail.unshift(path.basename(here));
    here = up;
  }
  return path.join(realpathSync(here), ...tail);
}

/** The output root, or a refusal naming why this one must not be emptied. */
function outputRoot(): string {
  const asked = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const output = realPathOf(asked);
  const repo = realPathOf(process.cwd());
  const inside = (child: string, parent: string): boolean =>
    child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

  if (output === path.parse(output).root) {
    refuse(`refusing to empty ${output}: it is a filesystem root`);
  }
  if (inside(output, repo)) {
    refuse(`refusing to empty ${output}: it IS this repository or sits inside it (${repo})`);
  }
  if (inside(repo, output)) {
    refuse(`refusing to empty ${output}: it CONTAINS this repository (${repo})`);
  }
  return output;
}

// ------------------------------------------------------------------ trees

interface Measure {
  entries: number;
  bytes: number;
  files: string[];
}

/** Walk a directory without following or accepting a symlink: the gate refuses them as not plain files. */
function walk(dir: string, label: string, maxEntries: number): Measure {
  const out: Measure = { entries: 0, bytes: 0, files: [] };
  const stack: string[] = [dir];
  while (stack.length > 0) {
    const here = stack.pop() as string;
    for (const name of readdirSync(here).sort()) {
      const full = path.join(here, name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      const info = statSync(full); // throws on a dangling symlink, which is the right answer
      if (info.isSymbolicLink()) refuse(`${label}: ${rel} is a symlink, and the gate takes plain files only`);
      out.entries += 1;
      if (out.entries > maxEntries) refuse(`${label}: more than ${maxEntries} entries at ${rel}`);
      if (info.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!info.isFile()) refuse(`${label}: ${rel} is neither a regular file nor a directory`);
      if (utf8Len(rel) > GATE.gamePathMaxBytes) {
        refuse(`${label}: ${rel} is ${utf8Len(rel)} UTF-8 bytes, over the gate's ${GATE.gamePathMaxBytes}`);
      }
      out.bytes += info.size;
      out.files.push(rel);
    }
  }
  out.files.sort();
  return out;
}

/** Copy src into dst by recursion, re-creating only plain files and directories. */
function copyTree(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src).sort()) {
    const from = path.join(src, name);
    const to = path.join(dst, name);
    const info = statSync(from);
    if (info.isSymbolicLink()) refuse(`copy: ${name} is a symlink`);
    if (info.isDirectory()) copyTree(from, to);
    else if (info.isFile()) copyFileSync(from, to);
    else refuse(`copy: ${name} is neither a regular file nor a directory`);
  }
}

// ------------------------------------------------------------------ image bytes

interface Frame {
  width: number;
  height: number;
  kind: 'png' | 'jpeg';
}

const u32 = (b: Buffer, at: number): number => b.readUInt32BE(at);
const u16 = (b: Buffer, at: number): number => b.readUInt16BE(at);

/** A PNG is whole when its chunk list runs exactly to IEND; IHDR gives the frame size. */
function readPng(b: Buffer, rel: string): Frame {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 8 || SIG.some((v, i) => b[i] !== v)) refuse(`${rel}: not a PNG (bad signature)`);
  let at = 8;
  let size: Frame | null = null;
  while (at + 8 <= b.length) {
    const len = u32(b, at);
    const type = b.toString('latin1', at + 4, at + 8);
    if (at + 12 + len > b.length) refuse(`${rel}: truncated PNG (a chunk runs past the end of the file)`);
    if (type === 'IHDR') {
      if (len < 8) refuse(`${rel}: IHDR is too short to hold a frame`);
      size = { width: u32(b, at + 8), height: u32(b, at + 12), kind: 'png' };
    }
    at += 12 + len;
    if (type === 'IEND') {
      if (at !== b.length) refuse(`${rel}: ${b.length - at} bytes trail past IEND`);
      if (size === null) refuse(`${rel}: PNG has no IHDR`);
      return size;
    }
  }
  return refuse(`${rel}: truncated PNG (no IEND chunk)`);
}

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * A JPEG is whole when a marker walk reaches EOI. Inside scan data the walk steps past byte-stuffed
 * FF00 and the RSTn markers (FFD0..FFD7), which are data rather than segment headers, or it would
 * mistake them for the end of the stream. SOFn of any kind gives the frame size.
 */
function readJpeg(b: Buffer, rel: string): Frame {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) refuse(`${rel}: not a JPEG (no start-of-image marker)`);
  let at = 2;
  let size: Frame | null = null;
  while (at < b.length) {
    if (b[at] !== 0xff) refuse(`${rel}: malformed JPEG (expected a marker at byte ${at})`);
    while (at < b.length && b[at] === 0xff) at += 1; // fill bytes
    if (at >= b.length) break;
    const marker = b[at];
    at += 1;
    if (marker === 0xd9) {
      if (at !== b.length) refuse(`${rel}: ${b.length - at} bytes trail past end-of-image`);
      if (size === null) refuse(`${rel}: JPEG has no frame header`);
      return size;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
    if (at + 2 > b.length) break;
    const len = u16(b, at);
    if (len < 2 || at + len > b.length) break;
    if (JPEG_SOF.has(marker)) {
      if (len < 7) refuse(`${rel}: frame header is too short`);
      size = { height: u16(b, at + 3), width: u16(b, at + 5), kind: 'jpeg' };
    }
    at += len;
    if (marker === 0xda) {
      // Entropy-coded data runs until a marker that is not stuffing and not a restart marker.
      while (at < b.length) {
        if (b[at] !== 0xff) {
          at += 1;
          continue;
        }
        const next = b[at + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          at += 2;
          continue;
        }
        break;
      }
    }
  }
  return refuse(`${rel}: truncated JPEG (no end-of-image marker)`);
}

/** Measure screenshots/ against the gate's row, reading each frame's size from its own bytes. */
function measureShots(dir: string): string[] {
  if (!existsSync(dir)) refuse('screenshots/: there is no such directory, and the gate takes 3 to 4 images');
  const names = readdirSync(dir)
    .filter((n) => !n.startsWith('.'))
    .sort();
  if (names.length < GATE.shotsMin || names.length > GATE.shotsMax) {
    refuse(`screenshots/: ${names.length} image file(s), and the gate takes ${GATE.shotsMin} to ${GATE.shotsMax}`);
  }
  for (const name of names) {
    const full = path.join(dir, name);
    const rel = `screenshots/${name}`;
    const info = statSync(full);
    if (!info.isFile() || info.isSymbolicLink()) refuse(`${rel}: not a plain file`);
    if (!IMAGE_NAME.test(name)) {
      refuse(`${rel}: the gate takes names of 1 to ${GATE.shotNameMax} letters, digits, ".", "_" or "-"`);
    }
    if (!IMAGE_EXT.test(name)) refuse(`${rel}: the gate takes PNG or JPEG, and this name says neither`);
    if (info.size > GATE.shotMaxBytes) refuse(`${rel}: ${info.size} bytes, over the gate's ${GATE.shotMaxBytes}`);
    const bytes = readFileSync(full);
    const frame = /\.png$/i.test(name) ? readPng(bytes, rel) : readJpeg(bytes, rel);
    if (frame.width <= 0 || frame.height <= 0) refuse(`${rel}: the frame header gives no size`);
    const long = Math.max(frame.width, frame.height);
    const short = Math.min(frame.width, frame.height);
    if (long > GATE.shotLongMax) refuse(`${rel}: ${frame.width}x${frame.height}, long side ${long} is over the gate's ${GATE.shotLongMax}`);
    if (short < GATE.shotShortMin) refuse(`${rel}: ${frame.width}x${frame.height}, short side ${short} is under the gate's ${GATE.shotShortMin}`);
  }
  return names;
}

// ------------------------------------------------------------------ the hand-in

function main(): void {
  const output = outputRoot();
  const repo = process.cwd();
  const game = path.join(repo, 'game');
  const shots = path.join(repo, 'screenshots');

  // 2. game/ against game_files, before a byte is copied.
  if (!existsSync(game)) refuse('game/: there is no such directory, and the gate requires one');
  const tree = walk(game, 'game/', GATE.gameMaxFiles);
  if (tree.bytes > GATE.gameMaxBytes) {
    refuse(`game/: ${tree.bytes} bytes, over the gate's ${GATE.gameMaxBytes}`);
  }
  const indexInfo = statSync(path.join(game, 'index.html'));
  if (!indexInfo.isFile()) refuse('game/index.html is not a regular file');
  if (indexInfo.size > GATE.indexHtmlMaxBytes) {
    refuse(`game/index.html is ${indexInfo.size} bytes, over the gate's ${GATE.indexHtmlMaxBytes}`);
  }

  // 3. screenshots/ whole and in bounds.
  const shotNames = measureShots(shots);

  // 4. Clear, copy, dossier.
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  copyTree(game, path.join(output, 'game'));
  copyTree(shots, path.join(output, 'screenshots'));

  let dossierBytes: Buffer;
  try {
    dossierBytes = buildDossier(output, {
      text_max_bytes: GATE.dossierTextMaxBytes,
      screenshots: { max: GATE.shotsMax, max_bytes: GATE.shotMaxBytes },
      game_max_files: GATE.gameMaxFiles,
      game_max_bytes: GATE.gameMaxBytes,
      game_path_max_bytes: GATE.gamePathMaxBytes,
    });
  } catch (err) {
    if (err instanceof DossierError) refuse(`buildDossier refused the entry: ${err.message}`);
    throw err;
  }
  if (dossierBytes.length > GATE.dossierMaxBytes) {
    refuse(`dossier.json is ${dossierBytes.length} bytes, over the gate's ${GATE.dossierMaxBytes}`);
  }
  writeFileSync(path.join(output, 'dossier.json'), dossierBytes);

  // 5. The whole of /output against the platform cap it shares.
  const whole = walk(output, 'output/', GATE.outputMaxEntries);
  if (whole.bytes > GATE.outputMaxBytes) {
    refuse(`output/: ${whole.bytes} bytes, over the platform's ${GATE.outputMaxBytes}`);
  }

  const cover = shotNames[0];
  console.log(
    `handed in ${tree.files.length} game file(s), ${shotNames.length} screenshot(s) with ${cover} as the cover, ` +
      `and dossier.json of ${dossierBytes.length} bytes; /output is ${whole.entries} entries and ${whole.bytes} bytes`,
  );
}

try {
  main();
} catch (err) {
  if (err instanceof Refusal) {
    console.error(`refused: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
