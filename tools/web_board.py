#!/usr/bin/env python3
"""The board in the browser, used as a person would: python3 -I tools/web_board.py [folder for pictures]

Starts a server on a copy of examples/demo-deck for each part of tools/web_board.mjs, opens it in Chrome and works
there with real mouse, key and touch events: draws, arranges cards, edits a slide, switches boards. Needs target/release/napkin and Node 22 or newer."""
import os, pathlib, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from chrome_guard import Chrome

NAPKIN = HERE.parent / "target/release/napkin"
PARTS = ["mouse", "cards", "slide", "notes", "menu", "boards", "connection", "touch"]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(url):
    for _ in range(100):
        try:
            return urllib.request.urlopen(url, timeout=1).read()
        except OSError:
            time.sleep(0.1)
    raise SystemExit(f"no answer from {url}")


def run(part, shots):
    with tempfile.TemporaryDirectory(prefix="web-board-") as home:
        shutil.copytree(HERE.parent / "examples/demo-deck", f"{home}/deck")
        port, chrome_port = free_port(), free_port()
        env = {k: v for k, v in os.environ.items() if not k.startswith("NAPKIN_")} | {"HOME": home, "NAPKIN_HOME": f"{home}/.napkin"}
        server = subprocess.Popen([NAPKIN, "serve", f"{home}/deck", "--port", str(port)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            wait_for(f"http://127.0.0.1:{port}/health")
            with Chrome("web-board", ["--headless=new", f"--remote-debugging-port={chrome_port}", "--no-first-run", "--hide-scrollbars", "about:blank"]):
                wait_for(f"http://127.0.0.1:{chrome_port}/json/version")
                return subprocess.run(["node", HERE / "web_board.mjs", part, str(chrome_port), f"http://127.0.0.1:{port}/", shots],
                                      capture_output=True, text=True, timeout=180)
        finally:
            server.terminate()
            server.wait()


def main():
    shots = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else ""
    if shots:
        os.makedirs(shots, exist_ok=True)
    with ThreadPoolExecutor(3) as pool:
        results = list(pool.map(lambda part: run(part, shots), PARTS))
    for part, r in zip(PARTS, results):
        print(f"== {part}\n{r.stdout}{r.stderr}", end="")
    sys.exit(any(r.returncode for r in results))


if __name__ == "__main__":
    main()
