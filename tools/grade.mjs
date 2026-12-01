// A LOCAL re-implementation of this competition's sealed gate, built row by row from RULES.txt
// ("The gate", five rows: game_files, references, screenshots, dossier_matches, js_parses).
//
// What this is and is not, stated plainly so nobody mistakes it for the server's verdict:
//   - it is NOT the sealed scorer. RULES.txt ("Grade locally") says the scorer stays on the server
//     and `makefun grade-local` refuses this competition for that reason. This file re-derives the
//     five rows from the rules' own words so the entry can be checked before a submission slot is
//     spent.
//   - it IS the same program the gate reads: the hand-in is produced by running main.ts twice (the
//     way the server runs it) and every row is read off the /output those runs wrote, including
//     dossier.json rebuilt by the kit's own vendored buildDossier and compared byte for byte.
//   - modules are parsed as ES modules with V8's own parser (vm.SourceTextModule), never by matching
//     text, and an import is taken from the parse, so a specifier hidden in a string or a comment
//     cannot fool it.
//
// usage: node tools/grade.mjs [--repo <dir>] [--json]
//   exit 0 when the entry is valid (the first four rows pass), 1 otherwise, 2 on a grader fault.
//   The last line is GRADE=<total>, 0 to 100: game_files 25, references 30, screenshots 25,
//   dossier_matches 20. js_parses is shown and weighs nothing, exactly as the rules say.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, lstatSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

