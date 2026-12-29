#!/usr/bin/env python3
"""Writes the fixtures about right-to-left and joined text in SVG, `text-joined*.svg`. They bring a font of their own, which has
three Arabic letters in all four forms, a mark, two digits and some Latin letters, all made of a few boxes:

    uv run --no-project --with fonttools python3 pkg/vg/tools/joining_fixtures.py

Then `pkg/vg/fixtures/refresh.py` draws them with Chrome."""
import base64, io, pathlib

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

# The height of a letter tells it from others. Where it joins it has an arm on the line, and none where it does not.
LETTERS = {"beh": (0x0628, 300), "meem": (0x0645, 500), "seen": (0x0633, 700)}
FORMS = {"": (0, 0), ".init": (1, 0), ".medi": (1, 1), ".fina": (0, 1)}
LATIN = {"a": 400, "b": 600, "c": 800, "x": 500, "two": 650, "three": 750}
CODES = {"space": 0x20, "nbsp": 0xA0, "a": 97, "b": 98, "c": 99, "x": 120, "two": 0x32, "three": 0x33, "tanween": 0x064C}


def glyph(boxes):
    p = TTGlyphPen(None)
    for x0, y0, x1, y1 in boxes:
        for k, at in enumerate([(x0, y0), (x0, y1), (x1, y1), (x1, y0)]):
            (p.lineTo if k else p.moveTo)(at)
        p.closePath()
    return p.glyph()


def font():
    glyphs = {".notdef": (500, [(50, 0, 450, 900)]), "space": (300, []), "nbsp": (300, []), "tanween": (0, [(150, 850, 350, 950)])}
    for n, h in LATIN.items():
        # A step on the right, so that a letter does not look the same from behind.
        glyphs[n] = (500, [(60, 0, 260, h), (260, 0, 440, h // 2)])
    for n, (_, h) in LETTERS.items():
        for form, (left, right) in FORMS.items():
            glyphs[n + form] = (600, [(0 if left else 80, 0, 600 if right else 520, 120), (320, 120, 480, h)])
    b = FontBuilder(1000, isTTF=True)
    b.setupGlyphOrder(list(glyphs))
    b.setupCharacterMap({c: n for n, c in CODES.items()} | {c: n for n, (c, _) in LETTERS.items()})
    b.setupGlyf({n: glyph(boxes) for n, (_, boxes) in glyphs.items()})
    b.setupHorizontalMetrics({n: (w, min([x[0] for x in boxes], default=0)) for n, (w, boxes) in glyphs.items()})
    b.setupHorizontalHeader(ascent=900, descent=-300)
    b.setupNameTable({"familyName": "Joining", "styleName": "Regular"})
    b.setupOS2(sTypoAscender=900, sTypoDescender=-300, usWinAscent=900, usWinDescent=300)
    b.setupPost()
    rules = "".join(f"feature {f} {{ " + " ".join(f"sub {n} by {n}.{f};" for n in LETTERS) + f" }} {f};\n" for f in ("init", "medi", "fina"))
    kern = "feature kern { pos b c -200; } kern;\n"
    b.addOpenTypeFeatures("languagesystem DFLT dflt; languagesystem arab dflt; languagesystem latn dflt;\n" + rules + kern)
    b.font["head"].created = b.font["head"].modified = 0
    b.font.recalcTimestamp = False
    out = io.BytesIO()
    b.font.save(out)
    return base64.b64encode(out.getvalue()).decode()


B, M, S, T = "\u0628", "\u0645", "\u0633", "\u064c"
PAGES = {
    # Elements join and change places in one line; offsets move a letter without breaking it off.
    "text-joined": f"""<path d="M100 0V200" stroke="#ccc"/>
<text x="100" y="30">{B}{M}<tspan fill="#c30">{S}{B}</tspan></text>
<text x="100" y="60" text-anchor="middle">a {B}<tspan fill="#c30">{M}</tspan> <tspan fill="#06c">{S}</tspan> c</text>
<text x="100" y="90" direction="rtl">a <tspan fill="#c30">{B}{M}</tspan> 23 <tspan fill="#06c">c</tspan></text>
<text x="100" y="120" dx="0 -8 0 12">{B}{M}{S}{B}</text>
<text x="100" y="150" text-anchor="end"><tspan>{S}{M}{B}</tspan><tspan dx="70 -6" fill="#c30">{M}{S}</tspan><tspan dx="20" fill="#06c">23</tspan></text>
<text x="100" y="180">b<tspan fill="#c30">c</tspan>bc</text>""",
    # New chunks, marks that use up a number, overrides, and a length to fill.
    "text-joined-chunks": f"""<path d="M100 0V200" stroke="#ccc"/>
<text x="100" y="26" direction="rtl">ab<tspan y="30" fill="#c30">{B}{M}</tspan>c</text>
<text x="100" y="60" direction="rtl" text-anchor="middle">{S}{B}<tspan y="64" fill="#c30">{M}{S} 2</tspan></text>
<text x="20 50 80 110 140" y="90">{B}{M}{T}{S}{B}</text>
<text x="100" y="120" dx="0 0 -14">{B}{M}{T}{S}{B}</text>
<text x="20" y="150" textLength="150">ab {M}{S}</text>
<text x="100" y="180" direction="rtl" unicode-bidi="bidi-override">ab<tspan fill="#c30">cx</tspan></text>""",
    # Lines go under each piece of a text, as thick as its letters say, in the colour of the element that asks.
    "text-joined-lines": f"""<g text-decoration="underline" fill="#c30" font-size="8"><text x="10" y="30" font-size="26" fill="#06c">ab{S}{B}</text></g>
<text x="10" y="70" text-decoration="underline" dx="0 0 -14">{B}{M}{S}{B}</text>
<text x="10" y="110" text-decoration="line-through" dx="0 0 14" font-size="24">abca</text>
<text x="10" y="150" text-decoration="underline" fill="#06c">ab<tspan font-size="36" fill="#c30">{B}{S}</tspan></text>
<text x="10" y="185" text-decoration="overline" direction="rtl" text-anchor="end" font-size="16">{B}{S} abc</text>""",
}

here = pathlib.Path(__file__).resolve().parent.parent / "fixtures"
data = font()
for name, body in PAGES.items():
    (here / f"{name}.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">\n'
        f"<style>@font-face{{font-family:Joining;src:url(data:font/ttf;base64,{data})}}</style>\n"
        f'<g font-family="Joining" font-size="20">{body}</g>\n</svg>\n')
    print(name, (here / f"{name}.svg").stat().st_size)
