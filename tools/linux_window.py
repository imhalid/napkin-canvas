#!/usr/bin/env python3
"""The window on Linux, driven from outside as a person and other programs do: mouse, wheel and keys that X makes, accents of a
Brazilian keyboard, the clipboard, files dragged from a GTK window, the folder dialog of the desktop, no graphics card.

    python3 -I tools/linux_window.py [--only hands,typing,clipboard,rude,drop,dialog,disk,gpu,cards] [--out DIR] [--napkin BINARY]

--out   where the pictures go; without it none are taken

Each part has an Xvfb, a D-Bus session, a home, a board and a port of its own, with two parts running at a time. Nothing of the
desktop it is started from is touched. Needs Xvfb, xdotool, xclip, setxkbmap, dbus-run-session and ImageMagick, for `drop`
PyGObject with GTK 3, for `dialog` xdg-desktop-portal with its GTK backend, and for `cards` clang or gcc and the Vulkan driver of
Mesa that draws by the CPU. Ends with 1 when a check failed. What needs no
other program is in tools/tabs_window.py, which runs here too."""
import argparse, ctypes, json, os, pathlib, shutil, signal, socket, subprocess, sys, tempfile, threading, time, urllib.parse

HERE = pathlib.Path(__file__).resolve().parent.parent
PARTS = "hands,typing,clipboard,rude,drop,dialog,disk,gpu,cards"
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--napkin", default=str(HERE / "target/release/napkin")); ap.add_argument("--out"); ap.add_argument("--only", default=PARTS)
ap.add_argument("--inside", help=argparse.SUPPRESS); a = ap.parse_args()
MAGICK = shutil.which("magick") or "convert"  # as ImageMagick 6 calls it
TOP = 40  # height of the row of tabs: the socket counts from below it
OUT = pathlib.Path(a.out).resolve() if a.out else None
FAILED, WINDOWS = [], []
ROOT = pathlib.Path(a.inside) if a.inside else None

# A source of a drag as file managers are one: it offers the files given to it as text/uri-list.
SOURCE = """
import sys, gi
gi.require_version("Gtk", "3.0"); gi.require_version("Gdk", "3.0")
from gi.repository import Gtk, Gdk
w = Gtk.Window(type=Gtk.WindowType.POPUP); w.move(0, 700); w.set_default_size(120, 120)
box = Gtk.EventBox(); w.add(box)
box.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY); box.drag_source_add_uri_targets()
box.connect("drag-data-get", lambda b, c, data, *_: data.set_uris(sys.argv[1:]))
box.connect("drag-end", lambda *_: print("end", flush=True)); w.show_all(); print("ready", flush=True); Gtk.main()
"""


def check(what, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else f"   {str(detail)[:500]}"), flush=True)
    if not ok: FAILED.append(what)
    return ok


def run(*args, **more): return subprocess.run([str(v) for v in args], capture_output=True, timeout=20, **more)
def x(*args): return run("xdotool", *args).stdout.decode().strip()
def keys(*names): x("key", "--delay", "30", *names); time.sleep(0.25)


class Window:
    def __init__(s, *args, home="home", **env):
        s.home = ROOT / home; s.home.mkdir(exist_ok=True); s.sock = str(s.home / "qa")
        with socket.socket() as free: free.bind(("127.0.0.1", 0)); s.port = free.getsockname()[1]
        s.env = {k: v for k, v in os.environ.items() if not k.startswith("NAPKIN_")}
        s.env.update(HOME=str(s.home), NAPKIN_HOME=str(s.home / ".napkin"), NAPKIN_QA_SOCK=s.sock, **env)
        pathlib.Path(s.sock).unlink(missing_ok=True); s.log = open(s.home / "log.txt", "a")
        s.p = subprocess.Popen([a.napkin, "open", *map(str, args), "--port", str(s.port), "--dark"], env=s.env, stdout=s.log, stderr=s.log)
        WINDOWS.append(s)
        for _ in range(400):
            if s.p.poll() is not None: raise OSError("the window ended: " + (s.home / "log.txt").read_text()[-1500:])
            try: st = s.ask("state"); break
            except OSError: time.sleep(0.05)
        s.id = st["window_id"]; time.sleep(0.8); x("windowfocus", "--sync", s.id); time.sleep(0.2)

    def ask(s, op, **fields):
        with socket.socket(socket.AF_UNIX) as c:
            c.settimeout(20); c.connect(s.sock); c.sendall((json.dumps(dict(op=op, **fields)) + "\n").encode()); got = b""
            while not got.endswith(b"\n"):
                more = c.recv(1 << 20)
                if not more: break
                got += more
        return json.loads(got)

    def state(s): return s.ask("state")

    def until(s, what, yes, say=lambda st: st["toast"], seconds=6):
        end = time.time() + seconds
        while True:
            st = s.state()
            if yes(st): check(what, True); return st
            if time.time() > end: check(what, False, say(st)); return st
            time.sleep(0.05)

    def card(s, n=0, kind=None): return [c for c in s.state()["cards"] if kind in (None, c["kind"])][n]
    def to(s, px, py): x("mousemove", "--window", s.id, round(px), round(py + TOP)); time.sleep(0.05)

    def click(s, px, py, button=1, times=1):
        s.to(px, py); x("click", "--repeat", times, "--delay", 60, button); time.sleep(0.2)

    def drag(s, from_, to, button=1, steps=12):
        s.to(*from_); x("mousedown", button)
        for i in range(1, steps + 1): s.to(from_[0] + (to[0] - from_[0]) * i / steps, from_[1] + (to[1] - from_[1]) * i / steps)
        # Start the pause that prevents a fling after the app has processed the drag.
        s.state(); time.sleep(0.15); x("mouseup", button); time.sleep(0.3)

    def picture(s, name):
        """The path of a picture of what is on the screen."""
        path = (OUT or ROOT) / f"{name}.png"; run("import", "-window", "root", path); return path

    def quit(s):
        s.p.terminate()
        try: s.p.wait(8)
        except subprocess.TimeoutExpired: s.p.kill(); s.p.wait()
        WINDOWS.remove(s); return s.p.returncode


