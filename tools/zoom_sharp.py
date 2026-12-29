#!/usr/bin/env python3
"""How soon a large picture is sharp after somebody zooms in to it, in a real window on a Mac.

    python3 -I tools/zoom_sharp.py [--front] [--again N] [--out FILE] PROGRAM [PROGRAM ...]

--front   the window opens in front and takes the keyboard. Without it, it stays behind the others (NAPKIN_QA_QUIET=1), for a
          Mac that somebody is using

A board of twelve 6000x4000 photos is opened, all in view. Then the camera flies into one of them, in 0.25, 0.5, 1 and 3 seconds,
and a little to the side. Each time it says how long after the camera stopped the last sharper image came to the screen: with less than 0
it was as sharp as it gets before the camera stood still. Each flight begins on a program that was
just opened, N times over (5); the table has the medians, and the slowest in brackets.

It drives the window of perf_images.py. On one of GitHub's Macs:

    gh workflow run mac.yml --ref BRANCH -f minutes=40 -f run='scripts/build.sh && python3 -I tools/zoom_sharp.py --front target/release/napkin'"""
import argparse, concurrent.futures, importlib.util, json, math, os, pathlib, random, statistics, subprocess, tempfile, time

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("perf_images", HERE / "perf_images.py")
pi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pi)
SIZE, TIMES = (6000, 4000), (0.25, 0.5, 1.0, 3.0)


def photo(i, folder):
    path = folder / f"photo-{i}.png"
    pi.png(path, SIZE[0], pi.scene(random.Random(i), *SIZE, 14))
    return pi.as_jpeg(path)


def board(folder):
    (folder / "images").mkdir(parents=True)
    with concurrent.futures.ProcessPoolExecutor(3, initializer=os.nice, initargs=(19,)) as pool: files = list(pool.map(photo, range(12), [folder / "images"] * 12))
    cards = [dict(id=f"photo-{i}", x=i % 4 * 320.0, y=i // 4 * 220.0, w=300.0, h=200.0, title=f"photo-{i}", code=pi.code(1, i), kind="image", image=str(p)) for i, p in enumerate(files)]
    keep = folder / ".canvas-data/projects/default"
    keep.mkdir(parents=True)
    (keep / "board.json").write_text(json.dumps(dict(cards=cards, edges=[])))
    return folder


class Arrivals:
    """When the last sharper image came to the screen. Others may leave in the same frame."""

    def __init__(s): s.had, s.at = None, None

    def look(s, frame):
        had = (frame["sharpMb"], frame["details"], len(frame.get("waits", [])))
        if s.had and any(now > before for now, before in zip(had, s.had)): s.at = time.perf_counter()
        s.had = had


def fly(exe, folder, home, seconds, front, rest=False):
    home.mkdir(exist_ok=True)
    w = pi.Window(exe, folder, home, front)
    w.first(12)
    w.settle(1.0)
    st = w.ask("shortcut", key="Digit1", shift=True)
    w.settle(0.6)
    box = next(c for c in st["cards"] if c["id"] == "photo-5")["screen"]
    at, whole = dict(x=box["x"] + box["w"] * 0.4, y=box["y"] + box["h"] * 0.45), 100 * math.log(pi.MOST_ZOOM / st["camera"]["z"])
    seen, costs = Arrivals(), []

    def turn(**by):
        f = w.ask("wheel", **at, **by)["frame"]
        costs.append(f["syncMs"] + f["texturesMs"] + f["drawMs"])
        seen.look(f)

    def sharp_after():
        """From now on."""
        stopped = time.perf_counter()
        while time.perf_counter() - stopped < 1.5:
            seen.look(w.ask("state")["frame"])
            time.sleep(0.004)
        return stopped

    began, sent = time.perf_counter(), 0.0
    while True:
        t = min((time.perf_counter() - began) / seconds, 1)
        want = whole * t * t * (3 - 2 * t)
        turn(dx=0, dy=want - sent, zoom=True)
        sent = want
        if t >= 1: break
    stopped = sharp_after()
    after = seen.at - stopped if seen.at else 0.0
    # Beside it, on the same picture
    seen.at = None
    for _ in range(12): turn(dx=-30, dy=0)
    stopped = sharp_after()
    beside = max(seen.at - stopped, 0) if seen.at else 0.0
    most = w.watch.memory()["footprint_most"]
    if rest: time.sleep(7)
    memory = w.watch.memory()["footprint"]
    w.quit()
    return dict(after=after, beside=beside, worst=max(costs), frames=len(costs), most=most, memory=memory)


def main():
    ask = argparse.ArgumentParser()
    ask.add_argument("--front", action="store_true")
    ask.add_argument("--again", type=int, default=5)
    ask.add_argument("--out", type=pathlib.Path)
    ask.add_argument("programs", nargs="+")
    a = ask.parse_args()
    all_of = {}
    with tempfile.TemporaryDirectory() as root:
        root = pathlib.Path(root).resolve()
        folder = board(root / "board")
        for n, exe in enumerate(a.programs):
            name = subprocess.run([exe, "--version"], capture_output=True, text=True).stdout.strip() + f" ({n + 1})"
            fly(exe, folder, root / f"home{n}", 0.5, a.front)  # Its previews are on disk from now on.
            print(name, flush=True)
            for seconds in TIMES:
                runs = [fly(exe, folder, root / f"home{n}", seconds, a.front, i == a.again - 1) for i in range(a.again)]
                all_of.setdefault(name, {})[seconds] = runs
                def said(key): return f"{statistics.median(r[key] for r in runs):+.2f} s ({max(r[key] for r in runs):+.2f})"
                print(f"  zoomed in {seconds} s: sharp {said('after')}, beside it {said('beside')}; {min(r['frames'] for r in runs)} frames or more, slowest {max(r['worst'] for r in runs):.1f} ms, "
                      f"memory {runs[-1]['memory']} MB at rest, at most {max(r['most'] for r in runs)}", flush=True)
    if a.out: a.out.write_text(json.dumps(all_of, indent=1))


if __name__ == "__main__": main()
