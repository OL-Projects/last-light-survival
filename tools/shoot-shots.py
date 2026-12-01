"""Take the entry's screenshots from the game's own code, in headless Chrome, at the gate's own size.

Every frame is a real render of game/index.html staged by ?shot=<scene>&seed=<n> (shots.js plays the
real rules forward with a deterministic autopilot, so no frame is posed by hand). After each capture
the frame's own status line is read back and printed, so what the frame contains — health, hunger,
inventory, walls, fires, hollows — is recorded with the bytes.

The cover is the first name by sort order. It must show a threat (hollows>=1): criterion 1 of the
judge's rubric asks for "a threat on screen", and the cover is the image shown largest.

  python3 tools/shoot-shots.py            # capture every scene in shots.json
  python3 tools/shoot-shots.py --check    # capture into a temp dir and verify, writing nothing

Exit 0 only when every frame rendered, no page error was raised, and the cover shows a threat.
"""
import json
import pathlib
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent.parent
SHOTS = json.loads((HERE / "shots.json").read_text())
OUT = HERE / "screenshots"
PORT = 8143
VIEW = {"width": 1280, "height": 720}


def parse_status(text):
    """Turn the frame's status line into a dict: 'shot night screen=play hp=100 ... hollows=2'."""
    out = {}
    for token in text.split():
        if "=" in token:
            key, _, value = token.partition("=")
            out[key] = value
    return out


def main(argv):
    check_only = "--check" in argv
    dest = pathlib.Path(tempfile.mkdtemp(prefix="shots-")) if check_only else OUT
    dest.mkdir(parents=True, exist_ok=True)

    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
        cwd=str(HERE / "game"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    failures = []
    frames = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport=VIEW, device_scale_factor=1)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            for shot in SHOTS:
                page.goto(f"http://127.0.0.1:{PORT}/index.html{shot['query']}", wait_until="load")
                try:
                    page.wait_for_function("window.__shotReady === true", timeout=20000)
                except Exception:
                    failures.append(f"{shot['name']}: never became ready")
                    continue
                status = page.eval_on_selector("#status", "el => el.textContent")
                facts = parse_status(status)
                path = dest / shot["name"]
                page.screenshot(path=str(path), type="jpeg", quality=88)
                size = path.stat().st_size
                print(f"{shot['name']:<14} {status}")
                print(f"{'':<14} {size} bytes")
                if size > 262144:
                    failures.append(f"{shot['name']}: {size} bytes over the 256 KiB cap")
                frames.append((shot["name"], facts, size))
            if errors:
                failures.append("page errors: " + "; ".join(errors))
            browser.close()
    finally:
        server.terminate()

    if frames:
        cover_name, cover, _ = frames[0]
        if int(cover.get("hollows", "0")) < 1:
            failures.append(f"cover {cover_name} shows no threat (hollows=0)")
        if cover.get("screen") != "play":
            failures.append(f"cover {cover_name} is screen={cover.get('screen')}, not gameplay")
        # Every frame must be a real gameplay frame: a title or death screen wastes a judge slot.
        for name, facts, _ in frames:
            if facts.get("screen") != "play":
                failures.append(f"{name} is screen={facts.get('screen')}, not gameplay")

    if failures:
        print("FAIL")
        for f in failures:
            print("  " + f)
        return 1
    print(f"OK {len(frames)} frame(s) written to {dest}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