def deck(name="deck"):
    shutil.copytree(HERE / "examples/demo-deck", ROOT / name); return ROOT / name


def middle(c): r = c["screen"]; return r["x"] + r["w"] / 2, r["y"] + r["h"] / 2


def changed(before, after):
    """What is different: the bytes that went and those that came."""
    i = 0
    while i < min(len(before), len(after)) and before[i] == after[i]: i += 1
    j = 0
    while j < min(len(before), len(after)) - i and before[-1 - j] == after[-1 - j]: j += 1
    return before[i:len(before) - j], after[i:len(after) - j]


def difference(one, two, crop=None):
    """How many pixels of two pictures differ by more than 3 of 255."""
    cut = ["-crop", crop, "+repage"] if crop else []
    return float(run(MAGICK, "(", one, *cut, ")", "(", two, *cut, ")", "-compose", "difference", "-composite", "-separate", "-evaluate-sequence", "max", "-threshold", "1.2%", "-format", "%[fx:mean*w*h]", "info:").stdout)


# ---- mouse, wheel and keys


def hands():
    w = Window(deck()); st = w.state(); at = st["camera"]
    w.to(700, 200); x("click", 5); time.sleep(0.5); st = w.state(); check("the wheel moves the board up", st["camera"]["y"] < at["y"] and st["camera"]["z"] == at["z"], st["camera"])
    x("click", 4); x("click", 7); time.sleep(0.5); st = w.state(); check("a wheel to the side moves it sideways", st["camera"]["x"] != at["x"] and abs(st["camera"]["y"] - at["y"]) < 1, st["camera"])
    under = w.card()["screen"]; x("keydown", "ctrl"); w.to(under["x"], under["y"]); x("click", 4); x("click", 4); x("keyup", "ctrl"); time.sleep(0.6); st = w.state(); now = w.card()["screen"]
    check("Ctrl and wheel zoom", st["camera"]["z"] > at["z"] * 1.05, st["camera"]); check("at the pointer", abs(now["x"] - under["x"]) < 2 and abs(now["y"] - under["y"]) < 2, (under, now))
    at = st["camera"]; w.drag((700, 150), (760, 190), button=2); st = w.state(); check("the middle button drags the board", abs(st["camera"]["x"] - at["x"] - 60) < 3 and abs(st["camera"]["y"] - at["y"] - 40) < 3, (at, st["camera"]))
    at = st["camera"]; x("keydown", "space"); w.drag((700, 150), (660, 130)); x("keyup", "space"); st = w.state(); check("and so does Space", abs(st["camera"]["x"] - at["x"] + 40) < 3, (at, st["camera"]))
    keys("shift+1"); time.sleep(0.6); c = w.card(); w.click(*middle(c)); st = w.state(); check("a click selects", st["selected_cards"] == [c["id"]], st["selected_cards"]); w.picture("selected")

    time.sleep(0.6); r = c["screen"]; w.drag(middle(c), (middle(c)[0], middle(c)[1] + 200)); moved = w.card()["screen"]; check("a drag moves the card", abs(moved["y"] - r["y"] - 200) < 12 and abs(moved["x"] - r["x"]) < 12, (r, moved))
    keys("ctrl+z"); check("Ctrl+Z takes it back", abs(w.card()["screen"]["y"] - r["y"]) < 1, w.card()["screen"])
    keys("ctrl+shift+z"); check("Ctrl+Shift+Z does it again", abs(w.card()["screen"]["y"] - moved["y"]) < 1, w.card()["screen"])
    keys("Escape", "n"); w.click(700, 600); w.until("N and a click make a note", lambda st: st["card_editor"], lambda st: st["tool"])
    x("type", "--delay", "25", "one two three"); time.sleep(0.3); keys("ctrl+BackSpace"); st = w.until("Ctrl+Backspace takes a word", lambda st: st["card_editor"]["text"] == "one two ", lambda st: st["card_editor"])
    keys("Home"); x("type", "zero "); keys("ctrl+Right", "ctrl+shift+Right"); w.until("Ctrl and arrows go by words", lambda st: st["card_editor"]["selection"] is not None and st["card_editor"]["text"] == "zero one two ", lambda st: st["card_editor"])
    keys("Escape"); n = w.card(kind="note"); w.click(*middle(n)); r = n["screen"]; w.drag((r["x"] + r["w"], r["y"] + r["h"]), (r["x"] + r["w"] + 60, r["y"] + r["h"] + 50)); now = w.card(kind="note")["screen"]
    check("a corner resizes it", now["w"] > r["w"] + 40 and now["h"] > r["h"] + 30 and abs(now["x"] - r["x"]) < 1, (r, now))
    keys("Delete")
    w.until("Delete removes it", lambda st: not any(c["kind"] == "note" for c in st["cards"]), lambda st: st["selected_cards"])
    w.click(1200, 200, button=3); keys("Escape")
    c = w.card(1); w.click(*middle(c), button=3); time.sleep(0.3); w.picture("menu"); keys("Escape")
    keys("ctrl+q"); time.sleep(0.5)
    try: w.p.wait(5); check("Ctrl+Q ends it in order", w.p.returncode == 0, w.p.returncode); WINDOWS.remove(w)
    except subprocess.TimeoutExpired: check("Ctrl+Q ends it in order", False, "still open")

    w = Window(home="home"); w.until("the next start brings the tab back", lambda st: st["screen"] == "home" or st["window"]["tabs"], seconds=8)
    x("windowclose", w.id); w.p.wait(6); check("it ends when its window is taken away", w.p.returncode == 0, w.p.returncode); WINDOWS.remove(w)


