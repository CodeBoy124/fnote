/* fnote — handwritten notes in the browser. Working memory only. */
(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Size a canvas to its CSS box (devicePixelRatio-aware) and return its 2D ctx. */
  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const ph = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement)
      .getPropertyValue(name)
      .trim();
  }

  // ---------------------------------------------------------------------------
  // NoteModel
  // ---------------------------------------------------------------------------
  // Glyph: { strokes: [{ points: [{x, y, p}] }], isSpace: bool, isNewline: bool }
  // Stroke points are normalized to a canonical 0..100 cell at commit time.

  const CANON = 100;

  class NoteModel {
    constructor() {
      this.glyphs = [];
    }

    add(glyph) {
      this.glyphs.push(glyph);
    }

    removeLast() {
      this.glyphs.pop();
    }

    lastIsSpace() {
      const g = this.glyphs[this.glyphs.length - 1];
      return g && g.isSpace;
    }

    insertSpace() {
      this.add({ strokes: [], isSpace: true, isNewline: false });
    }

    insertNewline() {
      this.add({ strokes: [], isSpace: false, isNewline: true });
    }

    clear() {
      this.glyphs = [];
    }
  }

  /** Map raw pad-space strokes into the canonical 0..100 cell, aspect preserved. */
  function normalizeGlyph(strokes) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    let n = 0;
    for (const s of strokes) {
      for (const pt of s.points) {
        n++;
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
    const w = maxX - minX,
      h = maxY - minY;
    const span = Math.max(w, h, 1);
    const scale = CANON / span;
    const offX = (CANON - w * scale) / 2;
    const offY = (CANON - h * scale) / 2;
    return strokes.map((s) => ({
      points: s.points.map((pt) => ({
        x: (pt.x - minX) * scale + offX,
        y: (pt.y - minY) * scale + offY,
        p: pt.p,
      })),
    }));
  }

  // ---------------------------------------------------------------------------
  // Stroke drawing (shared by pad preview and note canvas)
  // ---------------------------------------------------------------------------

  function drawStroke(ctx, points, x0, y0, scale, baseWidth, color) {
    if (points.length === 0) return;
    ctx.strokeStyle = color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const px = (i) => x0 + points[i].x * scale;
    const py = (i) => y0 + points[i].y * scale;

    if (points.length === 1) {
      // Single point: draw a dot sized by its pressure.
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(
        px(0),
        py(0),
        (baseWidth * (0.5 + (points[0].p || 0.5))) / 2,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      return;
    }

    for (let i = 1; i < points.length; i++) {
      ctx.beginPath();
      ctx.lineWidth = baseWidth * (0.5 + (points[i].p || 0.5));
      ctx.moveTo(px(i - 1), py(i - 1));
      ctx.lineTo(px(i), py(i));
      ctx.stroke();
    }
  }

  // ---------------------------------------------------------------------------
  // PadController — records one glyph per touch-down .. release
  // ---------------------------------------------------------------------------

  const SPACE_EXTENT_PX = 10; // ink bbox smaller than this …
  const SPACE_MAX_MS = 250; // … and touch shorter than this → a tap = space

  class PadController {
    constructor(padCanvas, onCommit) {
      this.canvas = padCanvas;
      this.onCommit = onCommit;
      this.strokes = [];
      this.activePointer = null;
      this.rect = null;
      this.downTime = 0;

      padCanvas.addEventListener("touchstart", (e) => e.preventDefault());
      padCanvas.addEventListener("touchend", (e) => e.preventDefault());
      padCanvas.addEventListener("pointerdown", (e) => this.down(e));
      padCanvas.addEventListener("pointermove", (e) => this.move(e));
      padCanvas.addEventListener("pointerup", (e) => this.up(e));
      padCanvas.addEventListener("pointercancel", (e) => this.up(e));
      window.addEventListener("resize", () => this.redraw());
    }

    /** Palm rejection: only the first pointer down is tracked until it lifts. */
    isMine(e) {
      return this.activePointer === e.pointerId;
    }

    pos(e) {
      return {
        x: e.clientX - this.rect.left,
        y: e.clientY - this.rect.top,
        p: e.pressure || 0.5,
      };
    }

    down(e) {
      if (this.activePointer !== null) return; // ignore extra touch / palm
      this.activePointer = e.pointerId;
      this.canvas.setPointerCapture(e.pointerId);
      this.rect = this.canvas.getBoundingClientRect();
      this.downTime = performance.now();
      this.strokes = [{ points: [this.pos(e)] }];
      this.redraw();
    }

    move(e) {
      if (!this.isMine(e)) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const stroke = this.strokes[this.strokes.length - 1];
      for (const ev of events) {
        const pt = this.pos(ev);
        const last = stroke.points[stroke.points.length - 1];
        // Skip duplicate / near-duplicate points.
        if (Math.abs(pt.x - last.x) < 0.5 && Math.abs(pt.y - last.y) < 0.5)
          continue;
        stroke.points.push(pt);
      }
      this.redraw();
    }

    up(e) {
      if (!this.isMine(e)) return;
      this.activePointer = null;
      this.commit();
      this.strokes = [];
      this.redraw();
    }

    commit() {
      const pts = this.strokes.flatMap((s) => s.points);
      if (pts.length === 0) return;

      // Tiny, brief ink → treat as a tap = space.
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const pt of pts) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
      const extent = Math.max(maxX - minX, maxY - minY);
      const duration = performance.now() - this.downTime;
      const isTap = extent < SPACE_EXTENT_PX && duration < SPACE_MAX_MS;

      if (isTap) {
        this.onCommit({ space: true });
        return;
      }

      this.onCommit({ strokes: normalizeGlyph(this.strokes) });
    }

    redraw() {
      const ctx = fitCanvas(this.canvas);
      ctx.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
      const w = this.canvas.clientWidth;
      for (const s of this.strokes) {
        drawStroke(
          ctx,
          s.points,
          0,
          0,
          1,
          Math.max(2, w * 0.012),
          cssVar("--ink"),
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // NoteRenderer — grid layout with wrapping, autoscroll
  // ---------------------------------------------------------------------------

  const NOTE_PAD = 16;

  class NoteRenderer {
    constructor(canvas, scrollEl) {
      this.canvas = canvas;
      this.scrollEl = scrollEl;
      this.caretOn = true;
    }

    render(model, { autoscroll = true } = {}) {
      const lineH = this.lineHeight();
      const cellW = lineH * 0.6;
      const cols = Math.max(
        1,
        Math.floor((this.canvas.clientWidth - NOTE_PAD * 2) / cellW),
      );

      // Split glyphs into lines on newlines and width wrapping.
      const lines = [[]];
      for (const g of model.glyphs) {
        if (g.isNewline) {
          lines.push([]);
          continue;
        }
        if (lines[lines.length - 1].length >= cols) lines.push([]);
        lines[lines.length - 1].push(g);
      }

      // Cursor cell: where the next glyph would land (wraps like a glyph would).
      let curLine = lines.length - 1;
      let curCol = lines[curLine].length;
      if (curCol >= cols) {
        curLine++;
        curCol = 0;
      }
      const totalLines = Math.max(lines.length, curLine + 1);

      // Grow the canvas to fit the content (min: fill the viewport area).
      const minH = this.scrollEl.clientHeight;
      const contentH = NOTE_PAD * 2 + totalLines * lineH;
      const height = Math.max(minH, contentH);
      this.canvas.style.height = height + "px";

      const ctx = fitCanvas(this.canvas);
      ctx.clearRect(0, 0, this.canvas.clientWidth, height);
      const ink = cssVar("--ink");
      const faint = cssVar("--faint");
      const accent = cssVar("--accent");
      const glyphScale = (lineH * 0.78) / CANON;
      const baseWidth = Math.max(1.5, lineH * 0.055);

      lines.forEach((line, li) => {
        const y = NOTE_PAD + li * lineH;

        // Baseline guide.
        ctx.strokeStyle = faint;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(NOTE_PAD, y + lineH * 0.85);
        ctx.lineTo(this.canvas.clientWidth - NOTE_PAD, y + lineH * 0.85);
        ctx.stroke();

        line.forEach((g, ci) => {
          if (g.isSpace || !g.strokes) return;
          const cellX = NOTE_PAD + ci * cellW;
          const inkW = lineH * 0.78;
          const x0 = cellX + (cellW - inkW) / 2;
          const y0 = y + (lineH - inkW) / 2;
          for (const s of g.strokes) {
            drawStroke(ctx, s.points, x0, y0, glyphScale, baseWidth, ink);
          }
        });
      });

      // Blinking caret: underline under the cursor cell.
      if (this.caretOn) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = Math.max(2, lineH * 0.04);
        ctx.lineCap = "round";
        const cx = NOTE_PAD + curCol * cellW;
        const cy = NOTE_PAD + curLine * lineH + lineH * 0.85;
        ctx.beginPath();
        ctx.moveTo(cx + ctx.lineWidth, cy);
        ctx.lineTo(cx + cellW - ctx.lineWidth, cy);
        ctx.stroke();
      }

      // Autoscroll to keep the cursor visible.
      if (autoscroll) this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
    }

    download() {
      let link = document.createElement("a");
      link.download = "notes.png";
      link.href = this.canvas.toDataURL();
      link.click();
    }

    lineHeight() {
      // Scales with viewport; kept small so several lines are visible at once.
      // Cell width, glyph size and stroke width all derive from this.
      return Math.round(Math.min(Math.max(34, window.innerWidth / 18), 60));
    }
  }

  // ---------------------------------------------------------------------------
  // Wire up
  // ---------------------------------------------------------------------------

  const model = new NoteModel();
  const renderer = new NoteRenderer(
    document.getElementById("note"),
    document.getElementById("note-scroll"),
  );

  const padController = new PadController(
    document.getElementById("pad"),
    (result) => {
      if (result.space) {
        model.insertSpace();
      } else {
        model.add({
          strokes: result.strokes,
          isSpace: false,
          isNewline: false,
        });
      }
      renderer.render(model);
    },
  );

  function backspace() {
    model.removeLast();
    renderer.render(model);
  }

  document.getElementById("btn-backspace").addEventListener("click", backspace);
  document.getElementById("btn-newline").addEventListener("click", () => {
    model.insertNewline();
    renderer.render(model);
  });
  document.getElementById("btn-clear").addEventListener("click", () => {
    if (model.glyphs.length > 0 && confirm("Clear the whole note?")) {
      model.clear();
      renderer.render(model);
    }
  });
  document
    .getElementById("btn-download")
    .addEventListener("click", () => renderer.download());

  window.addEventListener("keydown", (e) => {
    if (
      e.key === "Backspace" ||
      (e.key.toLowerCase() === "z" && (e.ctrlKey || e.metaKey))
    ) {
      e.preventDefault();
      backspace();
    } else if (e.key === "Enter") {
      e.preventDefault();
      model.insertNewline();
      renderer.render(model);
    } else if (e.key === " ") {
      e.preventDefault();
      model.insertSpace();
      renderer.render(model);
    }
  });

  // Re-render on resize (vector model makes this cheap) and on theme change.
  new ResizeObserver(() => renderer.render(model)).observe(
    document.getElementById("note-scroll"),
  );
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => renderer.render(model));

  // Blink the caret. Blink ticks don't autoscroll, so reviewing earlier lines
  // by scrolling up isn't fought every half-second. With reduced motion
  // requested, the caret stays solid.
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (!reducedMotion.matches) {
    setInterval(() => {
      renderer.caretOn = !renderer.caretOn;
      renderer.render(model, { autoscroll: false });
    }, 530);
  }

  renderer.render(model);

  // ---------------------------------------------------------------------------
  // PWA: register the service worker (needs http(s); silently skipped on file://)
  // ---------------------------------------------------------------------------

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
  }
})();
