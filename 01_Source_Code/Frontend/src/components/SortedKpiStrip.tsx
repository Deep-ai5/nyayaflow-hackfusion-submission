import React from 'react';
import type { DepartmentBottleneck } from '../../../Other_Files/shared/types';

export interface SortedKpiTileProps {
  label: string;
  value: string | number;
  sub: string;
  look?: 'plain' | 'dark' | 'note';
}

export const SortedKpiTile: React.FC<SortedKpiTileProps> = ({
  label,
  value,
  sub,
  look = 'plain',
}) => {
  const surfaceCls =
    look === 'dark'
      ? 'bg-[#1E1E1C] text-white'
      : look === 'note'
      ? 'bg-[#F7D36B] text-[#1E1E1C]'
      : 'bg-white text-[#1E1E1C]';

  const subCls =
    look === 'dark'
      ? 'font-semibold text-[#F2A93B]'
      : look === 'note'
      ? 'font-medium text-[#4D4218]'
      : 'text-[#55544F]';

  return (
    <section
      aria-label={label}
      className={`rounded-3xl p-3.5 @min-[640px]:p-5 flex flex-col gap-1.5 min-w-0 ${surfaceCls}`}
      style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
    >
      <h3 className="text-[13px] font-medium leading-tight opacity-90">{label}</h3>
      <div className="text-[36px] @min-[640px]:text-[42px] leading-none font-normal tracking-[-0.03em] tabular-nums">
        {value}
      </div>
      <p className={`mt-auto pt-1 text-[12px] leading-snug ${subCls}`}>{sub}</p>
    </section>
  );
};

interface DepartmentSlaChartProps {
  bottlenecks: DepartmentBottleneck[];
}

/**
 * Hand-rolled SVG pill-topped bar chart (Sorted UI recipes §8)
 * rendered directly from live GET /api/v1/intelligence/bottlenecks data.
 */
export const DepartmentSlaChart: React.FC<DepartmentSlaChartProps> = ({ bottlenecks }) => {
  const rows = bottlenecks.filter(r => r.p75_hours > 0 || r.active_open_cases > 0).slice(0, 6);
  if (!rows.length) {
    return (
      <div
        className="rounded-3xl bg-white p-5 text-[13px] text-[#55544F]"
        style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
      >
        No department turnaround data available yet.
      </div>
    );
  }

  const maxHours = Math.max(
    48,
    ...rows.map((r) => Math.max(r.p75_hours || 0, r.sla_hours || 0))
  );
  const chartHeight = 128;
  const baselineY = 148;
  const viewW = Math.max(420, rows.length * 86 + 56);
  const slotW = (viewW - 56) / rows.length;

  const barColor = (risk: DepartmentBottleneck['risk_level']) =>
    risk === 'HIGH' ? '#E0564E' : risk === 'MODERATE' ? '#F2A93B' : '#2EA56A';

  return (
    <div
      className="min-w-0 rounded-3xl bg-column p-3.5 space-y-2"
      style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1E1E1C]">
            Department turnaround (P75 vs SLA)
          </h3>
          <p className="text-[12px] text-[#55544F]">
            Colored bars show the time to resolve 75% of past cases. Gray bars show the target.
          </p>
        </div>
        <span className="inline-flex h-6 items-center rounded-full bg-[#F4F3F0] px-2.5 text-[11.5px] font-semibold text-[#55544F]">
          Hours
        </span>
      </div>

      <svg
        viewBox={`0 0 ${viewW} 182`}
        className="w-full h-auto max-h-52"
        role="img"
        aria-label="Department P75 resolution hours compared to SLA target"
      >
        {[0.25, 0.5, 0.75, 1].map((frac) => {
          const val = Math.round(maxHours * frac);
          const y = baselineY - frac * chartHeight;
          return (
            <g key={frac}>
              <line
                x1="36"
                y1={y}
                x2={viewW - 12}
                y2={y}
                stroke="#E3E1DB"
                strokeDasharray="3 4"
              />
              <text
                x="30"
                y={y + 4}
                textAnchor="end"
                fill="#5F5E5A"
                fontSize="10.5"
                fontFamily="Urbanist, sans-serif"
              >
                {val}
              </text>
            </g>
          );
        })}
        <line x1="36" y1={baselineY} x2={viewW - 12} y2={baselineY} stroke="#DCD9D2" />

        {rows.map((r, i) => {
          const x = 40 + (i + 0.5) * slotW;
          const p75H = (r.p75_hours / maxHours) * chartHeight;
          const slaH = (r.sla_hours / maxHours) * chartHeight;
          const firstWord = r.department_name.split(' ')[0];
          const shortName = firstWord.length > 14 ? `${firstWord.slice(0, 13)}…` : firstWord;
          const fill = barColor(r.risk_level);
          return (
            <g key={r.department_id}>
              <rect
                x={x + 1}
                y={baselineY - slaH}
                width="18"
                height={slaH}
                rx="9"
                fill="#C9C6BE"
              >
                <title>{`${r.department_name} SLA target: ${r.sla_hours}h`}</title>
              </rect>
              <rect
                x={x - 19}
                y={baselineY - p75H}
                width="18"
                height={p75H}
                rx="9"
                fill={fill}
              >
                <title>{`${r.department_name}: P75 ${Math.round(r.p75_hours)}h vs SLA ${r.sla_hours}h (${r.risk_level})`}</title>
              </rect>
              <text
                x={x}
                y={baselineY - Math.max(p75H, slaH) - 6}
                textAnchor="middle"
                fill="#1E1E1C"
                fontSize="10.5"
                fontWeight="600"
                fontFamily="Urbanist, sans-serif"
              >
                {r.p75_hours > 0 ? `${Math.round(r.p75_hours)}h` : '—'}
              </text>
              <text
                x={x}
                y={baselineY + 18}
                textAnchor="middle"
                fill="#55544F"
                fontSize="11"
                fontWeight="500"
                fontFamily="Urbanist, sans-serif"
              >
                <title>{r.department_name}</title>
                {shortName}
              </text>
            </g>
          );
        })}
      </svg>

      <details className="pt-1">
        <summary className="cursor-pointer text-[12px] font-medium text-[#55544F] hover:text-[#1E1E1C]">
          View as table
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[12px] border-collapse">
            <thead>
              <tr className="border-b border-[#E3E1DB] text-[#55544F]">
                <th className="py-1.5 text-left font-semibold">Department</th>
                <th className="py-1.5 text-right font-semibold">Open</th>
                <th className="py-1.5 text-right font-semibold">P75</th>
                <th className="py-1.5 text-right font-semibold">SLA</th>
                <th className="py-1.5 text-right font-semibold">Risk</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.department_id} className="border-b border-[#E3E1DB]/60 last:border-b-0">
                  <td className="py-1.5 font-medium text-[#1E1E1C]">{r.department_name}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.active_open_cases}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.p75_hours > 0 ? `${Math.round(r.p75_hours)}h` : '—'}</td>
                  <td className="py-1.5 text-right tabular-nums text-[#55544F]">{r.sla_hours > 0 ? `${r.sla_hours}h` : '—'}</td>
                  <td className="py-1.5 text-right font-semibold">{r.risk_level}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
};
