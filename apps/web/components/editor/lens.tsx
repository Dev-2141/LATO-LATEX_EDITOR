"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

/** A place to show in the PDF (Jump-link), in PDF points from the page's top-left. */
export type LensSpot = { page: number; rects: Array<{ x: number; y: number; w: number; h: number }>; key: number };

type Props = {
  pdf: Uint8Array | null;
  fileName: string;
  building: boolean;
  spot?: LensSpot | null;
  /** Double-click on a page: page number and position in PDF points. */
  onPick?(page: number, x: number, y: number): void;
  /** Shows the editor's cursor position in the PDF. */
  onLocate?(): void;
  canLocate?: boolean;
};

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  pdfjsPromise ??= import("pdfjs-dist").then((m) => {
    m.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
    return m;
  });
  return pdfjsPromise;
}

/**
 * Lens: renders the built PDF with PDF.js. Pages are drawn lazily as they
 * scroll into view, sharp on high-DPI screens.
 */
export function Lens({ pdf, fileName, building, spot, onPick, onLocate, canLocate }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Array<{ w: number; h: number }>>([]);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [fitScale, setFitScale] = useState(1);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const scale = zoom === "fit" ? fitScale : zoom;

  // Load the document whenever a new PDF arrives, keeping scroll position.
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        loaded = await pdfjs.getDocument({
          data: pdf.slice(),
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          enableXfa: false,
        }).promise;
        if (cancelled) return;
        const s: Array<{ w: number; h: number }> = [];
        for (let i = 1; i <= loaded.numPages; i++) {
          const vp = (await loaded.getPage(i)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        if (cancelled) return;
        setSizes(s);
        setDoc(loaded);
        setError(null);
      } catch {
        if (!cancelled) setError("This PDF couldn't be displayed. Try downloading it.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf]);

  useEffect(() => () => void doc?.loadingTask.destroy(), [doc]);

  // Fit-to-width follows the pane size.
  useEffect(() => {
    const el = scroller.current;
    if (!el || sizes.length === 0) return;
    const ro = new ResizeObserver(() => {
      const widest = Math.max(...sizes.map((s) => s.w));
      setFitScale(Math.max(0.3, (el.clientWidth - 48) / widest));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [sizes]);

  // Track the page in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      const pages = el.querySelectorAll<HTMLElement>("[data-page]");
      const mid = el.scrollTop + el.clientHeight / 3;
      let current = 1;
      pages.forEach((p) => {
        if (p.offsetTop <= mid) current = Number(p.dataset.page);
      });
      setPage(current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [doc]);

  const goTo = useCallback((n: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    el?.scrollIntoView({ block: "start" });
  }, []);

  // Jump-link: bring the spot into view and flash it.
  useEffect(() => {
    if (!spot || !doc) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${spot.page}"]`);
    if (!el || !scroller.current) return;
    const top = Math.min(...spot.rects.map((r) => r.y));
    scroller.current.scrollTo({ top: Math.max(0, el.offsetTop + top * scale - scroller.current.clientHeight / 3), behavior: "smooth" });
  }, [spot, doc, scale]);

  const step = (dir: 1 | -1) => {
    const i = ZOOMS.findIndex((z) => z >= scale - 0.001);
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i === -1 ? ZOOMS.length - 1 : i) + dir))];
    setZoom(next);
  };

  const download = () => {
    if (!pdf) return;
    const url = URL.createObjectURL(new Blob([pdf.slice().buffer], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line/70 px-3 py-2 text-sm">
        <span className="font-display text-base font-semibold text-ink">Lens</span>
        <div className="ml-auto flex items-center gap-1">
          {onLocate ? (
            <>
              <button
                type="button"
                onClick={onLocate}
                disabled={!doc || !canLocate}
                className="lens-btn px-2.5"
                title="Show the cursor's place in the PDF (Ctrl + Alt + J). Double-click the PDF to go back to the source."
              >
                Locate
              </button>
              <span className="mx-2 h-5 w-px bg-line" aria-hidden="true" />
            </>
          ) : null}
          <button type="button" onClick={() => step(-1)} disabled={!doc} className="lens-btn" aria-label="Zoom out">
            −
          </button>
          <button
            type="button"
            onClick={() => setZoom("fit")}
            disabled={!doc}
            className="lens-btn min-w-16 tabular-nums"
            aria-label="Fit to width"
            title="Fit to width"
          >
            {zoom === "fit" ? "Fit" : `${Math.round(scale * 100)}%`}
          </button>
          <button type="button" onClick={() => step(1)} disabled={!doc} className="lens-btn" aria-label="Zoom in">
            +
          </button>
          <span className="mx-2 h-5 w-px bg-line" aria-hidden="true" />
          <label className="flex items-center gap-1 text-muted">
            <span className="sr-only">Page</span>
            <input
              type="number"
              min={1}
              max={doc?.numPages ?? 1}
              value={page}
              disabled={!doc}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (doc && n >= 1 && n <= doc.numPages) goTo(n);
              }}
              className="w-12 rounded-md border border-line-strong bg-surface/80 px-1.5 py-0.5 text-center tabular-nums text-ink"
            />
            <span className="tabular-nums">/ {doc?.numPages ?? "–"}</span>
          </label>
          <span className="mx-2 h-5 w-px bg-line" aria-hidden="true" />
          <button type="button" onClick={download} disabled={!pdf} className="lens-btn px-2.5">
            Download
          </button>
        </div>
      </div>

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto bg-ink-soft/[0.06] px-6 py-6">
        {building ? (
          <div className="pointer-events-none sticky top-0 z-10 mx-auto mb-3 w-fit rounded-full bg-ink-soft/85 px-3 py-1 text-xs font-medium text-paper shadow">
            Forging…
          </div>
        ) : null}
        {error ? <p className="text-center text-sm text-accent">{error}</p> : null}
        {!pdf && !building ? (
          <div className="flex h-full items-center justify-center text-center text-sm text-muted">
            <p>
              Press <kbd className="rounded bg-surface px-1.5 py-0.5 font-mono text-xs shadow">Forge</kbd> or{" "}
              <kbd className="rounded bg-surface px-1.5 py-0.5 font-mono text-xs shadow">Ctrl + Enter</kbd> to build
              your PDF.
            </p>
          </div>
        ) : null}
        {doc
          ? sizes.map((s, i) => (
              <PdfPage
                key={`${i}`}
                doc={doc}
                n={i + 1}
                w={s.w}
                h={s.h}
                scale={scale}
                root={scroller}
                spot={spot?.page === i + 1 ? spot : null}
                onPick={onPick}
              />
            ))
          : null}
      </div>
    </div>
  );
}

function PdfPage({
  doc,
  n,
  w,
  h,
  scale,
  root,
  spot,
  onPick,
}: {
  doc: PDFDocumentProxy;
  n: number;
  w: number;
  h: number;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
  spot: LensSpot | null;
  onPick?(page: number, x: number, y: number): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  // Size the placeholder with CSSOM (allowed by the CSP, unlike style attributes).
  useEffect(() => {
    if (!box.current) return;
    box.current.style.width = `${Math.floor(w * scale)}px`;
    box.current.style.height = `${Math.floor(h * scale)}px`;
  }, [w, h, scale]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root: root.current,
      rootMargin: "600px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible || !canvas.current) return;
    let task: { cancel(): void; promise: Promise<void> } | null = null;
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(n);
      if (cancelled || !canvas.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const viewport = page.getViewport({ scale: scale * dpr });
      const c = canvas.current;
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      c.style.width = `${Math.floor(viewport.width / dpr)}px`;
      c.style.height = `${Math.floor(viewport.height / dpr)}px`;
      task = page.render({ canvas: c, viewport });
      await task.promise.catch(() => {});
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, doc, n, scale]);

  // Highlight boxes for a Jump-link spot, placed with CSSOM (CSP-safe).
  const marks = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layer = marks.current;
    if (!layer) return;
    layer.replaceChildren();
    if (!spot) return;
    for (const r of spot.rects) {
      const m = document.createElement("div");
      m.className = "lens-jump";
      m.style.left = `${(r.x - 2) * scale}px`;
      m.style.top = `${(r.y - 2) * scale}px`;
      m.style.width = `${(r.w + 4) * scale}px`;
      m.style.height = `${(r.h + 4) * scale}px`;
      layer.appendChild(m);
    }
    const t = setTimeout(() => layer.replaceChildren(), 2600);
    return () => clearTimeout(t);
  }, [spot, scale]);

  return (
    <div
      ref={box}
      data-page={n}
      className="relative mx-auto mb-5 overflow-hidden rounded-sm bg-white shadow-lg shadow-ink-soft/15 ring-1 ring-ink-soft/10"
      onDoubleClick={(e) => {
        if (!onPick || !box.current) return;
        const r = box.current.getBoundingClientRect();
        onPick(n, (e.clientX - r.left) / scale, (e.clientY - r.top) / scale);
      }}
    >
      <canvas ref={canvas} aria-label={`Page ${n}`} role="img" />
      <div ref={marks} className="pointer-events-none absolute inset-0" aria-hidden="true" />
    </div>
  );
}
