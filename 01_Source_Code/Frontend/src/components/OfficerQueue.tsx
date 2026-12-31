import { useEffect, useState } from 'react';
import { api, type GrievancePage } from '../api/client';

const initialQuery = { priority: 'ALL', taluka: 'ALL', status: 'ALL', followup: false, q: '', offset: 0 };
type Query = typeof initialQuery;

export function useOfficerQueue(firstPage: GrievancePage) {
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<{ query: Query; page?: GrievancePage; error?: string }>();
  const filtered =
    !!query.q.trim() ||
    query.status !== 'ALL' ||
    query.priority !== 'ALL' ||
    query.taluka !== 'ALL' ||
    query.followup;
  const useFirst = !filtered && !query.offset;

  // Each live refresh supplies a new first page. Refresh the active search as
  // well, without resetting the filters or accepting a late, superseded query.
  useEffect(() => {
    if (useFirst) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const page = await api.listGrievances({ ...query, limit: firstPage.limit });
        if (!current) return;
        if (page.offset && !page.items.length) {
          setQuery({ ...query, offset: Math.max(0, Math.ceil(page.total / page.limit) - 1) * page.limit });
          return;
        }
        setResult({ query, page });
      } catch (error) {
        if (current) setResult({ query, error: error instanceof Error ? error.message : 'Queue unavailable.' });
      }
    }, query.q.trim() ? 220 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [firstPage, query, useFirst]);

  return {
    query, filtered,
    page: useFirst ? firstPage : result?.query === query ? result.page : undefined,
    error: !useFirst && result?.query === query ? result.error : undefined,
    filter: (values: Partial<Query>) => setQuery(prev => ({ ...prev, ...values, offset: 0 })),
    clear: () => setQuery(initialQuery),
    goTo: (offset: number) => setQuery(prev => ({ ...prev, offset })),
  };
}

export function QueuePages({ page, goTo }: { page: GrievancePage; goTo: (offset: number) => void }) {
  if (page.total <= page.limit) return null;
  const pages = Math.ceil(page.total / page.limit);
  const current = Math.floor(page.offset / page.limit) + 1;
  const button = 'tactile-btn-secondary rounded-full px-3 py-2 disabled:opacity-50';
  return (
    <nav aria-label="Case pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#55544F]">
      <button type="button" className={button} disabled={!page.offset} onClick={() => goTo(page.offset - page.limit)}>Previous</button>
      <label className="inline-flex items-center gap-2 tabular-nums">
        Page
        <select aria-label="Case page" className="tactile-input rounded-full px-2 py-1.5" value={current}
          onChange={e => goTo((Number(e.target.value) - 1) * page.limit)}>
          {Array.from({ length: pages }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select>
        of {pages}
      </label>
      <button type="button" className={button} disabled={!page.has_more} onClick={() => goTo(page.offset + page.limit)}>Next</button>
    </nav>
  );
}
