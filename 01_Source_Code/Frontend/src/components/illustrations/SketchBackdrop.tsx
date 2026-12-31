import React, { useEffect, useRef } from 'react';
import type { VariantId } from '../../design/variants';

/**
 * p5.js generative backdrop for each variant.
 * - Loads p5 from CDN (see index.html). If p5 is unavailable/offline, falls
 *   back to an equivalent lightweight Canvas-2D loop.
 * - Pauses when offscreen, respects prefers-reduced-motion, caps DPR, 30fps.
 * - Purely decorative: aria-hidden, pointer-events none.
 */

const PALETTES: Record<
  VariantId,
  { ink: string; c1: string; c2: string; c3: string; c4: string }
> = {
  a: { ink: '#12201e', c1: '#116b64', c2: '#116b64', c3: '#2f8f6b', c4: '#8eddc6' },
  b: { ink: '#12201e', c1: '#8eddc6', c2: '#0e7c7b', c3: '#116b64', c4: '#073834' },
  c: { ink: '#0b7a55', c1: '#25d366', c2: '#075e54', c3: '#128c7e', c4: '#8eddc6' },
  d: { ink: '#101010', c1: '#0b4f4a', c2: '#116b64', c3: '#bfe8cd', c4: '#101010' },
  e: { ink: '#8eddc6', c1: '#7ef0d0', c2: '#66c7af', c3: '#a6e8d1', c4: '#8eddc6' },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function frac(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/* ------------------------------------------------------------------ */
/*  p5 draw routines                                                   */
/* ------------------------------------------------------------------ */

function drawP5(p: any, variant: VariantId, w: number, h: number, t: number) {
  const pal = PALETTES[variant];
  const rgb = {
    ink: hexToRgb(pal.ink),
    c1: hexToRgb(pal.c1),
    c2: hexToRgb(pal.c2),
    c3: hexToRgb(pal.c3),
    c4: hexToRgb(pal.c4),
  };
  const setFill = (c: [number, number, number], a: number) => p.fill(c[0], c[1], c[2], a);
  const setStroke = (c: [number, number, number], a: number) => p.stroke(c[0], c[1], c[2], a);

  p.clear();

  if (variant === 'a') {
    // Hand-drawn ink hatching + wandering pen strokes + drafting compass ticks on warm paper
    p.noFill();
    p.strokeCap(p.ROUND);
    for (let i = 0; i < 16; i++) {
      const baseY = h * (0.08 + frac(i * 3.3) * 0.86);
      const speed = 12 + frac(i * 7.1) * 18;
      const x0 = ((frac(i * 5.7) * (w + 240) + t * speed) % (w + 240)) - 120;
      const len = 80 + frac(i * 2.1) * 150;
      setStroke(i % 4 === 0 ? rgb.c1 : i % 5 === 0 ? rgb.c2 : rgb.ink, i % 3 === 0 ? 34 : 22);
      p.strokeWeight(i % 4 === 0 ? 2 : 1.2);
      p.beginShape();
      for (let k = 0; k <= 10; k++) {
        const px = x0 + (len * k) / 10;
        const py = baseY + Math.sin(k * 0.9 + t * 2 + i) * 7;
        p.curveVertex(px, py);
      }
      p.endShape();
    }
    // Dotted wandering "route" arcs + subtle ink-wash rings
    for (let i = 0; i < 5; i++) {
      const cx = w * (0.15 + frac(i + 1.3) * 0.72);
      const cy = h * (0.2 + frac(i + 4.1) * 0.6);
      const r = 40 + frac(i + 2.2) * 70;
      setStroke(i % 2 ? rgb.c2 : rgb.c1, 46);
      p.strokeWeight(2.4);
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2 + t * 0.5 + i;
        p.point(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.7);
      }
      setStroke(rgb.ink, 16);
      p.strokeWeight(1);
      p.arc(cx, cy, r * 1.6, r * 1.1, t * 0.25 + i, t * 0.25 + i + Math.PI * 0.85);
    }
    // Astral ink stars (hand-drawn plus signs)
    for (let i = 0; i < 12; i++) {
      const x = frac(i * 9.1) * w;
      const y = frac(i * 4.7) * h * 0.9;
      const s = 4 + frac(i * 1.9) * 4;
      const a = 26 + Math.sin(t * 1.6 + i) * 14;
      setStroke(i % 3 === 0 ? rgb.c1 : rgb.ink, Math.max(10, a));
      p.strokeWeight(1.6);
      p.line(x - s, y, x + s, y);
      p.line(x, y - s, x, y + s);
    }
    return;
  }

  if (variant === 'b') {
    // Rotating rangoli mandalas + falling marigold dots
    const centers = [
      { x: w * 0.1, y: h * 0.25, r: 86, dir: 1 },
      { x: w * 0.9, y: h * 0.2, r: 92, dir: -1 },
      { x: w * 0.52, y: h * 0.9, r: 70, dir: 1 },
    ];
    const cols = [rgb.c1, rgb.c2, rgb.c3, rgb.c4];
    p.noStroke();
    centers.forEach((c, ci) => {
      for (let ring = 0; ring < 3; ring++) {
        const rr = c.r * (0.42 + ring * 0.29);
        const count = 12 + ring * 6;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2 + t * c.dir * (0.18 + ring * 0.06);
          const x = c.x + Math.cos(a) * rr;
          const y = c.y + Math.sin(a) * rr;
          const size = (ring === 0 ? 9 : 6) + Math.sin(t * 2 + i + ci) * 1.6;
          setFill(cols[(i + ring) % cols.length], ci === 2 ? 26 : 44);
          p.ellipse(x, y, size, size);
        }
      }
      // petals
      p.push();
      p.translate(c.x, c.y);
      p.rotate(t * c.dir * 0.12);
      for (let i = 0; i < 8; i++) {
        p.rotate(Math.PI / 4);
        setFill(cols[i % 4], 20);
        p.ellipse(0, -c.r * 0.72, 16, 38);
      }
      p.pop();
    });
    // drifting marigold specks
    for (let i = 0; i < 26; i++) {
      const x = (frac(i * 3.7) * w + Math.sin(t + i) * 18) % w;
      const y = (frac(i * 8.3) * h + t * (18 + frac(i) * 22)) % (h + 20);
      setFill(i % 2 ? rgb.c1 : rgb.c3, 34);
      p.ellipse(x, y, 5 + (i % 3) * 2, 5 + (i % 3) * 2);
    }
    return;
  }

  if (variant === 'c') {
    // Floating chat bubbles, typing dots and WhatsApp-green doodles
    p.noStroke();
    for (let i = 0; i < 12; i++) {
      const x = frac(i * 5.1) * w;
      const y = (frac(i * 7.3) * h + t * (10 + frac(i) * 14)) % (h + 80) - 40;
      const bw = 34 + frac(i * 2.2) * 46;
      const bh = 18 + frac(i * 4.4) * 16;
      const a = 16 + (i % 3) * 8;
      p.push();
      p.translate(x, y);
      p.rotate(Math.sin(t + i) * 0.06);
      setFill(i % 3 === 0 ? rgb.c2 : i % 3 === 1 ? rgb.c1 : rgb.c3, a);
      p.rect(-bw / 2, -bh / 2, bw, bh, 12);
      // tail
      p.triangle(-bw / 2 + 10, bh / 2 - 1, -bw / 2 + 22, bh / 2 - 1, -bw / 2 + 8, bh / 2 + 9);
      // three dots
      setFill([255, 255, 255], 190);
      for (let d = 0; d < 3; d++) {
        const pop = 1 + Math.sin(t * 5 + i + d * 0.8) * 0.35;
        p.ellipse(-12 + d * 12, 0, 5 * pop, 5 * pop);
      }
      p.pop();
    }
    // ripple rings top-right
    for (let i = 0; i < 4; i++) {
      const r = 30 + ((t * 30 + i * 34) % 140);
      setStroke(rgb.c1, Math.max(0, 46 - r * 0.26));
      p.strokeWeight(2);
      p.noFill();
      p.circle(w * 0.86, h * 0.28, r * 2);
      p.noStroke();
    }
    return;
  }

  if (variant === 'd') {
    // Animated Bauhaus halftone + rolling ink bar
    const step = 24;
    const cols = [rgb.c4, rgb.c1, rgb.c2, rgb.c3];
    p.noStroke();
    for (let gy = 0; gy < h + step; gy += step) {
      for (let gx = 0; gx < w + step; gx += step) {
        const wave = Math.sin(gx * 0.018 + gy * 0.022 + t * 1.6);
        const r = 2.2 + (wave * 0.5 + 0.5) * 4.2;
        const ci = Math.abs(Math.floor(gx / (step * 4)) + Math.floor(gy / (step * 4))) % 4;
        setFill(cols[ci], 28 + (wave * 0.5 + 0.5) * 30);
        p.circle(gx + (gy / step % 2) * 12, gy, r * 2);
      }
    }
    // bold diagonal stripes
    for (let i = 0; i < 3; i++) {
      p.push();
      p.translate(((t * 60 + i * 220) % (w + 260)) - 130, h * (0.2 + i * 0.3));
      p.rotate(-0.5);
      setFill(i % 2 ? rgb.c1 : rgb.c2, 26);
      p.rect(-30, -110, 30, 220);
      p.pop();
    }
    // red starburst ring
    p.push();
    p.translate(w * 0.88, h * 0.22);
    p.rotate(t * 0.4);
    for (let i = 0; i < 12; i++) {
      p.rotate((Math.PI * 2) / 12);
      setFill(rgb.c1, 40);
      p.rect(-3, -56, 6, 22);
    }
    p.pop();
    return;
  }

  // Variant E — Ratri Deep: starfield + fireflies + warm lamp glow
  const ctx = p.drawingContext as CanvasRenderingContext2D | undefined;
  if (ctx) {
    const g = ctx.createRadialGradient(w * 0.18, h * 0.75, 10, w * 0.18, h * 0.75, Math.max(w, h) * 0.62);
    g.addColorStop(0, 'rgba(142, 221, 198,0.20)');
    g.addColorStop(0.4, 'rgba(142, 221, 198,0.07)');
    g.addColorStop(1, 'rgba(142, 221, 198,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  p.noStroke();
  for (let i = 0; i < 64; i++) {
    const x = frac(i * 2.7) * w;
    const y = frac(i * 6.1) * h;
    const tw = Math.max(0.1, Math.sin(t * 2 + i * 1.7) * 0.5 + 0.5);
    const size = 1.2 + frac(i * 9.3) * 2;
    p.fill(255, 255, 255, 60 + tw * 160);
    p.circle(x, y, size);
  }
  for (let i = 0; i < 16; i++) {
    const x = (frac(i * 4.3) * w + Math.sin(t * 0.9 + i * 2) * 34) % w;
    const y = (h + 30 - ((t * (16 + frac(i) * 22) + frac(i * 7.7) * h) % (h + 60)));
    const pulse = Math.sin(t * 3 + i) * 0.5 + 0.5;
    const isGold = i % 2 === 0;
    const col = isGold ? rgb.ink : rgb.c1;
    p.fill(col[0], col[1], col[2], 22 + pulse * 36);
    p.circle(x, y, 12 + pulse * 10);
    p.fill(col[0], col[1], col[2], 150 + pulse * 80);
    p.circle(x, y, 3.5);
  }
  // slow glowing ring (diya aura)
  p.noFill();
  setStroke(rgb.ink, 40);
  p.strokeWeight(1.6);
  p.circle(w * 0.84, h * 0.22, 90 + Math.sin(t * 1.4) * 22);
  PPaletteRing(p, rgb.ink, w * 0.84, h * 0.22, 130 + Math.sin(t * 1.4 + 1) * 16);
  p.noStroke();
}

function PPaletteRing(p: any, col: [number, number, number], x: number, y: number, d: number) {
  p.push();
  p.noFill();
  p.stroke(col[0], col[1], col[2], 28);
  p.strokeWeight(1.2);
  p.circle(x, y, d);
  p.pop();
}

/* ------------------------------------------------------------------ */
/*  Canvas-2D fallback (same vibe, no p5 dependency)                    */
/* ------------------------------------------------------------------ */

function drawFallback(ctx: CanvasRenderingContext2D, variant: VariantId, w: number, h: number, t: number) {
  const pal = PALETTES[variant];
  const cols = [pal.c1, pal.c2, pal.c3, pal.c4, pal.ink];
  ctx.clearRect(0, 0, w, h);
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 26; i++) {
    const x = ((frac(i * 3.1) * w + t * (variant === 'e' ? 8 : 22) * (i % 5 === 0 ? -1 : 1)) % w + w) % w;
    const y = (frac(i * 7.7) * h + t * 10 * (variant === 'e' ? -1 : 1)) % h;
    ctx.fillStyle = cols[i % cols.length];
    ctx.beginPath();
    if (variant === 'd') {
      ctx.fillRect(x, y, 6 + (i % 3) * 3, 6 + (i % 3) * 3);
    } else {
      ctx.arc(x, (y + h) % h, 2 + (i % 4) * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 0.35;
  for (let i = 0; i < 4; i++) {
    ctx.strokeStyle = cols[i % cols.length];
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const cx = w * (0.15 + i * 0.23);
    const cy = h * 0.4;
    const r = 50 + i * 16 + Math.sin(t + i) * 6;
    ctx.arc(cx, cy, r, t + i, t + i + Math.PI * 1.2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/* ------------------------------------------------------------------ */
/*  React component                                                    */
/* ------------------------------------------------------------------ */

export const SketchBackdrop: React.FC<{
  variant: VariantId;
  className?: string;
  paused?: boolean;
}> = React.memo(({ variant, className = '', paused = false }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(paused);
  const controlsRef = useRef<{ setPaused: (next: boolean) => void } | null>(null);

  useEffect(() => {
    pausedRef.current = paused;
    controlsRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let instance: { remove?: () => void; noLoop?: () => void; loop?: () => void } | null = null;
    let fallbackCleanup: (() => void) | null = null;
    let cancelled = false;
    let retryTimer: number | undefined;
    let observer: IntersectionObserver | null = null;
    let visible = true;
    let attempts = 0;

    const startP5 = () => {
      const Ctor = (window as unknown as { p5?: new (sketch: (p: any) => void, node?: HTMLElement) => any }).p5;
      if (!Ctor) return false;
      try {
        instance = new Ctor((p: any) => {
          let w = Math.max(240, host.clientWidth || 900);
          let h = Math.max(200, host.clientHeight || 420);
          let t = 0;
          p.setup = () => {
            const c = p.createCanvas(w, h);
            c.parent(host);
            p.pixelDensity(Math.min(window.devicePixelRatio || 1, 1.5));
            p.frameRate(30);
            p.noStroke();
            if (reduced || pausedRef.current) {
              drawP5(p, variant, w, h, 0.8);
              p.noLoop();
            }
          };
          p.draw = () => {
            if (!visible || pausedRef.current) return;
            t += 0.012;
            drawP5(p, variant, w, h, t);
          };
          p.windowResized = () => {
            w = Math.max(240, host.clientWidth || w);
            h = Math.max(200, host.clientHeight || h);
            p.resizeCanvas(w, h);
            if (reduced) {
              drawP5(p, variant, w, h, 0.8);
              p.redraw();
            }
          };
        }, host);
        return true;
      } catch {
        return false;
      }
    };

    const startFallback = () => {
      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      host.appendChild(canvas);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      let w = 0;
      let h = 0;
      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        w = host.clientWidth || 900;
        h = host.clientHeight || 420;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      };
      resize();
      window.addEventListener('resize', resize);
      let raf = 0;
      const t0 = performance.now();
      const loop = () => {
        if (cancelled) return;
        const t = (performance.now() - t0) / 1000;
        if (visible && !pausedRef.current) drawFallback(ctx, variant, w, h, t);
        if (!reduced) raf = requestAnimationFrame(loop);
      };
      loop();
      fallbackCleanup = () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        window.removeEventListener('resize', resize);
        canvas.remove();
      };
    };

    controlsRef.current = {
      setPaused: (next: boolean) => {
        const p5i = instance as { loop?: () => void; noLoop?: () => void } | null;
        if (p5i && !reduced) {
          if (!next && visible) p5i.loop?.();
          else p5i.noLoop?.();
        }
      },
    };

    const boot = () => {
      if (cancelled) return;
      if (startP5()) return;
      if (attempts < 12) {
        attempts += 1;
        retryTimer = window.setTimeout(boot, 150);
        return;
      }
      startFallback();
    };
    boot();

    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        visible = Boolean(entries[0]?.isIntersecting);
        const p5i = instance as { loop?: () => void; noLoop?: () => void } | null;
        if (p5i && !reduced) {
          if (visible && !pausedRef.current) p5i.loop?.();
          else p5i.noLoop?.();
        }
      });
      observer.observe(host);
    }

    return () => {
      cancelled = true;
      controlsRef.current = null;
      if (retryTimer) window.clearTimeout(retryTimer);
      observer?.disconnect();
      fallbackCleanup?.();
      try {
        instance?.remove?.();
      } catch {
        // ignore
      }
    };
  }, [variant]);

  return <div ref={hostRef} aria-hidden="true" className={`nf-backdrop ${className}`} data-v={variant} />;
});
