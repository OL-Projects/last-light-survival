"""Measure what the judge can actually read on the contact sheet.

The dossier's judge view fits the cover inside 768x480 pixels and shrinks the rest into a row beneath,
so a frame drawn in the game's 1280x720 logical field reaches the judge at 768/1280 = 0.60 of its
drawn size. This script wraps CanvasRenderingContext2D.fillText, stages every scene in shots.json,
and records each string the game draws with the pixel size it was drawn at and the size that survives
the downscale. It also samples the frame's luminance, so a frame that is too dark to read is reported
as such rather than assumed fine.

A criterion-1 element (health readout, hunger readout, inventory, built thing, threat, day/night)
counts as READABLE only when its text survives at >= MIN_PX effective pixels.

  python3 tools/measure-hud.py            # report; exit 1 if a criterion-1 label is below MIN_PX
  python3 tools/measure-hud.py --json     # machine-readable
"""
import json
import pathlib
import subprocess
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent
SHOTS = json.loads((HERE / "shots.json").read_text())
PORT = 8151
# The judge view fits the cover inside 768x480; the game's field is 1280x720.
JUDGE_SCALE = 768 / 1280
MIN_PX = 9.0

# Strings whose readability decides criterion 1 ("a complete survival game ... health and hunger
# readouts, a small inventory, something gathered and something built, and a threat on screen").
CRITERION_1 = [
    ("health readout", "HEALTH"),
    ("hunger readout", "HUNGER"),
    ("inventory wood", "WOOD"),
    ("inventory stone", "STONE"),
    ("inventory berries", "BERRIES"),
]

# Room each label has before it spills out of its panel. Enlarging type is only a fix if the type
# still fits: a string that overruns its panel reads as broken, and that costs the polish criterion.
LIMITS = [
    ("HEALTH", 288.0),
    ("HUNGER", 288.0),
    ("WOOD", 100.0),
    ("STONE", 100.0),
    ("BERRIES", 100.0),
    ("DAY — gather before dusk", 230.0),
    ("NIGHT — stay in the firelight", 230.0),
    ("wall 4 wood", 358.0),
]

HOOK = """
window.__drawn = [];
const orig = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
  try {
    const m = /(\\d+(?:\\.\\d+)?)px/.exec(String(this.font || ''));
    window.__drawn.push({ text: String(value), px: m ? parseFloat(m[1]) : 0, x: x, y: y,
                          width: this.measureText(String(value)).width,
                          align: this.textAlign, font: String(this.font || '') });
  } catch (e) {}
  return orig.call(this, value, x, y, ...rest);
};
"""


