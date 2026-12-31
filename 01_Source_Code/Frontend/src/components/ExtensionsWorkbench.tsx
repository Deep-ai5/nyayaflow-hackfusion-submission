import { useEffect, useState } from 'react';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import { api, ApiHttpError } from '../api/client';
import type { CategoryMaster, DepartmentDirectory, Grievance, NyayaRole } from '../../../Other_Files/shared/types';
import { CaseWork, Patterns, PolicyUpload } from './CaseWork';

type Refresh = () => Promise<void>;
type ClockProps = {
  demoClockHours: number;
  effectiveNow: string;
  canSimulate: boolean;
  onRefreshAll: Refresh;
};
interface ExtensionsWorkbenchProps extends ClockProps {
  selectedGrievance: Grievance | null;
  grievances: Grievance[];
  departments: DepartmentDirectory[];
  categories: CategoryMaster[];
  talukas: string[];
  role?: NyayaRole;
  userId?: string;
  canAdmin: boolean;
  readOnly: boolean;
  onSelectGrievanceId: (id: string) => void;
  onReview: () => void;
  onGrievanceUpdated?: (updated: Grievance) => void;
}

const sections = [
  { id: 'policy', label: 'Live Policy' },
  { id: 'tasks', label: 'Linked Tasks' },
  { id: 'evidence', label: 'Evidence Check' },
  { id: 'hotspots', label: 'Recurring Hotspots' },
  { id: 'escalation', label: 'Escalation & Clock' },
] as const;
type Section = typeof sections[number]['id'];
const card = 'tactile-card p-4 rounded-2xl space-y-3 text-[13px] leading-relaxed min-w-0';
const input = 'tactile-input block w-full min-w-0 px-3 py-2 mt-1 rounded-xl text-[13px] font-normal';
const button = 'tactile-btn-secondary px-3 py-2 rounded-full font-semibold disabled:opacity-50';
const primary = 'tactile-btn-primary px-4 py-2 rounded-full font-semibold disabled:opacity-50';
const time = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function PolicyHistory({ version }: { version: number }) {
  const [history, setHistory] = useState<Awaited<ReturnType<typeof api.getPolicyHistory>>['history']>();
  const [failed, setFailed] = useState(false);
  const [reload, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    api.getPolicyHistory().then(data => {
      if (current) setHistory(data.history.slice().reverse());
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [version, reload]);
  return <details>
    <summary className="cursor-pointer font-semibold">Activation history</summary>
    {failed ? <p role="alert">History unavailable. <button className="underline" onClick={() => retry(n => n + 1)}>Retry</button></p>
      : !history ? <p role="status">Loading history…</p>
      : !history.length ? <p>Only the base policy has been used.</p>
      : history.map(entry => <p className="mt-2" key={entry.version}>
        V{entry.version} · {time(entry.at)} · {entry.cases} cases updated<br />
        <code className="text-xs text-dim">{entry.digest}</code>
      </p>)}
  </details>;
}

function LivePolicy({ categories, selectedGrievance, talukas, readOnly, canAdmin, onRefreshAll }: ExtensionsWorkbenchProps) {
  const [category, selectCategory] = useState(selectedGrievance?.category_id ?? 'C001');
  const [taluka, selectTaluka] = useState(selectedGrievance?.taluka || talukas[0] || 'Nanded');
  const [policy, setPolicy] = useState<Awaited<ReturnType<typeof api.getActivePolicy>>>();
  const [schema, setSchema] = useState<Awaited<ReturnType<typeof api.getPolicySchema>>>();
  const [error, setError] = useState('');
  const [reload, retry] = useState(0);
  const active = categories.find(c => 'fields' in c)?.policy_version ?? 1;
  const id = categories.some(c => c.category_id === category) ? category : categories[0]?.category_id;
  const revision = categories.find(c => c.category_id === id)?.policy_version;
  useEffect(() => {
    let current = true;
    setError('');
    setSchema(undefined);
    Promise.all([api.getActivePolicy(), api.getPolicySchema(id, taluka)])
      .then(([snapshot, rule]) => {
        if (!current) return;
        if (snapshot.version !== rule.version) throw Error('The policy changed. Refresh to review the new rules.');
        setPolicy(snapshot);
        setSchema(rule);
      })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : 'Policy unavailable.'); });
    return () => { current = false; };
  }, [id, taluka, active, revision, reload]);
  return (
    <div className="grid gap-3 @min-[920px]:grid-cols-2 items-start">
      <section className={card}>
        <div>
          <h3 className="text-base font-semibold">Active policy {policy && `· V${policy.version}`}</h3>
          <p className="text-xs text-dim">
            Inspect which department, SLA deadline, proof rule, escalation window, and extra questions apply right now for any category and taluka.
          </p>
        </div>
        {policy && <p className="text-dim tabular-nums">{policy.categories_count} categories · {policy.departments_count} departments · {policy.fields.length} fields · {policy.local_rules_count} local rules</p>}
        <div className="flex flex-wrap gap-2">
          <label className="flex-[2_1_180px] min-w-0 font-medium">Category
            <select value={id ?? ''} onChange={e => selectCategory(e.target.value)} className={input}>
              {categories.map(c => <option key={c.category_id} value={c.category_id}>{c.category_id} · {c.subcategory}</option>)}
            </select>
          </label>
          <label className="flex-[1_1_120px] min-w-0 font-medium">Taluka
            <select value={taluka} className={input} onChange={e => selectTaluka(e.target.value)}>
              {[...new Set([...(policy?.talukas ?? []), ...talukas, taluka])].map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
        </div>
        {error ? <p role="alert" className="text-danger-ink">{error} <button className="underline" onClick={() => retry(n => n + 1)}>Retry</button></p>
          : !schema ? <p role="status">Loading local rules…</p>
          : schema.category_id && <div className="rounded-xl bg-column p-3 space-y-1.5">
            <p className="font-semibold">
              {schema.department_name} ({schema.department_id}) · {schema.sla_days} calendar day{schema.sla_days === 1 ? '' : 's'} SLA
            </p>
            <p>
              <b>Rule source:</b> {schema.local_rule_applied ? `Taluka local override for ${taluka}` : 'District master default'}
              {schema.review ? ' · Officer review required before action' : ' · Routine auto-routing eligible'}
            </p>
            <p>
              <b>Repair proof needed:</b>{' '}
              {schema.evidence_mode === 'before_after'
                ? 'Paired before & after photos (before_after)'
                : schema.evidence_mode === 'officer_note'
                ? 'Officer work note (officer_note)'
                : 'Standard completion note (original)'}
            </p>
            <p>
              <b>Escalation timers:</b>{' '}
              {schema.escalation_hours?.length === 2
                ? `Supervisor gets ${schema.escalation_hours[0]}h, then Senior Officer gets ${schema.escalation_hours[1]}h (then Human Intervention)`
                : '24h Supervisor, then 12h Senior Officer'}
            </p>
            <p>
              <b>Follow-up questions:</b>{' '}
              {schema.fields?.length
                ? schema.fields.map((f: { field_id: string; prompt?: string; type?: string; constraint?: string }) =>
                    `${f.prompt || f.field_id} [${f.field_id}: ${f.type}${f.constraint ? ` ${f.constraint}` : ''}]`
                  ).join(' · ')
                : schema.required_fields.join(', ') || 'None'}
            </p>
          </div>}
        {!canAdmin && <p className="text-dim">An administrator can preview and activate new policies.</p>}
        {canAdmin && policy && <PolicyHistory version={policy.version} />}
      </section>
      {canAdmin && policy && <PolicyUpload presets active={policy.version} readOnly={readOnly}
        refresh={async () => { retry(n => n + 1); await onRefreshAll(); }} />}
    </div>
  );
}