# ---- accents


def typing():
    run("setxkbmap", "-layout", "br", "-variant", "abnt2", "-option", "compose:rctrl"); folder = deck(); page = folder / "01-cover.html"; was = page.read_bytes(); w = Window(folder)
    c = w.card(); keys("shift+1"); time.sleep(0.6); w.click(*middle(w.card()), times=2); w.until("a double click edits the page", lambda st: st["active_artboard_id"] == c["id"], lambda st: st["active_artboard_id"]); time.sleep(0.8)
    r = w.ask("element_rect", card_id=c["id"], selector="h1"); box = r.get("rect") or r.get("screen") or r; at = box["x"] + box["w"] / 2, box["y"] + box["h"] / 2
    w.click(*at, times=2); w.until("a double click opens its text", lambda st: st["inline_editor"], lambda st: st["selected_element"])
    keys("ctrl+a", "a", "ccedilla", "dead_tilde", "a", "o", "space", "dead_acute", "e"); w.until("the dead keys of br-abnt2 give ação é", lambda st: st["inline_editor"]["text"] == "ação é", lambda st: st["inline_editor"])
    keys("Multi_key", "o", "c", "dead_acute", "space", "dead_tilde", "n", "dead_circumflex", "E"); w.until("Compose gives ©, and an accent alone or on a capital works", lambda st: st["inline_editor"]["text"] == "ação é©'ñÊ", lambda st: st["inline_editor"])
    keys("BackSpace", "BackSpace", "BackSpace", "BackSpace"); w.picture("accents"); keys("ctrl+Return"); time.sleep(0.8)
    gone, came = changed(was, page.read_bytes()); check("the file has exactly that text", b">" + came + b"<" in page.read_bytes() and came.decode() == "ação é" or "ação é".encode() in came and len(came) < 40, (gone, came)); print("      ", gone, "->", came.decode())
    keys("ctrl+z"); time.sleep(0.8); check("Ctrl+Z puts back every byte", page.read_bytes() == was, changed(was, page.read_bytes()))
    w.quit()


# ---- the clipboard


def give(kind, data): subprocess.Popen(["xclip", "-selection", "clipboard", "-t", kind], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).communicate(data); time.sleep(0.2)
def take(kind): return run("xclip", "-selection", "clipboard", "-o", "-t", kind).stdout


def clipboard():
    w = Window(deck()); big = ROOT / "big.png"; run(MAGICK, "-size", "1500x1100", "plasma:red-blue", big); have = lambda: len(w.state()["cards"]); w.to(700, 600)
    keys("n"); w.click(700, 600); give("UTF8_STRING", "olá, ação — 品牌".encode()); keys("ctrl+v"); w.until("text from another program goes into a note", lambda st: (st["card_editor"] or {}).get("text") == "olá, ação — 品牌", lambda st: st["card_editor"])
    keys("ctrl+a", "ctrl+c"); check("and back out", take("UTF8_STRING").decode() == "olá, ação — 品牌", take("UTF8_STRING")); keys("Escape", "Escape"); w.to(700, 700)
    other = Client()
    pairs = [other.atom(name) for i in range(17) for name in ("UTF8_STRING", f"COPY_{i}")]
    other.put("PAIR", "ATOM_PAIR", 32, (ctypes.c_long * len(pairs))(*pairs), len(pairs))
    other.ask("MULTIPLE", "PAIR")
    check("an oversized MULTIPLE list is refused before copying", take("UTF8_STRING") and not other.get("COPY_0"))
    n = have(); give("image/png", big.read_bytes()); keys("ctrl+v"); w.until(f"a picture of {big.stat().st_size >> 20} MB becomes a card", lambda st: len(st["cards"]) == n + 1, lambda st: len(st["cards"]))
    n = have(); give("text/uri-list", f"file://{urllib.parse.quote(str(big))}\r\n".encode()); keys("ctrl+v"); w.until("a copied file becomes a card", lambda st: len(st["cards"]) == n + 1, lambda st: (len(st["cards"]), st["toast"]))
    keys("Escape"); c = w.card(); keys("shift+1"); time.sleep(0.6); w.click(*middle(w.card())); keys("ctrl+c"); n = have(); keys("ctrl+v"); w.until("cards are copied and pasted", lambda st: len(st["cards"]) == n + 1, lambda st: len(st["cards"]))
    keys("Escape"); w.click(*middle(w.card())); keys("ctrl+shift+c")
    for _ in range(40):
        if b"image/png" in take("TARGETS"): break
        time.sleep(0.1)
    png = take("image/png"); (ROOT / "taken.png").write_bytes(png); size = run("identify", "-format", "%m %wx%h", ROOT / "taken.png").stdout.decode(); check("Ctrl+Shift+C gives other programs a picture", size.startswith("PNG 1920x1080") or size.startswith("PNG 3840x2160"), size or take("TARGETS")); print("      ", size, len(png), "bytes")
    if OUT and png: (OUT / "taken.png").write_bytes(png)
    c = w.card(); w.click(*middle(c), button=3); r = next((t for t in w.state()["hud_targets"] if "path" in t["id"]), None)
    if check("the menu of a card copies its path", r): w.click(r["x"] + r["w"] / 2, r["y"] + r["h"] / 2); time.sleep(0.2); check("which other programs get as text", take("UTF8_STRING").decode() in [c["html_path"] for c in w.state()["cards"]], take("UTF8_STRING"))
    check("closing it", w.quit() == 0)


