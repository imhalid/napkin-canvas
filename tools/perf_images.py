#!/usr/bin/env python3
"""A board of hundreds of pictures in a real window on a Mac: how soon it opens, what its frames cost, memory, idle.

    python3 -I tools/perf_images.py [--images 300] [--slides 20] [--out DIR] [--front]    target/release/napkin
    python3 -I tools/perf_images.py --compare OLD NEW [...]                                two programs on the same board
    python3 -I tools/perf_images.py --make DIR [--images N] [--slides M]                   only writes the board, on any system

--images  how many: every other one a 2880x1800 PNG that looks like a screenshot, the rest 1920x1080 photos.
          One more is cut off after a third: a damaged file must not end the program
--slides  copies of the pages in examples/demo-deck
--front   the window opens in front and takes the keyboard. Without it, it stays behind the others (NAPKIN_QA_QUIET=1), for a
          Mac that someone works on. Frame times are to be measured in front
--out     where pictures and perf_images.json go. Without it nobody looks whether the picture up close is sharp

On one of GitHub's Macs, where nobody is disturbed:

    gh workflow run mac.yml --ref BRANCH -f minutes=40 -f run='scripts/build.sh && python3 -I tools/perf_images.py --front --out "$OUT"'

The same beside a release, 0.4.0 here:

    gh workflow run mac.yml --ref BRANCH -f minutes=60 -f run='scripts/build.sh && curl -fsSLo old.zip https://github.com/rassul-red/napkin-canvas/releases/download/v0.4.0/Napkin-Canvas-0.4.0-macos-arm64.zip && ditto -x -k old.zip old && python3 -I tools/perf_images.py --front --out "$OUT" --compare "old/Napkin Canvas.app/Contents/MacOS/napkin" target/release/napkin'

What the numbers are:

- `cold` is a board without .canvas-data/thumbs, `warm` the same board opened again. The files were read once before, so both
  find them in the system's memory: neither says how fast the disk is.
- `first frame` is from the start of the program to its first answer about the board, which it gives after a frame. `at rest` is
  when it last used more than a tenth of a processor.
- A frame costs sync + textures + draw, by the program's own clock and without the wait for the display. `fps` is what the
  program says, and here each frame also waits for this script to ask for it.
- `footprint` is the memory that Activity Monitor shows, `rss` what is resident. `most` is since the line before, looked at
  twenty times a second.

GitHub's Macs are virtual: compare two programs on one, not one of them with a Mac on a desk. Uses a home, boards and ports of
its own and ends what it started. Ends with 1 when a check of the program (with --compare, of the new one) failed."""
import argparse, concurrent.futures, ctypes, hashlib, json, math, os, pathlib, platform, random, shutil, signal, socket, statistics
import subprocess, sys, tempfile, threading, time, uuid, zlib

HERE = pathlib.Path(__file__).resolve().parent.parent
SCREENSHOT, PHOTO = (2880, 1800), (1920, 1080)
STRIPES = 640, 320  # In the middle of each screenshot, two pixels light and two dark: gone in anything but the file itself.
MOST_ZOOM = 8.0
PATIENCE = 600  # Seconds. An old version unpacks every picture before it answers.


# ---- pictures, without anything to install


def png(path, w, rows):
    def chunk(kind, data): return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")
    head = w.to_bytes(4, "big") + len(rows).to_bytes(4, "big") + bytes([8, 2, 0, 0, 0])
    packed = zlib.compress(b"".join(b"\0" + row for row in rows), 1)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", packed) + chunk(b"IEND", b""))


def as_jpeg(source):
    """The photo as a JPEG by what the system has, which on a Mac is always sips. With nothing it stays a PNG."""
    to = source.with_suffix(".jpg")
    if shutil.which("sips"):
        command = ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "85", str(source), "--out", str(to)]
    elif shutil.which("ffmpeg"):
        command = ["ffmpeg", "-loglevel", "error", "-y", "-i", str(source), "-q:v", "3", str(to)]
    else:
        return source
    if subprocess.run(command, capture_output=True, timeout=120).returncode or not to.exists():
        to.unlink(missing_ok=True)
        return source
    source.unlink()
    return to