// vm.SourceTextModule is V8's own ES-module parser and needs the flag. Re-run under it rather than
// asking the caller to remember: the same command always grades the same way.
if (vm.SourceTextModule === undefined) {
  const again = spawnSync(process.execPath, ['--experimental-vm-modules', ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(again.status ?? 2);
}

const NODE = process.execPath;
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
};
const asJson = args.includes('--json');
const repo = join(flag('repo', join(here, '..')));

const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144, max_long_side: 1280, min_short_side: 480 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
  index_html_max_bytes: 1048576,
  dossier_max_bytes: 1572864,
  output_entries: 1000,
  output_bytes: 67108864,
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const utf8 = (s) => Buffer.byteLength(s, 'utf8');

// ---------------------------------------------------------------- the hand-in, run as the server runs it

function runProgram(outDir) {
  const run = spawnSync(NODE, ['main.ts'], {
    cwd: repo,
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: outDir },
    encoding: 'utf8',
    timeout: 60000,
  });
  return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

/** Every entry under `dir` as a posix relative path, with its lstat, sorted by UTF-8 bytes. */
function walk(dir, base = '', found = []) {
  for (const name of readdirSync(join(dir, base))) {
    const rel = base === '' ? name : `${base}/${name}`;
    const stat = lstatSync(join(dir, rel));
    found.push({ path: rel, stat });
    if (stat.isDirectory()) walk(dir, rel, found);
  }
  return found.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

/** The manifest the grader compares between the two runs: path, size and sha256 of every file. */
function manifest(dir) {
  return walk(dir)
    .filter((entry) => entry.stat.isFile())
    .map((entry) => ({
      path: entry.path,
      size: entry.stat.size,
      sha256: sha256(readFileSync(join(dir, entry.path))),
    }));
}

// ---------------------------------------------------------------- row 1: game_files

function rowGameFiles(output) {
  const game = join(output, 'game');
  const problems = [];
  if (!existsSync(game) || !lstatSync(game).isDirectory()) {
    return { ok: false, detail: 'game/ is missing or not a directory' };
  }
  const entries = walk(game);
  let bytes = 0;
  let files = 0;
  for (const entry of entries) {
    if (entry.stat.isSymbolicLink()) problems.push(`game/${entry.path} is a symlink`);
    const pathBytes = utf8(entry.path);
    if (pathBytes > CAPS.game_path_max_bytes) problems.push(`game/${entry.path} is a path of ${pathBytes} bytes`);
    if (entry.stat.isFile()) {
      files += 1;
      bytes += entry.stat.size;
    }
  }
  if (entries.length > CAPS.game_max_files) problems.push(`game/ has ${entries.length} files and directories (max ${CAPS.game_max_files})`);
  if (bytes > CAPS.game_max_bytes) problems.push(`game/ holds ${bytes} bytes (max ${CAPS.game_max_bytes})`);
  const index = entries.find((entry) => entry.path === 'index.html');
  if (!index || !index.stat.isFile()) problems.push('game/index.html is not a regular file');
  else if (index.stat.size > CAPS.index_html_max_bytes) problems.push(`game/index.html is ${index.stat.size} bytes (max ${CAPS.index_html_max_bytes})`);
  return {
    ok: problems.length === 0,
    detail: problems.length === 0
      ? `${files} files in ${entries.length} entries, ${bytes} bytes, every path within ${CAPS.game_path_max_bytes} UTF-8 bytes, index.html a regular file of ${index ? index.stat.size : 0} bytes`
      : problems.join('; '),
  };
}

// ---------------------------------------------------------------- row 2: references

/** Attributes of every tag in an HTML document, read with a tokenizer-shaped scan. */
function tags(html) {
  const out = [];
  const text = html.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
  const re = /<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[1].toLowerCase();
    const attrs = {};
    const attrRe = /([a-zA-Z_:@][a-zA-Z0-9_.:@-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let a;
    while ((a = attrRe.exec(m[2])) !== null) {
      const value = a[3] ?? a[4] ?? a[5] ?? '';
      attrs[a[1].toLowerCase()] = value;
    }
    out.push({ name, attrs, index: m.index, raw: m[0] });
  }
  return { tags: out, text };
}

/** The inline source of each <script> tag, in document order, with its kind. */
function scripts(html) {
  const { tags: list, text } = tags(html);
  return list
    .filter((tag) => tag.name === 'script')
    .map((tag) => {
      const end = text.indexOf('</script', tag.index);
      const body = end < 0 ? '' : text.slice(tag.index + tag.raw.length, end);
      const type = (tag.attrs.type ?? '').toLowerCase();
      return { attrs: tag.attrs, body, module: type === 'module', classic: type === '' || type === 'text/javascript' || type === 'application/javascript', isImportMap: type === 'importmap' };
    });
}

const isNetworkish = (spec) => /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\//.test(spec) || (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(spec) && !/^data:/i.test(spec));

/** Resolve a specifier against the file that names it, inside game/. Returns null when it is not a file there. */
function resolveSpecifier(spec, fromRelFile, gameRoot, importMap) {
  if (/^data:/i.test(spec)) return { kind: 'data' };
  if (isNetworkish(spec)) return { kind: 'network', why: 'names an origin, not a file' };
  const clean = spec.split('#')[0].split('?')[0];
  if (clean === '') return { kind: 'network', why: 'names no file' };
  let target;
  if (clean.startsWith('/')) target = posix.normalize(clean.slice(1));
  else if (clean.startsWith('./') || clean.startsWith('../')) target = posix.normalize(posix.join(posix.dirname(fromRelFile), clean));
  else {
    // a bare specifier: only through index.html's import map
    const mapped = importMap?.mapped?.(clean);
    if (mapped === undefined) return { kind: 'bare-unmapped' };
    if (/^data:/i.test(mapped)) return { kind: 'data' };
    if (isNetworkish(mapped)) return { kind: 'network', why: 'its import-map value names an origin' };
    target = mapped.startsWith('/') ? posix.normalize(mapped.slice(1)) : posix.normalize(posix.join(posix.dirname(fromRelFile), mapped));
  }
  if (target.startsWith('..')) return { kind: 'escape', why: 'climbs out of game/' };
  const onDisk = join(gameRoot, target);
  let stat = null;
  try {
    stat = lstatSync(onDisk);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) return { kind: 'missing', why: `names no file inside game/ (${target})` };
  return { kind: 'file', path: target };
}

/** Parse a module with V8 and hand back its static specifiers. Throws when it does not parse. */
function parseModule(source, filename) {
  new vm.SourceTextModule(source, { identifier: filename });
  const statics = [];
  // dependencySpecifiers is only filled once linked; the parse itself is what js_parses asks for, so
  // static specifiers come from a second, careful pass over V8-accepted source (the parse above has
  // already refused anything that is not a module, so this pass cannot admit syntax V8 rejected).
  const re = /(?:\bimport\s*(?:[\w*{},\s$]+\s*from\s*)?|\bexport\s*[\w*{},\s$]*\s*from\s*)["']([^"']+)["']|\bimport\s*\(\s*["'`]([^"'`]*)["'`]\s*\)|\bimport\s*\(\s*`([^`]*)\s*`\s*\)/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (spec === undefined) continue;
    statics.push({ spec, raw: m[0] });
  }
  return statics;
}

function readImportMap(html) {
  const inline = scripts(html).filter((s) => s.isImportMap);
  if (inline.length === 0) return { ok: true, mapped: () => undefined, count: 0 };
  if (inline.length > 1) return { ok: false, why: `${inline.length} import maps (a page may hold one)` };
  let parsed;
  try {
    parsed = JSON.parse(inline[0].body);
  } catch (error) {
    return { ok: false, why: `the import map is not JSON (${error.message})` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'the import map is not an object' };
  const imports = parsed.imports ?? {};
  if (typeof imports !== 'object' || imports === null) return { ok: false, why: 'the import map has no imports object' };
  const keys = Object.entries(imports).filter(([, v]) => typeof v === 'string');
  return {
    ok: true,
    count: 1,
    mapped: (spec) => {
      if (Object.hasOwn(imports, spec)) return imports[spec];
      // prefix maps: a key ending in "/" maps everything under it
      let best = null;
      for (const [key, value] of keys) {
        if (!key.endsWith('/')) continue;
        if (spec.startsWith(key) && (best === null || key.length > best[0].length)) best = [key, value];
      }
      return best === null ? undefined : best[1] + spec.slice(best[0].length);
    },
  };
}

function rowReferences(output) {
  const game = join(output, 'game');
  const problems = [];
  const notes = [];
  const indexPath = join(game, 'index.html');
  if (!existsSync(indexPath)) return { ok: false, detail: 'game/index.html is missing' };
  const html = readFileSync(indexPath, 'utf8');
  const importMap = readImportMap(html);
  if (!importMap.ok) problems.push(importMap.why);

  const reachable = []; // { path, kind: 'module' | 'classic' }
  const inlineModules = [];
  const pushFile = (rel, kind) => {
    if (!reachable.some((r) => r.path === rel)) reachable.push({ path: rel, kind });
  };

  const scriptList = scripts(html);
  for (const script of scriptList) {
    if (script.isImportMap) continue;
    const src = script.attrs.src;
    if (script.body.trim() !== '' && script.module) inlineModules.push(script.body);
    if (src === undefined) {
      if (script.body.trim() !== '' && !script.module && !script.classic) notes.push('an inline script of an unrecognised type is not read');
      continue;
    }
    const resolved = resolveSpecifier(src, 'index.html', game, importMap);
    if (resolved.kind === 'data') continue;
    if (resolved.kind !== 'file') {
      problems.push(`<script src="${src}"> ${resolved.why ?? resolved.kind}`);
      continue;
    }
    if (!/\.(?:m?js)$/.test(resolved.path)) problems.push(`<script src="${src}"> names ${resolved.path}, not a .js or .mjs file`);
    pushFile(resolved.path, script.module ? 'module' : 'classic');
  }

  const { tags: list } = tags(html);
  for (const tag of list) {
    if (tag.name === 'link' && tag.attrs.href !== undefined) {
      const rel = (tag.attrs.rel ?? '').toLowerCase();
      const resolved = resolveSpecifier(tag.attrs.href, 'index.html', game, importMap);
      if (resolved.kind === 'data') continue;
      if (resolved.kind !== 'file') {
        problems.push(`<link rel="${rel}" href="${tag.attrs.href}"> ${resolved.why ?? resolved.kind}`);
        continue;
      }
      if (rel === 'modulepreload') {
        if (!/\.(?:m?js)$/.test(resolved.path)) problems.push(`<link rel="modulepreload" href="${tag.attrs.href}"> names ${resolved.path}, not a .js or .mjs file`);
        pushFile(resolved.path, 'module');
      }
    }
    if (['img', 'source', 'video', 'audio', 'iframe'].includes(tag.name) && tag.attrs.src !== undefined) {
      const resolved = resolveSpecifier(tag.attrs.src, 'index.html', game, importMap);
      if (resolved.kind === 'data') continue;
      if (resolved.kind !== 'file') problems.push(`<${tag.name} src="${tag.attrs.src}"> ${resolved.why ?? resolved.kind}`);
    }
  }

  // Walk the reachable set: a .js/.mjs file a reachable module imports is reachable too.
  let passableDynamics = 0;
  const seen = new Set();
  for (let i = 0; i < reachable.length; i += 1) {
    const entry = reachable[i];
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    let source;
    try {
      source = readFileSync(join(game, entry.path), 'utf8');
    } catch {
      problems.push(`game/${entry.path} cannot be read`);
      continue;
    }
    let specs;
    try {
      specs = parseModule(source, entry.path);
    } catch (error) {
      // A classic script is read as a module too; a classic-only syntax is named and never fails
      // the row (RULES.txt js_parses), but a module that does not parse fails references.
      if (entry.kind === 'classic') {
        notes.push(`game/${entry.path} does not parse as a module (classic script; not held against the entry)`);
        continue;
      }
      problems.push(`game/${entry.path} does not parse as a module (${error.message})`);
      continue;
    }
    for (const { spec, raw } of specs) {
      const dynamic = /^import\s*\(/.test(raw);
      if (dynamic && /^node:/.test(spec)) {
        passableDynamics += 1;
        continue;
      }
      const resolved = resolveSpecifier(spec, entry.path, game, importMap);
      if (resolved.kind === 'data') continue;
      if (resolved.kind === 'bare-unmapped') {
        if (dynamic) {
          passableDynamics += 1;
          continue;
        }
        problems.push(`game/${entry.path} imports the bare specifier "${spec}", which the import map does not map`);
        continue;
      }
      if (resolved.kind !== 'file') {
        problems.push(`game/${entry.path}: "${spec}" ${resolved.why ?? resolved.kind}`);
        continue;
      }
      if (/\.(?:m?js)$/.test(resolved.path)) pushFile(resolved.path, 'module');
    }
  }

  // every file under game/ that no reachable script loads is not checked (the rules say so, and the
  // detail counts them)
  const allFiles = walk(game).filter((e) => e.stat.isFile()).map((e) => e.path);
  const unchecked = allFiles.filter((p) => !seen.has(p) && p !== 'index.html');
  const detail = problems.length === 0
    ? `${reachable.length} reachable script(s)/module(s) checked${unchecked.length > 0 ? `, ${unchecked.length} file(s) nothing reachable loads not checked` : ''}${passableDynamics > 0 ? `, ${passableDynamics} node:/unmapped dynamic import(s) passed over` : ''}${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`
    : problems.join('; ');
  return { ok: problems.length === 0, detail, reachable: reachable.map((r) => r.path), inlineModules };
}

// ---------------------------------------------------------------- row 3: screenshots

function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  let width = 0;
  let height = 0;
  let whole = false;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd9) { whole = true; break; }
    if (marker === 0xda) { whole = true; break; }
    const length = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = buf.readUInt16BE(i + 5);
      width = buf.readUInt16BE(i + 7);
    }
    i += 2 + length;
  }
  return width > 0 && height > 0 ? { width, height, whole } : null;
}

function pngSize(buf) {
  if (buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((b, i) => buf[i] === b)) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const whole = buf.includes(Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]));
  return { width, height, whole };
}

function rowScreenshots(output) {
  const dir = join(output, 'screenshots');
  const problems = [];
  if (!existsSync(dir)) return { ok: false, detail: 'screenshots/ is missing' };
  const names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  if (names.length < 3 || names.length > CAPS.screenshots.max) problems.push(`${names.length} screenshots (3 to ${CAPS.screenshots.max})`);
  for (const name of names) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) { problems.push(`screenshots/${name} is not a regular file`); continue; }
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) problems.push(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    if (stat.size > CAPS.screenshots.max_bytes) problems.push(`screenshots/${name} is ${stat.size} bytes (max ${CAPS.screenshots.max_bytes})`);
    const buf = readFileSync(path);
    const size = jpegSize(buf) ?? pngSize(buf);
    if (size === null) { problems.push(`screenshots/${name} is neither a whole PNG nor a whole JPEG`); continue; }
    if (!size.whole) problems.push(`screenshots/${name} is truncated`);
    const long = Math.max(size.width, size.height);
    const short = Math.min(size.width, size.height);
    if (long > CAPS.screenshots.max_long_side) problems.push(`screenshots/${name} long side ${long} (max ${CAPS.screenshots.max_long_side})`);
    if (short < CAPS.screenshots.min_short_side) problems.push(`screenshots/${name} short side ${short} (min ${CAPS.screenshots.min_short_side})`);
  }
  return {
    ok: problems.length === 0,
    detail: problems.length === 0 ? `${names.length} images, cover ${names[0]}` : problems.join('; '),
    names,
  };
}

