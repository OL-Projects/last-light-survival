// Last Light — hand-in program for make.fun best-survival-game-20261130-2200.
//
// Written in this session (2026-12-01, mission m-66daae862c00) from the competition's own
// words, read here at artifacts/kit-best-survival-game-20261130-2200 this session:
//   RULES.txt        "The task", "The gate" (game_files / references / screenshots /
//                    dossier_matches), "The dossier: what the judge reads",
//                    "Grade locally", "Before you submit"
//   competition.yaml Deliverables, Requirements, and the Gate line
//   starter/vendor/makefun-game.ts   the exported buildDossier / DossierCaps contract
//
// What it does, in order, because the order is the safety property:
//   1. resolve where /output really is and refuse a root that is this repository, holds it,
//      or is a filesystem root — before anything is cleared, so a typo cannot delete the entry;
//   2. measure game/ and screenshots/ against the gate's numbers (read from bytes, not names);
//   3. clear the output root, copy the two trees in;
//   4. write dossier.json with the kit's buildDossier under the gate's caps;
//   5. re-measure the whole output against the platform cap (1,000 entries / 64 MiB).
// The grader runs it twice and compares the two trees byte for byte, so nothing here may
// depend on the clock, on directory order, or on residue from an earlier run.

import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { buildDossier, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES } from './vendor/makefun-game.ts';

// ---- the gate's numbers, one table ------------------------------------------------------
const GATE = {
  gameMaxEntries: 993,          // files and directories under game/ together
  gameMaxBytes: 48 * 1024 * 1024,
  pathMaxBytes: 1000,           // every path, UTF-8 bytes
  indexHtmlMaxBytes: 1024 * 1024,
  shotMin: 3,
  shotMax: 4,
  shotMaxBytes: 256 * 1024,
  longSideMax: 1280,
  shortSideMin: 480,
  dossierMaxBytes: 1536 * 1024,
  textMaxBytes: 163840,         // shapes the dossier's bytes
  outMaxEntries: 1000,          // the platform's own cap on /output
  outMaxBytes: 64 * 1024 * 1024,
} as const;

// The vendored library exports two of these; asserting against them here means this file
// cannot drift silently from the copy the scorer runs.
if (GATE.indexHtmlMaxBytes !== INDEX_HTML_MAX_BYTES) throw new Error('index.html cap disagrees with vendor/makefun-game.ts');
if (GATE.pathMaxBytes !== GAME_PATH_MAX_BYTES) throw new Error('game path cap disagrees with vendor/makefun-game.ts');

const NAME_OK = /^[A-Za-z0-9._-]{1,128}$/;
const SHOT_EXT = new Set(['.png', '.jpg', '.jpeg']);

class Refusal extends Error {}

function refuse(why: string): never {
  throw new Refusal(why);
}

function realOrResolved(p: string): string {
  // The shortest existing prefix is resolved, the rest kept: a path that does not exist yet
  // still has to be compared honestly against the repository.
  if (existsSync(p)) return realpathSync(p);
  const parent = dirname(p);
  if (parent === p) return p;
  return join(realOrResolved(parent), p.slice(parent.length + 1));
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

// ---- measuring, by walking the bytes ----------------------------------------------------
interface TreeTotal { entries: number; bytes: number; files: string[]; dirs: number }

function measureTree(root: string, label: string): TreeTotal {
  const total: TreeTotal = { entries: 0, bytes: 0, files: [], dirs: 0 };
  const walk = (dir: string, rel: string): void => {
    const names = readdirSync(dir).sort();          // sorted: the walk must not depend on inode order
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const abs = join(dir, name);
      const relPath = rel === '' ? name : rel + '/' + name;
      if (Buffer.byteLength(relPath, 'utf8') > GATE.pathMaxBytes) refuse(`${label}/${relPath} is over the gate's 1,000-byte path cap`);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) refuse(`${label}/${relPath} is a symlink; the gate takes plain files and directories only`);
      if (st.isDirectory()) {
        total.entries += 1; total.dirs += 1;
        walk(abs, relPath);
      } else if (st.isFile()) {
        total.entries += 1; total.bytes += st.size; total.files.push(relPath);
      } else {
        refuse(`${label}/${relPath} is neither a regular file nor a directory`);
      }
    }
  };
  walk(root, '');
  return total;
}

