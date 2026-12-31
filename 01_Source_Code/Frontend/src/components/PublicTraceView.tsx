import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, FileCheck2, GitBranch, Link2, LockKeyhole, RefreshCw, Search, Waypoints } from 'lucide-react';
import { api } from '../api/client';
import { progressLabels, publicStatusLabels, type caseJourney, type ProgressStep } from '../../../Other_Files/shared/caseProgress';
import type { CaseChange } from '../../../Other_Files/shared/caseHistory';
import { buildPublicTraceUrl, DEFAULT_PUBLIC_ORIGIN, publicLangfuseUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl';
import { usePublicTraceLinks } from './usePublicTraceLinks';
import type { AgentSpan, ExternalPlatformExportStatus, RetrievalEngineType } from '../../../Other_Files/shared/types';
import { ExpectedPipelineView } from './ExpectedPipelineView';
import { describeRuleId } from '../utils/reasoningChainMapper';

interface Props {
  traceId: string | null;
  onSelectTrace: (id: string | null) => void;
}

type Directory = Awaited<ReturnType<typeof api.listPublicTraces>>;
type Trace = Awaited<ReturnType<typeof api.getSanitizedTrace>> & {
  decision_evidence_record: {
    grievance_id: string;
    status: string;
    submitted_at: string;
    category_name?: string;
    subcategory_name?: string;
    department_name?: string;
    coarse_location: string;
    confidence: number;
    priority_band: string;
    sentiment: string;
    policy_decision: string;
    policy_rule_id: string;
    retrieval_engine?: RetrievalEngineType;
    retrieved_evidence_ids?: string[];
    spans: AgentSpan[];
    injection_blocked?: boolean;
    journey?: ReturnType<typeof caseJourney>;
    lifecycle?: CaseChange[];
  } | null;
};

function Status({ status, step }: { status: string; step?: ProgressStep }) {
  const label = status === 'REOPENED_DISPUTE' || status === 'RESOLVED' || !step
    ? publicStatusLabels[status] ?? status.toLowerCase().replaceAll('_', ' ') : progressLabels[step];
  const tone = status === 'RESOLVED' ? 'bg-success-tint text-success-ink'
    : status === 'REOPENED_DISPUTE' ? 'bg-orange-100 text-orange-900' : 'bg-column text-foreground';
  return <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${tone}`}>
    <span aria-hidden className="size-1.5 rounded-full bg-current" />{label}
  </span>;
}

const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
function DateLabel({ at }: { at: string }) {
  if (!Number.isFinite(Date.parse(at))) return null;
  return <time className="text-sm text-dim" dateTime={at}>{when.format(new Date(at))} IST</time>;
}

const auditLabels: Record<string, string> = {
  WORK_ORDER_DISPATCHED: 'Work order sent', IN_PROGRESS: 'Work started',
  TASK_COMPLETED: 'Field task completed', PHOTOS_COMPARED: 'Repair photos checked',
  EVIDENCE_ACCEPTED: 'Evidence accepted', AWAITING_CITIZEN_CONFIRMATION: 'Citizen confirmation requested',
  INDEPENDENT_REVIEW_REQUIRED: 'Independent review requested', FOLLOWUP_RECEIVED: 'Follow-up received',
};

function CaseUpdates({ trace }: { trace: Trace }) {
  const record = trace.decision_evidence_record!;
  const updates = [
    { at: record.submitted_at, label: 'Complaint received' },
    ...trace.audit_records.filter(log => Object.hasOwn(auditLabels, log.result))
      .map(log => ({ at: log.timestamp, label: auditLabels[log.result] })),
    ...(record.lifecycle ?? []).map(event => ({ at: event.at, label: event.action === 'closed' ? 'Ticket closed' : 'Ticket reopened' })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (
    <section className="border-t border-border pt-5">
      <h3 className="text-base font-semibold mb-4">Case history</h3>
      <ol>
        {updates.map(({ at, label }, index) => (
          <li key={`${at}-${index}`} className="relative flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pl-6 pb-4 last:pb-0 text-sm before:absolute before:top-2 before:bottom-[-0.5rem] before:left-1 before:w-px before:bg-border last:before:hidden">
            <span aria-hidden className={`absolute top-1.5 left-0 size-[9px] rounded-full ${index === updates.length - 1 ? 'bg-foreground' : 'bg-stone-300'}`} />
            <span>{label}</span><DateLabel at={at} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function CopyLink({ url, label }: { url: string; label: string }) {
  const [state, setState] = useState<'ready' | 'copied' | 'manual'>('ready');
  useEffect(() => {
    if (state !== 'copied') return;
    const id = window.setTimeout(() => setState('ready'), 2000);
    return () => window.clearTimeout(id);
  }, [state]);
  if (state === 'manual') return <input aria-label="Copy this public link" className="tactile-input w-full p-2 text-xs" readOnly value={url} autoFocus onFocus={e => e.target.select()} />;
  return <button type="button" className="tactile-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm" onClick={async () => {
    try { await navigator.clipboard.writeText(url); setState('copied'); }
    catch { setState('manual'); }
  }}>
    {state === 'copied' ? <Check size={16} /> : <Link2 size={16} />}
    <span aria-live="polite">{state === 'copied' ? 'Link copied' : label}</span>
  </button>;
}

function PublicLinks({ trace, url }: { trace: Trace; url: string | null | undefined }) {
  const links = trace.external_traces;
  const availability = (provider?: ExternalPlatformExportStatus) => {
    if (provider?.status === 'EXPORTED') return 'Exported · public access unverified';
    if (provider?.status === 'PENDING') return 'Export pending';
    if (provider?.status === 'ERROR') return 'Export unavailable';
    return 'No public run';
  };
  const sources = [
    { name: 'Public audit page', href: url, icon: FileCheck2, provider: undefined },
    { name: 'LangGraph (LangSmith)', href: publicLangsmithUrl(links?.langsmith?.trace_url), icon: GitBranch, provider: links?.langsmith },
    { name: 'Langfuse', href: publicLangfuseUrl(links?.langfuse?.trace_url), icon: Waypoints, provider: links?.langfuse },
  ];
  return <section aria-label="Public proof and live trace links" className="border-t border-border pt-5">
    <div className="flex flex-wrap items-baseline justify-between gap-1">
      <h3 className="font-semibold">Public proof &amp; live traces</h3>
      <span className="text-xs text-dim">No sign-in needed</span>
    </div>
    <div className="mt-3 grid sm:grid-cols-3 gap-2">
      {sources.map(({ name, href, icon: Icon, provider }) => {
        const content = <>
          <Icon size={18} aria-hidden className="shrink-0" />
          <span className="flex-1 min-w-0"><span className="block font-medium">{name}</span>
            <span className={`text-xs ${href ? 'text-success-ink' : 'text-dim'}`}>{href ? (provider ? 'Exported · public' : new URL(href).hostname)
              : Icon === FileCheck2 ? (url === undefined ? 'Checking access…' : 'Public page unavailable') : availability(provider)}</span>
          </span>
          {href && <ArrowUpRight size={15} aria-hidden className="shrink-0" />}
        </>;
        const style = 'flex gap-2 items-center rounded-xl text-[13px] px-3 py-3';
        return href ? <a key={name} href={href} title={href} target="_blank" rel="noopener noreferrer" className={`${style} border border-border hover:bg-column hover:border-foreground`}>{content}</a>
          : <div key={name} className={`${style} bg-column text-dim`}>{content}</div>;
      })}
    </div>
  </section>;
}

function AgentTree({ spans }: { spans: AgentSpan[] }) {
  const mode = spans.flatMap(s => s.tool_calls ?? []).find(c => c.tool_name === 'evaluate_policy_gate')?.args.autonomy_mode;
  const policyVersion = spans.flatMap(s => s.tool_calls ?? []).find(c => c.tool_name === 'get_category_rules')?.result_payload?.policy_version;
  return <details className="group/tree border-t border-border pt-4">
    <summary className="flex items-center gap-2 cursor-pointer py-1 font-semibold text-sm">
      <ChevronRight size={16} className="group-open/tree:rotate-90" />Agent hand-offs &amp; tool calls
      <span className="ml-auto text-dim text-xs font-normal">{spans.length} spans</span>
    </summary>
    <p className="mt-2 text-xs text-dim">Policy source: Category Master{typeof policyVersion === 'number' && ` v${policyVersion}`}{typeof mode === 'string' && ` · ${mode} mode`}</p>
    <ol className="mt-3 ml-2 border-l border-border text-sm">
      {spans.map((span, index) => <li key={span.span_id} className="relative pl-5 py-2 before:absolute before:left-0 before:top-5 before:w-3 before:h-px before:bg-border">
        <details className="group/span">
          <summary className="flex flex-wrap items-center gap-2 cursor-pointer">
            <span className="font-semibold">{index + 1}. {span.agent_name}</span>
            <span className="text-xs text-dim tabular-nums">{span.status} · {span.latency_ms} ms</span>
            <ChevronRight size={14} className="ml-auto group-open/span:rotate-90" />
          </summary>
          {!span.tool_calls?.length && <p className="mt-2 text-dim">{span.summary}</p>}
          {span.tool_calls?.map(call => <div key={call.tool_call_id} className="bg-column rounded-xl mt-3 p-3 text-xs space-y-2">
            <div className="flex flex-wrap gap-2 justify-between"><code className="font-semibold">{call.tool_name}()</code><span>{call.tool_mode} · {call.duration_ms} ms</span></div>
            <p>{call.result_summary}</p>
            <p className="text-dim">{describeRuleId(call.rule_id)}</p>
            <p className="font-mono">{call.policy_decision} · {call.rule_id}</p>
            <div className="grid sm:grid-cols-2 gap-2">
              {Object.entries({ Arguments: call.args, Output: call.result_payload }).map(([label, data]) => data && Object.keys(data).length > 0 && <div key={label} className="min-w-0">
                <strong>{label}</strong><pre className="mt-1 text-[11px] whitespace-pre-wrap">{JSON.stringify(data, null, 2)}</pre>
              </div>)}
            </div>
          </div>)}
        </details>
      </li>)}
    </ol>
  </details>;
}

function DecisionProof({ trace }: { trace: Trace }) {
  const record = trace.decision_evidence_record!;
  const ids = record.retrieved_evidence_ids ?? [];
  return <>
    {!!trace.expected_pipeline?.length && <section aria-label="AI decision proof" className="border-t border-border pt-5">
      <ExpectedPipelineView publicProof traceId={trace.trace_id} stages={trace.expected_pipeline} retrievalEngine={record.retrieval_engine} />
      {!!ids.length && <div className="mt-4 text-sm">
        <h4 className="font-semibold">Historical evidence</h4>
        <p className="mt-1 text-xs text-dim">These references inform the assessment. Policy rules govern the decision.</p>
        <ul className="mt-2 flex flex-wrap gap-2">{ids.map(id => <li key={id} className="font-mono text-xs rounded-lg px-2 py-1 bg-column">{id}</li>)}</ul>
      </div>}
    </section>}
    {!!record.spans?.length && <AgentTree spans={record.spans} />}
    <details className="group/ledger border-t border-border pt-4">
      <summary className="flex items-center gap-2 cursor-pointer py-1 font-semibold text-sm">
        <ChevronRight size={16} className="group-open/ledger:rotate-90" />Audit ledger
        <span className="ml-auto text-xs text-dim font-normal">{trace.audit_records.length} {trace.audit_records.length === 1 ? 'entry' : 'entries'}</span>
      </summary>
      {!trace.audit_records.length && <p className="mt-3 text-sm text-dim">No public audit entries recorded.</p>}
      <ol className="divide-y divide-border">{trace.audit_records.map(log => <li key={log.log_id} className="py-3 space-y-1 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3"><strong>{log.operation.replaceAll('_', ' ')}</strong><DateLabel at={log.timestamp} /></div>
        <p className="text-xs text-dim">{log.log_id} · {log.actor} · Policy v{log.policy_version}</p>
        <p>{describeRuleId(log.rule_id)}</p>
        <p className="font-mono text-xs">{log.policy_decision} · {log.rule_id}{log.result !== log.policy_decision && ` · ${log.result}`}</p>
      </li>)}</ol>
    </details>
  </>;
}

function TraceDetail({ traceId, onSelectTrace }: Props & { traceId: string }) {
  const [trace, setTrace] = useState<Trace | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let stopped = false, running = false;
    let timer: number | undefined;
    async function load() {
      if (stopped || running) return;
      window.clearTimeout(timer);
      running = true;
      try {
        const data = await api.getSanitizedTrace(traceId) as Trace;
        if (stopped) return;
        if (data.trace_id !== traceId || !data.decision_evidence_record) throw Error('Trace not found.');
        setTrace(data);
        setError('');
        // Keep a visible trace current if the reporter reopens it from another device.
        timer = window.setTimeout(resume, data.decision_evidence_record.status === 'RESOLVED' ? 10000 : 5000);
      } catch (err) {
        if (stopped) return;
        setError(err instanceof Error ? err.message : 'Unable to load this trace.');
        timer = window.setTimeout(resume, 30000);
      } finally {
        running = false;
        if (!stopped) setBusy(false);
      }
    }
    function resume() { if (!document.hidden) void load(); }
    void load();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [traceId, refresh]);

  const record = trace?.decision_evidence_record;
  const urgency = trace?.expected_pipeline?.find(s => s.stage_key === 'intake')?.outputs_preview.urgency;
  const protectedCase = trace?.privacy_mode === 'PROTECTED' || trace?.citizen_identity_status === 'WITHHELD';
  const candidate = buildPublicTraceUrl(traceId, { explicitPublicUrl: trace?.observability?.public_app_url });
  const onPublicSite = window.location.origin === DEFAULT_PUBLIC_ORIGIN && new URL(candidate).origin === DEFAULT_PUBLIC_ORIGIN;
  const blocked = !record || protectedCase || !!record.injection_blocked;
  const links = usePublicTraceLinks(traceId, blocked || onPublicSite, refresh);
  const publicUrl = onPublicSite ? candidate : links?.url;
  const smith = publicLangsmithUrl(trace?.external_traces?.langsmith?.trace_url);
  const fuse = publicLangfuseUrl(trace?.external_traces?.langfuse?.trace_url);
  const share = publicUrl === null ? smith || fuse : publicUrl;
  const closed = record?.status === 'RESOLVED';
  return <section aria-label="Public case details" className="mx-auto max-w-3xl pb-12">
    <div className="tactile-panel overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 sm:px-8 py-4">
        <button type="button" onClick={() => onSelectTrace(null)} className="inline-flex items-center gap-2 py-2 text-sm font-medium hover:underline"><ArrowLeft size={16} />All traces</button>
        {share && !blocked && <CopyLink key={share} url={share}
          label={publicUrl ? 'Copy public link' : smith ? 'Copy LangSmith link' : 'Copy Langfuse link'} />}
      </header>
      <div className="p-5 sm:p-8 space-y-6 [overflow-wrap:anywhere]">
        {error && <p role="alert" className="text-sm text-amber-900">{trace ? 'Couldn’t refresh. Showing the last update.' : error}</p>}
        {!trace && busy && <p role="status">Loading case…</p>}
        {trace && record && <>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl sm:text-2xl font-semibold">{record.grievance_id}</h2>
              <Status status={record.status} step={!protectedCase ? record.journey?.step : undefined} />
            </div>
            {!protectedCase && <>
              <p className="mt-1 text-dim text-sm">{[record.subcategory_name || record.category_name, record.department_name].filter(Boolean).join(' · ')}</p>
              {record.journey && <p role="status" data-step={record.journey.step} data-version={record.journey.version} className="mt-4 text-base">{record.journey.detail}</p>}
              <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                <div><dt className="text-xs text-dim">Area</dt><dd className="mt-1 font-medium">{record.coarse_location}</dd></div>
                <div><dt className="text-xs text-dim">Safety gate</dt><dd className="mt-1 font-medium">{record.policy_decision}<code className="block mt-0.5 text-[11px] text-dim">{record.policy_rule_id}</code></dd></div>
                <div><dt className="text-xs text-dim">Confidence &amp; priority</dt><dd className="mt-1 font-medium">{Math.round(record.confidence * 100)}% · {record.priority_band}<span className="block mt-0.5 text-xs text-dim">{typeof urgency === 'string' && `${urgency} urgency · `}{record.sentiment}</span></dd></div>
              </dl>
            </>}
          </div>
          {protectedCase ? <>
            <div className="flex flex-wrap items-baseline justify-between gap-1 text-sm"><span>Complaint received</span><DateLabel at={record.submitted_at} /></div>
            <div className="flex gap-3 bg-column p-4 rounded-2xl text-sm">
              <LockKeyhole size={18} className="shrink-0 mt-0.5" />
              <div><h3 className="font-semibold">Protected case</h3><p className="mt-1 text-dim">The complaint and its history are private. If you filed it, sign in to see the details.</p></div>
            </div>
          </> : <CaseUpdates trace={trace} />}
          {(closed || protectedCase || record.journey?.step === 'confirmation') && <a
            href={`/citizen?ticket=${encodeURIComponent(record.grievance_id)}`}
            className="tactile-btn-secondary inline-flex items-center gap-2 py-2 px-4 text-sm font-semibold"
          >{closed ? 'Reopen from My Complaints' : 'View in My Complaints'} <ChevronRight size={16} /></a>}
          {!protectedCase && !record.injection_blocked && !!record.spans?.length && <PublicLinks trace={trace} url={publicUrl} />}
          {!protectedCase && <DecisionProof trace={trace} />}
        </>}
        <div className="border-t border-border pt-4 flex flex-wrap gap-3 justify-between items-center text-dim text-sm">
          <span>Trace ID: <span className="font-mono">{traceId}</span></span>
          <button type="button" disabled={busy} onClick={() => { setBusy(true); setRefresh(n => n + 1); }} className="inline-flex items-center gap-2 py-1 hover:underline">
            <RefreshCw size={14} className={busy ? 'motion-safe:animate-spin' : ''} />{error ? 'Retry' : 'Refresh'}
          </button>
        </div>
      </div>
    </div>
  </section>;
}

export function PublicTraceView(props: Props) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (props.traceId) return;
    let stopped = false;
    setDirectory(null);
    setError(false);
    const timer = window.setTimeout(() => {
      api.listPublicTraces(offset, query.trim()).then(page => {
        if (!stopped) setDirectory(page);
      }).catch(() => { if (!stopped) setError(true); });
    }, query ? 200 : 0);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [props.traceId, offset, query, retry]);

  if (props.traceId) return <TraceDetail key={props.traceId} {...props} traceId={props.traceId} />;
  return <section aria-label="Public traces" className="mx-auto max-w-3xl pb-12">
    <div className="tactile-panel overflow-hidden">
      <header className="p-5 sm:p-7">
        <h2 className="text-2xl font-semibold">Public traces{directory && <span className="text-dim text-base font-normal"> ({directory.total})</span>}</h2>
        <p className="text-sm text-dim mt-1">Choose a complaint to see its history, AI decisions and public trace links. No sign-in needed. Names, phone numbers and street addresses stay private.</p>
        <label className="relative block mt-5">
          <Search size={17} className="absolute left-4 top-1/2 -translate-y-1/2 text-dim" />
          <input type="search" value={query} onChange={e => { setQuery(e.target.value); setOffset(0); }} aria-label="Search by complaint ID, trace ID, category or status" placeholder="Complaint ID, trace ID, category or status" className="w-full tactile-input py-3 pl-11 pr-4 text-sm" />
        </label>
      </header>
      {error ? <p role="alert" className="px-6 pb-6">Couldn’t load traces. <button className="underline" onClick={() => setRetry(n => n + 1)}>Retry</button></p>
        : !directory ? <p role="status" className="px-6 pb-6 text-dim">Loading cases…</p>
        : !directory.items.length ? <p role="status" className="px-6 pb-6 text-dim">{query.trim() ? 'No matching cases.' : 'No cases yet.'}</p>
        : <>
          <ul className="max-h-[55vh] overflow-y-auto border-y border-border divide-y divide-border">
            {directory.items.map(item => <li key={item.trace_id}>
              <button type="button" onClick={() => props.onSelectTrace(item.trace_id)} className="w-full flex flex-wrap items-center gap-3 text-left px-5 sm:px-7 py-4 hover:bg-column focus-visible:bg-column">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block text-sm font-semibold">{item.citizen_identity_status === 'WITHHELD' ? 'Protected case' : item.redacted_summary || item.category_name}</span>
                  <span className="block mt-1 text-xs text-dim [overflow-wrap:anywhere]">{item.grievance_id} · {item.trace_id}</span>
                </span>
                <Status status={item.status} step={item.workflow_step} /><ChevronRight className="text-dim hidden sm:block" size={16} />
              </button>
            </li>)}
          </ul>
          <div className="flex flex-wrap items-center gap-4 px-5 py-4 text-sm">
            <span className="mr-auto text-dim">{offset + 1}–{offset + directory.items.length} of {directory.total}</span>
            {offset > 0 && <button type="button" onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button>}
            {offset + directory.items.length < directory.total && <button type="button" onClick={() => setOffset(offset + directory.items.length)}>Next</button>}
          </div>
        </>}
    </div>
  </section>;
}
