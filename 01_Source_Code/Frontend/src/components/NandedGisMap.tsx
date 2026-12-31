import React, { useMemo, useState } from 'react';
import type { TalukaHotspot } from '../../../Other_Files/shared/types';

interface NandedGisMapProps {
  hotspots: TalukaHotspot[];
  selectedTaluka: string;
  onSelectTaluka: (taluka: string) => void;
}

type GisMetricMode = 'total' | 'active' | 'recurrence';

interface TalukaPolygonSpec {
  name: string;
  shortLabel: string;
  path: string;
  cx: number;
  cy: number;
}

/**
 * Relative cartographic layout of all 16 Talukas of Nanded District, Maharashtra.
 * Oriented North-up: Mahur & Kinwat in NE, Hadgaon/Himayatnagar N, Ardhapur/Nanded/Mudkhed central,
 * Bhokar/Umri/Dharmabad/Biloli East, Loha/Kandhar/Mukhed/Naigaon/Degloor South/SW.
 */
const NANDED_16_TALUKAS: TalukaPolygonSpec[] = [
  {
    name: 'Mahur',
    shortLabel: 'Mahur',
    path: 'M 335 28 L 415 24 L 440 72 L 385 102 L 328 84 Z',
    cx: 382,
    cy: 64,
  },
  {
    name: 'Kinwat',
    shortLabel: 'Kinwat',
    path: 'M 415 24 L 538 36 L 552 128 L 456 144 L 385 102 L 440 72 Z',
    cx: 482,
    cy: 90,
  },
  {
    name: 'Hadgaon',
    shortLabel: 'Hadgaon',
    path: 'M 176 58 L 288 46 L 328 84 L 296 146 L 204 148 L 164 106 Z',
    cx: 244,
    cy: 102,
  },
  {
    name: 'Himayatnagar',
    shortLabel: 'Himayat.',
    path: 'M 288 46 L 335 28 L 328 84 L 385 102 L 372 158 L 296 146 Z',
    cx: 336,
    cy: 118,
  },
  {
    name: 'Bhokar',
    shortLabel: 'Bhokar',
    path: 'M 358 156 L 385 102 L 456 144 L 448 214 L 352 216 L 304 202 Z',
    cx: 400,
    cy: 176,
  },
  {
    name: 'Ardhapur',
    shortLabel: 'Ardhapur',
    path: 'M 204 148 L 296 146 L 358 156 L 304 202 L 222 204 L 194 178 Z',
    cx: 262,
    cy: 177,
  },
  {
    name: 'Nanded',
    shortLabel: 'Nanded',
    path: 'M 122 152 L 204 148 L 222 204 L 220 258 L 138 256 L 106 208 Z',
    cx: 168,
    cy: 207,
  },
  {
    name: 'Mudkhed',
    shortLabel: 'Mudkhed',
    path: 'M 222 204 L 304 202 L 318 258 L 220 258 Z',
    cx: 266,
    cy: 233,
  },
  {
    name: 'Umri',
    shortLabel: 'Umri',
    path: 'M 304 202 L 352 216 L 408 214 L 414 274 L 318 272 Z',
    cx: 358,
    cy: 245,
  },
  {
    name: 'Dharmabad',
    shortLabel: 'Dharma.',
    path: 'M 408 214 L 486 214 L 502 284 L 414 282 Z',
    cx: 454,
    cy: 251,
  },
  {
    name: 'Loha',
    shortLabel: 'Loha',
    path: 'M 92 256 L 182 256 L 194 328 L 102 332 L 74 294 Z',
    cx: 138,
    cy: 294,
  },
  {
    name: 'Naigaon',
    shortLabel: 'Naigaon',
    path: 'M 182 256 L 294 258 L 312 326 L 210 330 L 194 328 Z',
    cx: 248,
    cy: 295,
  },
  {
    name: 'Biloli',
    shortLabel: 'Biloli',
    path: 'M 294 258 L 414 274 L 444 338 L 328 344 L 312 326 Z',
    cx: 368,
    cy: 308,
  },
  {
    name: 'Kandhar',
    shortLabel: 'Kandhar',
    path: 'M 74 332 L 178 328 L 192 398 L 92 406 L 56 372 Z',
    cx: 126,
    cy: 368,
  },
  {
    name: 'Mukhed',
    shortLabel: 'Mukhed',
    path: 'M 178 328 L 282 328 L 298 412 L 192 414 Z',
    cx: 238,
    cy: 374,
  },
  {
    name: 'Degloor',
    shortLabel: 'Degloor',
    path: 'M 282 328 L 404 340 L 422 416 L 298 418 Z',
    cx: 350,
    cy: 382,
  },
];

