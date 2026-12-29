#!/usr/bin/env python3
"""The tabs in a real window: keys and mouse as events of the window system, restarts and crashes, agents, memory, idle, pictures.

    python3 -I tools/tabs_window.py [--only hands,restart,before,agents,cost,pictures] [--out DIR] [--front] [--old BINARY]

--front   the window opens in front and takes the keyboard. Without it, it stays behind the others (NAPKIN_QA_QUIET=1), for a
          Mac that someone works on
--out     where the pictures go; without it none are taken. They need the right to record the screen
--old     a napkin of 0.2.2 or before, whose boards have to open unchanged and whose bridge has to go on working

On Linux it runs in the display of DISPLAY, which can be an Xvfb. There Ctrl is `primary`, as Cmd is on a Mac.

On one of GitHub's Macs, where nobody is disturbed:

    gh workflow run mac.yml --ref BRANCH -f minutes=40 -f run='scripts/build.sh && python3 -I tools/tabs_window.py --front --out "$OUT"'

Uses a home, boards and ports of its own and ends what it started. Ends with 1 when a check failed. The events are posted to
the program's own queue, so they take the way of real ones from there on, but no key was pressed: moving the window by the row,
full screen and input methods are still to be tried by hand. What needs no window is in pkg/app/tabs_tests.blood."""
import argparse, json, os, pathlib, queue, re, shutil, signal, socket, subprocess, sys, tempfile, threading, time

HERE = pathlib.Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--napkin", default=str(HERE / "target/release/napkin")); ap.add_argument("--old"); ap.add_argument("--out")
ap.add_argument("--only", default="hands,restart,before,agents,cost,pictures"); ap.add_argument("--front", action="store_true")
ap.add_argument("--seconds", type=int, default=30, help="how long idle is measured"); a = ap.parse_args()
LINUX = sys.platform == "linux"
if not LINUX and sys.platform != "darwin": sys.exit("needs a Mac or Linux")
ROOT = pathlib.Path(tempfile.mkdtemp(prefix="napkin-tabs-")).resolve()
OUT = pathlib.Path(a.out).resolve() if a.out else None
if OUT: OUT.mkdir(parents=True, exist_ok=True)
TOP = 40 if LINUX else 38  # height of the row of tabs: the socket counts from below it
WINDOWS, BRIDGES, FAILED = [], [], []

# ---- checks


def check(what, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else f"   {str(detail)[:500]}"), flush=True)
    if not ok: FAILED.append(what)
    return ok


def note(*said): print("      ", *said, flush=True)


def names(st): return [t["name"] for t in st["window"]["tabs"]]
def front(st): return None if st["window"]["front"] is None or st["screen"] == "home" else names(st)[st["window"]["front"]]
def row(st): return " ".join(f"({n})" if n == front(st) else n for n in names(st)) + ("" if st["screen"] == "board" else f" [{st['screen']}]")
def texts(st): return [c["text"] for c in st.get("cards", []) if c["text"]]


# ---- the window


def free_port():
    while True:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            if s.getsockname()[1] != 4318: return s.getsockname()[1]


# The code of the key, and what it types without modifiers.
KEYS = {"Tab": (0x30, "\t"), "Escape": (0x35, "\x1b"), "w": (0x0D, "w"), "t": (0x11, "t"), "z": (0x06, "z"), "a": (0x00, "a"), "b": (0x0B, "b"),
        "x": (0x07, "x"), "1": (0x12, "1"), "3": (0x14, "3"), "9": (0x19, "9"), "[": (0x21, "["), "]": (0x1E, "]")}