def lay(rows, x, y, h, pixels):
    """Puts the same `pixels` on `h` rows. Rows that are one object stay one, which is what makes this fast."""
    last = made = None
    for i in range(y, y + h):
        if rows[i] is not last:
            last = rows[i]
            made = last[:3 * x] + pixels + last[3 * x + len(pixels):]
        rows[i] = made


def scene(rng, w, h, grain):
    """Sky, haze, hills and film grain. Rows are added up as whole numbers: no byte of a sum gets past 255."""
    n = 3 * w

    def waves(high, *lengths):
        phases = [(6.283 / (w * length), rng.uniform(0, 6.283)) for length in lengths]
        level = [sum(math.sin(x * k + p) for k, p in phases) / len(phases) for x in range(2 * w)]
        return bytes(v for u in level for v in [int((u + 1) / 2 * high)] * 3)

    haze, ripples = waves(60, 0.9, 0.37, 0.21), waves(34, 0.11, 0.047, 0.031)
    noise = rng.randbytes(n + 65536).translate(bytes(v * (grain + 1) >> 8 for v in range(256)))
    above, below = [[rng.randrange(20, 140) for _ in range(3)] for _ in range(2)]
    hills = [(rng.randrange(w), int(h * rng.uniform(0.35, 0.75)), rng.uniform(0.8, 2.4)) for _ in range(4)]
    darker = bytes(v * 7 // 10 for v in range(256))
    drift, slant, rows = rng.uniform(0.3, 1.1) * h, rng.randrange(1, 5), []
    for y in range(h):
        t = y / h
        parts = [
            bytes(int(a + (b - a) * t) for a, b in zip(above, below)) * w,
            haze[3 * int(w * (0.5 + 0.49 * math.sin(y / drift))):][:n], ripples[3 * (y * slant % w):][:n], noise[rng.randrange(65536):][:n],
        ]
        row = sum(int.from_bytes(p, "little") for p in parts).to_bytes(n, "little")
        for middle, top, slope in hills:
            if y > top:
                a, b = max(middle - int((y - top) * slope), 0), min(middle + int((y - top) * slope), w)
                row = row[:3 * a] + row[3 * a:3 * b].translate(darker) + row[3 * b:]
        rows.append(row)
    return rows


def letters(rng, dot):
    """The seven rows of a long line of made-up letters, 1 where there is ink. A dot is `dot` pixels wide."""
    shapes = [b"".join((b"\1" if bits >> k & 1 else b"\0") * 3 * dot for k in range(6)) for bits in range(32)]
    line = [[] for _ in range(7)]
    for _ in range(200):
        space = rng.random() < 0.16
        for part in line: part.append(shapes[0 if space else rng.getrandbits(5)])
    return [b"".join(part) for part in line]


def screenshot(rng):
    """An app window: bars, a list, text, a photo, charts, all with hard edges."""
    w, h = SCREENSHOT
    paper, panel, ink, edge = (24, 38, 214, 66) if rng.random() < 0.4 else (255, 243, 40, 216)
    accent = bytes(rng.choice([(37, 99, 235), (220, 38, 38), (5, 150, 105), (217, 119, 6), (124, 58, 237), (219, 39, 119)]))
    rows = [bytes([paper]) * 3 * w] * h
    lines = {dot: letters(rng, dot) for dot in (3, 6)}
    def box(x, y, bw, bh, color): lay(rows, x, y, bh, (color if isinstance(color, bytes) else bytes([color]) * 3) * bw)

    def text(x, y, tw, dot, on):
        tone, skip = bytes([on, ink]) + bytes(254), 18 * dot * rng.randrange(50)
        for i, part in enumerate(lines[dot]): lay(rows, x, y + i * dot, dot, part[skip:skip + 3 * tw].translate(tone))

    box(0, 0, w, 88, panel)
    for i, color in enumerate(((255, 95, 87), (254, 188, 46), (40, 200, 64))): box(36 + 40 * i, 32, 24, 24, bytes(color))
    text(1180, 34, 520, 3, panel)
    box(0, 88, 500, h - 88, panel)
    box(0, 86, w, 2, edge)
    for i in range(21): text(72, 140 + 78 * i, rng.randrange(150, 390), 3, panel)
    box(28, 126 + 78 * rng.randrange(21), 10, 48, accent)
    text(560, 140, rng.randrange(600, 1150), 6, paper)
    for y in range(230, 700, 42): text(560, y, rng.randrange(700, 1180), 3, paper)
    for y in range(750, 1060, 42): text(560, y, rng.randrange(200, 500), 3, paper)
    for i, row in enumerate(scene(rng, 1040, 920, 5)): lay(rows, 1800, 140 + i, 1, row)
    for x in range(560, 2800, 580):
        box(x, 1120, 540, 620, edge)
        box(x + 2, 1122, 536, 616, panel)
        text(x + 36, 1160, rng.randrange(200, 440), 3, panel)
        for i in range(8):
            tall = rng.randrange(40, 460)
            box(x + 40 + 58 * i, 1700 - tall, 40, tall, accent if rng.random() < 0.7 else edge)
    box((w - STRIPES[0]) // 2, (h - STRIPES[1]) // 2, *STRIPES, 0)
    lay(rows, (w - STRIPES[0]) // 2, (h - STRIPES[1]) // 2, STRIPES[1], (b"\0" * 6 + b"\xff" * 6) * (STRIPES[0] // 4))
    return rows


def draw(i, folder):
    """Picture `i` of a board, the same one each time."""
    rng = random.Random(i)
    if i % 2:
        path = folder / f"photo-{i + 1:04}.png"
        png(path, PHOTO[0], scene(rng, *PHOTO, 14))
        return as_jpeg(path)
    path = folder / f"screenshot-{i + 1:04}.png"
    png(path, SCREENSHOT[0], screenshot(rng))
    return path


# ---- the board


class Board:
    def __init__(s, folder, images, slides):
        """Writes the files, and lays them out as pasting them does: in rows, 480 wide, 20 apart."""
        s.folder = folder.resolve()
        (s.folder / "images").mkdir(parents=True)
        pages = sorted((HERE / "examples/demo-deck").glob("*.html"))
        shutil.copy(HERE / "examples/demo-deck/tokens.css", s.folder)
        s.pages = [shutil.copy(pages[i % len(pages)], s.folder / f"slide-{i + 1:03}.html") for i in range(slides)]
        with concurrent.futures.ProcessPoolExecutor() as pool:
            s.pictures = list(pool.map(draw, range(images), [s.folder / "images"] * images, chunksize=4))
        cut = s.folder / "images/cut-off.png"
        whole = s.pictures[0].read_bytes()
        cut.write_bytes(whole[:len(whole) // 3])
        s.pictures.append(cut)

        rng, s.cards = random.Random(0), []
        things = [(p, PHOTO, 1) for p in s.pages] + [(p, PHOTO if p.stem.startswith("photo") else SCREENSHOT, 2) for p in s.pictures]
        across, x, y, tall = math.ceil(math.sqrt(len(things))), 0.0, 0.0, 0.0
        for i, (path, size, sheet) in enumerate(things):
            if i % across == 0 and i: x, y, tall = 0.0, y + tall + 20, 0.0
            scale = min(480 / size[0], 540 / size[1])
            w, h = float(round(size[0] * scale)), float(round(size[1] * scale))
            at = i if sheet == 1 else i - slides
            card = dict(id=str(uuid.UUID(int=rng.getrandbits(128), version=4)), x=x, y=y, w=w, h=h, title=path.stem, code=code(sheet, at))
            if sheet == 1:
                card |= dict(kind="artboard", htmlPath=str(path), viewport=size, order=i + 1, revision=hashlib.sha256(path.read_bytes()).hexdigest())
            else:
                card |= dict(kind="image", image=str(path))
            s.cards.append(card)
            x, tall = x + w + 20, max(tall, h)
        s.reset()

    def reset(s):
        """As if it had never been open."""
        shutil.rmtree(s.folder / ".canvas-data", ignore_errors=True)
        keep = s.folder / ".canvas-data/projects/default"
        keep.mkdir(parents=True)
        (keep / "board.json").write_text(json.dumps(dict(cards=s.cards, edges=[]), indent=2) + "\n")

    def about(s):
        kinds = [p.suffix[1:] for p in s.pictures]
        return dict(pictures=len(kinds), png=kinds.count("png"), jpg=kinds.count("jpg"), slides=len(s.pages), mb=round(sum(p.stat().st_size for p in s.pictures) / 1e6))


def code(sheet, i):
    name, n = "", i + 1
    while n:
        n, letter = divmod(n - 1, 26)
        name = chr(65 + letter) + name
    return f"{sheet}{name}"


# ---- the program


class Broken(Exception): pass


class Watch(threading.Thread):
    """Looks at a process twenty times a second: its memory, and when it last had something to do."""

    def __init__(s, pid):
        super().__init__(daemon=True)
        s.pid, s.lock, s.busy_at, s.cpu, s.now, s.most = pid, threading.Lock(), time.perf_counter(), 0.0, (0, 0), (0, 0)
        s.lib = ctypes.CDLL("/usr/lib/libproc.dylib")
        base = (ctypes.c_uint32 * 2)()
        ctypes.CDLL(None).mach_timebase_info(base)
        s.tick = base[0] / base[1] / 1e9
        s.start()

    def run(s):
        # rusage_info_v4 in u64: 2 user, 3 system, 8 resident_size, 9 phys_footprint
        r, before = (ctypes.c_uint64 * 64)(), None
        while not s.lib.proc_pid_rusage(s.pid, 4, ctypes.byref(r)):
            at, cpu, now = time.perf_counter(), (r[2] + r[3]) * s.tick, (r[8] / 1048576, r[9] / 1048576)
            with s.lock:
                if before and cpu - before[1] > 0.1 * (at - before[0]): s.busy_at = at
                s.cpu, s.now, s.most = cpu, now, tuple(map(max, s.most, now))
            before = at, cpu
            time.sleep(0.05)

    def memory(s):
        """MB now, and the most since this was last asked."""
        with s.lock: now, most, s.most = s.now, s.most, s.now
        return dict(rss=round(now[0]), rss_most=round(most[0]), footprint=round(now[1]), footprint_most=round(most[1]))


class Window:
    running = []

    def __init__(s, exe, folder, home, front):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        s.sock, s.log = str(home / f"qa{port}"), home / "log.txt"
        env = {k: v for k, v in os.environ.items() if not k.startswith("NAPKIN_")}
        env |= dict(HOME=str(home), NAPKIN_HOME=str(home / ".napkin"), NAPKIN_QA_SOCK=s.sock)
        if not front: env["NAPKIN_QA_QUIET"] = "1"
        with open(s.log, "a") as log:
            s.began = time.perf_counter()
            s.p = subprocess.Popen([exe, "open", str(folder), "--port", str(port), "--dark"], env=env, stdout=log, stderr=log)
        Window.running.append(s)
        s.watch = Watch(s.p.pid)

    def alive(s):
        if s.p.poll() is not None: raise Broken(s.fate())

    def fate(s):
        try: s.p.wait(2)
        except subprocess.TimeoutExpired: return "the program still runs"
        return f"the program ended with {s.p.returncode}: {s.log.read_text(errors='replace')[-1000:]}"

    def ask(s, op, **fields):
        got = b""
        try:
            with socket.socket(socket.AF_UNIX) as c:
                c.settimeout(PATIENCE)
                c.connect(s.sock)
                c.sendall((json.dumps(dict(op=op, **fields)) + "\n").encode())
                while not got.endswith(b"\n"):
                    more = c.recv(1 << 20)
                    if not more: raise ConnectionResetError
                    got += more
        except TimeoutError: raise Broken(f"no answer to {op} in {PATIENCE} s")
        answer = json.loads(got)
        if not answer.get("ok"): raise Broken(f"{op}: {answer.get('error')}")
        return answer

    def first(s, cards):
        """The first state of a board with this many cards, and the seconds it took to get there."""
        while True:
            s.alive()
            try: st = s.ask("state")
            except (FileNotFoundError, ConnectionError): st = {}
            took = time.perf_counter() - s.began
            if st.get("screen") == "board" and len(st["cards"]) >= cards and st["frame"].get("shown", 1): return st, round(took, 3)
            if took > PATIENCE: raise Broken(f"no board with {cards} cards in {PATIENCE} s")
            time.sleep(0.01)

    def settle(s, quiet=1.5):
        """Waits until there is nothing left to do, without asking for a frame meanwhile. Returns when it last did something."""
        end = time.perf_counter() + PATIENCE
        for _ in range(5):
            while time.perf_counter() - s.watch.busy_at < quiet:
                s.alive()
                if time.perf_counter() > end: raise Broken(f"it does not come to rest in {PATIENCE} s")
                time.sleep(0.05)
            last = s.watch.busy_at
            if not any(v for k, v in s.ask("state").get("frame", {}).items() if "pending" in k.lower()): break
            time.sleep(0.2)
        return last

    def wheel(s, moves):
        """Turns the wheel and says what each frame cost."""
        frames = []
        for move in moves:
            st = s.ask("wheel", **move)
            f = st["frame"]
            frames.append(dict(sync=f["syncMs"], textures=f["texturesMs"], draw=f["drawMs"], fps=st["fps"]))
        said = {f"{k}_ms": spread([f[k] for f in frames]) for k in ("sync", "textures", "draw")}
        said["cost_ms"] = spread([f["sync"] + f["textures"] + f["draw"] for f in frames])
        return dict(said, steps=len(frames), fps=round(statistics.median(f["fps"] for f in frames), 1))

    def picture(s, to):
        """The window as macOS has it, or None where this program may not record the screen."""
        window = s.ask("redraw")["window_id"]
        time.sleep(0.3)
        subprocess.run(["screencapture", "-x", "-o", "-l", str(window), str(to)], capture_output=True, timeout=60)
        return to if to.exists() else None

    def quit(s):
        try: s.ask("quit")
        except (OSError, Broken): pass
        try: s.p.wait(20)
        except subprocess.TimeoutExpired: return "it hangs"
        Window.running.remove(s)
        return s.p.returncode


def spread(values):
    v = sorted(values)
    return dict(median=round(statistics.median(v), 2), p95=round(v[math.ceil(0.95 * len(v)) - 1], 2), most=round(v[-1], 2))


def stripes_in(picture, x, y, n):
    """How much of the light in `n` pixels around a point goes up and down every four pixels, as STRIPES do: 0.5 to 0.7 where
    they are drawn from the file, 0.37 from a preview 2048 wide. A preview has bands there too, wider ones, so light and dark
    alone would not tell. `x` and `y` are shares of the picture's size."""
    bmp = picture.with_suffix(".bmp")
    subprocess.run(["sips", "-s", "format", "bmp", str(picture), "--out", str(bmp)], capture_output=True, timeout=60)
    b = bmp.read_bytes()
    bmp.unlink()
    start, wide, high = (int.from_bytes(b[i:i + 4], "little", signed=True) for i in (10, 18, 22))
    size, row, left = b[28] // 8, int(y * abs(high)), int(x * wide) - n // 2
    at = start + (high - 1 - row if high > 0 else row) * ((wide * size + 3) // 4 * 4)
    green = [b[at + size * (left + i) + 1] / 255 for i in range(n)]
    return 2 / n * math.hypot(sum(green[0::4]) - sum(green[2::4]), sum(green[1::4]) - sum(green[3::4]))


# ---- one program on the board


def measure(exe, name, board, root, a):
    said = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=60).stdout.strip()
    got = dict(name=name, program=exe, version=said, opens={}, frames={}, memory={}, failed=[])
    print(f"\n{name}: {said}, {exe}", flush=True)

    def check(what, ok, detail=""):
        print(("ok    " if ok else "FAIL  ") + what + ("" if ok else f"   {str(detail)[:1500]}"), flush=True)
        if not ok: got["failed"].append(what)

    def picture(w, of):
        if not a.out: return None
        shot = w.picture(a.out / f"{name}-{of}.png")
        if not shot: print(f"      no picture {name}-{of}: may this program record the screen?", flush=True)
        return shot

    try: steps(exe, board, root, a, got, check, picture)
    except (Broken, OSError, ValueError, LookupError) as why: check("to the end", False, "; ".join([repr(why), *(w.fate() for w in Window.running)]))
    finally:
        for w in Window.running: w.p.kill(); w.p.wait()
        Window.running.clear()
    return got


def steps(exe, board, root, a, got, check, picture):
    home, count = root / "home", len(board.cards)
    shutil.rmtree(home, ignore_errors=True)
    home.mkdir()
    board.reset()
    for p in board.pictures: p.read_bytes()

    for way in ("cold", "warm"):
        w = Window(exe, board.folder, home, a.front)
        st, first = w.first(count)
        got["opens"][way] = dict(first_frame_s=first, at_rest_s=round(w.settle() - w.began, 2))
        got["memory"][f"open_{way}"] = w.watch.memory()
        check(f"{way}: the board has its {count} cards", len(st["cards"]) == count, len(st["cards"]))
        if way == "warm": break
        ended = w.quit()
        check("the window closes in order", ended == 0, ended)
        kept = list((board.folder / ".canvas-data/thumbs").glob("*"))
        got["previews_on_disk"] = dict(pictures=sum(p.suffix == ".nkth" for p in kept), mb=round(sum(p.stat().st_size for p in kept) / 1e6, 1))

    # Everything in view
    st = w.ask("shortcut", key="Digit1", shift=True)
    got["drawn_by"] = "processor" if st["frame"].get("byCpu") else "graphics card"
    wide, high = st["viewport"]
    seen = [c for c in st["cards"] if c["screen"]["x"] < wide and c["screen"]["y"] < high and c["screen"]["x"] + c["screen"]["w"] > 0 and c["screen"]["y"] + c["screen"]["h"] > 0]
    got["in_view"] = len(seen)
    w.settle()
    picture(w, "all")
    there, back, at = a.steps - a.steps // 2, a.steps // 2, dict(x=wide / 2, y=high / 2)
    got["frames"]["pan"] = w.wheel([dict(at, dx=-16, dy=-8)] * there + [dict(at, dx=16, dy=8)] * back)
    got["frames"]["zoom"] = w.wheel([dict(at, dx=0, dy=5, zoom=True)] * there + [dict(at, dx=0, dy=-5, zoom=True)] * back)
    w.settle()
    got["memory"]["all_in_view"] = w.watch.memory()

    # Up to one screenshot, until a pixel of the file is one of the screen, and away again
    st = w.ask("shortcut", key="Digit1", shift=True)
    z, scale = st["camera"]["z"], st["scale_factor"]

    def off(c): return math.hypot(c["screen"]["x"] + c["screen"]["w"] / 2 - wide / 2, c["screen"]["y"] + c["screen"]["h"] / 2 - high / 2)
    card = min((c for c in st["cards"] if (c["title"] or "").startswith("screenshot")), key=off)
    box = card["screen"]
    target = min(MOST_ZOOM, SCREENSHOT[0] / (box["w"] / z * scale))
    turns = math.ceil(math.log(target / z) / 0.1)
    move = dict(x=box["x"] + box["w"] / 2, y=box["y"] + box["h"] / 2, dx=0, dy=100 * math.log(target / z) / turns, zoom=True)
    got["frames"]["zoom_in"] = w.wheel([move] * turns)
    arrived = time.perf_counter()
    got["sharp_after_s"] = round(max(w.settle() - arrived, 0), 2)
    got["memory"]["one_up_close"] = w.watch.memory()
    st = w.ask("state")
    box = next(c for c in st["cards"] if c["id"] == card["id"])["screen"]
    got["up_close"] = dict(card=card["title"], zoom=round(st["camera"]["z"], 2), screen_px=round(box["w"] * scale))
    if shot := picture(w, "one"):
        bar = st["window"]["height"]
        got["up_close"]["stripes"] = sharp = round(stripes_in(shot, (box["x"] + box["w"] / 2) / wide, (bar + box["y"] + box["h"] / 2) / (bar + high), 200), 2)
        check("up close the picture is the file, not a preview", sharp > 0.45, f"{sharp} of its stripes are there")
    got["frames"]["zoom_out"] = w.wheel([dict(move, dy=-move["dy"])] * turns)
    w.settle()
    time.sleep(8)  # Pixels of photos are let go after 5 s.
    got["memory"]["out_again"] = w.watch.memory()
    out, close = got["memory"]["out_again"], got["memory"]["one_up_close"]
    check("zoomed out again it gives memory back", out["footprint"] < max(close["footprint_most"], out["footprint_most"]), (close, out))
    picture(w, "all-again")

    # Nothing happens
    before = w.ask("state")
    time.sleep(0.5)
    cpu, since = w.watch.cpu, time.perf_counter()
    time.sleep(a.seconds)
    cpu = (w.watch.cpu - cpu) / (time.perf_counter() - since)
    after = w.ask("state")
    got["idle"] = dict(seconds=a.seconds, cpu_percent=round(100 * cpu, 2))
    if "shown" in before["frame"]:
        # The last one is the frame of the question.
        got["idle"]["frames"] = own = after["frame"]["shown"] - before["frame"]["shown"] - 1
        check(f"no frames in {a.seconds} s of nothing", own <= 1, own)

    # Another board in front
    second = root / "second"
    if not second.exists(): shutil.copytree(HERE / "examples/demo-deck", second, ignore=shutil.ignore_patterns(".canvas-data"))
    w.watch.memory()
    w.ask("shortcut", key="t", primary=True)
    st = w.ask("open_folder", path=str(second))
    names, front = [t["name"] for t in st["window"]["tabs"]], st["window"]["front"]
    check("a second tab opens", st["screen"] == "board" and len(names) == 2 and names[front] == "second", (st["screen"], names, front))
    time.sleep(25)  # A tab in the back rests after 20 s.
    got["memory"]["in_the_back"] = w.watch.memory()
    check("a board in the back takes less than in front", got["memory"]["in_the_back"]["footprint"] < out["footprint"], (out, got["memory"]["in_the_back"]))
    ended = w.quit()
    check("the window closes in order", ended == 0, ended)


# ---- what came out

TABLE = [
    ("cold: first frame", "s", "opens.cold.first_frame_s"), ("cold: at rest", "s", "opens.cold.at_rest_s"),
    ("warm: first frame", "s", "opens.warm.first_frame_s"), ("warm: at rest", "s", "opens.warm.at_rest_s"),
    ("previews on disk", "", "previews_on_disk.pictures"), ("", "MB", "previews_on_disk.mb"),
    ("cards in view", "", "in_view"),
    *((f"{what}: {part}, {of}", "ms", f"frames.{key}.{part}_ms.{of}") for key, what in (("pan", "pan over all"), ("zoom", "zoom over all"))
      for part in ("draw", "sync", "textures") for of in ("median", "p95")),
    ("pan over all: fps", "", "frames.pan.fps"), ("zoom over all: fps", "", "frames.zoom.fps"),
    ("zoom in to one: whole frame, median", "ms", "frames.zoom_in.cost_ms.median"), ("zoom in to one: whole frame, most", "ms", "frames.zoom_in.cost_ms.most"),
    ("zoom out again: whole frame, most", "ms", "frames.zoom_out.cost_ms.most"), ("at rest up close after", "s", "sharp_after_s"),
    *((f"{what}: {of.replace('_', ', ')}", "MB", f"memory.{key}.{of}") for key, what in (
        ("open_cold", "open, cold"), ("open_warm", "open, warm"), ("all_in_view", "all in view"), ("one_up_close", "one up close"),
        ("out_again", "zoomed out again"), ("in_the_back", "in a back tab")) for of in ("rss_most", "footprint", "footprint_most")),
    ("idle: frames", "", "idle.frames"), ("idle: processor", "%", "idle.cpu_percent"),
]


def value(run, path):
    for part in path.split("."):
        run = run.get(part) if isinstance(run, dict) else None
    return run


def table(runs):
    print("\n" + f"{'':42}{'':6}" + "".join(f"{r['name']:>10}" for r in runs) + (f"{'new/old':>10}" if len(runs) > 1 else ""))
    for label, unit, path in TABLE:
        values = [value(r, path) for r in runs]
        line = f"{label:42}{unit:6}" + "".join(f"{'-' if v is None else v:>10}" for v in values)
        if len(runs) > 1 and values[0] and values[1] is not None: line += f"{values[1] / values[0]:>10.2f}"
        print(line)


def machine():
    def ask(name): return subprocess.run(["sysctl", "-n", name], capture_output=True, text=True).stdout.strip()
    return dict(macos=platform.mac_ver()[0], chip=ask("machdep.cpu.brand_string"), processors=os.cpu_count(), memory_gb=round(int(ask("hw.memsize") or 0) / 2**30))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--napkin", default=str(HERE / "target/release/napkin"))
    ap.add_argument("--compare", nargs=2, metavar=("OLD", "NEW"))
    ap.add_argument("--images", type=int, default=300)
    ap.add_argument("--slides", type=int, default=20)
    ap.add_argument("--steps", type=int, default=20, help="frames of panning, and of zooming, with everything in view")
    ap.add_argument("--seconds", type=int, default=10, help="how long idle is measured")
    ap.add_argument("--out", type=pathlib.Path)
    ap.add_argument("--front", action="store_true")
    ap.add_argument("--make", type=pathlib.Path, metavar="DIR")
    a = ap.parse_args()
    if a.images < 1 or a.slides < 0 or a.steps < 2: ap.error("needs an image and two steps at least")
    if a.make:
        if a.make.exists() and any(a.make.iterdir()): ap.error(f"{a.make} is not empty")
        return print(f"{a.make}: {json.dumps(Board(a.make, a.images, a.slides).about())}")
    if sys.platform != "darwin": sys.exit("needs a Mac; --make works anywhere")
    programs = [("old", a.compare[0]), ("new", a.compare[1])] if a.compare else [("napkin", a.napkin)]
    for _, exe in programs:
        if not os.access(exe, os.X_OK): ap.error(f"no program {exe}")
    if a.out:
        a.out = a.out.resolve()
        a.out.mkdir(parents=True, exist_ok=True)

    # Whoever stops it finds no window left.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    root = pathlib.Path(tempfile.mkdtemp(prefix="nq-", dir="/tmp")).resolve()  # Short: the path of a socket may have 104 bytes.
    try:
        began = time.perf_counter()
        board = Board(root / "board", a.images, a.slides)
        about = board.about()
        print(f"{about['pictures']} pictures ({about['png']} PNG, {about['jpg']} JPEG, {about['mb']} MB) and {about['slides']} slides, made in {time.perf_counter() - began:.0f} s", flush=True)
        runs = [measure(os.path.abspath(exe), name, board, root, a) for name, exe in programs]
    finally:
        for w in Window.running: w.p.kill(); w.p.wait()
        shutil.rmtree(root, ignore_errors=True)
    result = dict(machine=machine(), window="in front" if a.front else "behind the others", board=about, runs=runs)
    print("\n" + json.dumps(result))
    if a.out: (a.out / "perf_images.json").write_text(json.dumps(result, indent=1) + "\n")
    table(runs)
    failed = runs[-1]["failed"]
    print(f"\n{len(failed)} failed" + "".join(f"\n  {f}" for f in failed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