def main(argv):
    as_json = "--json" in argv
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
        cwd=str(HERE / "game"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    report = {"judge_scale": JUDGE_SCALE, "min_px": MIN_PX, "frames": []}
    failures = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            page.add_init_script(HOOK)
            for shot in SHOTS:
                page.goto(f"http://127.0.0.1:{PORT}/index.html{shot['query']}", wait_until="load")
                page.wait_for_function("window.__shotReady === true", timeout=20000)
                drawn = page.evaluate("() => window.__drawn")
                sample = page.evaluate(
                    """() => {
                        const c = document.getElementById('game');
                        const g = c.getContext('2d');
                        const d = g.getImageData(0, 0, c.width, c.height).data;
                        let dark = 0, n = 0, sum = 0, darkSum = 0;
                        for (let i = 0; i < d.length; i += 4 * 53) {
                            const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
                            sum += v; n += 1;
                            if (v < 24) { dark += 1; darkSum += v; }
                        }
                        // The character, found by its own palette colours (skin and cloak). Criterion 1
                        // asks for "a character on a world": if the player does not stand out from the
                        // ground behind it, the frame fails that before anything else is looked at.
                        // Stray blends of the palette read as the character too, so find the densest
                        // 40px cell of matches first and measure only around the winning cell: the
                        // sprite is the one place these colours are drawn solid and together.
                        const SKIN = [232, 217, 181], CLOAK = [181, 83, 63];
                        const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
                        const L = (r, g2, b) => 0.2126 * lin(r) + 0.7152 * lin(g2) + 0.0722 * lin(b);
                        const CELL = 40;
                        const cells = new Map();
                        for (let y = 0; y < c.height; y += 1) {
                            for (let x = 0; x < c.width; x += 1) {
                                const i = (y * c.width + x) * 4;
                                const r = d[i], g2 = d[i + 1], b = d[i + 2];
                                const ds = Math.abs(r - SKIN[0]) + Math.abs(g2 - SKIN[1]) + Math.abs(b - SKIN[2]);
                                const dc = Math.abs(r - CLOAK[0]) + Math.abs(g2 - CLOAK[1]) + Math.abs(b - CLOAK[2]);
                                if (ds < 30 || dc < 30) {
                                    const key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
                                    cells.set(key, (cells.get(key) || 0) + 1);
                                }
                            }
                        }
                        let bestKey = null, bestN = 0;
                        for (const [k, v] of cells) if (v > bestN) { bestN = v; bestKey = k; }
                        if (bestKey === null || bestN < 20) return { mean: sum / n, dark_share: dark / n, subject: null };
                        const [bc, br] = bestKey.split(',').map(Number);
                        const gx = bc * CELL + CELL / 2, gy = br * CELL + CELL / 2;
                        let px = 0, sx = 0, sy = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
                        for (let y = 0; y < c.height; y += 1) {
                            for (let x = 0; x < c.width; x += 1) {
                                if (Math.hypot(x - gx, y - gy) > 46) continue;
                                const i = (y * c.width + x) * 4;
                                const r = d[i], g2 = d[i + 1], b = d[i + 2];
                                const ds = Math.abs(r - SKIN[0]) + Math.abs(g2 - SKIN[1]) + Math.abs(b - SKIN[2]);
                                const dc = Math.abs(r - CLOAK[0]) + Math.abs(g2 - CLOAK[1]) + Math.abs(b - CLOAK[2]);
                                if (ds < 30 || dc < 30) {
                                    px += 1; sx += x; sy += y;
                                    if (x < x0) x0 = x; if (x > x1) x1 = x;
                                    if (y < y0) y0 = y; if (y > y1) y1 = y;
                                }
                            }
                        }
                        if (px < 40) return { mean: sum / n, dark_share: dark / n, subject: null };
                        let inSum = 0, inN = 0, outSum = 0, outN = 0, outMax = 0;
                        const cx = sx / px, cy = sy / px, rad = Math.max(x1 - x0, y1 - y0) / 2 + 4;
                        for (let y = Math.max(0, Math.floor(y0 - 70)); y < Math.min(c.height, y1 + 70); y += 1) {
                            for (let x = Math.max(0, Math.floor(x0 - 70)); x < Math.min(c.width, x1 + 70); x += 1) {
                                const i = (y * c.width + x) * 4;
                                const lum = L(d[i], d[i + 1], d[i + 2]);
                                const dist = Math.hypot(x - cx, y - cy);
                                if (dist <= rad) { inSum += lum; inN += 1; }
                                else { outSum += lum; outN += 1; if (lum > outMax) outMax = lum; }
                            }
                        }
                        const inL = inN ? inSum / inN : 0, outL = outN ? outSum / outN : 0;
                        return {
                            mean: sum / n, dark_share: dark / n,
                            subject: { pixels: px, w: x1 - x0 + 1, h: y1 - y0 + 1,
                                       contrast: (Math.max(inL, outL) + 0.05) / (Math.min(inL, outL) + 0.05),
                                       in_lum: inL, out_lum: outL },
                        };
                    }"""
                )
                # Every distinct string, at its smallest drawn size.
                smallest = {}
                for item in drawn:
                    key = item["text"]
                    if key not in smallest or item["px"] < smallest[key]["px"]:
                        smallest[key] = item
                rows = []
                for label, needle in CRITERION_1:
                    hit = next((v for k, v in smallest.items() if needle in k.upper()), None)
                    if hit is None:
                        rows.append({"element": label, "text": None, "px": 0,
                                     "effective_px": 0.0, "readable": False})
                        failures.append(f"{shot['name']}: no {label} text drawn")
                        continue
                    eff = hit["px"] * JUDGE_SCALE
                    ok = eff >= MIN_PX
                    rows.append({"element": label, "text": hit["text"][:48], "px": hit["px"],
                                 "effective_px": round(eff, 1), "readable": ok})
                    if not ok:
                        failures.append(
                            f"{shot['name']}: {label} '{hit['text'][:32]}' is {hit['px']}px, "
                            f"{eff:.1f}px to the judge (min {MIN_PX})")
                min_px = min((v["px"] for v in smallest.values()), default=0)
                fits = []
                for needle, room in LIMITS:
                    hit = next((d for d in drawn if needle in d["text"]), None)
                    if hit is None:
                        continue
                    w = hit["width"]
                    fits.append({"text": hit["text"][:40], "width": round(w, 1), "room": room,
                                 "fits": w <= room})
                    if w > room:
                        failures.append(
                            f"{shot['name']}: '{hit['text'][:32]}' is {w:.0f}px wide in {room:.0f}px of room")
                report["frames"].append({
                    "name": shot["name"], "query": shot["query"],
                    "mean_luma": round(sample["mean"], 1),
                    "dark_share": round(sample["dark_share"], 3),
                    "subject": None if sample["subject"] is None else {
                        **sample["subject"],
                        "contrast": round(sample["subject"]["contrast"], 2),
                        "in_lum": round(sample["subject"]["in_lum"], 3),
                        "out_lum": round(sample["subject"]["out_lum"], 3),
                    },
                    "strings": len(smallest), "smallest_drawn_px": min_px,
                    "smallest_effective_px": round(min_px * JUDGE_SCALE, 1),
                    "criterion1": rows,
                    "fits": fits,
                })
                if not as_json:
                    print(f"{shot['name']:<12} mean luma {sample['mean']:6.1f}  "
                          f"dark {sample['dark_share'] * 100:5.1f}%  "
                          f"strings {len(smallest):3d}  smallest {min_px:g}px -> "
                          f"{min_px * JUDGE_SCALE:.1f}px")
                    s = sample["subject"]
                    if s is None:
                        print("  SUBJECT  no character pixels found in this frame")
                        failures.append(f"{shot['name']}: no character pixels found")
                    else:
                        print(f"  subject  character {s['pixels']}px ({s['w']}x{s['h']}), "
                              f"contrast {s['contrast']:.2f}:1 "
                              f"(in {s['in_lum']:.3f} vs out {s['out_lum']:.3f})")
                    for r in rows:
                        mark = "ok  " if r["readable"] else "THIN"
                        print(f"  {mark} {r['element']:<18} {r['px']:>4g}px -> "
                              f"{r['effective_px']:>5.1f}px  {r['text'] or '(absent)'}")
                    bad = [f for f in fits if not f["fits"]]
                    print(f"  {'wide' if bad else 'fit '} {len(fits) - len(bad)}/{len(fits)} "
                          f"measured labels inside their panel")
                    for f in bad:
                        print(f"       OVERFLOW '{f['text']}' {f['width']:.0f}px > {f['room']:.0f}px")
            browser.close()
    finally:
        server.terminate()

    if as_json:
        print(json.dumps(report, indent=2))
    if failures:
        print("FAIL")
        for f in failures:
            print("  " + f)
        return 1
    print(f"OK every criterion-1 label survives at >= {MIN_PX}px to the judge")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