class Window:
    def __init__(s, home, *args, port=None, exe=None):
        """Opens a window whose boards list and tabs are in `home`."""
        s.home, s.port = home, port or free_port()
        s.sock = str(ROOT / f"qa{s.port}")
        s.env = {k: v for k, v in os.environ.items() if not k.startswith("NAPKIN_")}
        s.env.update(HOME=str(home), NAPKIN_HOME=str(home / ".napkin"), NAPKIN_QA_SOCK=s.sock)
        if not a.front: s.env["NAPKIN_QA_QUIET"] = "1"
        pathlib.Path(s.sock).unlink(missing_ok=True)
        s.log = open(home / "log.txt", "a")
        s.p = subprocess.Popen([exe or a.napkin, "open", *map(str, args), "--port", str(s.port), "--dark"], env=s.env, stdout=s.log, stderr=s.log)
        WINDOWS.append(s)
        for _ in range(600):
            if s.p.poll() is not None: raise SystemExit("the window ended: " + (home / "log.txt").read_text()[-2000:])
            try: return s.ask("state") and None
            except OSError: time.sleep(0.05)
        raise SystemExit("the window does not answer")

    def ask(s, op, **fields):
        with socket.socket(socket.AF_UNIX) as c:
            c.settimeout(30); c.connect(s.sock)
            c.sendall((json.dumps(dict(op=op, **fields)) + "\n").encode())
            got = b""
            while not got.endswith(b"\n"):
                more = c.recv(1 << 20)
                if not more: break
                got += more
        return json.loads(got)

    def until(s, what, yes, say=row, seconds=5):
        """The state in which `yes` holds, waited for."""
        end = time.time() + seconds
        while True:
            st = s.ask("state")
            if yes(st): check(what, True); return st
            if time.time() > end: check(what, False, say(st)); return st
            time.sleep(0.05)

    def row_is(s, what, want): return s.until(what, lambda st: row(st) == want)
    def cmd(s, key, **held): return s.ask("shortcut", key=key, primary=True, **held)

    def key(s, name, **held):
        code, text = KEYS[name]
        if name == "Tab" and held.get("shift"): text = "\x19"
        for way in ("down", "up"): s.ask("real_key", code=code, text=text, key=way, **held)
        time.sleep(0.05)

    def mouse(s, what, x, y, **more): s.ask("real_mouse", key=what, x=x, y=y, **more); time.sleep(0.02)

    def tap(s, at, **more):
        for what in ("moved", "down", "up"): s.mouse(what, *at, **(more if what != "moved" else {}))
        time.sleep(0.05)

    def at(s, control):
        """The middle of a control of the row."""
        for _ in range(60):
            for c in s.ask("state")["window"]["controls"]:
                if c["id"] == control: return c["x"] + c["w"] / 2, c["y"] + c["h"] / 2 - TOP
            time.sleep(0.05)
        raise LookupError(f"no {control} in the row")

    def open(s, *folders):
        for f in folders:
            if s.ask("state")["screen"] == "board": s.cmd("t")
            s.ask("open_folder", path=str(f))
        return s.ask("state")

    def api(s, op, body=None, *more, exe=None):
        r = subprocess.run([exe or a.napkin, "api", op, json.dumps(body or {}), "--url", f"http://127.0.0.1:{s.port}", *more], env=s.env, capture_output=True, text=True, timeout=60)
        return r.returncode == 0, r.stdout or r.stderr

    def picture(s, name):
        if not OUT: return
        st = s.ask("redraw"); time.sleep(0.3)
        shot = ["import", "-window", str(st["window_id"])] if LINUX else ["screencapture", "-x", "-o", "-l", str(st["window_id"])]
        subprocess.run([*shot, str(OUT / f"{name}.png")], capture_output=True, timeout=30)
        if not (OUT / f"{name}.png").exists(): note(f"no picture {name}: may this program record the screen?")

    def quit(s):
        from_ = time.time()
        try: s.ask("quit")
        except (OSError, ValueError): pass
        try: s.p.wait(10)
        except subprocess.TimeoutExpired: s.p.kill(); s.p.wait(); check("the window closes", False, "it hangs"); return None
        WINDOWS.remove(s)
        return check("the window closes in order", s.p.returncode == 0 and time.time() - from_ < 5, (s.p.returncode, time.time() - from_))

    def crash(s): s.p.kill(); s.p.wait(); WINDOWS.remove(s)


def home_with(name, boards):
    """A fresh home, and a board folder in it for each of `boards`, with one page of its own."""
    home = ROOT / name; home.mkdir()
    for b in boards:
        shutil.copytree(HERE / "examples/demo-deck", home / b)
        (home / b / "own.html").write_text(f'<!doctype html><html><head><title>Only {b}</title></head><body style="margin:0"><h1 id="t">Board {b}</h1></body></html>\n')
    return home


def on_disk(folder, text): return any(text in f.read_text(errors="replace") for f in (folder / ".canvas-data").rglob("*.json"))


# ---- hands


