import { useRef, useState } from 'react';
import { api } from '../api/client';
import type { Grievance } from '../../../Other_Files/shared/types';
import type { CitizenTimeline } from './CitizenRepairDraft';

// A reference can belong to a case outside the first page of the citizen feed.
// Keep its decision controls and history in the same card as any other case.
export function useCitizenTracker() {
  const [timelineView, setTimelineView] = useState<CitizenTimeline | null>(null);
  const [detail, setDetail] = useState<Grievance | null>(null);
  const request = useRef(0);

  async function lookup(id: string) {
    const current = ++request.current;
    const [timeline, result] = await Promise.all([
      api.getGrievanceTimeline(encodeURIComponent(id)),
      api.getGrievance(id).catch(() => null),
    ]).catch((err) => {
      if (current !== request.current) return [null, null] as const;
      throw err;
    });
    if (!timeline || current !== request.current) return null;
    setTimelineView(timeline);
    setDetail(result?.grievance ?? null);
    return timeline;
  }

  function clearLookup() {
    request.current++;
    setTimelineView(null);
    setDetail(null);
  }

  function trackedRows(rows: Grievance[]) {
    const id = timelineView?.grievance_id;
    if (!id) return rows;
    const fromFeed = rows.find((g) => g.id === id);
    const current = detail?.id === id && (!fromFeed || detail.case_version > fromFeed.case_version)
      ? detail : fromFeed;
    return current ? [current, ...rows.filter((g) => g.id !== id)] : rows;
  }

  function updateDetail(updated: Grievance) {
    setDetail((old) => old?.id === updated.id && old.case_version <= updated.case_version ? updated : old);
  }

  async function refreshTracked(refreshFeed: () => Promise<void>) {
    await Promise.allSettled([
      refreshFeed(),
      detail && api.getGrievance(detail.id).then(({ grievance }) => updateDetail(grievance)),
    ]);
  }

  return { timelineView, setTimelineView, lookup, clearLookup, trackedRows, updateDetail, refreshTracked };
}
