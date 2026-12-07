# fnote — Handwritten Notes in the Browser

A single-page HTML app for taking handwritten notes with a finger or stylus.
A small square **capture pad** (lower half of the screen) records one character
per touch; on release the character is stamped onto the **note canvas** above
it. Everything lives in working memory — refreshing the page clears the notes.

## 1. Core interaction loop

```
touch pad → record stroke points → (repeat for multi-stroke chars)
release   → normalize glyph → append to note model → render note canvas
          → clear pad, advance cursor
```

One "character" = everything drawn between touch-down and release. That keeps
the loop simple: press, write, lift, next cell. Characters that need multiple
pen-lifts (E, i, é, ÷) work naturally — all strokes between down and up belong
to one glyph.

**Space handling:** a touch that releases with almost no ink (a bare tap)
inserts a space. This resolves the ambiguity without an extra mode toggle.
An explicit Space button sits next to the pad as well.

## 2. Project structure

```
fnote/
├── index.html        # layout, canvas elements, control buttons
├── style.css         # responsive layout, dark/light via prefers-color-scheme
└── app.js            # all logic (ES modules not needed at this size)
```

No build step, no dependencies, no server — open `index.html` in the browser.

## 3. Data model

Stored purely in JS objects (working memory only, per requirement):

```text
┌─────────────┐      1      ┌──────────┐   1..*   ┌────────────┐
│  NoteModel  │─────────────│   Glyph  │──────────│   Stroke   │
├─────────────┤             ├──────────┤          ├────────────┤
│ glyphs[]    │             │ strokes[]│          │ points[]   │
│ cursor: int │             │ width    │          │  {x, y, p} │
│ lineHt, cw  │             │ height   │          │ color      │
├─────────────┤             └──────────┘          │ width      │
│ add(glyph)  │                                   └────────────┘
│ removeLast()│      Glyph also has: isSpace: bool
│ insertSpace │
│ clear()     │      Stroke point p = pointer pressure (0..1),
│ toCells()   │      captured live during drawing.
└─────────────┘
```

Why vectors, not bitmaps:

- a glyph is ~100–300 numbers vs. a 128×128 bitmap (~65 KB) — a long session
  stays well under a few MB even in memory;
- glyphs can be re-rendered at any cell size, so pad and note canvas can use
  different scales;
- undo = `glyphs.pop()`.

Coordinates are recorded **relative to the pad**, normalized to a canonical
cell (e.g. 0..100 in both axes) at commit time, so a fixed line height and
character width can be applied on the note canvas regardless of the pad's
rendered size.

## 4. Layout (index.html / style.css)

```text
┌──────────────────────────────────────┐
│                                      │
│            NOTE CANVAS               │   flexible height,
│   (characters wrap into a grid       │   full width
│    of fixed-size cells)              │
│                                      │
├──────────────────────────────────────┤
│  [⌫]  ┌────────────┐  [space] [⏎]    │
│       │  CAPTURE   │  [clear]        │   lower half; pad is a
│       │    PAD     │                 │   square, sized from
│       │            │                 │   min(50vh, 50vw)
│       └────────────┘                 │
└──────────────────────────────────────┘
```

- **Capture pad:** `<canvas>` in a square container, `touch-action: none`.
- **Note canvas:** sized to its container, re-rendered on resize from the
  model (this is cheap because the model is vector data).
- Buttons flank the pad so the writing hand doesn't cover them.
- Both canvases use `devicePixelRatio` scaling so strokes are crisp on retina.

## 5. Key functionality

### 5.1 Capture pad (`Pointer Events`)

| Concern | Approach |
|---|---|
| Input unification | Pointer Events cover touch, Apple Pencil, and mouse in one API |
| Scrolling/pinch during writing | `touch-action: none` on the pad |
| Palm rejection | track a single `pointerId`; ignore others until it lifts |
| Smooth strokes | `getCoalescedEvents()` for the full-resolution point stream |
| Variable width | scale stroke width by `pointer.pressure` (≈0.5 for finger) |
| Ink preview | draw incrementally on the pad while the pointer moves |

### 5.2 Commit step

1. Normalize stroke points to the canonical 0–100 cell.
2. Reject "accidental" glyphs: empty or a single tiny blob → treat as **space**
   (or ignore, if the last glyph is already a space).
3. `noteModel.add(glyph)`, clear the pad, redraw the note canvas.
4. Auto-scroll the note canvas if the cursor moved past the visible area.

### 5.3 Note rendering

- The note is a grid: fixed **character cell width** and **line height**
  (e.g. cell = 0.6 × line height, tuned so handwriting fits).
- Glyphs are drawn into the cell at the cursor; cursor advances; wrap to the
  next line at the right margin.
- Ink rendered with `lineWidth = base × pressure`, `round` caps and joins.

### 5.4 Controls & editing

| Action | Behaviour |
|---|---|
| Backspace | remove last glyph, re-render |
| Space / Newline | insert space marker / advance line |
| Clear | confirm, then `noteModel.clear()` |
| Undo | Backspace already covers it; `Ctrl+Z` maps to Backspace |

Deliberately out of scope (kept out to honor "no storage"): saving to
localStorage/files, text conversion, copy-paste. If you ever want a safety
net, an **Export → PNG download** button is a natural, storage-free addition —
flagged as optional, not part of v1.

## 6. Module sketch (app.js)

```text
┌────────────────────┐   delegates to   ┌──────────────────┐
│   PadController    │                  │    NoteModel     │
├────────────────────┤                  ├──────────────────┤
│ state: idle/drawing│   commit(glyph)  │ glyphs: Glyph[]  │
│ strokes: Stroke[]  │─────────────────▶│ add / removeLast │
│ pointerdown/move/up│                  │ insertSpace/…    │
│ live ink rendering │                  └────────┬─────────┘
└────────────────────┘                           │ notifies
          ▲                                      ▼
          │                              ┌──────────────────┐
          │        subscribes            │  NoteRenderer    │
          └──────────────────────────────│  draw(model)     │
                                         │ grid layout,     │
                                         │ wrap, autoscroll │
                                         └──────────────────┘
```

Sequence for one character:

```
User      PadController     NoteModel      NoteRenderer
 │  write   │                  │               │
 │─────────▶│ record points    │               │
 │  lift    │ normalize        │               │
 │─────────▶│───add(glyph)────▶│               │
 │          │                  │───render()───▶│
 │          │ clear pad        │               │
```

## 7. Implementation order

1. **Skeleton** — layout, two canvases, DPI scaling, resize handling.
2. **Capture pad** — pointer capture, live ink, stroke recording.
3. **Commit + model** — normalization, space detection, note rendering in a
   grid with wrapping.
4. **Controls** — space, newline, backspace, clear; keyboard shortcuts.
5. **Polish pass** — pressure/velocity line width, palm rejection edge cases,
   accidental-tap thresholds, iPad Safari testing (pointer events + visual
   viewport quirks), autoscroll, light/dark.

Each step leaves the app usable, so it can be tried on the iPad after step 3.

## 8. Risks / things to validate early

- **iPad Safari pointer events** — supported since iOS 13, but test that
  `getCoalescedEvents` and pressure behave with an Apple Pencil.
- **Tap-vs-dot threshold** — a deliberate small dot (like a period) vs. an
  accidental brush: use both ink coverage and stroke duration to decide.
- **Writing ergonomics** — pad size and whether characters should be rendered
  with a slight baseline offset; tune after first real use.