def hands():
    home = home_with("hands", "ABCD")
    w = Window(home, home / "A"); w.open(*(home / b for b in "BCD"))
    w.row_is("four tabs, the last in front", "A B C (D)")
    for key, held, want in [("Tab", dict(control=True), "(A) B C D"), ("Tab", dict(control=True), "A (B) C D"), ("Tab", dict(control=True, shift=True), "(A) B C D"),
                            ("3", dict(primary=True), "A B (C) D"), ("9", dict(primary=True), "A B C (D)"), ("[", dict(primary=True, shift=True), "A B (C) D"),
                            ("]", dict(primary=True, shift=True), "A B C (D)")]:
        w.key(key, **held); w.row_is("+".join([*held, key]), want)

    x, y = w.at("tab:0"); w.mouse("moved", x, y); w.mouse("down", x, y); w.row_is("a pressed tab shows", "(A) B C D")
    w.mouse("dragged", x + 3, y); time.sleep(0.2); w.row_is("3 points are no drag", "(A) B C D")
    for i in range(1, 16): w.mouse("dragged", x + i * 6, y + i)
    w.picture("tab-held")
    for i in range(1, 100): w.mouse("dragged", x + 90 + i * 8, y + 200)
    w.row_is("dragged past the last one, with the pointer far below", "B C D (A)")
    w.mouse("up", x + 890, y + 200); time.sleep(0.2); st = w.row_is("let go", "B C D (A)")
    check("no menu, and nothing of the board pressed", st["window"]["menu"] is None and st["selected_cards"] == [], st["window"]["menu"])
    x, y = w.at("tab:3"); w.mouse("moved", x, y); w.mouse("down", x, y)
    for i in range(1, 100): w.mouse("dragged", x - i * 8, y)
    w.mouse("up", x - 800, y); w.row_is("dragged to the front", "(A) B C D")
    x, y = w.at("tab:1"); w.mouse("moved", x, y); w.mouse("down", x, y); w.mouse("dragged", x + 30, y)
    w.key("w", primary=True); w.row_is("Cmd+W closes the tab that is held", "A (C) D")
    w.mouse("dragged", x + 60, y); w.mouse("up", x + 60, y); time.sleep(0.2); w.row_is("letting go then does nothing", "A (C) D")
    w.key("t", primary=True, shift=True); w.row_is("Cmd+Shift+T puts it back", "A (B) C D")

    w.tap(w.at("tab:1")); w.until("a click on the front tab opens its menu", lambda st: st["window"]["menu"] == 1, lambda st: st["window"]["menu"])
    w.tap((700, 400)); st = w.until("a press beside closes it", lambda st: st["window"]["menu"] is None, lambda st: st["window"]["menu"])
    check("and reaches nothing else", st["selected_cards"] == [], st["selected_cards"])
    w.tap(w.at("tab:0"), right=True); w.until("a right click opens the menu of a back tab", lambda st: st["window"]["menu"] == 0 and front(st) == "B", row)
    w.key("Escape"); w.until("Esc closes it", lambda st: st["window"]["menu"] is None, lambda st: st["window"]["menu"])
    w.mouse("moved", *w.at("tab:2")); w.tap(w.at("tab-close:2")); w.row_is("the x closes a back tab", "A (B) D")

    # A note that is being typed in while the tabs change.
    w.api("card.add", {"kind": "note", "text": "first", "x": -900, "y": 300}); w.until("a note", lambda st: "first" in texts(st), texts)

    def edit():
        w.ask("shortcut", key="Digit1", shift=True); time.sleep(0.6)
        n = next(c for c in w.ask("state")["cards"] if c["text"])["screen"]
        w.ask("double_click", x=n["x"] + n["w"] / 2, y=n["y"] + n["h"] / 2)
        w.until("the note is open", lambda st: st["card_editor"], texts)

    typed = ""
    for part in ("abba", "bab"):
        edit()
        for ch in part: w.key(ch)
        w.until("typed", lambda st: part in ((st["card_editor"] or {}).get("text") or ""), lambda st: st["card_editor"])
        w.key("Tab", control=True); w.row_is("Ctrl+Tab while typing", "A B (D)")
        w.key("x"); time.sleep(0.2); check("nothing typed there", texts(w.ask("state")) == [], texts(w.ask("state")))
        w.key("Tab", control=True, shift=True); st = w.row_is("and back", "A (B) D"); typed = "".join(texts(st))
        check("the text is kept and the editor closed", part in typed and "first" in typed and st["card_editor"] is None, (typed, st["card_editor"]))
    time.sleep(0.5); check("it is on disk, on this board alone", on_disk(home / "B", typed) and not any(on_disk(home / b, "abba") for b in "AD"), typed)
    w.key("z", primary=True); w.until("undo takes the last typing back", lambda st: "".join(texts(st)) != typed, texts)
    w.key("z", primary=True, shift=True); w.until("redo", lambda st: "".join(texts(st)) == typed, texts)
    edit(); w.key("x"); w.key("w", primary=True); w.row_is("Cmd+W while typing", "A (D)")
    check("the last letter is on disk", "x" in "".join(c.get("text") or "" for c in json.loads((home / "B/.canvas-data/projects/default/board.json").read_text())["cards"]))
    w.key("t", primary=True, shift=True); st = w.row_is("opened again", "A (B) D"); check("with it", "x" in "".join(texts(st)), texts(st))
    w.key("t", primary=True, shift=True); w.row_is("then the one closed before", "A B (C) D")
    for want in ("A B (D)", "A (B)", "(A)"): w.key("w", primary=True); w.row_is("Cmd+W", want)
    w.key("w", primary=True); st = w.until("the last one leads to all boards", lambda st: st["screen"] == "home" and names(st) == [])
    w.key("w", primary=True); time.sleep(0.2); check("where Cmd+W does nothing", w.ask("state")["screen"] == "home")
    w.key("t", primary=True, shift=True); w.row_is("and Cmd+Shift+T still works", "(A)")
    w.quit()


