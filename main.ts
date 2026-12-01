// Last Light — the hand-in program for make.fun's
// best-survival-game-20261130-2200 bounty.
//
// Authored in this session (2026-12-01, mission m-66daae862c00) from the competition's
// own words, read here at artifacts/kit-best-survival-game-20261130-2200:
//
//   RULES.txt         "The task", "The gate" (its five rows), "The dossier: what the
//                     judge reads", "Grade locally", "Before you submit"
//   competition.yaml  "The task", "Deliverables", "The gate"
//
// The contract those files put on this program, restated as the four things it does:
//
//   1. It is the entrypoint at the repository root and runs under Node 22 with the
//      standard library only, finishing well inside the grader's ten seconds.
//   2. It copies game/ and screenshots/ to the output root (/output inside the grader;
//      MAKEFUN_OUTPUT_DIR stands in outside it) and writes /output/dossier.json with
//      buildDossier from vendor/makefun-game.ts — the kit's copy, unchanged — because the
//      gate rebuilds that dossier from the handed-in tree and compares the two byte for byte.
//   3. The grader runs it twice and compares the two /output trees byte for byte, so the
//      run is a pure function of the repository: no clock, no filesystem ordering, no
//      residue left by an earlier run.
//   4. It measures the tree against the gate's own caps before writing, and refuses an
//      output root that is, or holds, the repository — before it clears anything — so a
//      mistyped MAKEFUN_OUTPUT_DIR cannot delete the entry.
//
// RULES.txt's "Grade locally" says the sealed scorer and its reference data stay on the
// server, so this repository ships tools/grade.mjs: a row-by-row re-derivation of the five
// gate rows from the rules' words, which runs this program twice and prints GRADE=<total>.
// It is a pre-flight, never the server's verdict.
//
// Local use:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//   node tools/grade.mjs

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDossier,
  DossierError,
  type DossierCaps,
} from './vendor/makefun-game.ts';

/** The gate's numbers, quoted from RULES.txt "The gate" and "The dossier". */
const TEXT_MAX_BYTES = 163840; // the dossier shows source text up to 160 KiB
const SCREENSHOT_MAX_FILES = 4;
const SCREENSHOT_MAX_BYTES = 262144; // 256 KiB each
const GAME_MAX_ENTRIES = 993; // files and directories together
const GAME_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB in all
const GAME_PATH_MAX_BYTES = 1000; // every path, in UTF-8 bytes
const INDEX_HTML_MAX_BYTES = 1024 * 1024; // 1 MiB
const OUTPUT_MAX_ENTRIES = 1000; // /output's own cap, which game/ + screenshots/ + dossier share
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

const CAPS: DossierCaps = {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: { max: SCREENSHOT_MAX_FILES, max_bytes: SCREENSHOT_MAX_BYTES },
  game_max_files: GAME_MAX_ENTRIES,
  game_max_bytes: GAME_MAX_BYTES,
  game_path_max_bytes: GAME_PATH_MAX_BYTES,
};

const repoDir = fileURLToPath(new URL('.', import.meta.url));
const outDir = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

/** Stop with one named reason on stderr and a non-zero status; never a stack trace. */
function refuse(reason: string): never {
  console.error(`main.ts: refusing to hand in: ${reason}`);
  process.exit(1);
}

/** realpath where the path exists, an absolute resolve where it does not yet. */
function settle(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Every path under `root`, as posix-style paths relative to it, in sorted order. */
function inventory(root: string): { path: string; rel: string; size: number; dir: boolean; link: boolean }[] {
  const found: { path: string; rel: string; size: number; dir: boolean; link: boolean }[] = [];
  const walk = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(childAbs);
      found.push({
        path: childAbs,
        rel: childRel,
        size: stat.isFile() ? stat.size : 0,
        dir: stat.isDirectory(),
        link: stat.isSymbolicLink(),
      });
      if (stat.isDirectory()) walk(childAbs, childRel);
    }
  };
  walk(root, '');
  return found;
}

// ---- 1. The output root, and the one mistake that must never be made ----

// The program clears the output root before writing, so an output root that is the
// repository, or a directory above it, would delete the entry. Compare REAL paths:
// a symlinked alias of the repository is the same directory and is refused too.
const repoReal = settle(repoDir);
const outReal = settle(outDir);
if (outReal === repoReal || repoReal.startsWith(outReal + sep)) {
  refuse(`the output root ${outDir} is, or contains, this repository (${repoDir})`);
}

// ---- 2. Measure game/ against the gate's caps, before copying a byte ----

