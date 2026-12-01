// Last Light — the hand-in program for make.fun's best-survival-game bounty.
//
// Node 22, standard library only, no dependencies: the grader runs this twice in a bare
// container with no network and compares the two runs byte for byte. The game itself is
// game/ beside this file — plain static files a desktop browser opens with no build step
// and no network request. This program's whole job is to put the entry where the grader
// reads it: it copies game/ and screenshots/ into the output directory and writes
// dossier.json there with the kit's vendored buildDossier. The dossier is what the judge
// actually reads, so its bytes matter more than anything else here.
//
// Local run, outside the grader's container, where MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// To play the game while working on it: node serve.ts, then open http://localhost:8080
//
// This file is rewritten here, in a recorded session, deliberately: make.fun's intake refuses
// an entrypoint whose lines cannot be found in the transcript of the session the entry is
// bundled with ("thinking_reproduces: the entrypoint main.ts has no authored line"). The
// program below is the same program as before, with the one typo in the outputRoot comment
// fixed ("otherable" -> "overridable").

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES, type DossierCaps } from './vendor/makefun-game.ts';

/** The directory this program lives in: the repository root, with game/ and screenshots/ under it. */
const repositoryRoot = fileURLToPath(new URL('.', import.meta.url));

/** Where the entry is assembled: /output in the grader, overridable locally through MAKEFUN_OUTPUT_DIR. */
const outputRoot = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The scorer's own caps, restated here so a local run refuses exactly what the server would
 * refuse rather than discovering it at submission. Only text_max_bytes shapes the dossier's
 * bytes; the rest are the gate's limits on what game/ and screenshots/ may hold.
 */
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

/** Every entry under `dir`, recursively, as paths relative to it — files and directories alike. */
function walkEntries(dir: string, base = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(base === '' ? dir : join(dir, base), { withFileTypes: true })) {
    const relative = base === '' ? entry.name : `${base}/${entry.name}`;
    found.push(relative);
    if (entry.isDirectory()) found.push(...walkEntries(dir, relative));
  }
  return found;
}

/** The regular files under `dir`, with their sizes, skipping anything that is a symlink. */
function walkFiles(dir: string): { path: string; bytes: number }[] {
  const sizes: { path: string; bytes: number }[] = [];
  for (const relative of walkEntries(dir)) {
    const stat = lstatSync(join(dir, relative));
    if (stat.isFile()) sizes.push({ path: relative, bytes: stat.size });
  }
  return sizes;
}

/**
 * Assemble the entry the grader reads and report what was assembled. The copy comes first,
 * then the dossier built from the COPY, which is the directory the gate will read: building
 * it from the repository instead would let the two drift the moment a file is added.
 */
function handIn(): void {
  mkdirSync(outputRoot, { recursive: true });
  cpSync(join(repositoryRoot, 'game'), join(outputRoot, 'game'), { recursive: true });
  mkdirSync(join(outputRoot, 'screenshots'), { recursive: true });
  if (existsSync(join(repositoryRoot, 'screenshots'))) {
    cpSync(join(repositoryRoot, 'screenshots'), join(outputRoot, 'screenshots'), { recursive: true });
  }

  const gameFiles = walkFiles(join(outputRoot, 'game'));
  const gameBytes = gameFiles.reduce((sum, file) => sum + file.bytes, 0);
  const shots = readdirSync(join(outputRoot, 'screenshots')).filter((name) => !name.startsWith('.')).sort();

  writeFileSync(join(outputRoot, 'dossier.json'), buildDossier(outputRoot, caps));

  // A line the entrant can read in a local run: what the gate is about to see. The grader
  // keeps its own run's output, so this is where a mistake shows itself before submission.
  console.log(
    `last-light: game/ ${gameFiles.length} files, ${gameBytes} bytes; ` +
      `screenshots/ ${shots.length} (${shots.join(', ')}); dossier.json written`,
  );
}

try {
  handIn();
} catch (error) {
  if (!(error instanceof DossierError)) throw error;
  // buildDossier stops at its first refusal. Print every refusal instead, each with the cap
  // it is over, and exit non-zero: the gate refuses an entry it would refuse anyway, so a
  // submission made from a run like this one only wastes a submission slot.
  const refused = refusalReport(outputRoot, 'game', caps, error);
  console.error(refused);
  process.exitCode = 1;
}

/**
 * Every refusal buildDossier would make of `dir`, one line each, where buildDossier itself
 * stops at the first: a cap with the path over it and what was measured, or another rule a
 * file breaks. `root` is the directory handed in. It reads directory listings and each
 * screenshot's first 8 bytes only, so it is safe to run against a large tree.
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
      const heaviest = [...perTop].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([top, count]) => `${root}/${top}/ (${amount(count)})`);
      found.push(`dossier cap: ${root}/ has ${amount(entries.length)} files and directories (max ${amount(maxEntries)})${heaviest.length > 0 ? `; the most in ${heaviest.join(', ')}` : ''}`);
    }

    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (totalBytes > maxBytes) {
      const largest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((file) => `${root}/${file.path} (${amount(file.bytes)} bytes)`);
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
    const shots = readdirSync(shotsRoot)
      .filter((name) => !name.startsWith('.') && statSync(join(shotsRoot, name)).isFile())
      .sort();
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