# ---- the next start


def restart():
    home = home_with("restart", "ABCD"); keep = home / ".napkin/tabs.json"

    def kept():
        try: v = json.loads(keep.read_text())
        except (OSError, ValueError): return None
        return " ".join(f"({pathlib.Path(b['folder']).name})" if i == v["front"] else pathlib.Path(b["folder"]).name for i, b in enumerate(v["boards"]))

    def start(what, want, *args):
        w = Window(home, *args); w.until(what, lambda st: row(st) == want and all(t["open"] for t in st["window"]["tabs"]), seconds=20); return w

    def list_is(what, want):
        end = time.time() + 3
        while kept() != want and time.time() < end: time.sleep(0.05)
        check(what, kept() == want, kept())

    w = start("the first start shows all boards", " [home]"); w.open(*(home / b for b in "ABCD")); w.cmd("Digit2"); list_is("the tabs are kept at once", "A (B) C D"); w.quit()
    w = start("they come back", "A (B) C D"); ok, said = w.api("boards.list"); check("for agents too", ok and [b["name"] for b in json.loads(said)["boards"]] == list("ABCD"), said)
    time.sleep(6); w.cmd("Digit3"); w.cmd("w"); list_is("kept without C", "A B (D)"); w.crash()
    (home / "A").rename(home / "A-moved"); w = start("after a crash, without a folder that is gone", "B (D)"); check("and without a word", w.ask("state")["toast"] is None); w.quit()
    (home / "D").rename(home / "D-moved"); w = start("the front one is gone", "(B)"); w.quit()
    (home / "A-moved").rename(home / "A"); (home / "D-moved").rename(home / "D")
    for _ in range(2): start("a start that crashes has the tab", "(B)").crash()
    start("the third shows all boards", " [home]").quit()
    keep.write_text('{"boards": [{"fol'); w = start("a broken list is no list", " [home]"); w.open(home / "A", home / "B")
    w2 = Window(home); w2.row_is("a second window begins without tabs", " [home]"); w2.open(home / "C"); w2.quit(); list_is("and leaves the list alone", "A (B)")
    w.tap(w.at("tab:0"), right=True); w.tap(w.at("tab-menu:new-window")); time.sleep(3)
    others = [int(p) for p in subprocess.run(["pgrep", "-f", f"open {home}/A --port 0"], capture_output=True, text=True).stdout.split()]
    check("open in a new window", len(others) == 1, others); w.quit()
    w = start("the list is free again while that one is open", "A (B)"); w.quit()
    for p in others: os.kill(p, signal.SIGTERM)
    w = start("opened with a folder: that one alone", "(D)", home / "D"); w.quit(); list_is("which is the list now", "(D)")


