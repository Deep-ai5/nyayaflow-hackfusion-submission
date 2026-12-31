import React, { useEffect, useState } from 'react';
import type { VariantId } from '../../design/variants';
import type { IssueKind } from '../../design/copy';

/* Palette is driven by CSS variables so every illustration instantly
   inherits its variant's colours. */
const P = {
  ink: 'var(--nf-art-ink)',
  bg: 'var(--nf-art-bg)',
  soft: 'var(--nf-art-soft)',
  a: 'var(--nf-art-1)',
  b: 'var(--nf-art-2)',
  c: 'var(--nf-art-3)',
  d: 'var(--nf-art-4)',
};

const sketch = {
  stroke: P.ink,
  strokeWidth: 2.4,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

/* ------------------------------------------------------------------ */
/*  Brand mark                                                        */
/* ------------------------------------------------------------------ */

export const NyayaMark: React.FC<{ variant: VariantId; className?: string }> = ({
  variant,
  className = 'w-9 h-9',
}) => {
  if (variant === 'b') {
    return (
      <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
        <circle cx="20" cy="20" r="19" fill="#8eddc6" stroke="#12201e" strokeWidth="2.5" />
        {Array.from({ length: 8 }).map((_, i) => (
          <ellipse
            key={i}
            cx="20"
            cy="7.5"
            rx="3.4"
            ry="6.2"
            fill={i % 2 ? '#0e7c7b' : '#116b64'}
            stroke="#12201e"
            strokeWidth="1.4"
            transform={`rotate(${i * 45} 20 20)`}
          />
        ))}
        <circle cx="20" cy="20" r="6.2" fill="#e6f2f0" stroke="#12201e" strokeWidth="2" />
        <circle cx="20" cy="20" r="2.2" fill="#073834" />
      </svg>
    );
  }
  if (variant === 'c') {
    return (
      <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
        <path
          d="M6 9.5C6 7 8 5 10.5 5h19C32 5 34 7 34 9.5v13c0 2.5-2 4.5-4.5 4.5H21l-7.5 6v-6h-3C8 27 6 25 6 22.5v-13Z"
          fill="#25d366"
          stroke="#075e54"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        <path d="M13 15.5l4.2 4.2L27 12" fill="none" stroke="#04331d" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (variant === 'd') {
    return (
      <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
        <rect x="3" y="3" width="34" height="34" fill="#bfe8cd" stroke="#101010" strokeWidth="3" />
        <rect x="8" y="8" width="11" height="11" fill="#0b4f4a" />
        <rect x="21" y="8" width="11" height="11" fill="#116b64" />
        <rect x="8" y="21" width="24" height="11" fill="#101010" />
        <path d="M13 27.5l3.5-3.5 2.8 2.8 5.2-5.2" fill="none" stroke="#bfe8cd" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (variant === 'e') {
    return (
      <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
        <circle cx="20" cy="20" r="19" fill="#0d3531" stroke="#8eddc6" strokeWidth="1.6" />
        <circle cx="20" cy="21" r="12" fill="#8eddc6" opacity="0.18" />
        <path d="M8.5 25c2.8 3.2 6.6 4.8 11.5 4.8s8.7-1.6 11.5-4.8c-1.8 1-4.6 1.6-7.4 1.6h-8.2c-2.8 0-5.6-.6-7.4-1.6Z" fill="#116b64" stroke="#8eddc6" strokeWidth="1.4" />
        <path d="M20 25V13" stroke="#8eddc6" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M20 6c3 3 3.8 6.2 2 9.2-1 1.7-3 2.2-4 .5-1.2-2.2-.4-6.4 2-9.7Z" fill="#a6e8d1" />
        <path d="M20 10c1 2 1 4-.2 5.6" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" opacity="0.85" />
      </svg>
    );
  }
  // Variant A — Samvad Seva Heritage Teal & Mint Civic Seal
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <circle cx="20" cy="20" r="18.5" fill="#0B4F4A" stroke="#073834" strokeWidth="1.5" />
      <circle cx="20" cy="20" r="14.5" fill="none" stroke="#8EDDC6" strokeWidth="1.2" strokeDasharray="2.5 2.5" opacity="0.9" />
      <path d="M20 9.5v19.5M11.5 14h17M20 29h-4.5M20 29h4.5" fill="none" stroke="#F4F6F3" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M11.5 14l-3.1 6h6.2l-3.1-6ZM28.5 14l-3.1 6h6.2l-3.1-6Z" fill="#8EDDC6" fillOpacity="0.88" stroke="#F4F6F3" strokeWidth="1.2" strokeLinejoin="round" />
      <circle cx="20" cy="9.5" r="1.9" fill="#8EDDC6" />
    </svg>
  );
};

/* ------------------------------------------------------------------ */
/*  Hero scenes — one per variant                                     */
/* ------------------------------------------------------------------ */

const PICTOGRAMS: { kind: IssueKind; label: string }[] = [
  { kind: 'water', label: 'पाणी' },
  { kind: 'light', label: 'दिवा' },
  { kind: 'road', label: 'रस्ता' },
  { kind: 'garbage', label: 'कचरा' },
];

export const HeroScene: React.FC<{ variant: VariantId; className?: string }> = ({
  variant,
  className = '',
}) => {
  const cls = `nf-hero-art ${className}`;
  if (variant === 'a') return <HeroSketch className={cls} />;
  if (variant === 'b') return <HeroRangoli className={cls} />;
  if (variant === 'c') return <HeroChat className={cls} />;
  if (variant === 'd') return <HeroPoster className={cls} />;
  return <HeroNight className={cls} />;
};

/* ---------- A · Samvad Seva (1st-POV civic counter hero by Officer Vikram) ---------- */
const SKETCH_SLIDES = [
  { src: '/assets/samvad/counter-welcome-hero.webp', alt: 'Officer Vikram welcoming citizens at the sunlit Nanded Samvad Seva counter with a brass microphone', pos: '50% 24%' },
  { src: '/assets/samvad/officer-command-desk.webp', alt: 'Two municipal officers inspecting before and after repair photographs beside the Nanded district map', pos: '50% 28%' },
  { src: '/assets/samvad/handing-qr-receipt.webp', alt: 'Officer Vikram handing a verified grievance receipt with QR code across the civic desk', pos: '50% 20%' },
];

const HeroSketch: React.FC<{ className: string }> = ({ className }) => {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setIdx((n) => (n + 1) % SKETCH_SLIDES.length), 6200);
    return () => window.clearInterval(timer);
  }, [paused]);

  return (
    <div className={className}>
      <div
        className="relative overflow-hidden rounded-2xl border border-[#E5DEC9] bg-[#FBF6EC]"
        style={{
          borderRadius: 18,
          background: '#E8EFEA',
          border: '1px solid #B2CFCB',
          boxShadow: '0 22px 46px -22px rgba(7, 56, 52, 0.32), inset 0 1px 0 rgba(255,255,255,0.8)',
          aspectRatio: '16 / 10',
        }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        {SKETCH_SLIDES.map((slide, i) => (
          <img
            key={slide.src}
            src={slide.src}
            alt={i === idx ? slide.alt : ''}
            aria-hidden={i === idx ? undefined : true}
            loading={i === 0 ? 'eager' : 'lazy'}
            className="absolute inset-0 w-full h-full object-cover transition-opacity duration-500"
            style={{ opacity: i === idx ? 1 : 0, objectPosition: slide.pos }}
            onError={(e) => {
              e.currentTarget.style.opacity = '0';
            }}
          />
        ))}
        <div
          className="absolute inset-x-0 bottom-0 h-16 pointer-events-none"
          style={{
            background: 'linear-gradient(to top, rgba(18, 32, 30, 0.34), transparent)',
          }}
        />
        <div className="absolute left-3.5 bottom-3 flex items-center gap-1.5">
          {SKETCH_SLIDES.map((s, i) => (
            <button
              key={s.src}
              type="button"
              aria-label={`Show counter view ${i + 1}`}
              onClick={() => setIdx(i)}
              className="h-2 rounded-full transition-all"
              style={{
                width: i === idx ? 22 : 8,
                background: i === idx ? '#8EDDC6' : 'rgba(255, 255, 255, 0.85)',
                border: '1px solid rgba(18, 32, 30, 0.25)',
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

/* ---------- B · Rangoli Utsav ---------- */
const HeroRangoli: React.FC<{ className: string }> = ({ className }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <div className={className}>
        <div
          className="relative overflow-hidden"
          style={{
            borderRadius: 24,
            background: '#e6f2f0',
            border: '3px solid #12201e',
            boxShadow: '0 6px 0 rgba(14, 94, 93, 0.22)',
            aspectRatio: '16 / 9',
          }}
        >
          <img
            src="/assets/sketch/rangoli-community-hero.jpg"
            alt="Folk-art gouache illustration of a Maharashtra town square with citizens and an auto-rickshaw"
            className="w-full h-full object-cover block"
            style={{ objectPosition: '50% 45%' }}
            onError={() => setImgFailed(true)}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <svg viewBox="0 0 640 400" role="img" aria-label="Folk-art rangoli scene with village houses, an auto-rickshaw, a peacock, marigold garland and a mandala sun">
      <defs>
        <radialGradient id="nf-rangoli-sun" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#a6e8d1" stopOpacity="0.55" />
          <stop offset="65%" stopColor="#8eddc6" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#e6f2f0" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="640" height="400" rx="28" fill="#e6f2f0" />
      <circle cx="320" cy="196" r="195" fill="url(#nf-rangoli-sun)" />

      {/* mandala sun */}
      <g transform="translate(320 196)">
        <g className="nf-anim-orbit">
          {[178, 150].map((r, i) => (
            <circle key={r} r={r} fill="none" stroke={['#8eddc6', '#0e7c7b'][i]} strokeWidth={i === 0 ? 3.5 : 4.5} strokeDasharray={i === 1 ? '2 12' : '14 8'} strokeLinecap="round" opacity={0.88} />
          ))}
          {Array.from({ length: 16 }).map((_, i) => (
            <ellipse key={i} cx="0" cy="-140" rx="13" ry="30" fill={i % 3 === 0 ? '#8eddc6' : i % 3 === 1 ? '#0e7c7b' : '#116b64'} opacity={0.92} transform={`rotate(${i * 22.5})`} />
          ))}
          {Array.from({ length: 16 }).map((_, i) => (
            <circle key={i} cx="0" cy="-140" r="4" fill="#e6f2f0" transform={`rotate(${i * 22.5})`} />
          ))}
        </g>
        <circle r="114" fill="none" stroke="#116b64" strokeWidth="3" opacity="0.45" />
        <circle r="92" fill="none" stroke="#073834" strokeWidth="2" strokeDasharray="3 7" opacity="0.35" />
      </g>

      {/* top marigold & mango-leaf toran */}
      <g fill="none" stroke="#12201e" strokeWidth="2.4" strokeLinecap="round">
        <path d="M18 34c70 40 140 40 210 4s140-36 210 0 114 36 184-4" />
      </g>
      {Array.from({ length: 17 }).map((_, i) => {
        const lx = 50 + i * 34;
        const ly = 45 + Math.sin(i * 0.9) * 14;
        return (
          <path key={`leaf-${i}`} d={`M${lx} ${ly}c-4 10-2 16 0 20 2-4 4-10 0-20Z`} fill="#0e7c7b" stroke="#12201e" strokeWidth="1.2" />
        );
      })}
      {Array.from({ length: 18 }).map((_, i) => (
        <circle key={i} cx={34 + i * 34} cy={40 + Math.sin(i * 0.9) * 14} r="8.5" fill={i % 2 ? '#8eddc6' : '#a6e8d1'} stroke="#12201e" strokeWidth="1.6" />
      ))}

      {/* hills + river */}
      <path d="M0 330c70-60 140-70 200-34 46-42 116-40 158 6 56-42 140-38 190 6 34-22 70-28 92-22v114H0Z" fill="#0e7c7b" opacity="0.22" />
      <path d="M0 372c90-26 180-26 270 0s180 26 270 0 84-12 100-8v36H0Z" fill="#073834" opacity="0.28" />

      {/* village houses */}
      <g stroke="#12201e" strokeWidth="3" strokeLinejoin="round">
        <path d="M60 326l52-44 52 44v48H60Z" fill="#e6f2f0" />
        <path d="M52 328l60-52 60 52Z" fill="#116b64" />
        <rect x="84" y="338" width="22" height="36" fill="#8eddc6" />
        <rect x="116" y="336" width="18" height="18" fill="#073834" />
        <circle cx="112" cy="306" r="5" fill="#a6e8d1" />
        <path d="M454 326l50-40 50 40v48h-100Z" fill="#e6f2f0" />
        <path d="M447 328l57-48 57 48Z" fill="#073834" />
        <rect x="494" y="338" width="22" height="36" fill="#0e7c7b" />
        <rect x="466" y="336" width="18" height="18" fill="#116b64" />
        <circle cx="504" cy="306" r="5" fill="#a6e8d1" />
      </g>

      {/* trees + peacock */}
      <g stroke="#12201e" strokeWidth="2.6" strokeLinejoin="round">
        <circle cx="410" cy="300" r="34" fill="#0e7c7b" />
        <circle cx="384" cy="318" r="24" fill="#128c84" />
        <path d="M410 334v34" strokeWidth="4" strokeLinecap="round" />
      </g>
      <g transform="translate(548 262)" stroke="#12201e" strokeWidth="2.4" strokeLinejoin="round">
        <path d="M0 24c-22 0-44-10-54-30 22-8 46 0 54 30Z" fill="#0e7c7b" />
        <path d="M4 22c18-6 32-20 38-38 14 12 14 32 0 44-10 8-26 8-38-6Z" fill="#128c84" />
        <path d="M0 24c-14 12-34 18-52 12 6-18 24-28 44-26" fill="#073834" />
        {/* peacock feather eyes */}
        <circle cx="-38" cy="-2" r="5" fill="#a6e8d1" stroke="none" />
        <circle cx="-38" cy="-2" r="2.3" fill="#073834" stroke="none" />
        <circle cx="24" cy="-10" r="5" fill="#a6e8d1" stroke="none" />
        <circle cx="24" cy="-10" r="2.3" fill="#073834" stroke="none" />
        <circle cx="-22" cy="24" r="4.5" fill="#a6e8d1" stroke="none" />
        <circle cx="-22" cy="24" r="2" fill="#116b64" stroke="none" />
        {/* crest & head */}
        <path d="M4 0l-4-8M7 -1l0-8M10 0l4-7" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="6" cy="8" r="9" fill="#8eddc6" />
        <path d="M12 4l10-4-6 8" fill="#a6e8d1" />
        <circle cx="10" cy="6" r="1.6" fill="#12201e" />
      </g>

      {/* auto-rickshaw (folk-art, no human figures) */}
      <g transform="translate(212 292)" stroke="#12201e" strokeWidth="3" strokeLinejoin="round">
        <path d="M14 54c0-26 8-42 24-46h48c16 4 24 20 26 46Z" fill="#a6e8d1" />
        <path d="M20 26c8-14 22-20 40-20h28c14 0 26 8 30 20Z" fill="#0e7c7b" />
        <path d="M40 26h30v-14H40Z" fill="#dcf8c6" />
        <rect x="10" y="48" width="112" height="12" rx="6" fill="#116b64" />
        <circle cx="38" cy="62" r="14" fill="#12201e" />
        <circle cx="38" cy="62" r="6" fill="#e6f2f0" />
        <circle cx="100" cy="62" r="14" fill="#12201e" />
        <circle cx="100" cy="62" r="6" fill="#e6f2f0" />
        <circle cx="114" cy="36" r="7" fill="#bfe8cd" />
        <path d="M124 34l18-5M124 38l18 4" stroke="#a6e8d1" strokeWidth="2.4" strokeLinecap="round" opacity="0.85" />
        <path d="M14 30h-6M132 44h8" strokeLinecap="round" />
        <text x="64" y="43" textAnchor="middle" fontSize="15" fontWeight="700" fill="#12201e" fontFamily="'Baloo 2', sans-serif">
          न्या
        </text>
      </g>

      {/* complaint envelope with verified seal, floating to the mandala */}
      <g transform="translate(366 196) rotate(-8)" stroke="#12201e" strokeWidth="2.8" strokeLinejoin="round">
        <rect width="86" height="54" rx="7" fill="#e6f2f0" />
        <path d="M2 4l41 28L84 4" fill="none" />
        <circle cx="68" cy="42" r="11" fill="#0e7c7b" />
        <path d="M62 42l4 4 7-8" fill="none" stroke="#e6f2f0" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <g stroke="#12201e" strokeWidth="2.4" strokeLinecap="round" fill="none">
        <path d="M338 210c-14-4-24-14-28-28" strokeDasharray="5 7" />
        <path d="M316 190l-8-10 14-2" />
      </g>

      {/* diyas along the foreground with warm halos */}
      <circle cx="220" cy="346" r="20" fill="#a6e8d1" opacity="0.28" />
      <circle cx="424" cy="349" r="18" fill="#a6e8d1" opacity="0.28" />
      <g stroke="#12201e" strokeWidth="2.4" strokeLinejoin="round">
        <path d="M186 362c6 8 16 12 26 12s20-4 26-12c-6 3-16 5-26 5s-20-2-26-5Z" fill="#116b64" />
        <path d="M212 356c0-10 4-16 8-20 4 4 8 10 8 20-4 4-12 4-16 0Z" fill="#a6e8d1" />
        <path d="M394 364c5 7 14 10 23 10s18-3 23-10c-6 3-15 4-23 4s-17-1-23-4Z" fill="#8eddc6" />
        <path d="M417 358c0-9 3-14 7-18 4 4 7 9 7 18-3 4-10 4-14 0Z" fill="#a6e8d1" />
      </g>

      {/* water drop + bulb badges */}
      <g>
        <circle cx="96" cy="122" r="32" fill="#0e7c7b" stroke="#12201e" strokeWidth="3" />
        <path d="M96 104c10 12 14 20 14 26a14 14 0 0 1-28 0c0-6 4-14 14-26Z" fill="#dcf8c6" />
      </g>
      <g>
        <circle cx="548" cy="120" r="32" fill="#8eddc6" stroke="#12201e" strokeWidth="3" />
        <path d="M548 100a16 16 0 0 0-10 28c3 3 4 6 4 9h12c0-3 1-6 4-9a16 16 0 0 0-10-28Z" fill="#e6f2f0" />
        <path d="M542 142h12M544 148h8" stroke="#12201e" strokeWidth="2.4" strokeLinecap="round" />
      </g>

      {/* block print border */}
      <g fill="#12201e">
        {Array.from({ length: 28 }).map((_, i) => (
          <path key={i} d={`M${14 + i * 23} 388l6-8 6 8-6 8Z`} opacity={i % 2 ? 0.75 : 0.35} />
        ))}
      </g>
    </svg>
    </div>
  );
};

/* ---------- C · Doot Chat ---------- */
const HeroChat: React.FC<{ className: string }> = ({ className }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <div className={className}>
        <div
          className="relative overflow-hidden"
          style={{
            borderRadius: 24,
            background: '#e8efea',
            border: '2px solid rgba(7, 94, 84, 0.28)',
            boxShadow: '0 14px 32px -12px rgba(7, 94, 84, 0.25)',
            aspectRatio: '16 / 10',
          }}
        >
          <img
            src="/assets/sketch/doot-chat-hero.jpg"
            alt="Warm ink and watercolor illustration of Maharashtra citizens exchanging voice messages on smartphones"
            loading="eager"
            className="w-full h-full object-cover"
            style={{ objectPosition: '50% 42%' }}
            onError={() => setImgFailed(true)}
          />
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                'linear-gradient(180deg, rgba(232, 239, 234,0) 65%, rgba(7,94,84,0.14) 100%)',
            }}
          />
        </div>
      </div>
    );
  }

  return (
  <div className={className}>
    <svg viewBox="0 0 640 400" role="img" aria-label="Chat interface showing Nyaya Mitra guiding a citizen and confirming the complaint">
      <rect width="640" height="400" rx="28" fill="#e8f1e4" />
      <g fill="#0b7a55" opacity="0.1">
        <circle cx="80" cy="70" r="54" />
        <circle cx="574" cy="330" r="76" />
      </g>

      {/* phone frame with soft shadow */}
      <rect x="202" y="30" width="248" height="352" rx="34" fill="#075e54" opacity="0.14" />
      <rect x="196" y="24" width="248" height="352" rx="34" fill="#10221c" />
      <rect x="208" y="36" width="224" height="328" rx="24" fill="#e8efea" />
      <rect x="208" y="36" width="224" height="54" rx="24" fill="#075e54" />
      <rect x="208" y="66" width="224" height="24" fill="#075e54" />
      {/* speaker pill */}
      <rect x="296" y="42" width="48" height="5" rx="2.5" fill="#04331d" opacity="0.55" />

      {/* header */}
      <circle cx="238" cy="65" r="16" fill="#dcf8c6" />
      <text x="238" y="71" textAnchor="middle" fontSize="16" fontWeight="700" fill="#10402c" fontFamily="'Baloo 2', sans-serif">न</text>
      <text x="262" y="62" fontSize="13" fontWeight="700" fill="#fff" fontFamily="'Plus Jakarta Sans', sans-serif">न्याय मित्र</text>
      <text x="262" y="76" fontSize="9" fill="#b8f0d4" fontFamily="'Plus Jakarta Sans', sans-serif">● online · मराठी / हिंदी</text>

      {/* bubbles with tails */}
      <g fontFamily="'Plus Jakarta Sans','Noto Sans Devanagari',sans-serif">
        <path d="M216 106l8 8v-8Z" fill="#fff" />
        <rect x="222" y="106" width="154" height="40" rx="12" fill="#fff" />
        <text x="234" y="124" fontSize="11" fill="#102a22">नमस्ते! काय अडचण आहे?</text>
        <text x="234" y="138" fontSize="9" fill="#5b7a6d">माईक दाबून सांगा</text>

        <path d="M424 156l-8 8v-8Z" fill="#dcf8c6" />
        <rect x="256" y="156" width="162" height="34" rx="12" fill="#dcf8c6" />
        <text x="268" y="177" fontSize="11" fill="#102a22">नळातून गढूळ पाणी येतंय</text>

        <path d="M216 200l8 8v-8Z" fill="#fff" />
        <rect x="222" y="200" width="182" height="58" rx="12" fill="#fff" />
        <text x="234" y="218" fontSize="11" fill="#102a22">समजले! तुमची तक्रार तयार आहे.</text>
        <text x="234" y="232" fontSize="11" fill="#102a22">तालुका: नांदेड · पाणीपुरवठा</text>
        <text x="234" y="248" fontSize="9" fill="#128c7e" fontWeight="700">पाठवायचे? ✓✓</text>

        {/* voice waveform confirmation */}
        <path d="M424 268l-8 8v-8Z" fill="#dcf8c6" />
        <rect x="248" y="268" width="170" height="30" rx="12" fill="#dcf8c6" />
        <circle cx="264" cy="283" r="8" fill="#075e54" />
        <path d="M262 279l6 4-6 4Z" fill="#dcf8c6" />
        <g stroke="#0b7a55" strokeWidth="2.2" strokeLinecap="round">
          <path d="M278 280v6M284 277v12M290 279v8M296 276v14M302 280v6M308 278v10" />
        </g>
        <text x="322" y="287" fontSize="10.5" fontWeight="700" fill="#102a22">हो, पाठवा ✓✓</text>
      </g>

      {/* composer */}
      <rect x="208" y="316" width="224" height="48" fill="#f0f2f0" />
      <rect x="220" y="328" width="146" height="26" rx="13" fill="#fff" />
      <text x="232" y="345" fontSize="10" fill="#7a8f86" fontFamily="'Plus Jakarta Sans', sans-serif">संदेश लिहा...</text>
      <circle cx="398" cy="340" r="20" fill="#25d366" />
      <path d="M398 330v12M398 334c-3-6-10-8-14-6v10c4 2 10 0 14-4M392 346h12" fill="none" stroke="#04331d" strokeWidth="2.2" strokeLinecap="round" />

      {/* floating sticker badges */}
      <g stroke="#075e54" strokeWidth="2.6" strokeLinejoin="round">
        <circle cx="96" cy="120" r="36" fill="#fff" />
        <path d="M96 100c10 13 15 21 15 27a15 15 0 0 1-30 0c0-6 5-14 15-27Z" fill="#25d366" />
        <circle cx="540" cy="108" r="36" fill="#fff" />
        <path d="M540 86a17 17 0 0 0-10 30c3 3 4 6 4 9h12c0-3 1-6 4-9a17 17 0 0 0-10-30Z" fill="#a6e8d1" stroke="#075e54" />
        <circle cx="88" cy="286" r="36" fill="#fff" />
        <path d="M68 300c10-20 30-20 40 0M78 286l10-10 10 10" fill="none" />
        <path d="M88 262v18" strokeDasharray="4 6" />
        <circle cx="552" cy="292" r="36" fill="#075e54" />
        <path d="M536 292l11 11 21-22" fill="none" stroke="#dcf8c6" strokeWidth="4" strokeLinecap="round" />
      </g>
      <g fill="#0b7a55" opacity="0.35">
        <path d="M150 212c8-8 16-8 24 0s16 8 24 0" fill="none" stroke="#0b7a55" strokeWidth="3" strokeLinecap="round" />
        <path d="M462 188c8-8 16-8 24 0s16 8 24 0" fill="none" stroke="#0b7a55" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  </div>
  );
};

/* ---------- D · Nagar Poster ---------- */
const HeroPoster: React.FC<{ className: string }> = ({ className }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <div className={className} style={{ background: '#fbfcfa', padding: 10 }}>
        <div
          className="relative overflow-hidden"
          style={{
            border: '3px solid #101010',
            boxShadow: '4px 4px 0 #101010',
            background: '#fbfcfa',
            aspectRatio: '16 / 10',
          }}
        >
          <img
            src="/assets/sketch/civic-poster-hero.jpg"
            alt="Bauhaus risograph screenprint illustration of citizens with a megaphone"
            className="w-full h-full object-cover block"
            style={{ objectPosition: '50% 42%' }}
            onError={() => setImgFailed(true)}
          />
          <div
            className="nf-anim-stamp absolute top-2.5 right-2.5 pointer-events-none select-none"
            aria-hidden="true"
            style={{ width: 48, height: 48 }}
          >
            <svg viewBox="0 0 88 88" className="w-full h-full">
              <circle cx="44" cy="44" r="38" fill="#0b4f4a" stroke="#101010" strokeWidth="4.5" />
              <circle cx="44" cy="44" r="29" fill="none" stroke="#fbfcfa" strokeWidth="2.4" strokeDasharray="5 4" />
              <path
                d="M29 44l10 11 20-22"
                fill="none"
                stroke="#fbfcfa"
                strokeWidth="6.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <svg viewBox="0 0 640 400" role="img" aria-label="Bold civic poster with megaphone, pictograms for water, light, road and garbage, and the slogan Say it, we fix it">
      <rect width="640" height="400" fill="#fbfcfa" />
      {/* halftone dots */}
      <defs>
        <pattern id="nf-dots-poster" width="14" height="14" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="2.4" fill="#101010" opacity="0.28" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="250" height="250" fill="url(#nf-dots-poster)" />
      <rect x="470" y="250" width="170" height="150" fill="url(#nf-dots-poster)" />

      {/* blocks */}
      <rect x="0" y="0" width="640" height="18" fill="#101010" />
      <rect x="0" y="382" width="640" height="18" fill="#101010" />
      <rect x="30" y="44" width="282" height="136" fill="#101010" opacity="0.16" />
      <rect x="24" y="38" width="282" height="136" fill="#bfe8cd" stroke="#101010" strokeWidth="4" />
      <rect x="306" y="38" width="310" height="136" fill="#116b64" stroke="#101010" strokeWidth="4" />
      <rect x="24" y="174" width="592" height="196" fill="#fbfcfa" stroke="#101010" strokeWidth="4" />

      {/* giant headline */}
      <text x="46" y="112" fontSize="58" fontWeight="800" fill="#101010" fontFamily="'Space Grotesk','Noto Sans Devanagari',sans-serif">बोलो.</text>
      <text x="46" y="156" fontSize="28" fontWeight="700" fill="#101010" fontFamily="'Space Grotesk','Noto Sans Devanagari',sans-serif">कोई फॉर्म नहीं</text>
      <text x="328" y="102" fontSize="40" fontWeight="800" fill="#fff" fontFamily="'Space Grotesk','Noto Sans Devanagari',sans-serif">आम्ही</text>
      <text x="328" y="148" fontSize="40" fontWeight="800" fill="#bfe8cd" fontFamily="'Space Grotesk','Noto Sans Devanagari',sans-serif">सोडवू.</text>
      <rect x="328" y="158" width="180" height="6" fill="#0b4f4a" />

      {/* megaphone */}
      <g transform="translate(52 206)" stroke="#101010" strokeWidth="4" strokeLinejoin="round">
        <path d="M6 52l74-36v86L6 68Z" fill="#0b4f4a" />
        <rect x="0" y="46" width="16" height="28" fill="#bfe8cd" />
        <path d="M30 78l8 34h18l-8-30" fill="#116b64" />
        <path d="M96 34l26-16M100 54h30M96 76l26 18" fill="none" stroke="#101010" strokeWidth="5" strokeLinecap="round" />
      </g>

      {/* pictogram tiles */}
      {PICTOGRAMS.map((p, i) => (
        <g key={p.kind} transform={`translate(${214 + i * 98} 212)`}>
          <rect x="4" y="4" width="84" height="84" fill="#101010" />
          <rect width="84" height="84" fill={['#bfe8cd', '#116b64', '#0b4f4a', '#101010'][i]} stroke="#101010" strokeWidth="4" />
          <g transform="translate(18 14)" stroke={i === 3 ? '#fbfcfa' : '#101010'} strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round">
            {i === 0 && (
              <>
                <path d="M8 22h22v-12h12M18 22v16M12 46h34l-4 20H16Z" fill="#fbfcfa" />
                <path d="M58 10c6 7 9 12 9 16a9 9 0 0 1-18 0c0-4 3-9 9-16Z" fill="#116b64" />
              </>
            )}
            {i === 1 && (
              <>
                <path d="M20 60V18M12 18h24M48 14a16 16 0 0 0-11 27c3 3 4 6 4 9h14c0-3 1-6 4-9a16 16 0 0 0-11-27Z" fill="#fbfcfa" />
              </>
            )}
            {i === 2 && (
              <>
                <path d="M8 58L30 12l22 46Z" fill="#fbfcfa" />
                <path d="M22 40h16M30 28v8" />
              </>
            )}
            {i === 3 && (
              <>
                <path d="M14 26h32l-4 32H18Z" />
                <path d="M12 26h36M24 26v-8h12v8" />
                <path d="M58 14l4 4M62 26h4M58 40l4-4" />
              </>
            )}
          </g>
          <text x="42" y="106" textAnchor="middle" fontSize="13" fontWeight="700" fill="#101010" fontFamily="'Space Grotesk','Noto Sans Devanagari',sans-serif">{p.label}</text>
        </g>
      ))}

      {/* stamp */}
      <g className="nf-anim-stamp" transform="rotate(8 574 80)">
        <circle cx="574" cy="80" r="44" fill="#0b4f4a" stroke="#101010" strokeWidth="4" />
        <circle cx="574" cy="80" r="34" fill="none" stroke="#fbfcfa" strokeWidth="2" strokeDasharray="5 4" />
        <path d="M558 80l11 12 21-24" fill="none" stroke="#fbfcfa" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      <rect x="24" y="298" width="44" height="16" fill="#116b64" />
      <rect x="76" y="298" width="44" height="16" fill="#0b4f4a" />
      <rect x="128" y="298" width="44" height="16" fill="#bfe8cd" stroke="#101010" strokeWidth="2" />
      <text x="456" y="356" fontSize="11" fontWeight="700" fill="#101010" fontFamily="'Space Grotesk', monospace" letterSpacing="1.5">NYAYAFLOW · NANDED</text>
    </svg>
    </div>
  );
};

/* ---------- E · Ratri Deep ---------- */
const NIGHT_BORDER_FIREFLIES: { style: React.CSSProperties; color: string; size: number }[] = [
  { style: { top: '6%', left: '4%', animationDelay: '0s' }, color: '#8eddc6', size: 6 },
  { style: { top: '10%', right: '5%', animationDelay: '0.7s' }, color: '#7ef0d0', size: 5 },
  { style: { top: '48%', left: '2.5%', animationDelay: '1.1s' }, color: '#7ef0d0', size: 4 },
  { style: { top: '44%', right: '2.5%', animationDelay: '2.0s' }, color: '#8eddc6', size: 4 },
  { style: { bottom: '12%', left: '5%', animationDelay: '1.4s' }, color: '#8eddc6', size: 5 },
  { style: { bottom: '8%', right: '6%', animationDelay: '0.4s' }, color: '#7ef0d0', size: 6 },
];

const HeroNight: React.FC<{ className: string }> = ({ className }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <div className={className}>
        <div
          className="relative overflow-hidden"
          style={{
            borderRadius: 24,
            background: '#082824',
            border: '1.5px solid rgba(142, 221, 198, 0.58)',
            boxShadow: '0 0 36px -6px rgba(142, 221, 198, 0.44), inset 0 0 24px rgba(142, 221, 198, 0.14)',
            aspectRatio: '16 / 10',
          }}
        >
          <img
            src="/assets/sketch/ratri-citizen-hero.jpg"
            alt="Atmospheric night scene of a Maharashtra veranda with a citizen holding a phone beside a glowing diya"
            className="w-full h-full object-cover block"
            style={{ objectPosition: '50% 45%' }}
            onError={() => setImgFailed(true)}
          />
          {NIGHT_BORDER_FIREFLIES.map((dot, i) => (
            <span
              key={i}
              aria-hidden="true"
              className="nf-twinkle absolute rounded-full pointer-events-none"
              style={{
                ...dot.style,
                width: dot.size,
                height: dot.size,
                background: dot.color,
                boxShadow: `0 0 10px 2px ${dot.color}`,
              }}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <svg viewBox="0 0 640 400" role="img" aria-label="Night scene of Nanded with a glowing diya lamp and a citizen's phone lighting up the dark">
      <defs>
        <radialGradient id="nf-night-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#8eddc6" stopOpacity="0.45" />
          <stop offset="48%" stopColor="#8eddc6" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#082824" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="640" height="400" rx="26" fill="#082824" />
      <g fill="#fff">
        {[
          [52, 48, 1.6, 0.8], [120, 96, 1.2, 0.6], [178, 36, 1.8, 0.9], [246, 78, 1.1, 0.5],
          [330, 40, 1.5, 0.7], [410, 92, 1.1, 0.55], [486, 44, 1.7, 0.85], [556, 92, 1.2, 0.6],
          [604, 148, 1.5, 0.7], [96, 176, 1.1, 0.5], [304, 148, 1.0, 0.45], [574, 214, 1.2, 0.5],
          [38, 244, 1.2, 0.5], [148, 132, 1.0, 0.4],
        ].map(([cx, cy, r, o], i) => (
          <circle key={i} cx={cx} cy={cy} r={r} opacity={o} className="nf-twinkle" style={{ animationDelay: `${i * 0.3}s` }} />
        ))}
      </g>
      {/* moon + halo */}
      <circle cx="556" cy="84" r="48" fill="#8eddc6" opacity="0.08" />
      <path d="M560 58a34 34 0 1 0 22 56 28 28 0 1 1-22-56Z" fill="#8eddc6" opacity="0.92" />

      {/* light glow behind diya */}
      <circle cx="248" cy="212" r="180" fill="url(#nf-night-aura)" />
      <circle cx="248" cy="236" r="104" fill="#8eddc6" opacity="0.14" />
      <circle cx="248" cy="236" r="64" fill="#8eddc6" opacity="0.2" />

      {/* village silhouette */}
      <path d="M0 342c40-6 62-36 96-36 22 0 30 14 52 14v80H0Z" fill="#061b19" />
      <path d="M420 356c46-10 72-40 108-40 36 0 58 24 112 24v60H420Z" fill="#061b19" />
      <g fill="#061b19">
        <path d="M72 310l34-28 34 28v36H72Z" />
        <path d="M150 300l28-22 28 22v44h-56Z" />
        <path d="M470 312l32-26 32 26v40h-64Z" />
        <path d="M540 300l26-20 26 20v48h-52Z" />
      </g>
      <g fill="#8eddc6">
        <rect x="98" y="322" width="10" height="12" opacity="0.85" />
        <rect x="172" y="316" width="8" height="10" opacity="0.65" />
        <rect x="496" y="326" width="8" height="10" opacity="0.7" />
        <rect x="562" y="314" width="8" height="10" opacity="0.6" />
      </g>

      {/* diya */}
      <g transform="translate(248 238)">
        <ellipse cx="0" cy="44" rx="92" ry="16" fill="#8eddc6" opacity="0.14" />
        <path d="M-66 18c14 22 38 34 66 34s52-12 66-34c-12 8-40 12-66 12s-54-4-66-12Z" fill="#116b64" stroke="#8eddc6" strokeWidth="2.4" />
        <path d="M-44 26c10 14 26 22 44 22s34-8 44-22" fill="none" stroke="#a6e8d1" strokeWidth="2" opacity="0.6" />
        <path d="M0 20V-54" stroke="#8eddc6" strokeWidth="3" strokeLinecap="round" />
        {/* flame */}
        <path className="nf-anim-glow" d="M0-122c26 26 34 52 18 78-10 16-28 20-38 4-12-20-2-56 20-82Z" fill="#a6e8d1" />
        <path d="M0-94c12 14 16 28 8 42-5 9-14 11-19 2-6-11-1-30 11-44Z" fill="#dcf4e8" />
        <path d="M0-42c10 0 18 8 18 18s-8 18-18 18-18-8-18-18 8-18 18-18Z" fill="#8eddc6" opacity="0.4" />
      </g>

      {/* phone silhouette glowing */}
      <g transform="translate(444 214)">
        <rect x="0" y="0" width="92" height="150" rx="16" fill="#061b19" stroke="#7ef0d0" strokeWidth="2" />
        <rect x="8" y="10" width="76" height="130" rx="10" fill="#0d3531" />
        <circle cx="46" cy="42" r="18" fill="#7ef0d0" opacity="0.22" />
        <path d="M46 30c7 9 10 14 10 19a10 10 0 0 1-20 0c0-5 3-10 10-19Z" fill="#7ef0d0" />
        {/* voice waveform inside dark phone */}
        <g stroke="#7ef0d0" strokeWidth="2.6" strokeLinecap="round">
          <path d="M24 84v8M32 80v16M40 76v24M48 81v14M56 78v20M64 82v12" />
        </g>
        <path d="M26 116h40" stroke="#a6e8d1" strokeWidth="4" strokeLinecap="round" opacity="0.7" />
      </g>
      {/* sound waves from diya/citizen to phone */}
      <g fill="none" stroke="#7ef0d0" strokeWidth="3" strokeLinecap="round" opacity="0.8">
        <path d="M334 252c8 8 8 22 0 30" />
        <path d="M348 240c16 16 16 40 0 54" />
        <path d="M364 228c24 24 24 60 0 84" opacity="0.5" />
      </g>

      {/* fireflies with soft halos */}
      <g>
        <circle cx="120" cy="250" r="9" fill="#7ef0d0" opacity="0.18" className="nf-twinkle" />
        <circle cx="120" cy="250" r="3.4" fill="#7ef0d0" className="nf-twinkle" />
        <circle cx="398" cy="164" r="8" fill="#8eddc6" opacity="0.2" className="nf-twinkle" style={{ animationDelay: '1.2s' }} />
        <circle cx="398" cy="164" r="2.8" fill="#8eddc6" className="nf-twinkle" style={{ animationDelay: '1.2s' }} />
        <circle cx="596" cy="268" r="8" fill="#7ef0d0" opacity="0.18" className="nf-twinkle" style={{ animationDelay: '0.6s' }} />
        <circle cx="596" cy="268" r="3" fill="#7ef0d0" className="nf-twinkle" style={{ animationDelay: '0.6s' }} />
        <circle cx="180" cy="180" r="7" fill="#8eddc6" opacity="0.18" className="nf-twinkle" style={{ animationDelay: '1.8s' }} />
        <circle cx="180" cy="180" r="2.4" fill="#8eddc6" className="nf-twinkle" style={{ animationDelay: '1.8s' }} />
      </g>
    </svg>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/*  Issue art — 9 watercolor Samvad Seva sprites (+ dark/fallback SVG)*/
/* ------------------------------------------------------------------ */

const SAMVAD_ISSUE_SPRITE: Record<IssueKind, string> = {
  water: '/assets/samvad/sprites/card_water.webp',
  light: '/assets/samvad/sprites/card_light.webp',
  road: '/assets/samvad/sprites/card_road.webp',
  garbage: '/assets/samvad/sprites/card_garbage.webp',
  drain: '/assets/samvad/sprites/card_drain.webp',
  health: '/assets/samvad/sprites/card_health.webp',
  school: '/assets/samvad/sprites/card_school.webp',
  electric: '/assets/samvad/sprites/card_electric.webp',
  other: '/assets/samvad/sprites/card_other.webp',
};

export const IssueArt: React.FC<{
  kind: IssueKind;
  variant: VariantId;
  className?: string;
}> = ({ kind, variant, className = '' }) => {
  const [spriteFailed, setSpriteFailed] = useState(false);

  // Use tactile Samvad Seva watercolor cards on all light variants (a, b, c, d)
  if (variant !== 'e' && !spriteFailed) {
    return (
      <img
        src={SAMVAD_ISSUE_SPRITE[kind]}
        alt=""
        aria-hidden="true"
        loading="eager"
        draggable={false}
        className={`nf-issue-sprite select-none pointer-events-none ${className}`}
        style={{ mixBlendMode: 'multiply' }}
        onError={() => setSpriteFailed(true)}
      />
    );
  }

  const ink = variant === 'e' ? '#f4f6f3' : '#12201e';
  const sw = variant === 'd' ? 3.8 : variant === 'a' ? 2.6 : 3;
  const bg =
    variant === 'd'
      ? '#fbfcfa'
      : variant === 'b'
        ? ['#dcf4e8', '#d9f2ee', '#dcf4e8', '#e6f2f0'][kind.length % 4]
        : variant === 'c'
          ? '#dcf8c6'
          : variant === 'e'
            ? '#0d3531'
            : 'var(--nf-art-soft)';

  const surfaceFill = variant === 'e' ? '#17433f' : '#ffffff';
  const shadowColor = variant === 'e' ? 'rgba(0,0,0,0.45)' : 'rgba(18, 32, 30,0.12)';

  const shape =
    variant === 'd' ? (
      <>
        <rect x="10" y="10" width="80" height="80" fill="#101010" />
        <rect x="6" y="6" width="80" height="80" fill={bg} stroke="#101010" strokeWidth="4" />
      </>
    ) : variant === 'b' ? (
      <>
        <circle cx="48" cy="48" r="43" fill={bg} stroke="#12201e" strokeWidth="3" />
        <circle cx="48" cy="48" r="37" fill="none" stroke="#f4f6f3" strokeWidth="2.4" strokeDasharray="1 8" strokeLinecap="round" />
      </>
    ) : variant === 'c' ? (
      <>
        <rect x="8" y="8" width="80" height="80" rx="22" fill={bg} stroke="#0b7a55" strokeWidth="2.6" strokeOpacity="0.5" />
        <path d="M18 16h54" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" opacity="0.65" />
      </>
    ) : variant === 'e' ? (
      <>
        <rect x="8" y="8" width="80" height="80" rx="24" fill={bg} stroke="#8eddc6" strokeOpacity="0.45" strokeWidth="2" />
        <circle cx="48" cy="48" r="28" fill="#8eddc6" opacity="0.08" />
      </>
    ) : (
      <>
        <circle cx="50" cy="50" r="41" fill="rgba(18, 32, 30,0.12)" />
        <circle cx="47" cy="47" r="41" fill={bg} stroke={ink} strokeWidth="2" strokeOpacity="0.72" />
        <circle cx="47" cy="47" r="36" fill="none" stroke="#116b64" strokeWidth="1.2" strokeDasharray="3 4" opacity="0.45" />
      </>
    );

  const line = {
    fill: 'none',
    stroke: ink,
    strokeWidth: sw,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  const content = () => {
    switch (kind) {
      case 'water':
        return (
          <>
            <ellipse cx="48" cy="80" rx="22" ry="4" fill={shadowColor} />
            {/* tap + valve */}
            <path d="M22 34h22v-10h12v7" {...line} />
            <path d="M38 20h14" stroke={ink} strokeWidth={sw + 0.6} strokeLinecap="round" />
            <path d="M26 34v10h14" {...line} />
            {/* water drops with highlights */}
            <path d="M58 37c6 8 9 13 9 18a9 9 0 0 1-18 0c0-5 3-10 9-18Z" fill="#168579" stroke={ink} strokeWidth={sw - 0.8} />
            <path d="M55 52a3 3 0 0 0 3 3" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" />
            <path d="M44 55c3.5 4.5 5 8 5 10.5a5 5 0 0 1-10 0c0-2.5 1.5-6 5-10.5Z" fill="#66c7af" stroke={ink} strokeWidth={sw - 1} />
            {/* bucket */}
            <path d="M24 62h30l-4 17H28Z" fill={surfaceFill} stroke={ink} strokeWidth={sw - 0.5} strokeLinejoin="round" />
            <path d="M23 62h32" stroke={ink} strokeWidth={sw} strokeLinecap="round" />
            <path d="M30 68c5 3 13 3 18 0" stroke="#168579" strokeWidth={sw - 1} fill="none" strokeLinecap="round" />
          </>
        );
      case 'light':
        return (
          <>
            <ellipse cx="44" cy="80" rx="20" ry="3.5" fill={shadowColor} />
            {/* lamp post */}
            <path d="M28 79V26M22 79h12M20 26h18" {...line} />
            <path d="M28 26c15-3 26 2 32 10" {...line} />
            <path d="M60 36c0 6 3 10 6 12" {...line} />
            {/* light cone */}
            <path d="M54 62l-10 16h34L68 62Z" fill="#8eddc6" opacity="0.22" />
            {/* glowing bulb */}
            <circle cx="61" cy="56" r="10.5" fill="#8eddc6" stroke={ink} strokeWidth={sw - 0.6} />
            <circle cx="58" cy="53" r="2.5" fill="#dcf4e8" />
            <path d="M61 39v-4M48 45l-3-3M74 45l3-3M45 57h-4M77 57h4M50 68l-3 3M72 68l3 3" stroke="#168579" strokeWidth={sw - 0.4} strokeLinecap="round" />
          </>
        );
      case 'road':
        return (
          <>
            <ellipse cx="48" cy="79" rx="28" ry="4" fill={shadowColor} />
            <path d="M16 76L34 28h28l18 48Z" fill={surfaceFill} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
            <path d="M48 34v8M48 49v8M48 64v8" stroke="#168579" strokeWidth={sw} strokeLinecap="round" />
            {/* pothole */}
            <ellipse cx="59" cy="67" rx="10" ry="4.5" fill="#2c3d3a" stroke={ink} strokeWidth={sw - 1} />
            {/* safety cone */}
            <path d="M28 73l7-19 7 19Z" fill="#8eddc6" stroke={ink} strokeWidth={sw - 0.8} strokeLinejoin="round" />
            <path d="M31.5 64h7" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M26 73h18" stroke={ink} strokeWidth={sw - 0.6} strokeLinecap="round" />
          </>
        );
      case 'garbage':
        return (
          <>
            <ellipse cx="48" cy="80" rx="24" ry="4" fill={shadowColor} />
            {/* bin */}
            <path d="M28 36h40l-5 41H33Z" fill={surfaceFill} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
            <path d="M24 34h48" stroke={ink} strokeWidth={sw + 0.4} strokeLinecap="round" />
            <path d="M38 34v-7h20v7" {...line} />
            <path d="M40 46v22M48 46v22M56 46v22" stroke={ink} strokeWidth={sw - 0.8} strokeLinecap="round" />
            {/* odor squiggles + litter */}
            <path d="M64 25c3-4 7-4 10 0M72 18c3-3 6-3 8 0" stroke="#15803d" strokeWidth={sw - 1.2} fill="none" strokeLinecap="round" />
            <path d="M18 75c3-6 9-6 12 0M66 76c4-6 10-6 14 0" {...line} />
          </>
        );
      case 'drain':
        return (
          <>
            <ellipse cx="48" cy="81" rx="28" ry="4" fill={shadowColor} />
            <rect x="20" y="32" width="56" height="32" rx="12" fill={surfaceFill} stroke={ink} strokeWidth={sw} />
            <ellipse cx="48" cy="48" rx="15" ry="9" fill="#2c3d3a" stroke={ink} strokeWidth={sw - 0.8} />
            <path d="M38 48h20M44 41v14M52 41v14" stroke="#66c7af" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
            {/* overflow waves */}
            <path d="M16 69c8-7 16-7 24 0s16 7 24 0 12-7 18 0M20 78c8-7 16-7 24 0s16 7 24 0" fill="none" stroke="#168579" strokeWidth={sw} strokeLinecap="round" />
            <path d="M64 22c4 5 6 9 6 12a6 6 0 0 1-12 0c0-3 2-7 6-12Z" fill="#66c7af" stroke={ink} strokeWidth={sw - 1.2} />
          </>
        );
      case 'health':
        return (
          <>
            <ellipse cx="48" cy="80" rx="26" ry="4" fill={shadowColor} />
            <path d="M22 79V38l26-13 26 13v41Z" fill={surfaceFill} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
            {/* medical cross */}
            <path d="M48 37v18M39 46h18" stroke="#0b4f4a" strokeWidth={sw + 2.2} strokeLinecap="round" />
            <rect x="42" y="65" width="12" height="14" fill="#66c7af" stroke={ink} strokeWidth={sw - 1} />
            {/* small heart badge */}
            <path d="M66 26c3-3 8-3 10 0 2 3-2 7-10 13-8-6-12-10-10-13 2-3 7-3 10 0Z" fill="#0b4f4a" stroke={ink} strokeWidth={sw - 1.4} />
          </>
        );
      case 'school':
        return (
          <>
            <ellipse cx="48" cy="80" rx="28" ry="4" fill={shadowColor} />
            <path d="M18 79V42l30-16 30 16v37Z" fill={surfaceFill} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
            <path d="M48 26V13" stroke={ink} strokeWidth={sw - 0.5} strokeLinecap="round" />
            <path d="M48 13l14 4.5-14 4.5Z" fill="#8eddc6" stroke={ink} strokeWidth={sw - 1.2} strokeLinejoin="round" />
            <rect x="31" y="51" width="12" height="12" rx="2" fill="#8eddc6" stroke={ink} strokeWidth={sw - 1.2} />
            <rect x="53" y="51" width="12" height="12" rx="2" fill="#8eddc6" stroke={ink} strokeWidth={sw - 1.2} />
            <rect x="42" y="66" width="12" height="13" fill="#168579" stroke={ink} strokeWidth={sw - 1.2} />
            <path d="M22 42h52" stroke={ink} strokeWidth={sw - 0.4} strokeLinecap="round" />
          </>
        );
      case 'electric':
        return (
          <>
            <ellipse cx="32" cy="80" rx="14" ry="3.5" fill={shadowColor} />
            <path d="M26 79V21M18 28h16M22 36h8" {...line} />
            <path d="M26 24c16 0 28 4 36 12 5 5 5 12-2 16" fill="none" stroke={ink} strokeWidth={sw} strokeLinecap="round" />
            {/* lightning bolt */}
            <path d="M62 44l-9 13h10l-9 16" fill="none" stroke="#168579" strokeWidth={sw + 0.6} strokeLinecap="round" strokeLinejoin="round" />
            <path d="M69 29l6-4M76 39l8-2M73 21l2-7" stroke="#8eddc6" strokeWidth={sw - 0.8} strokeLinecap="round" />
          </>
        );
      default:
        return (
          <>
            <ellipse cx="48" cy="79" rx="24" ry="4" fill={shadowColor} />
            <path d="M18 32c0-8 8-14 18-14h24c10 0 18 6 18 14v18c0 8-8 14-18 14H46L32 75l4-11h-2c-10 0-16-6-16-14V32Z" fill={surfaceFill} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
            <circle cx="35" cy="41" r="3.4" fill={variant === 'b' ? '#116b64' : ink} />
            <circle cx="48" cy="41" r="3.4" fill={variant === 'b' ? '#0e7c7b' : ink} />
            <circle cx="61" cy="41" r="3.4" fill={variant === 'b' ? '#8eddc6' : ink} />
          </>
        );
    }
  };

  return (
    <svg viewBox="0 0 96 96" className={className} aria-hidden="true">
      {shape}
      {content()}
    </svg>
  );
};

/* ------------------------------------------------------------------ */
/*  State-reactive Officer Vikram poses (Samvad Seva guide system)    */
/* ------------------------------------------------------------------ */

export type VikramPose = 'welcome' | 'listen' | 'camera' | 'receipt' | 'pouch' | 'alert';

const VIKRAM_POSE_SRC: Record<VikramPose, { src: string; alt: string }> = {
  welcome: { src: '/assets/samvad/sprites/officer_welcome.webp', alt: 'Officer Vikram welcoming you warmly at the civic desk' },
  listen: { src: '/assets/samvad/sprites/officer_listen.webp', alt: 'Officer Vikram listening attentively' },
  camera: { src: '/assets/samvad/sprites/officer_camera.webp', alt: 'Officer Vikram inviting you to attach a clear photo' },
  receipt: { src: '/assets/samvad/sprites/officer_receipt.webp', alt: 'Officer Vikram showing a verified receipt' },
  pouch: { src: '/assets/samvad/sprites/officer_pouch.webp', alt: 'Officer Vikram keeping your complaint safely locked offline' },
  alert: { src: '/assets/samvad/sprites/officer_alert.webp', alt: 'Officer Vikram raising a protective shield' },
};

export const OfficerVikramPose: React.FC<{
  pose: VikramPose;
  className?: string;
  size?: number;
}> = ({ pose, className = '', size = 86 }) => {
  const [failed, setFailed] = useState(false);
  const info = VIKRAM_POSE_SRC[pose];
  if (failed) return null;
  return (
    <img
      key={pose}
      src={info.src}
      alt={info.alt}
      draggable={false}
      style={{
        width: size,
        height: 'auto',
        mixBlendMode: 'multiply',
        WebkitMaskImage: 'radial-gradient(ellipse 96% 94% at 50% 50%, #000 80%, transparent 100%)',
        maskImage: 'radial-gradient(ellipse 96% 94% at 50% 50%, #000 80%, transparent 100%)',
      }}
      className={`samvad-pose-in shrink-0 select-none pointer-events-none ${className}`}
      onError={() => setFailed(true)}
    />
  );
};

export const GuideAvatar: React.FC<{
  variant: VariantId;
  pose?: VikramPose;
  className?: string;
  size?: number;
}> = ({ variant, pose = 'welcome', className = '', size = 48 }) => {
  const [failed, setFailed] = useState(false);
  const ring =
    variant === 'b'
      ? '#8eddc6'
      : variant === 'c'
        ? '#25d366'
        : variant === 'd'
          ? '#bfe8cd'
          : variant === 'e'
            ? '#8eddc6'
            : '#0B4F4A';
  const border = variant === 'e' ? 'rgba(142, 221, 198,.75)' : ring;
  return (
    <span
      role="img"
      aria-label="Officer Vikram — Nyaya Mitra guide"
      className={`inline-flex items-center justify-center shrink-0 overflow-hidden ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: '#F4F6F3',
        border: `2px solid ${border}`,
        boxShadow: variant === 'e' ? '0 0 22px -4px rgba(142, 221, 198,.65)' : '0 2px 8px rgba(11,79,74,.2)',
      }}
    >
      {!failed ? (
        <img
          src={VIKRAM_POSE_SRC[pose].src}
          alt=""
          aria-hidden="true"
          draggable={false}
          style={{
            width: '128%',
            height: '128%',
            objectFit: 'cover',
            objectPosition: '50% 22%',
            pointerEvents: 'none',
          }}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="font-bold text-xs text-[#0B4F4A]">NF</span>
      )}
    </span>
  );
};

/* ------------------------------------------------------------------ */
/*  Success, empty & misc art                                         */
/* ------------------------------------------------------------------ */

export const SuccessArt: React.FC<{ variant: VariantId; className?: string }> = ({
  variant,
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const accent = variant === 'b' ? '#8eddc6' : variant === 'c' ? '#25d366' : variant === 'd' ? '#0b4f4a' : variant === 'e' ? '#8eddc6' : '#0b4f4a';
  const ink = variant === 'e' ? '#f4f6f3' : '#12201e';
  const confetti = ['#8eddc6', '#25d366', '#0b4f4a', '#116b64', '#8eddc6', '#7ef0d0'];

  if (variant === 'e' && !imgFailed) {
    return (
      <div className={className}>
        <div
          className="overflow-hidden rounded-2xl"
          style={{
            border: '1.5px solid rgba(142, 221, 198,0.4)',
            boxShadow: '0 0 36px -8px rgba(142, 221, 198,0.35)',
            background: '#082824',
          }}
        >
          <img
            src="/assets/sketch/nyaya-success-night.jpg"
            alt="Smiling citizen beside a glowing brass diya at night with a verified checkmark glow"
            className="w-full h-auto block select-none"
            draggable={false}
            onError={() => setImgFailed(true)}
          />
        </div>
      </div>
    );
  }

  if (variant !== 'e' && !imgFailed) {
    return (
      <div className={className}>
        <div
          className="overflow-hidden rounded-2xl"
          style={{
            border: '1px solid #D4DFDA',
            boxShadow: '0 14px 32px -16px rgba(11, 79, 74, 0.25)',
            background: '#FFFFFF',
          }}
        >
          <img
            src="/assets/samvad/handing-qr-receipt.webp"
            alt="Officer Vikram handing over a verified civic grievance receipt with a QR code"
            className="w-full h-auto block select-none"
            draggable={false}
            onError={() => setImgFailed(true)}
          />
        </div>
      </div>
    );
  }

  return (
    <svg viewBox="0 0 360 180" className={className} role="img" aria-label="Success celebration with a verified seal">
      {confetti.map((c, i) => (
        <g key={i} transform={`rotate(${i * 32} 180 84)`}>
          <rect x={180 + Math.cos((i * 55 * Math.PI) / 180) * (92 + (i % 3) * 14) - 4} y={84 + Math.sin((i * 55 * Math.PI) / 180) * (58 + (i % 2) * 10) - 4} width="9" height="9" rx="2" fill={c} opacity="0.9" transform={`rotate(${i * 24} 180 84)`} />
        </g>
      ))}
      <circle cx="180" cy="84" r="54" fill={accent} opacity="0.16" />
      <circle cx="180" cy="84" r="42" fill={accent} stroke={ink} strokeWidth={variant === 'd' ? 4 : 2.4} />
      <circle cx="180" cy="84" r="34" fill="none" stroke={variant === 'e' ? '#12201e' : '#ffffff'} strokeWidth="1.6" strokeDasharray="4 5" opacity="0.75" />
      <path d="M162 85l13 13 25-28" fill="none" stroke={variant === 'e' ? '#12201e' : '#ffffff'} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M92 140c18-10 36-8 52 6M268 140c-18-10-36-8-52 6" fill="none" stroke={ink} strokeOpacity="0.35" strokeWidth="2.4" strokeLinecap="round" />
      <g stroke={ink} strokeWidth="2" strokeLinecap="round" opacity="0.6">
        <path d="M76 62l8-8M88 74l4-10M284 62l-8-8M272 74l-4-10M180 24v10" />
      </g>
    </svg>
  );
};

export const EmptyArt: React.FC<{ variant: VariantId; className?: string }> = ({
  variant,
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (variant !== 'e' && !imgFailed) {
    return (
      <div className={className}>
        <img
          src="/assets/sketch/nyaya-empty-notebook.jpg"
          alt="Open blank notebook beside a brass pen, steaming cup of chai, and a small green sprout"
          className="w-full h-auto select-none"
          style={{
            mixBlendMode: 'multiply',
            WebkitMaskImage: 'radial-gradient(ellipse 92% 88% at 50% 50%, #000 68%, transparent 100%)',
            maskImage: 'radial-gradient(ellipse 92% 88% at 50% 50%, #000 68%, transparent 100%)',
          }}
          draggable={false}
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  return (
  <svg viewBox="0 0 260 160" className={className} role="img" aria-label="Empty notebook with a small sprout, waiting for your first complaint">
    <ellipse cx="130" cy="136" rx="96" ry="12" fill="currentColor" opacity="0.08" />
    <path d="M46 124c4-34 10-62 20-90 34-10 76-10 116 8l22 82c-42 12-98 16-158 0Z" fill={variant === 'e' ? 'rgba(23, 67, 63,0.9)' : '#ffffff'} stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
    <path d="M82 44c26-4 58 0 86 10M78 66c28-4 60 0 88 10M74 90c30-4 62 0 92 8" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.4" strokeLinecap="round" />
    <path d="M130 36V14" stroke="#15803d" strokeWidth="2.6" strokeLinecap="round" />
    <path d="M130 24c-10-10-20-8-24-2 8 8 16 8 24 2ZM130 20c8-10 18-10 24-4-6 8-16 10-24 4Z" fill="#2f8f6b" />
    <circle cx="196" cy="36" r="9" fill="#8eddc6" opacity="0.9" />
    <path d="M44 42c10-4 18-4 26 0M210 76c8-4 16-4 24 0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.45" />
  </svg>
  );
};

export const TrackArt: React.FC<{ variant: VariantId; className?: string }> = ({
  variant,
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const c1 = variant === 'e' ? '#7ef0d0' : variant === 'b' ? '#0e7c7b' : variant === 'd' ? '#116b64' : '#116b64';
  const c2 = variant === 'e' ? '#8eddc6' : variant === 'b' ? '#8eddc6' : variant === 'd' ? '#0b4f4a' : '#116b64';
  const ink = variant === 'e' ? '#f4f6f3' : '#12201e';

  if (variant !== 'e' && !imgFailed) {
    return (
      <div className={className}>
        <div className="overflow-hidden rounded-xl" style={{ aspectRatio: '16 / 6.2' }}>
          <img
            src="/assets/sketch/nyaya-journey-strip.jpg"
            alt="Four-stage civic journey from speaking a complaint, review with lantern and magnifier, pipe repair, to a resolved lane"
            className="w-full h-full object-cover select-none"
            style={{
              objectPosition: '50% 50%',
              mixBlendMode: 'multiply',
              WebkitMaskImage: 'radial-gradient(ellipse 96% 92% at 50% 50%, #000 76%, transparent 100%)',
              maskImage: 'radial-gradient(ellipse 96% 92% at 50% 50%, #000 76%, transparent 100%)',
            }}
            draggable={false}
            onError={() => setImgFailed(true)}
          />
        </div>
      </div>
    );
  }

  return (
    <svg viewBox="0 0 420 110" className={className} role="img" aria-label="Journey from complaint to resolution">
      <path d="M40 62c60-46 120-46 170 0s110 46 170 0" fill="none" stroke={c1} strokeWidth="3" strokeDasharray="8 9" strokeLinecap="round" />
      {[
        { x: 40, label: 'बोला', fill: c2 },
        { x: 150, label: 'तपासणी', fill: c1 },
        { x: 262, label: 'काम', fill: c2 },
        { x: 372, label: 'झाले ✓', fill: '#15803d' },
      ].map((s, i) => (
        <g key={i}>
          <circle cx={s.x} cy={62 + (i === 1 || i === 2 ? -22 : 0)} r="19" fill={s.fill} stroke={ink} strokeWidth="2" />
          <text x={s.x} y={62 + (i === 1 || i === 2 ? -22 : 0) + 5} textAnchor="middle" fontSize="16" fontWeight="700" fill="#fff" fontFamily="'Plus Jakarta Sans','Noto Sans Devanagari',sans-serif">{i + 1}</text>
          <text x={s.x} y={66 + (i === 1 || i === 2 ? -22 : 0) + 34} textAnchor="middle" fontSize="12" fontWeight="700" fill={ink} fontFamily="'Plus Jakarta Sans','Noto Sans Devanagari',sans-serif">{s.label}</text>
        </g>
      ))}
    </svg>
  );
};

export const OfflinePouchArt: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [imgFailed, setImgFailed] = useState(false);
  if (imgFailed) return null;
  return (
    <div className={`overflow-hidden rounded-xl border border-[#B2CFCB] bg-white ${className}`}>
      <img
        src="/assets/samvad/offline-padlock-pouch.webp"
        alt="Officer placing your encrypted complaint safely inside a locked teal pouch until internet returns"
        className="w-full h-auto block select-none"
        draggable={false}
        onError={() => setImgFailed(true)}
      />
    </div>
  );
};

export const PublicTraceChainArt: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [imgFailed, setImgFailed] = useState(false);
  if (imgFailed) return null;
  return (
    <div className={`overflow-hidden rounded-2xl border border-[#D4DFDA] bg-[#F4F6F3] ${className}`}>
      <img
        src="/assets/samvad/public-trace-trust-chain.webp"
        alt="Five-step public trust chain: QR receipt, intake gateway, policy shield, independent verification, and open audit ledger"
        className="w-full h-auto block select-none"
        style={{ mixBlendMode: 'multiply' }}
        draggable={false}
        onError={() => setImgFailed(true)}
      />
    </div>
  );
};

export const OfficerDeskArt: React.FC<{ className?: string; alt?: string }> = ({
  className = '',
  alt = 'Two municipal officers inspecting before-and-after repair photographs beside the Nanded district map',
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  if (imgFailed) return null;
  return (
    <div className={`overflow-hidden rounded-xl border border-[#D4DFDA] bg-[#E8EFEA] ${className}`}>
      <img
        src="/assets/samvad/officer-command-desk.webp"
        alt={alt}
        className="w-full h-full object-cover block select-none pointer-events-none"
        style={{ objectPosition: '50% 24%' }}
        draggable={false}
        onError={() => setImgFailed(true)}
      />
    </div>
  );
};

/* Mini thumbnail used on the A/B Lab cards */
export const VariantThumb: React.FC<{ variant: VariantId }> = ({ variant }) => {
  if (variant === 'a') {
    return (
      <svg viewBox="0 0 160 90" className="w-full h-full" aria-hidden="true">
        <rect width="160" height="90" fill="#F4F6F3" />
        <rect x="0" y="0" width="160" height="16" fill="#0B4F4A" />
        <circle cx="24" cy="52" r="18" fill="#E6F2F0" stroke="#0B4F4A" strokeWidth="2" />
        <circle cx="24" cy="52" r="6" fill="#8EDDC6" />
        <rect x="52" y="34" width="92" height="12" rx="6" fill="#0B4F4A" opacity="0.88" />
        <rect x="52" y="54" width="64" height="8" rx="4" fill="#AFC0B9" />
        <rect x="52" y="68" width="44" height="10" rx="5" fill="#8EDDC6" />
      </svg>
    );
  }
  if (variant === 'b') {
    return (
      <svg viewBox="0 0 160 90" className="w-full h-full" aria-hidden="true">
        <rect width="160" height="90" fill="#e6f2f0" />
        <g transform="translate(80 45)">
          {Array.from({ length: 8 }).map((_, i) => (
            <ellipse key={i} cx="0" cy="-26" rx="8" ry="15" fill={i % 2 ? '#0e7c7b' : '#8eddc6'} stroke="#12201e" strokeWidth="1.4" transform={`rotate(${i * 45})`} />
          ))}
          <circle r="12" fill="#e6f2f0" stroke="#12201e" strokeWidth="1.6" />
          <circle r="4" fill="#116b64" />
        </g>
      </svg>
    );
  }
  if (variant === 'c') {
    return (
      <svg viewBox="0 0 160 90" className="w-full h-full" aria-hidden="true">
        <rect width="160" height="90" fill="#0b7a55" />
        <rect x="46" y="8" width="68" height="84" rx="12" fill="#e8efea" />
        <rect x="46" y="8" width="68" height="16" rx="8" fill="#075e54" />
        <rect x="52" y="32" width="40" height="12" rx="6" fill="#fff" />
        <rect x="70" y="50" width="38" height="12" rx="6" fill="#dcf8c6" />
        <circle cx="100" cy="78" r="9" fill="#25d366" />
      </svg>
    );
  }
  if (variant === 'd') {
    return (
      <svg viewBox="0 0 160 90" className="w-full h-full" aria-hidden="true">
        <rect width="160" height="90" fill="#bfe8cd" />
        <rect x="8" y="8" width="62" height="34" fill="#0b4f4a" stroke="#101010" strokeWidth="2.4" />
        <rect x="76" y="8" width="76" height="34" fill="#116b64" stroke="#101010" strokeWidth="2.4" />
        <rect x="8" y="48" width="144" height="34" fill="#fbfcfa" stroke="#101010" strokeWidth="2.4" />
        <rect x="20" y="58" width="24" height="14" fill="#101010" />
        <rect x="50" y="58" width="24" height="14" fill="#0b4f4a" />
        <rect x="80" y="58" width="24" height="14" fill="#116b64" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 160 90" className="w-full h-full" aria-hidden="true">
      <rect width="160" height="90" fill="#082824" />
      <circle cx="80" cy="48" r="30" fill="#8eddc6" opacity="0.16" />
      <path d="M54 60c8 8 18 12 26 12s18-4 26-12c-6 3-16 5-26 5s-20-2-26-5Z" fill="#116b64" stroke="#8eddc6" strokeWidth="1.4" />
      <path d="M80 48V28" stroke="#8eddc6" strokeWidth="1.8" />
      <path d="M80 12c8 8 10 16 5 24-4 6-10 6-13 1-4-7-1-17 8-25Z" fill="#a6e8d1" />
      <circle cx="24" cy="18" r="1.4" fill="#fff" />
      <circle cx="136" cy="26" r="1.2" fill="#fff" />
      <circle cx="118" cy="70" r="1.4" fill="#7ef0d0" />
    </svg>
  );
};