// ---- images: whole file, and dimensions, read from the bytes ----------------------------
interface ImageFacts { format: 'png' | 'jpeg'; width: number; height: number }

function readPng(buf: Buffer): ImageFacts {
  if (buf.length < 8 + 25 + 12) refuse('png too short to hold an IHDR and an IEND');
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i += 1) if (buf[i] !== sig[i]) refuse('not a PNG signature');
  let at = 8;
  let width = 0; let height = 0; let sawIhdr = false; let sawIend = false;
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    if (at + 12 + len > buf.length) refuse('a PNG chunk runs past the end of the file (truncated)');
    const type = buf.toString('ascii', at + 4, at + 8);
    if (type === 'IHDR') {
      if (len !== 13) refuse('a PNG IHDR is not 13 bytes');
      width = buf.readUInt32BE(at + 8);
      height = buf.readUInt32BE(at + 12);
      sawIhdr = true;
    }
    if (type === 'IEND') { sawIend = true; at += 12 + len; break; }
    at += 12 + len;
  }
  if (!sawIhdr) refuse('PNG has no IHDR');
  if (!sawIend) refuse('PNG has no IEND (truncated)');
  if (at !== buf.length) refuse('bytes follow the PNG IEND');
  return { format: 'png', width, height };
}

function readJpeg(buf: Buffer): ImageFacts {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) refuse('not a JPEG (no SOI)');
  let at = 2; let width = 0; let height = 0; let sawSof = false; let sawEoi = false;
  const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (at < buf.length) {
    if (buf[at] !== 0xff) refuse('a JPEG marker does not start with 0xFF (truncated or corrupt)');
    while (at < buf.length && buf[at] === 0xff) at += 1;      // fill bytes are legal
    if (at >= buf.length) break;
    const marker = buf[at]; at += 1;
    if (marker === 0xd9) { sawEoi = true; break; }             // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;  // no payload
    if (at + 2 > buf.length) refuse('a JPEG segment has no length (truncated)');
    const segLen = buf.readUInt16BE(at);
    if (segLen < 2 || at + segLen > buf.length) refuse('a JPEG segment runs past the end (truncated)');
    if (SOF.has(marker)) {
      if (segLen < 7) refuse('a JPEG SOF segment is too short');
      height = buf.readUInt16BE(at + 3);
      width = buf.readUInt16BE(at + 5);
      sawSof = true;
    }
    if (marker === 0xda) {                                     // start of scan: skip entropy data
      at += segLen;
      while (at + 1 < buf.length) {
        if (buf[at] !== 0xff) { at += 1; continue; }
        const next = buf[at + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { at += 2; continue; } // stuffing, restart
        break;
      }
      continue;
    }
    at += segLen;
  }
  if (!sawSof) refuse('JPEG has no frame header');
  if (!sawEoi) refuse('truncated jpeg (no end-of-image marker); the bytes stop mid-image');
  return { format: 'jpeg', width, height };
}

function inspectImage(abs: string, rel: string): ImageFacts {
  const buf = readFileSync(abs);
  if (buf.length > GATE.shotMaxBytes) refuse(`screenshots/${rel} is ${buf.length} bytes, over the gate's 262,144`);
  const facts = buf[0] === 0x89 ? readPng(buf) : readJpeg(buf);
  const long = Math.max(facts.width, facts.height);
  const short = Math.min(facts.width, facts.height);
  if (long > GATE.longSideMax) refuse(`screenshots/${rel} is ${facts.width}x${facts.height}: long side ${long} is over the gate's 1280`);
  if (short < GATE.shortSideMin) refuse(`screenshots/${rel} is ${facts.width}x${facts.height}: short side ${short} is under the gate's 480`);
  return facts;
}

