import type { Grievance } from '../../../Other_Files/shared/types';
import type { RecurrenceGroup, ReportCitation } from '../../../Other_Files/shared/workflow';
import { protectedCase } from './privacy.ts';
import { canonicalTaluka, isMissingLocationValue } from './taluka.ts';

const windowMs = 180 * 86400000;
const water = new Set(['C003', 'C004']);
const surface = new Set(['C001', 'C002', 'C008']);
const time = (g: Grievance) => Date.parse(g.submitted_at);

function cite(g: Grievance): ReportCitation {
  const repair = g.workflow?.repairedAt;
  return {
    id: g.id,
    date: g.submitted_at,
    category: g.category_id!,
    version: g.case_version,
    repaired: g.status === 'RESOLVED' && repair && Date.parse(repair) >= time(g) ? repair : undefined,
  };
}

// A later report can start a new incident only after a recorded repair. A linked
// ticket from an older incident cannot supply the repair for a newer incident.
function timeline(place: string, sorted: Grievance[]): RecurrenceGroup {
  const start = time(sorted.at(-1)!) - windowMs;
  const episodes: Grievance[] = [];
  const supporting: ReportCitation[] = [];
  const incidentEpisode = new Map<string, number>();
  let repairedAt = Infinity;
  for (const g of sorted) {
    if (time(g) < start) continue;
    const key = g.incident_id ?? g.id;
    const ref = cite(g);
    if (!episodes.length || (!incidentEpisode.has(key) && time(g) > repairedAt)) {
      episodes.push(g);
      repairedAt = Infinity;
    } else {
      supporting.push(ref);
    }
    if (!incidentEpisode.has(key)) incidentEpisode.set(key, episodes.length);
    if (ref.repaired && incidentEpisode.get(key) === episodes.length)
      repairedAt = Math.min(repairedAt, Date.parse(ref.repaired));
  }
  return {
    place,
    reports: episodes.length + supporting.length,
    episodes: episodes.map(cite),
    supporting,
    related: [],
    recurring: episodes.length >= 3,
    decision: episodes.at(-1)?.workflow?.inspection,
  };
}

const pipeHypothesis = 'A damaged pipe could be undermining the road or overloading drains. Check pipe joints, pressure loss and drainage alongside previous repair sites.';

export function recurrence(cases: Grievance[]): RecurrenceGroup[] {
  const areas = new Map<string, Grievance[]>();
  const seen = new Set<string>();
  for (const g of cases) {
    if (!g.category_id || !g.taluka || !g.locality || protectedCase(g) || g.status === 'DRAFT' ||
        !Number.isFinite(time(g)) || seen.has(g.id)) continue;
    const district = canonicalTaluka(g.taluka).toLowerCase();
    const locality = g.locality.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
    if (isMissingLocationValue(district) || isMissingLocationValue(locality)) continue;
    seen.add(g.id);
    const key = `${district} / ${locality}`;
    if (!areas.has(key)) areas.set(key, []);
    areas.get(key)!.push(g);
  }

  const result: RecurrenceGroup[] = [];
  for (const [area, rows] of areas) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
    const categories = new Map<string, Grievance[]>();
    const infrastructure: Grievance[] = [];
    for (const g of rows) {
      const id = g.category_id!;
      if (!categories.has(id)) categories.set(id, []);
      categories.get(id)!.push(g);
      if (water.has(id) || surface.has(id)) infrastructure.push(g);
    }
    let proposed = false;
    for (const [id, items] of categories) {
      if (items.length < 2) continue;
      const group = timeline(`${area} / ${id.toLowerCase()}`, items);
      if (group.reports < 2) continue;
      if (group.recurring) {
        group.hypothesis = 'A recurring service fault may have survived earlier repairs. Inspect the site and check previous work orders for a shared failure.';
        if (water.has(id) || surface.has(id)) {
          proposed = true;
          const other = water.has(id) ? surface : water;
          const end = time(items.at(-1)!);
          group.related = infrastructure.filter((g) => other.has(g.category_id!) && time(g) >= end - windowMs && time(g) <= end).map(cite);
          if (group.related.length) group.hypothesis = pipeHypothesis;
          else if (water.has(id)) group.hypothesis = 'A leaking main or pressure fluctuation could explain the returns. Check pressure and pipe joints at the earlier repair sites.';
        }
      }
      result.push(group);
    }
    // Alternating leak and surface repairs may form a pattern even when neither
    // category has three incidents. Avoid a second proposal for the same returns.
    if (!proposed && infrastructure.length >= 3) {
      const mixed = timeline(`${area} / water, roads & drainage`, infrastructure);
      if (mixed.recurring && mixed.episodes.some((e) => water.has(e.category)) &&
          mixed.episodes.some((e) => surface.has(e.category))) {
        mixed.hypothesis = pipeHypothesis;
        result.push(mixed);
      }
    }
  }
  return result.sort((a, b) => b.episodes.length - a.episodes.length || b.reports - a.reports);
}