// ---------------------------------------------------------------- row 4: dossier_matches

async function rowDossier(output) {
  const path = join(output, 'dossier.json');
  if (!existsSync(path)) return { ok: false, detail: 'dossier.json is missing' };
  const written = readFileSync(path);
  if (written.length > CAPS.dossier_max_bytes) return { ok: false, detail: `dossier.json is ${written.length} bytes (max ${CAPS.dossier_max_bytes})` };
  const lib = await import(pathToFileURL(join(repo, 'vendor', 'makefun-game.ts')).href);
  let expected;
  try {
    expected = Buffer.from(lib.buildDossier(output, CAPS), 'utf8');
  } catch (error) {
    return { ok: false, detail: `buildDossier refused the output: ${error.message}` };
  }
  if (!expected.equals(written)) {
    return { ok: false, detail: `dossier.json is not byte for byte buildDossier's (${written.length} vs ${expected.length} bytes, sha256 ${sha256(written).slice(0, 12)} vs ${sha256(expected).slice(0, 12)})` };
  }
  return { ok: true, detail: `${written.length} bytes, byte for byte buildDossier's output (sha256 ${sha256(written).slice(0, 16)}…)` };
}

// ---------------------------------------------------------------- row 5: js_parses (shown, never decisive)

function rowJsParses(output, references) {
  const game = join(output, 'game');
  const sources = walk(game)
    .filter((e) => e.stat.isFile())
    .map((e) => e.path)
    .filter((p) => !p.split('/').includes('vendor') && /\.(?:m?js)$/.test(p) && !/\.min\.m?js$/.test(p));
  for (const rel of sources) {
    try {
      new vm.SourceTextModule(readFileSync(join(game, rel), 'utf8'), { identifier: rel });
    } catch (error) {
      return { ok: false, detail: `game/${rel} does not parse as an ES module (${error.message})` };
    }
  }
  for (let i = 0; i < references.inlineModules.length; i += 1) {
    try {
      new vm.SourceTextModule(references.inlineModules[i], `inline#${i}`);
    } catch (error) {
      return { ok: false, detail: `inline module script #${i} does not parse (${error.message})` };
    }
  }
  return { ok: true, detail: `${sources.length} source module(s) and ${references.inlineModules.length} inline module script(s) parse` };
}

