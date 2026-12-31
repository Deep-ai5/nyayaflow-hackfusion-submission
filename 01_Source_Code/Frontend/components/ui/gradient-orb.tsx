"use client";

import { useEffect, useId, useRef } from "react";
import type { CSSProperties, MutableRefObject } from "react";

/**
 * Pure CSS/SVG audio-reactive Civic Orb (replaces ~915 KB Three.js/R3F WebGL bundle).
 * Zero GPU shader compilation, instant first paint on low-end mobile phones,
 * 60fps transform/opacity modulation respecting prefers-reduced-motion.
 */
export type GradientOrbConfig = {
  background?: string;
  hue?: number;
  rotationSpeed?: number;
  noiseScale?: number;
  innerRadius?: number;
};

export type GradientOrbProps = {
  config?: GradientOrbConfig;
  className?: string;
  style?: CSSProperties;
  audioLevelRef?: MutableRefObject<number>;
};

export function GradientOrb({
  config,
  className = "",
  style,
  audioLevelRef,
}: GradientOrbProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const grainId = useId();
  const hue = config?.hue ?? 0;
  const speed = config?.rotationSpeed ?? 0.35;
  const spinDurationSec = Math.max(4, Math.min(18, 5.4 / Math.max(0.15, speed)));
  const background = config?.background ?? "#1E1E1C";

  // Modulate scale & halo opacity via CSS custom prop at 60fps without React re-renders
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !audioLevelRef) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      el.style.setProperty("--orb-scale", "1");
      el.style.setProperty("--orb-glow", "0.45");
      return;
    }
    let raf = 0;
    let smooth = 0;
    const tick = () => {
      const target = Math.max(0, Math.min(1, audioLevelRef.current ?? 0));
      smooth += (target - smooth) * 0.22;
      el.style.setProperty("--orb-scale", (1 + smooth * 0.14).toFixed(3));
      el.style.setProperty("--orb-glow", (0.42 + smooth * 0.52).toFixed(3));
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [audioLevelRef]);

  // Hue shift keeps Samvad Seva teal -> marigold (recording) -> veridian/amber (processing)
  const palette =
    hue >= 10 && hue < 100
      ? { a: "#3A3935", b: "#3A3935", c: "#128C7E", ring: "rgba(22, 133, 121, 0.55)" }
      : hue >= 100
        ? { a: "#14B8A6", b: "#1C7A4C", c: "#3A3935", ring: "rgba(20, 184, 166, 0.55)" }
        : { a: "#1E1E1C", b: "#1C7A4C", c: "#3A3935", ring: "rgba(14, 124, 123, 0.5)" };

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className={`relative w-full h-full overflow-hidden rounded-full ${className}`}
      style={{
        backgroundColor: background,
        ["--orb-scale" as string]: "1",
        ["--orb-glow" as string]: "0.42",
        ...style,
      }}
    >
      {/* Rotating multi-pole mesh gradient */}
      <div
        className="absolute -inset-4 rounded-full nf-civic-orb-spin"
        style={{
          background: `conic-gradient(from 40deg, ${palette.a}, ${palette.b}, ${palette.c}, #1E1E1C, ${palette.a})`,
          filter: "blur(14px)",
          opacity: 0.9,
          transform: "scale(var(--orb-scale))",
          animationDuration: `${spinDurationSec}s`,
        }}
      />
      {/* Deep inner iris */}
      <div
        className="absolute inset-3 rounded-full"
        style={{
          background: `radial-gradient(circle at 38% 32%, rgba(255,255,255,0.28) 0%, ${background} 64%)`,
          transform: "scale(calc(1 + (var(--orb-scale) - 1) * 0.45))",
          boxShadow: `inset 0 0 22px ${palette.ring}`,
        }}
      />
      {/* Tactile SVG mineral grain overlay */}
      <svg
        className="absolute inset-0 w-full h-full opacity-[0.14] mix-blend-overlay pointer-events-none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <filter id={`orb-grain-${grainId}`}>
          <feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="2" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#orb-grain-${grainId})`} />
      </svg>
      {/* Outer audio-energy ring */}
      <div
        className="absolute inset-1 rounded-full pointer-events-none"
        style={{
          border: `1.5px solid rgba(255,255,255,0.34)`,
          opacity: "var(--orb-glow)",
          transform: "scale(var(--orb-scale))",
        }}
      />
      <style>{`
        @keyframes nf-civic-orb-rotate {
          from { transform: rotate(0deg) scale(var(--orb-scale, 1)); }
          to { transform: rotate(360deg) scale(var(--orb-scale, 1)); }
        }
        .nf-civic-orb-spin {
          animation: nf-civic-orb-rotate linear infinite;
          will-change: transform;
        }
        @media (prefers-reduced-motion: reduce) {
          .nf-civic-orb-spin { animation: none !important; }
        }
      `}</style>
    </div>
  );
}

export default GradientOrb;