function computeFillTone(ratio: number, isSelected: boolean): { fill: string; text: string } {
  if (isSelected) return { fill: '#1E1E1C', text: '#F4F3F0' };
  if (ratio >= 0.78) return { fill: '#DC2626', text: '#FFFFFF' };
  if (ratio >= 0.55) return { fill: '#1E1E1C', text: '#FFFFFF' };
  if (ratio >= 0.35) return { fill: '#3A3935', text: '#1E1E1C' };
  if (ratio >= 0.18) return { fill: '#B2CFCB', text: '#1E1E1C' };
  return { fill: '#E8EFEA', text: '#1E1E1C' };
}

export const NandedGisMap: React.FC<NandedGisMapProps> = ({
  hotspots,
  selectedTaluka,
  onSelectTaluka,
}) => {
  const [metricMode, setMetricMode] = useState<GisMetricMode>('total');
  const [hoveredTaluka, setHoveredTaluka] = useState<string | null>(null);

  const hotspotByName = useMemo(() => {
    const map = new Map<string, TalukaHotspot>();
    for (const h of hotspots) {
      map.set(h.taluka.toLowerCase(), h);
    }
    return map;
  }, [hotspots]);

  const { minMetric, maxMetric } = useMemo(() => {
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    for (const h of hotspots) {
      const val =
        metricMode === 'active'
          ? h.active_cases
          : metricMode === 'recurrence'
          ? h.recurrence_score
          : h.historical_cases + h.active_cases;
      if (val < min) min = val;
      if (val > max) max = val;
    }
    if (!Number.isFinite(min)) min = 0;
    return { minMetric: min, maxMetric: Math.max(1, max) };
  }, [hotspots, metricMode]);

  const focusedName =
    hoveredTaluka ||
    (selectedTaluka !== 'ALL' ? selectedTaluka : null) ||
    hotspots[0]?.taluka ||
    'Nanded';
  const focusedStats = hotspotByName.get(focusedName.toLowerCase()) ?? {
    taluka: focusedName,
    historical_cases: 0,
    active_cases: 0,
    top_category: 'No active cases',
    recurrence_score: 0,
  };

  return (
    <div className="space-y-3" data-testid="nanded-gis-map">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-[#1E1E1C]">
            Nanded District Spatial GIS Hotspot Map (16 Talukas)
          </div>
          <p className="text-[11px] text-[#55544F]">
            Click any taluka polygon to filter the Officer Grievance Queue.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="GIS choropleth metric"
          className="inline-flex items-center gap-1 p-0.5 tactile-recessed rounded-full"
        >
          {(
            [
              { id: 'total', label: 'Volume' },
              { id: 'active', label: 'Active' },
              { id: 'recurrence', label: 'Recurrence' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={metricMode === m.id}
              onClick={() => setMetricMode(m.id)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap ${
                metricMode === m.id
                  ? 'tactile-btn-primary text-white'
                  : 'text-[#55544F] hover:text-[#1E1E1C]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Focused Taluka Summary Strip */}
      <div className="px-3.5 py-2.5 bg-white border border-[#D4DFDA] rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold text-[#1E1E1C]">{focusedStats.taluka} Taluka</span>
          <span aria-hidden="true" className="text-[#647874]">·</span>
          <span className="font-mono tabular-nums text-[#1E1E1C]">
            {focusedStats.active_cases} active / {focusedStats.historical_cases} historical
          </span>
          <span aria-hidden="true" className="text-[#647874]">·</span>
          <span className="text-[#55544F]">Top: {focusedStats.top_category}</span>
          <span aria-hidden="true" className="text-[#647874]">·</span>
          <span className="font-mono tabular-nums text-[#1E1E1C]">
            Recurrence {focusedStats.recurrence_score.toFixed(1)}
          </span>
        </div>

        {selectedTaluka !== 'ALL' && (
          <button
            type="button"
            onClick={() => onSelectTaluka('ALL')}
            className="text-[11px] font-medium text-[#1E1E1C] underline hover:text-[#1E1E1C] whitespace-nowrap"
          >
            Clear Taluka Filter
          </button>
        )}
      </div>

      {/* Cartographic SVG Map */}
      <div className="bg-[#F4F3F0] border border-[#D4DFDA] rounded-2xl p-3 overflow-hidden">
        <svg
          viewBox="0 0 600 445"
          role="img"
          aria-label="Interactive choropleth map of Nanded District 16 Talukas"
          className="w-full h-auto max-h-[340px] select-none"
        >
          {/* Subtle coordinate grid backdrop */}
          <defs>
            <pattern id="gis-grid" width="30" height="30" patternUnits="userSpaceOnUse">
              <path d="M 30 0 L 0 0 0 30" fill="none" stroke="#D4DFDA" strokeWidth="0.7" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="600" height="445" fill="url(#gis-grid)" rx="12" />

          {/* Compass & District North Marker */}
          <g transform="translate(30, 34)" className="fill-[#55544F]">
            <text x="0" y="0" fontSize="10" fontFamily="monospace" fontWeight="600">
              N
            </text>
            <path d="M 3 6 L 3 22 M 0 11 L 3 6 L 6 11" stroke="#55544F" strokeWidth="1.2" fill="none" />
          </g>

          {/* Taluka Choropleth Polygons */}
          {NANDED_16_TALUKAS.map((spec) => {
            const stat = hotspotByName.get(spec.name.toLowerCase());
            const value = stat
              ? metricMode === 'active'
                ? stat.active_cases
                : metricMode === 'recurrence'
                ? stat.recurrence_score
                : stat.historical_cases + stat.active_cases
              : 0;
            const ratio =
              maxMetric > minMetric
                ? (value - minMetric) / (maxMetric - minMetric)
                : value > 0
                ? 0.5
                : 0;
            const isSelected = selectedTaluka.toLowerCase() === spec.name.toLowerCase();
            const isHovered = hoveredTaluka?.toLowerCase() === spec.name.toLowerCase();
            const tone = computeFillTone(ratio, isSelected);
            const displayMetric =
              metricMode === 'active'
                ? `${stat?.active_cases ?? 0}a`
                : metricMode === 'recurrence'
                ? `${(stat?.recurrence_score ?? 0).toFixed(0)}`
                : `${stat?.historical_cases ?? 0}`;

            return (
              <g
                key={spec.name}
                data-taluka={spec.name}
                role="button"
                tabIndex={0}
                aria-label={`Filter queue to ${spec.name} taluka (${stat?.active_cases ?? 0} active, ${stat?.historical_cases ?? 0} historical cases)`}
                aria-pressed={isSelected}
                onMouseEnter={() => setHoveredTaluka(spec.name)}
                onMouseLeave={() => setHoveredTaluka(null)}
                onFocus={() => setHoveredTaluka(spec.name)}
                onClick={() => onSelectTaluka(isSelected ? 'ALL' : spec.name)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTaluka(isSelected ? 'ALL' : spec.name);
                  }
                }}
                className="cursor-pointer outline-none"
              >
                <path
                  d={spec.path}
                  fill={tone.fill}
                  stroke={isSelected ? '#1E1E1C' : isHovered ? '#1E1E1C' : '#F4F3F0'}
                  strokeWidth={isSelected || isHovered ? 2.4 : 1.5}
                  className="transition-colors duration-150"
                />
                <text
                  x={spec.cx}
                  y={spec.cy - 3}
                  textAnchor="middle"
                  fill={tone.text}
                  fontSize="10.5"
                  fontWeight="600"
                  style={{ pointerEvents: 'none' }}
                >
                  {spec.shortLabel}
                </text>
                <text
                  x={spec.cx}
                  y={spec.cy + 11}
                  textAnchor="middle"
                  fill={tone.text}
                  fontSize="9.5"
                  fontFamily="monospace"
                  opacity={0.9}
                  style={{ pointerEvents: 'none' }}
                >
                  {displayMetric}
                </text>
              </g>
            );
          })}

          {/* Subtle Godavari River Geographic Reference Curve */}
          <path
            d="M 88 214 Q 178 232, 260 250 T 425 270 T 526 292"
            fill="none"
            stroke="#1E1E1C"
            strokeWidth="2"
            strokeDasharray="4 4"
            opacity="0.55"
            style={{ pointerEvents: 'none' }}
          />
          <text
            x="458"
            y="307"
            fill="#1E1E1C"
            fontSize="9"
            fontFamily="monospace"
            opacity="0.75"
            style={{ pointerEvents: 'none' }}
          >
            Godavari Basin
          </text>
        </svg>

        {/* Legend Strip */}
        <div className="mt-2 pt-2 border-t border-[#D4DFDA] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#55544F]">
          <span>Intensity ({metricMode}):</span>
          <div className="flex items-center gap-2">
            {[
              { color: '#E8EFEA', label: 'Low' },
              { color: '#B2CFCB', label: 'Moderate' },
              { color: '#3A3935', label: 'Elevated' },
              { color: '#1E1E1C', label: 'High' },
              { color: '#DC2626', label: 'Hotspot' },
            ].map((step) => (
              <span key={step.label} className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-xs border border-[#DCD9D2]"
                  style={{ backgroundColor: step.color }}
                />
                <span>{step.label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
