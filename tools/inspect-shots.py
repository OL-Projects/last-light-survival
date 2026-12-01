"""Render the game's own screenshot scenes in headless Chrome and read back what each frame shows.

The game paints a plain-text summary of every staged frame into #status (main.js runShot), which is
the same line a screen reader hears. That line is the objective record of what the frame contains:
health, hunger, inventory, walls built, fires built, hollows on screen. This script prints it for
each scene in shots.json and samples the canvas so a blank frame cannot pass for a screenshot.
"""
import json
import pathlib
import subprocess
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent
SHOTS = json.loads((HERE / "shots.json").read_text())
PORT = 8137


def main() -> int:
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
        cwd=str(HERE / "game"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
            for shot in SHOTS:
                page.goto(f"http://127.0.0.1:{PORT}/index.html{shot['query']}", wait_until="load")
                page.wait_for_function("window.__shotReady === true", timeout=15000)
                status = page.eval_on_selector("#status", "el => el.textContent")
                sample = page.evaluate(
                    """() => {
                        const c = document.getElementById('game');
                        const g = c.getContext('2d');
                        const d = g.getImageData(0, 0, c.width, c.height).data;
                        let lit = 0, sum = 0;
                        for (let i = 0; i < d.length; i += 4 * 97) {
                            const v = d[i] + d[i + 1] + d[i + 2];
                            sum += v;
                            if (v > 24) lit += 1;
                        }
                        return { pixels: Math.floor(d.length / (4 * 97)), lit, mean: sum / (d.length / (4 * 97)) };
                    }"""
                )
                print(f"{shot['name']:<12} {status}")
                print(f"{'':<12} canvas: {sample['lit']}/{sample['pixels']} sampled pixels lit, mean {sample['mean']:.1f}")
            if errors:
                print("PAGE ERRORS: " + "; ".join(errors))
                return 1
            browser.close()
    finally:
        server.terminate()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