// A clock move can escalate several cases. Only apply an explicit selection,
// so dragging a slider never submits a sequence of competing writes.
export function DemoClock({ demoClockHours, effectiveNow, canSimulate, onRefreshAll }: ClockProps) {
  const [offset, setOffset] = useState(String(demoClockHours));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => setOffset(String(demoClockHours)), [demoClockHours]);
  async function run(hours?: number) {
    if (busy || !canSimulate) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      if (hours === undefined) {
        const r = await api.tickUnifiedClock();
        setMessage(`${r.escalated_count} escalations · ${r.interventions_count} interventions · ${r.reminders_sent} reminders · ${r.silent_flags} follow-ups flagged`);
      } else {
        const r = await api.advanceDemoClock(hours);
        setMessage(`Clock set to +${r.offset_hours}h · ${r.alerts.length} SLA alerts`);
        setOffset(String(r.offset_hours));
      }
      await onRefreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Clock update failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={card} aria-busy={busy}>
      <div>
        <h3 className="font-semibold text-base">{canSimulate ? 'Demo clock' : 'Current time'} · {time(effectiveNow)}</h3>
        <p className="text-xs text-dim">
          {canSimulate ? 'Advance the simulated clock to test reminders and missed deadlines. Simulated events stay internal.'
            : 'Missed deadlines trigger escalation from the duty officer to supervisors. Unanswered reminders leave the case open.'}
        </p>
      </div>
      {canSimulate && <fieldset className="space-y-3 min-w-0" disabled={busy}>
        <p className="text-dim">Set the time offset for all open cases. Moving back won’t undo earlier escalations or reminders.</p>
        <div className="flex flex-wrap gap-1.5">
          {[0, 24, 36, 48, 72, 120].map(h => <button key={h} type="button" aria-pressed={demoClockHours === h}
            className={demoClockHours === h ? primary : button} onClick={() => run(h)}>+{h}h</button>)}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="font-medium">Offset in hours
            <input type="number" min={0} max={8760} step={1} className={`${input} max-w-32`}
              value={offset} onChange={e => setOffset(e.target.value)} />
          </label>
          <button type="button" className={button} onClick={() => run(Number(offset))}
            disabled={!offset || !Number.isInteger(+offset) || +offset < 0 || +offset > 8760}>Set clock</button>
          <button type="button" className={button} onClick={() => run()}>Check deadlines now</button>
        </div>
      </fieldset>}
      {error && <p role="alert" className="text-danger-ink">{error}</p>}
      {(busy || message) && <p role="status">{busy ? 'Checking cases…' : message}</p>}
    </section>
  );
}

