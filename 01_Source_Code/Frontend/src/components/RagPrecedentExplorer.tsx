import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Clock,
  PlusCircle,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import { TALUKA_SUGGESTIONS } from '../design/copy';
import type {
  CategoryMaster,
  DepartmentBottleneck,
  RetrievalEngineType,
} from '../../../Other_Files/shared/types';

export interface RagPrecedentExplorerProps {
  initialQuery?: string;
  categoryId?: string | null;
  taluka?: string;
  onInsertActionStep?: (step: string) => void;
}

type ExplorerMode = 'semantic' | 'history';

interface PrecedentRow {
  grievance_id: string;
  category: string;
  taluka: string;
  locality: string;
  similarity_score: number | null;
  p75_resolution_hours: number | null;
  resolution_hours: number | null;
  resolution_text: string;
  citizen_feedback: string;
  data_origin: string;
  status?: string;
}

function computeP75(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.75));
  return Math.round(sorted[idx] * 10) / 10;
}

export const RagPrecedentExplorer: React.FC<RagPrecedentExplorerProps> = ({
  initialQuery = '',
  categoryId = null,
  taluka = '',
  onInsertActionStep,
}) => {
  const [mode, setMode] = useState<ExplorerMode>(
    initialQuery.trim() ? 'semantic' : 'history'
  );
  const [query, setQuery] = useState(initialQuery);
  const [selectedCategory, setSelectedCategory] = useState<string>(categoryId ?? '');
  const [selectedTaluka, setSelectedTaluka] = useState<string>(taluka);

  const [categories, setCategories] = useState<CategoryMaster[]>([]);
  const [bottlenecks, setBottlenecks] = useState<DepartmentBottleneck[]>([]);

  const [rows, setRows] = useState<PrecedentRow[]>([]);
  const [totalHistory, setTotalHistory] = useState<number>(0);
  const [retrievalEngine, setRetrievalEngine] = useState<RetrievalEngineType | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [insertedId, setInsertedId] = useState<string | null>(null);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setSelectedCategory(categoryId ?? '');
  }, [categoryId]);

  useEffect(() => {
    setSelectedTaluka(taluka);
  }, [taluka]);

  useEffect(() => {
    let active = true;
    Promise.allSettled([api.getCategories(), api.getBottlenecksAndHotspots()]).then(
      ([catRes, botRes]) => {
        if (!active) return;
        if (catRes.status === 'fulfilled') {
          setCategories(catRes.value.categories ?? []);
        }
        if (botRes.status === 'fulfilled') {
          setBottlenecks(botRes.value.bottlenecks ?? []);
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const categoryP75Map = useMemo(() => {
    const deptP75 = new Map<string, number>();
    for (const b of bottlenecks) {
      deptP75.set(b.department_id, b.p75_hours);
      deptP75.set(b.department_name.toLowerCase(), b.p75_hours);
    }
    const catMap = new Map<string, number>();
    for (const c of categories) {
      const p75 =
        deptP75.get(c.responsible_department_id) ??
        deptP75.get(c.responsible_department.toLowerCase());
      if (typeof p75 === 'number') {
        catMap.set(c.category_id, p75);
        catMap.set(c.category.toLowerCase(), p75);
      }
    }
    return catMap;
  }, [bottlenecks, categories]);

  const runSearch = useCallback(
    async (targetMode: ExplorerMode) => {
      setLoading(true);
      setError(null);
      try {
        if (targetMode === 'semantic') {
          const effectiveQuery = query.trim();
          if (!effectiveQuery) {
            setRows([]);
            setRetrievalEngine(null);
            setError('Enter a complaint description or keyword to run Semantic RAG Search.');
            return;
          }
          const res = await api.searchPrecedents({
            query: effectiveQuery,
            category_id: selectedCategory || undefined,
            taluka: selectedTaluka || undefined,
            top_k: 8,
          });
          setRetrievalEngine(res.retrieval_engine);
          const mapped: PrecedentRow[] = (res.results ?? [])
            .filter(
              (item) =>
                !selectedTaluka ||
                item.taluka.toLowerCase() === selectedTaluka.toLowerCase()
            )
            .map((item) => ({
              grievance_id: item.grievance_id,
              category: item.category,
              taluka: item.taluka,
              locality: item.locality,
              similarity_score: item.similarity,
              p75_resolution_hours:
                categoryP75Map.get(selectedCategory) ??
                categoryP75Map.get(item.category.toLowerCase()) ??
                null,
              resolution_hours: null,
              resolution_text: item.resolution_summary,
              citizen_feedback: item.citizen_feedback,
              data_origin: item.data_origin,
            }));
          setRows(mapped);
        } else {
          const res = await api.listCaseHistory({
            category_id: selectedCategory || undefined,
            taluka: selectedTaluka || undefined,
            q: query.trim() || undefined,
            limit: 25,
          });
          setTotalHistory(res.total ?? 0);
          setRetrievalEngine(null);
          const items = res.items ?? [];
          const validHours = items
            .map((i) => i.resolution_hours)
            .filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
          const computedCohortP75 = computeP75(validHours);
          const mapped: PrecedentRow[] = items.map((item) => ({
            grievance_id: item.grievance_id,
            category: item.subcategory ? `${item.category} · ${item.subcategory}` : item.category,
            taluka: item.broad_location_taluka,
            locality: item.broad_location_locality,
            similarity_score:
              typeof item.similarity_score === 'number' ? item.similarity_score : null,
            p75_resolution_hours:
              categoryP75Map.get(item.category_id) ?? computedCohortP75,
            resolution_hours: item.resolution_hours,
            resolution_text: item.resolution_text,
            citizen_feedback: item.citizen_feedback,
            data_origin: item.data_origin,
            status: item.status,
          }));
          setRows(mapped);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to retrieve precedent cases.');
      } finally {
        setLoading(false);
      }
    },
    [categoryP75Map, query, selectedCategory, selectedTaluka]
  );

  useEffect(() => {
    if (mode === 'history' || query.trim()) {
      void runSearch(mode);
    }
  }, [mode, selectedCategory, selectedTaluka]); // eslint-disable-line react-hooks/exhaustive-deps

  const cohortP75 = useMemo(() => {
    const rowHours = rows
      .map((r) => r.resolution_hours)
      .filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
    if (rowHours.length > 0) return computeP75(rowHours);
    const p75List = rows
      .map((r) => r.p75_resolution_hours)
      .filter((h): h is number => typeof h === 'number' && Number.isFinite(h));
    return p75List.length > 0 ? p75List[0] : null;
  }, [rows]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(mode);
  };

  const handleInsert = (row: PrecedentRow) => {
    if (!onInsertActionStep) return;
    const step = `[Precedent ${row.grievance_id}] ${row.resolution_text}`;
    onInsertActionStep(step);
    setInsertedId(row.grievance_id);
    window.setTimeout(() => {
      setInsertedId((prev) => (prev === row.grievance_id ? null : prev));
    }, 1800);
  };

  return (
    <section
      aria-label="RAG Precedent & Case History Explorer"
      className="bg-white border border-[#D4DFDA] rounded-xl p-4 space-y-3.5 text-xs text-[#1E1E1C]"
    >
      {/* Header & Mode Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#E5ECE8]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#F1EFEA] border border-[#B2CFCB] flex items-center justify-center text-[#1E1E1C] shrink-0">
            <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-sm text-[#1E1E1C] leading-tight">
              Precedent &amp; Case History Explorer
            </h3>
            <p className="text-[11px] text-[#55544F]">
              {mode === 'semantic'
                ? `Cross-lingual vector search${retrievalEngine ? ` (${retrievalEngine})` : ''}`
                : `Browsing historical corpus (${totalHistory || 800} cases)`}
            </p>
          </div>
        </div>

        <div
          role="group"
          aria-label="Explorer search mode"
          className="inline-flex rounded-full border border-[#D4DFDA] bg-[#F4F3F0] p-0.5"
        >
          <button
            type="button"
            aria-pressed={mode === 'semantic'}
            onClick={() => setMode('semantic')}
            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
              mode === 'semantic'
                ? 'bg-[#1E1E1C] text-white'
                : 'text-[#2C3D3A] hover:text-[#1E1E1C]'
            }`}
          >
            <Sparkles className="w-3 h-3" aria-hidden="true" />
            <span>Semantic RAG Search</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'history'}
            onClick={() => setMode('history')}
            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
              mode === 'history'
                ? 'bg-[#1E1E1C] text-white'
                : 'text-[#2C3D3A] hover:text-[#1E1E1C]'
            }`}
          >
            <BookOpen className="w-3 h-3" aria-hidden="true" />
            <span>800-Case History Browser</span>
          </button>
        </div>
      </div>

      {/* Advisory Banner */}
      <div
        role="note"
        className="flex items-center justify-between gap-2 rounded-xl border border-[#B2CFCB] bg-[#F1EFEA] px-3 py-2 text-[11px] text-[#1E1E1C]"
      >
        <div className="flex items-center gap-2 font-semibold">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Supporting Recommendation, Not Policy</span>
        </div>
        {cohortP75 !== null && (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#145F57] shrink-0">
            <Clock className="w-3 h-3" aria-hidden="true" />
            p75_resolution_hours: {cohortP75}h
          </span>
        )}
      </div>

      {/* Search & Filters */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        <div className="sm:col-span-5 relative">
          <Search
            className="w-3.5 h-3.5 text-[#55544F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === 'semantic'
                ? 'Search civic issue in EN / HI / MR…'
                : 'Filter history by keyword…'
            }
            aria-label="Search historical grievances"
            className="w-full rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] pl-8 pr-3 py-2 text-xs text-[#1E1E1C] placeholder:text-[#647874] focus:outline-none focus:border-[#1E1E1C]"
          />
        </div>

        <div className="sm:col-span-3">
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            aria-label="Filter by category"
            className="w-full rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] px-2.5 py-2 text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.category_id} value={c.category_id}>
                {c.category_id} · {c.subcategory}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2">
          <select
            value={selectedTaluka}
            onChange={(e) => setSelectedTaluka(e.target.value)}
            aria-label="Filter by taluka"
            className="w-full rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] px-2.5 py-2 text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
          >
            <option value="">All Talukas</option>
            {TALUKA_SUGGESTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="w-full h-full rounded-xl bg-[#1E1E1C] hover:bg-[#145F57] text-white font-semibold px-3 py-2 text-xs disabled:opacity-50 transition-colors"
          >
            {loading ? 'Searching…' : 'Search'}
          </button>
        </div>
      </form>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[#F3C4B7] bg-[#FBE7E1] px-3 py-2 text-[11px] text-[#B23A1E]"
        >
          {error}
        </p>
      )}

      {/* Results */}
      {loading && rows.length === 0 ? (
        <div className="rounded-xl border border-[#E5ECE8] bg-[#F4F3F0] p-4 text-center text-[#55544F]">
          Retrieving historical precedents…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#D4DFDA] bg-[#FBFCFA] p-4 text-center text-[#55544F]">
          No matching historical cases found for the current query and filters.
        </div>
      ) : (
        <ul className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
          {rows.map((item) => (
            <li
              key={item.grievance_id}
              className="rounded-xl border border-[#D4DFDA] bg-[#FBFCFA] p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-semibold text-[#1E1E1C]">
                    {item.grievance_id}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-[#D4DFDA] text-[10px] font-medium text-[#2C3D3A]">
                    {item.category}
                  </span>
                  <span className="text-[11px] text-[#55544F]">
                    {item.taluka} · {item.locality}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {item.similarity_score !== null && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F1EFEA] border border-[#B2CFCB] font-mono text-[10px] font-semibold text-[#1E1E1C]">
                      similarity_score: {(item.similarity_score * 100).toFixed(1)}%
                    </span>
                  )}
                  {item.p75_resolution_hours !== null && (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-[#D4DFDA] font-mono text-[10px] text-[#145F57]">
                      P75 {item.p75_resolution_hours}h
                    </span>
                  )}
                  {item.resolution_hours !== null && (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-[#D4DFDA] font-mono text-[10px] text-[#55544F]">
                      Actual {item.resolution_hours}h
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-[#1E1E1C]">Resolution Summary</div>
                <p className="text-xs text-[#1E1E1C] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {item.resolution_text}
                </p>
              </div>

              {item.citizen_feedback && (
                <div className="rounded-lg border border-[#E5ECE8] bg-white px-2.5 py-1.5 text-[11px] text-[#2C3D3A]">
                  <strong className="text-[#145F57]">Citizen Feedback: </strong>
                  <span>{item.citizen_feedback}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span className="text-[10px] font-mono text-[#647874]">
                  {item.data_origin}
                  {item.status ? ` · ${item.status}` : ''}
                </span>

                {onInsertActionStep && (
                  <button
                    type="button"
                    onClick={() => handleInsert(item)}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#1E1E1C] hover:bg-[#145F57] text-white text-[11px] font-medium transition-colors"
                  >
                    <PlusCircle className="w-3 h-3" aria-hidden="true" />
                    <span>
                      {insertedId === item.grievance_id ? 'Inserted!' : 'Use in Action Plan'}
                    </span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