# ---- a board of the version before


def before():
    if not a.old: return note("no board of an older version without --old")
    home = home_with("before", "A")

    def files(): return {str(f.relative_to(home)): f.read_bytes() for f in sorted((home / "A").rglob("*")) if f.is_file()}

    def board(w, exe):
        ok, said = w.api("board.get", exe=exe)
        if not check("the board can be read", ok, said): return None
        v = json.loads(said); return {k: v.get(k) for k in ("cards", "edges", "areas")}

    w = Window(home, home / "A", exe=a.old); time.sleep(1)
    for op, body in [("card.add", {"kind": "note", "title": "Title", "text": "a note, שלום, 品牌", "x": -900, "y": 300}), ("card.add", {"kind": "idea", "text": "an idea", "x": -900, "y": 700}),
                     ("card.add", {"kind": "text", "text": "plain text", "x": -900, "y": 1000, "color": "blue"}), ("card.add", {"kind": "area", "title": "Intro", "x": -1000, "y": 200, "w": 700, "h": 1100}),
                     ("card.add", {"kind": "shape", "figure": "star", "x": -400, "y": 300, "w": 200, "h": 200, "color": "red", "fill": True}),
                     ("card.add", {"kind": "ink", "ink": "pen", "x": -400, "y": 700, "points": [0, 0, 50, 80, 120, 20]}), ("connect", {"from": "1A", "to": "1B"}), ("card.update", {"id": "1C", "x": 77, "y": 1400})]:
        ok, said = w.api(op, body, exe=a.old); check(f"the old version: {op} {body.get('kind', '')}", ok, said)
    time.sleep(1); was = board(w, a.old); w.picture("old-version"); w.p.terminate(); w.p.wait(10); WINDOWS.remove(w); on_disk_was = files()

    w = Window(home); st = w.row_is("the new version begins with all boards", " [home]")
    check("and knows the board", [b["name"] for b in st["boards"]] == ["A"], st["boards"]); w.open(home / "A"); w.row_is("it opens", "(A)"); time.sleep(3)
    check("with every card where it was", board(w, None) == was, (board(w, None), was)); w.picture("old-board-in-the-new-version"); w.quit()
    now = files(); check("not a byte of its files is different", now == on_disk_was, [f for f in now | on_disk_was if now.get(f) != on_disk_was.get(f)])

    w = Window(home); w.row_is("it is a tab the next time", "(A)"); w.api("card.add", {"kind": "note", "text": "made by the new one", "x": 0, "y": 1800}); time.sleep(0.5); new = board(w, None); w.quit()
    w = Window(home, home / "A", exe=a.old); time.sleep(1); check("the old version still reads the board", board(w, a.old) == new, new); w.p.terminate(); w.p.wait(10); WINDOWS.remove(w)


# ---- agents