function Escalation({ g, readOnly, refresh, onGrievanceUpdated }: {
  g: Grievance;
  readOnly: boolean;
  refresh: Refresh;
  onGrievanceUpdated?: (updated: Grievance) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [optimisticLevel, setOptimisticLevel] = useState<NonNullable<Grievance['workflow']>['level'] | null>(null);
  useEffect(() => {
    setOptimisticLevel(null);
  }, [g]);
  const w = g.workflow!;
  const currentLevel = optimisticLevel ?? w.level;
  const available = g.category_id && g.status !== 'RESOLVED' && !w.confirmation && currentLevel !== 'Human intervention';
  async function escalate() {
    if (busy || readOnly || !available || !reason.trim()) return;
    const prevReason = reason;
    const nextLevel =
      currentLevel === 'Duty'
        ? 'Supervisor'
        : currentLevel === 'Supervisor'
          ? 'Senior'
          : 'Human intervention';
    setOptimisticLevel(nextLevel);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { grievance } = await api.escalateGrievance(g.id, g.case_version, prevReason.trim());
      setOptimisticLevel(null);
      setReason('');
      setMessage(`${g.id} escalated to ${grievance.workflow!.level}.`);
      if (onGrievanceUpdated) onGrievanceUpdated(grievance);
      else await refresh();
    } catch (e) {
      setOptimisticLevel(null);
      setError(
        e instanceof ApiHttpError && e.status === 409
          ? 'Case changed on the server (409 Conflict). Reverted to latest state.'
          : e instanceof Error
            ? e.message
            : 'Escalation failed.'
      );
      if (e instanceof ApiHttpError && e.status === 409) await refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={card} aria-busy={busy}>
      <h3 className="text-base font-semibold">Responsibility · {currentLevel}</h3>
      <p>{w.owner}{w.level !== 'Human intervention' && g.status !== 'RESOLVED' && ` · due ${time(w.deadline)}`}</p>
      {w.waitingSince && <p>Waiting for a citizen reply since {time(w.waitingSince)} · {w.reminders} reminders</p>}
      {w.attention && <p className="text-warn-ink font-semibold">Human attention required</p>}
      {available && !readOnly && <fieldset className="min-w-0 space-y-2" disabled={busy}>
        <label className="font-medium">Reason for escalation
          <textarea rows={2} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} className={input} />
        </label>
        <button type="button" className={primary} disabled={!reason.trim()} onClick={escalate}>Escalate one level</button>
      </fieldset>}
      {!g.category_id && <p>Classify the case in Review &amp; Act first.</p>}
      <details>
        <summary className="font-semibold cursor-pointer">Escalation history</summary>
        {w.events.filter(e => e.actor === 'Accountability').map((e, i) => <p key={i} className="mt-2">{time(e.at)} · {e.reason}</p>)}
        {w.level === 'Duty' && <p>No escalations recorded.</p>}
      </details>
      {error && <p role="alert" className="text-danger-ink">{error}</p>}
      {message && <p role="status" className="text-success-ink">{message}</p>}
    </section>
  );
}

