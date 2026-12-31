import { L } from '../design/copy';
import { caseHistory } from '../../../Other_Files/shared/caseHistory';
import type { Grievance, LanguageCode } from '../../../Other_Files/shared/types';

const labels = {
  history: { en: 'Ticket history', hi: 'टिकट का इतिहास', mr: 'तिकिटाचा इतिहास' },
  filed: { en: 'Complaint submitted', hi: 'शिकायत दर्ज हुई', mr: 'तक्रार नोंदवली' },
  closed: { en: 'Ticket closed', hi: 'टिकट बंद हुआ', mr: 'तिकीट बंद केले' },
  reopened: { en: 'Ticket reopened', hi: 'टिकट फिर से खुला', mr: 'तिकीट पुन्हा उघडले' },
};

// Workflow reasons can include private free text. Only show known milestones and dates.
export function CitizenRepairHistory({ g, lang }: { g: Grievance; lang: LanguageCode }) {
  if (g.status === 'DRAFT' || !Number.isSafeInteger(g.case_version) || g.case_version < 1) return null;
  const rows = [{ at: g.submitted_at, action: 'filed' as const }, ...caseHistory(g)];
  const format = new Intl.DateTimeFormat(`${lang}-IN`, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section lang={lang} className="rounded-xl border border-[#D4DFDA] bg-[#F4F3F0] p-3 text-xs text-[#1E1E1C]">
      <h4 className="font-semibold">{L(lang, labels.history)}</h4>
      <ol className="mt-1 max-h-44 overflow-y-auto divide-y divide-[#D4DFDA]">
        {rows.reverse().map(({ at, action }, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 first:font-semibold">
            <span>{L(lang, labels[action])}</span>
            {at && Number.isFinite(Date.parse(at)) && (
              <time className="text-[#55544F] font-normal tabular-nums" dateTime={at}>{format.format(new Date(at))}</time>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