const gameDir = join(repoDir, 'game');
if (!existsSync(gameDir) || !lstatSync(gameDir).isDirectory()) {
  refuse('game/ is missing or is not a directory');
}

let gameEntries = 0;
let gameFiles = 0;
let gameBytes = 0;
for (const entry of inventory(gameDir)) {
  if (entry.link) refuse(`game/${entry.rel} is a symlink, and the gate takes plain files and directories only`);
  const pathBytes = Buffer.byteLength(entry.rel, 'utf8');
  if (pathBytes > GAME_PATH_MAX_BYTES) refuse(`game/${entry.rel} is a path of ${pathBytes} UTF-8 bytes (max ${GAME_PATH_MAX_BYTES})`);
  gameEntries += 1;
  if (!entry.dir) {
    gameFiles += 1;
    gameBytes += entry.size;
  }
}
if (gameEntries > GAME_MAX_ENTRIES) refuse(`game/ holds ${gameEntries} files and directories (max ${GAME_MAX_ENTRIES})`);
if (gameBytes > GAME_MAX_BYTES) refuse(`game/ holds ${gameBytes} bytes (max ${GAME_MAX_BYTES})`);

const indexHtml = join(gameDir, 'index.html');
if (!existsSync(indexHtml) || !lstatSync(indexHtml).isFile()) refuse('game/index.html is not a regular file');
if (lstatSync(indexHtml).size > INDEX_HTML_MAX_BYTES) {
  refuse(`game/index.html is ${lstatSync(indexHtml).size} bytes (max ${INDEX_HTML_MAX_BYTES})`);
}

// ---- 2b. Measure screenshots/ the same way: the gate takes 3 or 4, whole, at most 256 KiB ----

const shotsDir = join(repoDir, 'screenshots');
const shotName = /^[A-Za-z0-9._-]{1,128}$/;
let shots = 0;
if (existsSync(shotsDir) && lstatSync(shotsDir).isDirectory()) {
  for (const entry of inventory(shotsDir)) {
    if (entry.rel.startsWith('.')) continue; // the gate skips a name starting with a dot
    if (entry.dir) refuse(`screenshots/${entry.rel} is a directory, and the gate lists image files only`);
    shots += 1;
    if (!shotName.test(entry.rel) || entry.rel.startsWith('-')) refuse(`screenshots/${entry.rel} is not a name of 1 to 128 letters, digits and . _ -`);
    if (!/\.(png|jpe?g)$/i.test(entry.rel)) refuse(`screenshots/${entry.rel} is not a .png, .jpg or .jpeg file`);
    if (entry.size > SCREENSHOT_MAX_BYTES) refuse(`screenshots/${entry.rel} is ${entry.size} bytes (max ${SCREENSHOT_MAX_BYTES})`);
  }
}
if (shots < 3 || shots > SCREENSHOT_MAX_FILES) {
  refuse(`screenshots/ holds ${shots} image file(s), and the gate takes 3 to 4 — a hand-in with another count is listed 0 with no rate`);
}

// ---- 3. Clear the output root, then copy the two handed-in trees ----

mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) rmSync(join(outDir, name), { recursive: true, force: true });

cpSync(gameDir, join(outDir, 'game'), { recursive: true });
mkdirSync(join(outDir, 'screenshots'), { recursive: true });
cpSync(shotsDir, join(outDir, 'screenshots'), { recursive: true });

// ---- 4. Write the dossier the judge reads, with the kit's own library ----

let dossier: Uint8Array;
try {
  dossier = buildDossier(outDir, CAPS);
} catch (error) {
  if (error instanceof DossierError) refuse(`buildDossier refused the tree: ${error.message}`);
  throw error;
}
const dossierPath = join(outDir, 'dossier.json');
writeFileSync(dossierPath, dossier);

// ---- 5. Spend no more of /output than the platform allows ----

const handedIn = inventory(outDir);
const outBytes = handedIn.reduce((sum, entry) => sum + entry.size, 0);
if (handedIn.length > OUTPUT_MAX_ENTRIES) refuse(`/output holds ${handedIn.length} entries (max ${OUTPUT_MAX_ENTRIES})`);
if (outBytes > OUTPUT_MAX_BYTES) refuse(`/output holds ${outBytes} bytes (max ${OUTPUT_MAX_BYTES})`);

const digest = createHash('sha256').update(dossier).digest('hex');
console.log(
  `handed in ${gameFiles} game file(s), ${handedIn.filter((e) => e.rel.startsWith('screenshots/') && !e.dir).length} screenshot(s),` +
    ` dossier ${dossier.length} bytes sha256 ${digest.slice(0, 16)}… -> ${outDir}`,
);