const sectionHelp: Record<Section, string> = {
  policy: 'Update policies, SLAs, taluka local rules, and intake questions live (V2 → V3 → V4) with zero restart and automatic rejection of broken CSVs.',
  tasks: 'Coordinate multiple departments on one complaint (parallel work or blocked dependencies) and automatically stop A → B → A ping-pong transfer loops.',
  evidence: 'Compare complaint, before, and after repair photos for reuse, cropping, or mismatched times/locations. Uncertain evidence asks for more proof instead of accusing anyone.',
  hotspots: 'Separate duplicate reports of a single incident from repeated problems returning months after repairs, and propose a preventive inspection for officer review.',
  escalation: 'Track responsibility across Duty Officer → Supervisor → Senior Officer → Human Intervention on disputes or missed SLA deadlines, plus citizen reply reminders.',
};

export function ExtensionsWorkbench(props: ExtensionsWorkbenchProps) {
  const [section, select] = useState<Section>('policy');
  const { selectedGrievance: g, grievances, departments, role, userId, readOnly, onRefreshAll } = props;
  // The selection can come from a filtered page, an incident or an alert.
  const options = new Map(grievances.map(item => [item.id, item]));
  if (g) options.set(g.id, g);
  const caseSection = section === 'tasks' || section === 'evidence' || section === 'escalation';
  return (
    <div className="space-y-3 min-w-0 [overflow-wrap:anywhere]">
      <AnimatedTabs<Section> items={sections} ariaLabel="Extension tools" size="sm" value={section} onChange={select} />
      <p className="text-xs text-dim px-1">{sectionHelp[section]}</p>
      {section === 'policy' && <LivePolicy {...props} />}
      {section === 'hotspots' && <Patterns readOnly={readOnly} refresh={onRefreshAll}
        revision={[...options.values()].map(item => item.id + item.case_version).join(':')} />}
      {caseSection && <>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="flex-1 min-w-0 basis-60 font-semibold">Active case
            <select aria-label="Select grievance in Extensions Workbench" className={input} value={g?.id ?? ''}
              onChange={e => props.onSelectGrievanceId(e.target.value)}>
              {!g && <option value="" disabled>Select a case…</option>}
              {[...options.values()].map(item => <option key={item.id} value={item.id}>
                {item.id} · {item.taluka} · {item.subcategory_name || 'Unclassified'} · {item.status.replaceAll('_', ' ')}
              </option>)}
            </select>
          </label>
          {g && <button className={button} type="button" onClick={props.onReview}>Review &amp; Act</button>}
        </div>
        {!g ? <p className={card}>Select a case from All Cases to start work.</p>
          : !g.workflow || g.status === 'DRAFT' ? <p className={card}>Field work is unavailable for this report.</p>
          : section === 'escalation' ? <Escalation key={`${g.id}:${g.workflow.assignment}`} g={g} readOnly={readOnly} refresh={onRefreshAll} onGrievanceUpdated={props.onGrievanceUpdated} />
          : <CaseWork key={section} g={g} panel={section} departments={departments} role={role}
              userId={userId} readOnly={readOnly} refresh={onRefreshAll} onGrievanceUpdated={props.onGrievanceUpdated} />}
      </>}
      {section === 'escalation' && <DemoClock {...props} />}
    </div>
  );
}
