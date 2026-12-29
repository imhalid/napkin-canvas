# What looks or works differently

Napkin Canvas draws pages with an engine of its own. Chrome is what it is measured against: of the 18,184 static tests
for CSS, SVG and HTML in [Web Platform Tests](https://web-platform-tests.org) that we count, it passes 17,880. (They were chosen because Chrome passes them;
on the Linux machine that judges, Chrome 159 fails some of the remaining ones too.) Of 60 whole designs that were made without a look at the engine, 59 came out right
at the first try and the last one after a repair, so that all 60 are right now, on Linux and on a Mac: every box within half a pixel, every line of text in its place. This page lists what a person can still notice, the likeliest first.

## Compared with Chrome

**By design**

- **No JavaScript.** What a script would draw is missing: charts, icons put in by a library, Tailwind from its CDN script, text filled in later. Use inline
  SVG, images and finished CSS.
- **Nothing is loaded from the web.** Google Fonts links, remote images and remote style sheets do not load. `artboard_inspect` lists them in `netFailures`;
  `font_install` fetches a Google Font into the board's folder.
- **A page stands still.** Animations and transitions show the state they end in, a GIF its first picture, a `<video>` its `poster` or nothing, a `<canvas>`
  nothing. There is no hovering, scrolling or typing inside an artboard: a scroll area shows its beginning. An SVG animation that would end with
  an empty picture, as frames shown once each do, is shown at its start.
- **Artboards are light** unless the page itself says `color-scheme: dark`. Rules under `prefers-color-scheme: dark` do not apply, whatever the system or the
  app is set to.

**Pictures**

- PNG, JPEG, WebP, GIF, BMP, ICO and SVG are drawn. **AVIF is not**, and neither are HEIC, TIFF and JPEG XL. A `<picture>` or `image-set()` that offers
  another format falls back to it. This is so for every picture in a page, on a Mac as on Linux.
- An image card, which lies on the board and not in a page, can show more. On a Mac it also shows HEIC, AVIF and TIFF, which Apple's ImageIO reads.
  In the Web UI the browser draws it, so which of them show there depends on the browser.

**SVG, all rare**

- An `<image>` that cannot be loaded leaves nothing, where Chrome draws an icon for it. Compressed files (`.svgz`) are not read.
- Letters on a `<textPath>` can sit a fraction of a pixel elsewhere. In vertical text the same goes for the parts of a line, and `rotate` turns letters
  around another point.
- Text in a `clip-path` is cut along its outlines, so its edges are smoothed a little differently.
- A file whose `<svg>` has no namespace is drawn, which Chrome refuses in files of their own. Check for `xmlns` before you use one elsewhere.

**Text**

- **The fonts of the machine that draws count.** The app on a Mac has Apple's fonts. On Linux it has only what is installed there, so `system-ui`,
  Helvetica Neue or Apple's emoji look different from the same page on a Mac, and lines may break elsewhere. Put the fonts of a design into its folder.
- On Linux words are not hyphenated by `hyphens: auto`; on a Mac they are. Chrome does the same until it has downloaded its dictionaries.
- On Linux the system fonts IPAGothic and WenQuanYi Zen Hei look a little sharper at small sizes than in Chrome.
- On a Mac the letters of a few rare fonts are a pixel higher or lower than in Chrome at some sizes: 253 of the 22,848 fonts and sizes compared.
- TeX is not read. Formulas are MathML, or what KaTeX makes of TeX. Brackets grow only in fonts that have a `MATH` table.

**Shapes and layout, all rare**

- Edges of rotated or scaled shapes, of `clip-path` and of dashed borders on round corners are smoothed a little differently.
- A box that is transformed and broken over columns can show fine lines between its pieces.
- The sizes of some boxes that shrink to fit are off: with `aspect-ratio` inside a column or a grid, with vertical text and a largest height, with gaps or
  padding in percent, or images with `height: 100%`.
- A positioned box without `left` or `top` right after a float, and the start of an inline box right at the end of a line, can be one line off.
- Lines drawn in the gaps of a grid (`column-rule`, `row-rule`) can end elsewhere when the grid itself is broken over columns.
- Lines beside an `<img>` with `shape-outside` can be off when the image has a border or padding of its own, and by a pixel or two when it is enlarged.
- `position-area`, `anchor()` and `position-try` work. Anchors broken over columns and some of `position-visibility` come out differently.
- Ruby: with `ruby-overhang: spaces` an annotation reaches only over ordinary and ideographic spaces, not over tabs, other spaces and
  the empty half of brackets. A block inside `<rt>` or `<rb>` goes on a line of its own.
- A container query inside `zoom` can come out differently.

**CSS that is not known, or means something else here**

We asked both about 17,315 pairs of a property and a value that Chrome takes. 57 of them are not known here, all of them rare:

- `-webkit-mask-box-image` and what belongs to it (`mask` works), `-webkit-transform: perspective(1000)` and `-webkit-perspective: 1000` without a unit,
  `justify-items: left legacy`, `text-decoration-line: spelling-error` and `grammar-error`, `text-underline-position: right from-font`,
  `font-variant: emoji`.
- These are taken and look different: `random()` (other numbers), lengths made of `NaN`, `font: menu` and the other fonts of the system (another size),
  `grid-row: -10` where the grid has fewer lines, rows of `minmax(auto, 4%)`, `columns: 2 / 2.5em`, `text-emphasis-style: filled` or `open` without a shape,
  letters or words pulled together by more than their width, the colour `SelectedItem`, and the check mark on some colours of `accent-color`.
- Ahead of Chrome 159, by the standard: lists in `:lang(de, fr)` and corner words in `ellipse()`.

**PDF**

- Shadows that are blurred, `filter`, `backdrop-filter`, SVG noise and colour emoji are pictures in a PDF, at about 150 dpi of the page. Everything else is
  vectors.
- A page of the PDF is as large as its artboard. `@page` and `@media print` are not used.

## Compared with the first version

The first version was written in Rust, with Blitz for HTML and CSS and Skia for drawing. It is under the tag `rust-last`. Boards, notes, claims, commands, tool names and the HTTP API are the same, and `board.json` is read and written byte for byte as before.

**Not tried by hand yet** in this version: the green button of the window (full screen), and sleep and wake of the Mac. The window was tested on one Mac, an M2 Pro.

- **Pages look more like Chrome, so some look different than they did.** The earlier engine passed 11,059 of the tests above. Among what it left out
  and is drawn now: `position: sticky`, subgrid, columns, vertical writing, counters, 3D transforms and CSS on SVG. Work-arounds
  for these in old artboards may now show twice or shift things. A page that used to look right is worth one look.
- **Text without a `font-family` is set in Times with the line height Chrome gives it.** Lines are a little higher than before (37 px where it was 32, in
  a 32 px heading), so such text can take more room.
- **`lossless` PDFs keep every pixel.** Photos in PNG or WebP used to become JPEG there too, so such a deck now makes a larger file. `original` and `share`
  make smaller ones.
- **The program is smaller and takes less memory for pictures.** On a Mac it is 14 MB, and it was 38 MB. Drawing twenty slides in eight sizes takes 239 MB at most; the
  same program with Skia, the library the first version draws with, took 356. [Benchmarks](BENCHMARKS.md#compared-with-the-rust-version) has both
  versions side by side.
- **`overflows` can name other elements**, because the boxes are now where Chrome has them.