# ---- programs that do not keep to the rules


class Client:
    """Another program, down at the X protocol."""
    def __init__(s):
        s.x = ctypes.CDLL("libX11.so.6"); u, p = ctypes.c_ulong, ctypes.c_void_p
        s.x.XOpenDisplay.restype = p; s.x.XInternAtom.restype = s.x.XCreateSimpleWindow.restype = s.x.XDefaultRootWindow.restype = u
        s.quiet = ctypes.CFUNCTYPE(ctypes.c_int, p, p)(lambda *_: 0); s.x.XSetErrorHandler(s.quiet)
        s.d = p(s.x.XOpenDisplay(None)); s.w = s.x.XCreateSimpleWindow(s.d, u(s.x.XDefaultRootWindow(s.d)), 0, 0, 9, 9, 0, u(0), u(0)); s.x.XSelectInput(s.d, u(s.w), ctypes.c_long(1 << 22))

    def atom(s, name): return s.x.XInternAtom(s.d, name.encode(), 0)
    def owner(s):
        s.x.XGetSelectionOwner.restype = ctypes.c_ulong
        return s.x.XGetSelectionOwner(s.d, ctypes.c_ulong(s.atom("CLIPBOARD")))

    def own(s): s.x.XSetSelectionOwner(s.d, ctypes.c_ulong(s.atom("CLIPBOARD")), ctypes.c_ulong(s.w), ctypes.c_ulong(0)); s.x.XSync(s.d, 0)

    def put(s, name, kind, format, data, n):
        s.x.XChangeProperty(s.d, ctypes.c_ulong(s.w), ctypes.c_ulong(s.atom(name)), ctypes.c_ulong(s.atom(kind)), format, 0, data, n); s.x.XSync(s.d, 0)

    def ask(s, kind, into): s.x.XConvertSelection(s.d, *map(ctypes.c_ulong, (s.atom("CLIPBOARD"), s.atom(kind), s.atom(into), s.w, 0))); s.x.XSync(s.d, 0)

    def asked(s, kinds):
        """Who asked for one of these kinds: window, kind, property, and how to answer. Others are told that there is none."""
        e = (ctypes.c_long * 24)()
        while s.x.XPending(s.d):
            s.x.XNextEvent(s.d, e)
            if e[0] & 0xffffffff != 30: continue
            to, about, into, kind = e[5], (e[5], e[6], e[7]), e[8], next((k for k in kinds if s.atom(k) == e[7]), None); when = e[9]
            answer = lambda into, about=about, when=when: (s.x.XSendEvent(s.d, ctypes.c_ulong(about[0]), 0, ctypes.c_long(0), (ctypes.c_long * 24)(31, 0, 1, s.d.value, *about, into, when)), s.x.XSync(s.d, 0))
            if kind: yield to, kind, into, answer
            else: answer(0)

    def write(s, to, into, kind, form, data, n): s.x.XChangeProperty(s.d, ctypes.c_ulong(to), ctypes.c_ulong(into), ctypes.c_ulong(s.atom(kind)), form, 0, data, n); s.x.XSync(s.d, 0)

    def drip(s, kinds):
        """Gives a byte a second of each of these kinds, for so many seconds, whether that is taken or not."""
        s.own(); going = []
        while True:
            for to, kind, into, answer in s.asked(kinds): s.write(to, into, "INCR", 32, (ctypes.c_long * 1)(99), 1); answer(into); going.append([to, into, kind, time.time() + kinds[kind], time.time() + 1])
            for g in list(going):
                if time.time() < g[4]: continue
                g[4] += 1; more = time.time() < g[3]; s.write(g[0], g[1], g[2], 8, b"x", int(more))
                if not more: going.remove(g)
            time.sleep(0.02)

    def late(s, seconds, text):
        """Gives this text, so long after it was asked."""
        s.own()
        while True:
            for to, kind, into, answer in s.asked(["UTF8_STRING"]): time.sleep(seconds); s.write(to, into, kind, 8, text, len(text)); answer(into)
            time.sleep(0.02)

    def get(s, name, take=1):
        """Type and bytes of a property, which is taken away; None when it is not there."""
        kind, form, n, left, data = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_void_p()
        s.x.XGetWindowProperty(s.d, ctypes.c_ulong(s.w), ctypes.c_ulong(s.atom(name)), ctypes.c_long(0), ctypes.c_long(1 << 24), take, ctypes.c_ulong(0), *map(ctypes.byref, (kind, form, n, left, data)))
        if not kind.value: return None
        got = ctypes.string_at(data, n.value * (8 if form.value == 32 else form.value // 8)); s.x.XFree(data); return kind.value, got

    def send(s, to, kind, *five):
        e = (ctypes.c_long * 24)(33, 0, 1, s.d.value, to, s.atom(kind), 32, *five); s.x.XSendEvent(s.d, ctypes.c_ulong(to), 0, ctypes.c_long(0), e); s.x.XSync(s.d, 0)


def behind(work, *args, wait=0.3): threading.Thread(target=work, args=args, daemon=True).start(); time.sleep(wait)


def rude():
    w = Window(deck()); other = Client(); w.to(700, 600); long = "0123456789abcdef" * 40000; pair = ("UTF8_STRING", "ONE", "text/plain", "TWO")
    keys("n"); w.click(700, 600); give("UTF8_STRING", long.encode()); keys("ctrl+v"); w.until("a long text goes into a note", lambda st: (st["card_editor"] or {}).get("text") == long, lambda st: len((st["card_editor"] or {}).get("text") or "")); keys("ctrl+a", "ctrl+c")
    end = time.monotonic() + 6
    while other.owner() != w.id and time.monotonic() < end: time.sleep(0.02)
    if not check("the window owns the copied text", other.owner() == w.id): return w.quit()
    other.put("PAIR", "ATOM_PAIR", 32, (ctypes.c_long * 4)(*map(other.atom, pair)), 4); other.ask("MULTIPLE", "PAIR"); got = {"ONE": b"", "TWO": b""}; ends = set(); begun = set(); end = time.time() + 15
    while len(ends) < 2 and time.time() < end:
        for name in got:
            # The second waits until the first has all
            if name in ends or (name == "TWO" and "TWO" in begun and "ONE" not in ends): continue
            piece = other.get(name)
            if piece is None: continue
            if piece[0] == other.atom("INCR"): begun.add(name)
            elif piece[1]: got[name] += piece[1]
            else: ends.add(name)
        time.sleep(0.002)
    check("two long texts at once reach a program that asked for both", begun == {"ONE", "TWO"} and all(v == long.encode() for v in got.values()), (begun, ends, {k: len(v) for k, v in got.items()}))
    held = lambda: int(pathlib.Path(f"/proc/{w.p.pid}/statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    before = held(); names = [f"NEVER_TAKEN_{i}" for i in range(20)]
    for name in names: other.ask("UTF8_STRING", name)
    # The next X reply comes after all requests. A QA state call also allocates a copy of the entire note.
    other.ask("TARGETS", "BARRIER")
    end = time.monotonic() + 5
    while not other.get("BARRIER"):
        if time.monotonic() >= end: raise TimeoutError("waiting for the clipboard requests")
        time.sleep(0.01)
    waiting = [n for n in names if other.get(n, take=0)]; more = held() - before
    check("who asks 20 times and takes nothing is sent 16", waiting == names[:16], waiting); check("and they share one text", more < 4 * len(long), more); print("      ", more >> 10, "KB more for", len(long) >> 10, "KB of text")
    time.sleep(10.5); other.ask("UTF8_STRING", names[18]); time.sleep(0.3); check("after ten seconds others get their turn", other.get(names[18], take=0))
    x("key", "ctrl+a", "BackSpace"); time.sleep(0.3); behind(Client().drip, {"UTF8_STRING": 12}); from_ = time.time(); keys("ctrl+v"); st = w.state(); took = time.time() - from_
    check("a text that never ends holds the window up for five seconds", took < 6.5, took); print("       for", round(took, 2), "s"); check("and none of it is pasted", (st["card_editor"] or {}).get("text") == "", st["card_editor"])
    give("UTF8_STRING", long.encode()); keys("ctrl+v"); w.until("what is copied next arrives whole while the other goes on", lambda st: (st["card_editor"] or {}).get("text") == long, lambda st: len((st["card_editor"] or {}).get("text") or ""))
    x("key", "ctrl+a", "BackSpace"); time.sleep(0.3); behind(Client().late, 2.9, b"late"); x("key", "ctrl+v"); time.sleep(2.2); behind(Client().late, 1.4, b"right", wait=0.1); keys("ctrl+v"); w.until("who answers too late does not spoil the next paste", lambda st: (st["card_editor"] or {}).get("text") == "right", lambda st: (st["card_editor"] or {}).get("text"))
    for kind in ("ATOM_PAIR", "STRING"): other.put("PAIR", kind, 8, b"1234567", 7); other.ask("MULTIPLE", "PAIR"); time.sleep(0.1)
    other.put("XdndTypeList", "ATOM", 8, b"1234567", 7); other.send(w.id, "XdndEnter", other.w, 5 << 24 | 1, 0, 0, 0); other.send(w.id, "XdndPosition", other.w, 0, 0, 0, 0); time.sleep(0.2)
    check("lists that are none change nothing", w.p.poll() is None and w.state()["toast"] is None, w.p.poll()); other.send(w.id, "XdndLeave", other.w, 0, 0, 0, 0)
    keys("Escape", "Escape"); w.to(700, 700); n = len(w.state()["cards"]); other.own(); from_ = time.time(); keys("ctrl+v"); w.state(); took = time.time() - from_
    check("who never says what is copied holds the window up once", took < 3.5, took); print("       for", round(took, 2), "s"); check("and nothing is pasted", len(w.state()["cards"]) == n)
    behind(Client().drip, {"text/uri-list": 3.5, "image/png": 30}); from_ = time.time(); keys("ctrl+v"); w.state(); took = time.time() - from_; check("all kinds that one paste asks for have five seconds together", 4.5 < took < 6.5, took); print("       for", round(took, 2), "s")
    behind(Client().drip, {"text/uri-list": 3.5})
    start = time.monotonic()
    keys("ctrl+v")
    time.sleep(2)
    behind(Client().drip, {"image/png": 12})
    w.state()
    took = time.monotonic() - start
    check("a different clipboard owner cannot extend a paste", 3.5 < took < 6.5, took)
    give("text/uri-list", f"file://{HERE / 'packaging/macos/icon.svg'}\r\n".encode()); keys("ctrl+v"); w.until("the next program is asked at once", lambda st: len(st["cards"]) == n + 1, lambda st: (len(st["cards"]), st["toast"])); check("rude: ends in order", w.quit() == 0)


# ---- files dragged in


def drop():
    w = Window(deck()); pic, page = ROOT / "a picture é.png", ROOT / "page.html"; run(MAGICK, "-size", "400x300", "xc:orange", pic); page.write_text("<!doctype html><title>Dropped</title><body><h1>Dropped</h1></body>")
    n = len(w.state()["cards"]); uris = ["file://" + urllib.parse.quote(str(f)) for f in (pic, page)]
    source = subprocess.Popen([sys.executable, "-I", "-c", SOURCE, *uris], stdout=subprocess.PIPE, text=True); source.stdout.readline(); time.sleep(0.6)
    x("mousemove", 60, 760); x("mousedown", 1)
    for i in range(1, 25): x("mousemove", 60 + i * 27, 760 - i * 5); time.sleep(0.02)
    time.sleep(0.4); w.picture("files-held"); x("mouseup", 1)
    st = w.until("two files dropped from a GTK window become cards", lambda st: len(st["cards"]) == n + 2, lambda st: (len(st["cards"]), st["toast"])); check("where they were let go", any(abs(middle(c)[0] - 708) < 400 for c in st["cards"][n:]), st["cards"][n:])
    time.sleep(0.5); w.picture("files-dropped"); source.kill(); w.quit()


# ---- the folder dialog


def dialog():
    folder = deck("other deck"); w = Window(); st = w.state(); check("without a folder it opens all boards", st["screen"] == "home", st["screen"]); w.picture("home")
    keys("ctrl+o"); time.sleep(0.2); ids = [i for i in x("search", "--onlyvisible", "--name", ".").split() if int(i) != w.id]
    for _ in range(80):
        if ids: break
        time.sleep(0.1); ids = [i for i in x("search", "--onlyvisible", "--name", ".").split() if int(i) != w.id]
    if not check("Ctrl+O opens the dialog of the desktop", ids, w.state()["toast"]): w.picture("no-dialog"); return w.quit()
    time.sleep(1); w.picture("dialog"); x("windowfocus", "--sync", ids[-1]); keys("Escape"); w.until("cancelled, nothing is open", lambda st: not st.get("picking") and st["screen"] == "home", lambda st: st)
    x("windowfocus", "--sync", w.id); keys("ctrl+o"); time.sleep(2); ids = [i for i in x("search", "--onlyvisible", "--name", ".").split() if int(i) != w.id]
    if not check("a second time", ids): return w.quit()
    x("windowfocus", "--sync", ids[-1]); x("type", "--delay", "10", str(folder)); time.sleep(0.6); w.picture("dialog-filled"); keys("Return"); time.sleep(0.6)
    if w.state()["screen"] == "home": keys("Return")
    w.until("the folder chosen in it is open", lambda st: st["screen"] == "board" and st["board_name"] == "other deck", lambda st: st["screen"], seconds=8); w.quit()


# ---- files changed from outside


def disk():
    folder = deck(); w = Window(folder); page = folder / "02-overview.html"; c = w.card(1); r = c["screen"]; crop = f"{round(r['w'])}x{round(r['h'])}+{round(r['x'])}+{round(r['y'] + TOP)}"; one = w.picture("disk-before")
    page.write_text(page.read_text().replace("</body>", '<div style="position:absolute;inset:0;background:#0a0;z-index:99"></div></body>')); from_ = time.time()
    while time.time() - from_ < 8 and difference(one, w.picture("disk-after"), crop) < r["w"] * r["h"] * 0.9: pass
    much = difference(one, w.picture("disk-after"), crop); check("a page saved by another program is drawn again", much >= r["w"] * r["h"] * 0.9, much); print("       after", round(time.time() - from_, 2), "s with the time to take pictures"); w.quit()


# ---- without a graphics card


def gpu():
    folder = deck(); shots = {}
    for name, env in [("vulkan", {}), ("software", {"VK_DRIVER_FILES": "/usr/share/vulkan/icd.d/lvp_icd.json"}), ("cpu", {"NAPKIN_GPU": "cpu"}), ("refuse", {"NAPKIN_GPU": "refuse"}), ("no-vulkan", {"VK_DRIVER_FILES": "/nonexistent.json"})]:
        w = Window(folder, home=name, **env); time.sleep(0.7); shots[name] = w.picture(f"gpu-{name}"); by_cpu = w.state()["frame"]["byCpu"]; check(f"{name}: drawn by the {'graphics card' if name in ('vulkan', 'software') else 'CPU'}", by_cpu == (name not in ("vulkan", "software")), by_cpu)
        w.to(700, 200); x("click", 5); time.sleep(0.4); check(f"{name}: goes on drawing", difference(shots[name], w.picture("gpu-moved")) > 1000); check(f"{name}: ends in order", w.quit() == 0, (ROOT / name / "log.txt").read_text()[-500:])
    for name in ("software", "cpu", "refuse", "no-vulkan"): much = difference(shots["vulkan"], shots[name]); print("      ", name, "differs from it in", int(much), "of 1260000 pixels"); check(f"{name}: the same picture", much < 1260000 * 0.004, much)


# ---- graphics cards that cannot show the window, or stop for a while


# Stands before the real Vulkan: the first CANNOT_SHOW cards cannot show a window, while the file STALL is there no card has a frame, and
# while LOSE is there all are gone.
CARDS = """
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "vk.h"
#define VK_TIMEOUT ((VkResult)2)
static PFN_vkGetInstanceProcAddr real;
static PFN_vkGetDeviceProcAddr real_of_device;
static PFN_vkGetPhysicalDeviceSurfaceSupportKHR real_support;
static PFN_vkAcquireNextImageKHR real_acquire;
static PFN_vkQueuePresentKHR real_present;
static PFN_vkCreateDevice real_create;
static VkPhysicalDevice cards[16];
static int card_n;
static VkResult support(VkPhysicalDevice p, uint32_t family, VkSurfaceKHR surface, VkBool32* can) {
    int i = 0;
    while (i < card_n && cards[i] != p) i++;
    if (i == card_n) cards[card_n++] = p;
    VkResult r = real_support(p, family, surface, can);
    if (i < atoi(getenv("CANNOT_SHOW"))) *can = VK_FALSE;
    fprintf(stderr, "card %d %s\\n", i, *can ? "shows" : "cannot show");
    return r;
}
static VkResult create(VkPhysicalDevice p, const VkDeviceCreateInfo* info, const VkAllocationCallbacks* by, VkDevice* d) {
    return access(getenv("LOSE"), F_OK) ? real_create(p, info, by, d) : VK_ERROR_DEVICE_LOST;
}
static VkResult acquire(VkDevice d, VkSwapchainKHR chain, uint64_t timeout, VkSemaphore ready, VkFence fence, uint32_t* i) {
    if (!access(getenv("LOSE"), F_OK)) return VK_ERROR_DEVICE_LOST;
    if (access(getenv("STALL"), F_OK)) return real_acquire(d, chain, timeout, ready, fence, i);
    usleep(timeout / 1000);
    return VK_TIMEOUT;
}
static VkResult present(VkQueue queue, const VkPresentInfoKHR* info) {
    if (getenv("FAIL_PRESENT")) {
        usleep(300000);
        return VK_ERROR_OUT_OF_DATE_KHR;
    }
    return real_present(queue, info);
}
static PFN_vkVoidFunction of_device(VkDevice d, const char* name) {
    PFN_vkVoidFunction f = real_of_device(d, name);
    if (!strcmp(name, "vkQueuePresentKHR")) return real_present = (PFN_vkQueuePresentKHR)f, (PFN_vkVoidFunction)present;
    if (strcmp(name, "vkAcquireNextImageKHR")) return f;
    real_acquire = (PFN_vkAcquireNextImageKHR)f;
    return (PFN_vkVoidFunction)acquire;
}
PFN_vkVoidFunction vkGetInstanceProcAddr(VkInstance it, const char* name) {
    if (!real) real = (PFN_vkGetInstanceProcAddr)dlsym(dlopen(getenv("REAL_VULKAN"), RTLD_NOW | RTLD_LOCAL), "vkGetInstanceProcAddr");
    PFN_vkVoidFunction f = real(it, name);
    if (!strcmp(name, "vkGetDeviceProcAddr")) return real_of_device = (PFN_vkGetDeviceProcAddr)f, (PFN_vkVoidFunction)of_device;
    if (!strcmp(name, "vkCreateDevice")) return real_create = (PFN_vkCreateDevice)f, (PFN_vkVoidFunction)create;
    if (!strcmp(name, "vkGetPhysicalDeviceSurfaceSupportKHR")) return real_support = (PFN_vkGetPhysicalDeviceSurfaceSupportKHR)f, (PFN_vkVoidFunction)support;
    return f;
}
"""


def library(name):
    """Where the system has it."""
    ctypes.CDLL(name); return next(line.split()[-1] for line in open("/proc/self/maps") if pathlib.Path(name).name in line)


def cards():
    folder = deck(); stall = ROOT / "no-frames"; lose = ROOT / "no-card"; fake = ROOT / "fake"; fake.mkdir(); (fake / "cards.c").write_text(CARDS); built = run(shutil.which("clang") or "gcc", "-shared", "-fPIC", "-I", HERE / "pkg/mac/native", "-o", fake / "libvulkan.so.1", fake / "cards.c", "-ldl")
    if not check("the Vulkan that fails is built", built.returncode == 0, built.stderr): return
    alloc = fake / "alloc"
    built = run(shutil.which("clang") or "gcc", HERE / "pkg/mac/tools/vulkan_alloc_test.c", "-Wl,--wrap=realloc", "-ldl", "-pthread", "-o", alloc)
    if check("the allocation test builds", built.returncode == 0, built.stderr):
        result = run(alloc)
        check("a failed allocation discards only the affected work", result.returncode == 0, (result.returncode, result.stderr))
    icd = json.loads(pathlib.Path("/usr/share/vulkan/icd.d/lvp_icd.json").read_text()); driver = library(icd["ICD"]["library_path"]); icds = []
    for i in range(2): icd["ICD"]["library_path"] = str(shutil.copy(driver, fake / f"card{i}.so")); icds.append(fake / f"card{i}.json"); icds[i].write_text(json.dumps(icd))
    env = dict(LD_LIBRARY_PATH=str(fake), REAL_VULKAN=library("libvulkan.so.1"), STALL=str(stall), LOSE=str(lose), VK_DRIVER_FILES=":".join(map(str, icds))); by_cpu = lambda w: w.state()["frame"]["byCpu"]; told = lambda home: (ROOT / home / "log.txt").read_text()

    w = Window(folder, home="second", CANNOT_SHOW="1", **env); time.sleep(0.7); good = w.picture("cards-second"); check("the second card draws when the first cannot show the window", not by_cpu(w) and "card 0 cannot show" in told("second") and "card 1 shows" in told("second"), told("second")); check("second: ends in order", w.quit() == 0, told("second")[-500:])
    w = Window(folder, home="neither", CANNOT_SHOW="2", **env); time.sleep(0.7); much = difference(good, w.picture("cards-neither")); check("the CPU draws when no card can", by_cpu(w) and "card 1 cannot show" in told("neither"), told("neither")); check("neither: the same picture", much < 1260000 * 0.004, much); check("neither: ends in order", w.quit() == 0, told("neither")[-500:])

    w = Window(folder, home="present", CANNOT_SHOW="0", FAIL_PRESENT="1", **env)
    # Asking for state would itself trigger a redraw.
    end = time.monotonic() + 8
    while True:
        much = difference(good, w.picture("cards-present"))
        if much < 1260000 * 0.004 or time.monotonic() >= end: break
        time.sleep(0.2)
    check("a card that takes frames but cannot show them gives way to the CPU", much < 1260000 * 0.004 and by_cpu(w), much)
    check("present: ends in order", w.quit() == 0, told("present")[-500:])

    w = Window(folder, home="stall", CANNOT_SHOW="0", **env); time.sleep(0.7); check("a card draws", not by_cpu(w)); pic = ROOT / "pic.png"; run(MAGICK, "-size", "900x500", "plasma:red-blue", pic); w.to(700, 700); give("image/png", pic.read_bytes()); keys("ctrl+v"); w.until("a picture is on the board", lambda st: len(st["cards"]) == 5, lambda st: len(st["cards"])); keys("Escape", "shift+1"); w.to(700, 200); time.sleep(1.5); w.state(); before = w.picture("cards-before"); stall.touch(); x("click", 5, "click", 4); time.sleep(5)
    # Not asked for its state, which has it draw once more
    much = difference(before, w.picture("cards-stalled")); check("when it gives no frames the CPU draws all of the board by itself", much < 1260000 * 0.004, much); check("and says so", by_cpu(w))
    end = time.time() + 5; slowest = 0
    while time.time() < end: from_ = time.time(); w.state(); slowest = max(slowest, time.time() - from_); time.sleep(0.1)
    check("still without frames it is tried again, and the CPU goes on", by_cpu(w) and told("stall").count("shows") == 2, told("stall")); print("       the slowest answer took", round(slowest, 2), "s"); stall.unlink(); from_ = time.time()
    w.until("the card draws again once it can", lambda st: not st["frame"]["byCpu"], lambda st: st["frame"], seconds=14); print("       after", round(time.time() - from_, 2), "s"); time.sleep(0.5); w.state(); much = difference(before, w.picture("cards-after")); check("stall: the same picture", much < 1260000 * 0.004, much)
    for _ in range(90): w.state()
    lose.touch(); w.until("the CPU draws when the cards are gone", lambda st: st["frame"]["byCpu"], lambda st: st["frame"]); lose.unlink(); from_ = time.time()
    w.until("one that comes back draws again", lambda st: not st["frame"]["byCpu"], lambda st: st["frame"], seconds=15); print("       after", round(time.time() - from_, 2), "s"); time.sleep(0.5); w.state(); much = difference(before, w.picture("cards-back")); check("gone: the same picture", much < 1260000 * 0.004, much); check("stall: ends in order", w.quit() == 0, told("stall")[-500:])


def inside():
    """One part, in an Xvfb and a D-Bus session of its own."""
    part = a.only
    if OUT: OUT.mkdir(parents=True, exist_ok=True)
    try: {"hands": hands, "typing": typing, "clipboard": clipboard, "rude": rude, "drop": drop, "dialog": dialog, "disk": disk, "gpu": gpu, "cards": cards}[part]()
    except (OSError, LookupError, ValueError, TypeError, subprocess.SubprocessError) as why: check(f"{part} to the end", False, repr(why))
    finally:
        for w in list(WINDOWS): w.p.kill(); w.p.wait()
        if FAILED: print((ROOT / "home/log.txt").read_text()[-1200:] if (ROOT / "home/log.txt").exists() else "")
    return 1 if FAILED else 0


def batch(parts):
    at_work = []
    for part in parts:
        root = pathlib.Path(tempfile.mkdtemp(prefix=f"napkin-{part}-")).resolve(); r, wr = os.pipe()
        screen = subprocess.Popen(["Xvfb", "-displayfd", str(wr), "-screen", "0", "1400x900x24", "-noreset"], pass_fds=[wr], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(wr)
        with os.fdopen(r) as display: number = display.readline().strip()
        env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XMODIFIERS")}
        env.update(DISPLAY=f":{number}", XDG_RUNTIME_DIR=str(root), XDG_CURRENT_DESKTOP="GTK", XDG_SESSION_TYPE="x11", HOME=str(root), GTK_USE_PORTAL="0")
        said = open(root / "said", "w+"); args = [a.napkin, "--inside", str(root), "--only", part] + (["--out", str(OUT)] if OUT else [])
        run_ = subprocess.Popen(["dbus-run-session", "--", sys.executable, "-I", str(pathlib.Path(__file__).resolve()), "--napkin", *args], env=env, stdout=said, stderr=subprocess.STDOUT, start_new_session=True); at_work.append((part, root, screen, run_, said))
    bad = 0
    for part, root, screen, p, said in at_work:
        try: code = p.wait(150)
        except subprocess.TimeoutExpired: code = 1; print("too slow:", part)
        try: os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        screen.kill(); screen.wait(); said.seek(0); told = [l for l in said if l.strip() and not l.startswith("dbus-daemon") and "WARNING" not in l]; print(f"\n{part}\n{chr(10).join(l.rstrip() for l in told)}", flush=True); said.close(); bad += code != 0; shutil.rmtree(root, ignore_errors=True)
    return bad


def main():
    if sys.platform != "linux": sys.exit("needs Linux")
    # Each Mesa device can use every core. Nine windows at once starve the input and display loops.
    parts = a.only.split(",")
    bad = sum(batch(parts[i:i + 2]) for i in range(0, len(parts), 2))
    print(f"\n{bad} of {len(parts)} parts failed"); return 1 if bad else 0


sys.exit(inside() if a.inside else main())
