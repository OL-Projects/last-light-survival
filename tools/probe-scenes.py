"""Probe candidate screenshot scenes: render each query in headless Chrome and print the frame's
own status line (the same line a screen reader hears), so a frame is chosen on evidence rather than
on a guess. Writes nothing into screenshots/.

  python3 tools/probe-scenes.py "?shot=dusk&seed=7" "?shot=night&seed=13" ...
"""
import json
import pathlib
import subprocess
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent
PORT = 8141


def main(queries):
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
        cwd=str(HERE / "game"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    rows = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            for q in queries:
                page.goto(f"http://127.0.0.1:{PORT}/index.html{q}", wait_until="load")
                try:
                    page.wait_for_function("window.__shotReady === true", timeout=20000)
                except Exception:
                    print(f"{q:<34} TIMEOUT (no __shotReady)")
                    continue
                status = page.eval_on_selector("#status", "el => el.textContent")
                sample = page.evaluate(
                    """() => {
                        const c = document.getElementById('game');
                        const g = c.getContext('2d');
                        const d = g.getImageData(0, 0, c.width, c.height).data;
                        let lit = 0, sum = 0, n = 0;
                        for (let i = 0; i < d.length; i += 4 * 97) {
                            const v = d[i] + d[i + 1] + d[i + 2];
                            sum += v; n += 1;
                            if (v > 24) lit += 1;
                        }
                        return { pixels: n, lit, mean: sum / n };
                    }"""
                )
                print(f"{q:<34} {status}")
                print(f"{'':<34} canvas mean {sample['mean']:.1f}")
                rows.append((q, status))
            if errors:
                print("PAGE ERRORS: " + "; ".join(errors))
            browser.close()
    finally:
        server.terminate()
    return 0


if __name__ == "__main__":
    args = sys.argv[1:] or ["?shot=day&seed=7"]
    sys.exit(main(args))