class Bridge:
    """`napkin mcp` as a client starts it."""

    def __init__(s, w, name, exe=None, board=""):
        s.name, s.n, s.waits, s.lock = name, 0, {}, threading.Lock()
        env = {k: v for k, v in w.env.items() if not k.startswith("NAPKIN_QA")}
        s.p = subprocess.Popen([exe or a.napkin, "mcp", "--url", f"http://127.0.0.1:{w.port}{board}", "--agent", name], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        BRIDGES.append(s); threading.Thread(target=s.read, daemon=True).start()
        s.info = s.send("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}).get(timeout=20)["result"]
        s.write({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def write(s, m): s.p.stdin.write((json.dumps(m) + "\n").encode()); s.p.stdin.flush()

    def read(s):
        for line in s.p.stdout:
            m = json.loads(line)
            if m.get("id") in s.waits: s.waits.pop(m["id"]).put(m)

    def send(s, method, params):
        with s.lock:
            s.n += 1; q = s.waits[s.n] = queue.Queue()
            s.write({"jsonrpc": "2.0", "id": s.n, "method": method, "params": params})
        return q

    def start(s, tool, **args): return s.send("tools/call", {"name": tool, "arguments": dict(args, agent=s.name)})

    @staticmethod
    def said(m):
        if "error" in m: return False, m["error"].get("message", "")
        return not m["result"].get("isError", False), "\n".join(c.get("text", "") for c in m["result"]["content"])

    def call(s, tool, **args): return s.said(s.start(tool, **args).get(timeout=60))
    def on(s, board): ok, said = s.call("artboard_list"); return ok and f"Only {board}" in said and not any(f"Only {b}" in said for b in "ABC" if b != board)


def agents():
    home = home_with("agents", "ABC"); w = Window(home, home / "A"); w.open(home / "B")
    w.cmd("Digit1"); ada = Bridge(w, "Ada"); check("the board in front at the first call", ada.on("A"))
    w.cmd("Digit2"); check("is Ada's from then on", ada.on("A")); bob = Bridge(w, "Bob"); check("a new agent begins on the one in front", bob.on("B"))
    ids = {t["name"]: t["id"] for t in w.ask("state")["window"]["tabs"]}
    stop, wrong, rounds = threading.Event(), [], {"A": 0, "B": 0}

    def work(m, b):
        while not stop.is_set():
            for ok, said in (m.call("artboard_inspect", cardId="own.html"), (m.on(b), "the list")):
                if not ok or (said != "the list" and f"Board {b}" not in said): wrong.append((m.name, said[:200]))
            ok, said = m.call("artboard_patch", cardId="own.html", selector="#t", text=f"Board {b} {rounds[b]}")
            if not ok: wrong.append((m.name, said[:200]))
            rounds[b] += 1

    busy = [threading.Thread(target=work, args=who) for who in ((ada, "A"), (bob, "B"))]
    for t in busy: t.start()
    for i in range(150): w.cmd(f"Digit{i % 2 + 1}")
    stop.set()
    for t in busy: t.join()
    check(f"150 changes of tab during {sum(rounds.values())} rounds of work: every answer from the own board", not wrong and min(rounds.values()) > 0, wrong[:3])
    w.cmd("Digit2"); time.sleep(0.5); ada.call("artboard_inspect", cardId="own.html")
    w.until("the light is on the tab with an agent at work", lambda st: st["window"]["tabs"][0]["live"], lambda st: st["window"]["tabs"])
    ada.call("card_add", kind="note", text="from the back", x=100, y=1200); time.sleep(0.5)
    check("a note on a board in the back is on disk", on_disk(home / "A", "from the back") and "from the back" not in texts(w.ask("state")))
    w.cmd("Digit1"); w.until("and there when its tab shows", lambda st: "from the back" in texts(st), texts); w.cmd("Digit2")

    for tool in ("mention_wait", "events_wait"):
        wait = ada.start(tool, seconds=60); time.sleep(0.8); from_ = time.time()
        w.mouse("moved", *w.at("tab:0")); w.tap(w.at("tab-close:0")); w.row_is("closed under Ada", "(B)")
        ok, said = ada.said(wait.get(timeout=15)); check(f"{tool} ends at once and says why", not ok and "was closed" in said and time.time() - from_ < 3, (said, time.time() - from_))
        ok, said = ada.call("board_get"); check("so does the next call", not ok and "board_use" in said, said)
        w.key("t", primary=True, shift=True); w.row_is("opened again", "(A) B"); check("Ada goes on", ada.on("A")); w.cmd("Digit2")
    ok, said = ada.call("board_use", board=f"http://127.0.0.1:{w.port}/?board={ids['B']}"); check("board_use takes the address from a tab's menu", ok and ada.on("B"), said)
    w.cmd("Digit2"); cleo = Bridge(w, "Cleo", board=f"/?board={ids['A']}"); check("a bridge started with one is on that board", cleo.on("A"))

    if a.old:
        old = Bridge(w, "Oldie", exe=a.old); note("the old bridge:", old.info["serverInfo"]); check("an old bridge works on the board in front", old.on("B"))
        w.cmd("Digit1"); check("and goes along with it", old.on("A")); wait = old.start("mention_wait", seconds=60); time.sleep(0.5); w.cmd("w")
        ok, said = old.said(wait.get(timeout=15)); check("its wait ends with the tab", not ok and "was closed" in said, said); check("and it goes on", old.on("B"))
    wait = bob.start("mention_wait", seconds=60); time.sleep(0.5); w.quit(); bob.said(wait.get(timeout=15))


# ---- what ten tabs cost


def cost():
    if LINUX: return note("tools/idle.py measures on a Mac")
    boards = [f"Board {i}" for i in range(1, 11)]; home = home_with("cost", boards); got = {}
    def threads(said): return float(re.search(r"switches/s\s+([\d.]+)", said)[1])

    if a.old:
        w = Window(home, home / boards[0], exe=a.old); time.sleep(20)
        note("the old version, 1 open:", subprocess.run([sys.executable, "-I", str(HERE / "tools/idle.py"), "--pid", str(w.p.pid), "--seconds", str(a.seconds)], capture_output=True, text=True).stdout.strip())
        w.p.terminate(); w.p.wait(10); WINDOWS.remove(w)
    for count in (1, 10):
        w = Window(home, home / boards[0]); w.open(*(home / b for b in boards[1:count]))
        for i in range(count): w.key("Tab", control=True); time.sleep(0.5)  # each has been drawn
        time.sleep(30)  # a tab in the back rests after 20 s
        said = subprocess.run([sys.executable, "-I", str(HERE / "tools/idle.py"), "--pid", str(w.p.pid), "--seconds", str(a.seconds)], capture_output=True, text=True).stdout
        found = re.search(r"cpu\s+([\d.]+)%\s+wake-ups/s\s+([\d.]+).*footprint\s+(\d+) MB, at most\s+(\d+)", said)
        if not check(f"measured with {count}", found, said): w.quit(); return
        got[count] = cpu, wakes, now, most, switches = [float(v) for v in found.groups()] + [threads(said)]
        note(f"{count:2} open: {now:.0f} MB, at most {most:.0f}; idle {cpu}% of a processor, {wakes} wake-ups/s, {switches} switches of threads/s")
        if OUT: (OUT / f"memory-{count}.txt").write_text(subprocess.run(["vmmap", "--summary", str(w.p.pid)], capture_output=True, text=True).stdout)
        w.quit()
    check("a further board takes less than 25 MB", got[10][2] - got[1][2] < 9 * 25, got)
    # Blood ends one wait of each open board once a second. Of the wake-ups it is the system that counts, and other things.
    check("and does next to nothing", got[10][4] <= got[1][4] + 9 * 1.5 and got[10][0] < 0.5, got)


# ---- pictures


def pictures():
    if not OUT: return note("no pictures without --out")
    boards = ["Pitch deck", "שלום עולם", "品牌手册", "Landing page", "Brand", "A very long name of a board that nobody can read in full", "Осенний каталог"] + [f"Board {i}" for i in range(8, 16)]
    home = home_with("pictures", boards); w = Window(home, home / boards[0]); w.picture("1-tab-dark")
    w.open(home / boards[1], home / boards[2]); w.mouse("moved", *w.at("tab:0")); w.picture("3-tabs-dark")
    w.open(*(home / b for b in boards[3:])); w.picture("15-tabs-dark"); w.cmd("Digit2"); w.tap(w.at("tab:1")); w.picture("menu-dark"); w.key("Escape")
    w.cmd("t"); time.sleep(3); w.picture("picker-dark"); w.ask("shortcut", key="Escape")
    w.cmd("l", shift=True); w.picture("15-tabs-light"); w.cmd("t"); time.sleep(1); w.picture("picker-light"); w.ask("shortcut", key="Escape")
    note("in", OUT); w.quit()


try:
    for part in a.only.split(","):
        print(f"\n{part}", flush=True)
        try: {"hands": hands, "restart": restart, "before": before, "agents": agents, "cost": cost, "pictures": pictures}[part]()
        except (OSError, LookupError, ValueError, queue.Empty) as why: check(f"{part} to the end", False, repr(why))
finally:
    for b in BRIDGES: b.p.kill()
    for w in WINDOWS: w.p.kill(); w.p.wait()
    # Windows opened from a menu.
    subprocess.run(["pkill", "-f", f"open {ROOT}"], capture_output=True)
    if FAILED and OUT:
        for log in ROOT.glob("*/log.txt"): shutil.copy(log, OUT / f"{log.parent.name}-log.txt")
    shutil.rmtree(ROOT, ignore_errors=True)
print(f"\n{len(FAILED)} failed" + "".join(f"\n  {f}" for f in FAILED)); sys.exit(1 if FAILED else 0)