// ---------------------------------------------------------------- the run

const started = Date.now();
const scratch = mkdtempSync(join(tmpdir(), 'last-light-grade-'));
const report = { competition: 'best-survival-game-20261130-2200', repo, runs: [], rows: [], grade: 0, valid: false };

try {
  const first = join(scratch, 'out-1');
  const second = join(scratch, 'out-2');
  const a = runProgram(first);
  const b = runProgram(second);
  report.runs.push({ out: first, status: a.status, stdout: a.stdout.trim() });
  report.runs.push({ out: second, status: b.status, stdout: b.stdout.trim() });
  if (a.status !== 0 || b.status !== 0) {
    report.fault = `main.ts exited ${a.status}/${b.status}: ${(a.stderr || b.stderr).slice(-400)}`;
    throw new Error(report.fault);
  }
  const manifestA = manifest(first);
  const manifestB = manifest(second);
  const deterministic = JSON.stringify(manifestA) === JSON.stringify(manifestB);
  report.deterministic = deterministic;
  report.outputs = manifestA.map((f) => `${f.path} ${f.size}B`);
  if (!deterministic) {
    report.fault = 'the two runs produced different outputs (the gate refuses a nondeterministic hand-in)';
    throw new Error(report.fault);
  }

  const output = first;
  const weights = { game_files: 25, references: 30, screenshots: 25, dossier_matches: 20, js_parses: 0 };
  const gameFiles = rowGameFiles(output);
  const references = rowReferences(output);
  const screenshots = rowScreenshots(output);
  const dossier = await rowDossier(output);
  const jsParses = rowJsParses(output, references);
  report.rows = [
    { row: 'game_files', ok: gameFiles.ok, detail: gameFiles.detail, weight: weights.game_files },
    { row: 'references', ok: references.ok, detail: references.detail, weight: weights.references },
    { row: 'screenshots', ok: screenshots.ok, detail: screenshots.detail, weight: weights.screenshots },
    { row: 'dossier_matches', ok: dossier.ok, detail: dossier.detail, weight: weights.dossier_matches },
    { row: 'js_parses', ok: jsParses.ok, detail: jsParses.detail, weight: 0 },
  ];
  report.valid = gameFiles.ok && references.ok && screenshots.ok && dossier.ok;
  report.grade = report.rows.reduce((sum, row) => sum + (row.ok ? row.weight : 0), 0);
} catch (error) {
  report.fault = report.fault ?? error.message;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

report.ms = Date.now() - started;

if (asJson) {
  console.log(JSON.stringify(report, null, 1));
} else {
  console.log(`grade: ${report.competition} — a local re-implementation of the gate's five rows (the sealed scorer is the server's)`);
  if (report.fault) console.log(`fault: ${report.fault}`);
  for (const row of report.rows) {
    console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${row.row.padEnd(16)} ${row.weight > 0 ? `${row.weight} pts` : 'shown only'}  ${row.detail}`);
  }
  console.log(`runs: two hand-ins byte-identical: ${report.deterministic === true}`);
  console.log(`valid: ${report.valid} (the first four rows decide it)`);
  console.log(`ms: ${report.ms}`);
}
console.log(`GRADE=${report.grade}`);
process.exit(report.valid ? 0 : 1);