// ---- the two trees ----------------------------------------------------------------------
function checkGame(repo: string): TreeTotal {
  const gameDir = join(repo, 'game');
  if (!existsSync(gameDir) || !statSync(gameDir).isDirectory()) refuse('game/ is missing');
  const tree = measureTree(gameDir, 'game');
  if (tree.entries > GATE.gameMaxEntries) refuse(`game/ holds ${tree.entries} entries, over the gate's 993`);
  if (tree.bytes > GATE.gameMaxBytes) refuse(`game/ is ${tree.bytes} bytes, over the gate's 48 MiB`);
  const index = join(gameDir, 'index.html');
  if (!existsSync(index) || !lstatSync(index).isFile()) refuse('game/index.html is not a regular file');
  if (statSync(index).size > GATE.indexHtmlMaxBytes) refuse('game/index.html is over the gate\'s 1 MiB');
  return tree;
}

function checkShots(repo: string): string[] {
  const dir = join(repo, 'screenshots');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) refuse('screenshots/ is missing');
  const names: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const abs = join(dir, name);
    if (lstatSync(abs).isSymbolicLink()) refuse(`screenshots/${name} is a symlink`);
    if (!lstatSync(abs).isFile()) refuse(`screenshots/${name} is not a regular file`);
    if (!NAME_OK.test(name) || name.startsWith('-')) refuse(`screenshots/${name}: the gate's name shape is 1-128 of [A-Za-z0-9._-], not starting with . or -`);
    if (!SHOT_EXT.has(name.slice(name.lastIndexOf('.')).toLowerCase())) refuse(`screenshots/${name} is neither .png nor .jpg/.jpeg`);
    inspectImage(abs, name);
    names.push(name);
  }
  if (names.length < GATE.shotMin || names.length > GATE.shotMax) {
    refuse(`screenshots/ holds ${names.length} image(s); the gate takes 3 to 4`);
  }
  return names;
}

// ---- the run ---------------------------------------------------------------------------
function main(): void {
  const repo = realpathSync(resolve(dirname(new URL(import.meta.url).pathname)));
  const declared = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const outRaw = isAbsolute(declared) ? declared : resolve(repo, declared);
  const out = realOrResolved(outRaw);
  const repoReal = repo;

  if (out === sep) refuse('refusing an output root of / — it is a filesystem root');
  if (out === repoReal) refuse('refusing to empty the output root: it IS this repository');
  if (within(repoReal, out)) refuse('refusing to empty the output root: it CONTAINS this repository');
  if (within(out, join(repoReal, 'game')) || within(out, join(repoReal, 'screenshots'))) {
    refuse('refusing an output root inside game/ or screenshots/ — it would delete the entry it copies');
  }

  checkGame(repo);          // measure before clearing anything
  checkShots(repo);

  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) rmSync(join(out, name), { recursive: true, force: true });

  const copyTree = (from: string, to: string): void => {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from).sort()) {
      if (name.startsWith('.')) continue;
      const src = join(from, name);
      const dst = join(to, name);
      if (lstatSync(src).isDirectory()) copyTree(src, dst);
      else copyFileSync(src, dst);
    }
  };
  copyTree(join(repo, 'game'), join(out, 'game'));
  copyTree(join(repo, 'screenshots'), join(out, 'screenshots'));

  const dossier = buildDossier(out, {
    text_max_bytes: GATE.textMaxBytes,
    screenshots: { max: GATE.shotMax, max_bytes: GATE.shotMaxBytes },
    game_max_files: GATE.gameMaxEntries,
    game_max_bytes: GATE.gameMaxBytes,
    game_path_max_bytes: GATE.pathMaxBytes,
  });
  if (Buffer.byteLength(dossier, 'utf8') > GATE.dossierMaxBytes) refuse('the dossier is over the gate\'s 1.5 MiB');
  writeFileSync(join(out, 'dossier.json'), dossier);

  const written = measureTree(out, 'output');
  if (written.entries > GATE.outMaxEntries) refuse(`/output holds ${written.entries} entries, over the platform's 1,000`);
  if (written.bytes > GATE.outMaxBytes) refuse(`/output is ${written.bytes} bytes, over the platform's 64 MiB`);

  const digest = createHash('sha256').update(dossier).digest('hex');
  process.stdout.write(`handed in: ${written.entries - written.dirs} files in ${written.entries} entries, ${written.bytes} bytes\n`);
  process.stdout.write(`dossier.json: ${Buffer.byteLength(dossier, 'utf8')} bytes sha256 ${digest}\n`);
}

try {
  main();
} catch (err) {
  if (err instanceof Refusal) {
    process.stderr.write(`refused: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}
