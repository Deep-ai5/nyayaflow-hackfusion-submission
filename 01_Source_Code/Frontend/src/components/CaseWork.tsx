import { useEffect, useState } from 'react';
import { api, apiJson, getAuthToken, ApiHttpError, type PolicyPreset, type PolicyPreview, type PolicySource } from '../api/client';
import { alertsRestricted, completionBlockers, needsApproval, needsEvidenceReview } from '../../../Other_Files/shared/caseProgress';
import type { CategoryMaster, DepartmentDirectory, Grievance, NyayaRole } from '../../../Other_Files/shared/types';
import type { Field, Answer, Finding, PhotoSummary, RecurrenceGroup, ReportCitation, Task } from '../../../Other_Files/shared/workflow';
import { formatBytesCompact, validateAndCompressImage, type CompressedSafeImage } from '../utils/imageSecurity';

const card = 'tactile-card p-3.5 rounded-2xl text-xs leading-relaxed space-y-3 min-w-0';
const input = 'tactile-input w-full rounded-lg px-2.5 py-2 min-w-0';
const button = 'tactile-btn-secondary px-3 py-1.5 rounded-full disabled:opacity-50';
const primary = 'tactile-btn-primary px-3 py-2 rounded-full disabled:opacity-50';
const photoInput = 'block w-full min-w-0 mt-1 truncate text-xs text-[#55544F] file:mr-2 file:rounded-lg file:border file:border-[#B2CFCB] file:bg-white file:text-[#1E1E1C] file:px-3 file:py-2 file:font-medium';
const date = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const post = <T,>(path: string, body: unknown) =>
  apiJson<T>('/api/v1/' + path, { method: 'POST', body: JSON.stringify(body) });
type Answers = Record<string, Answer>;
type Policy = { version: number; category: CategoryMaster; fields: Field[]; review: boolean; mode: string };
type Refresh = () => Promise<void>;
export function Questions({
  id,
  taluka,
  answers,
  change,
  missing,
  version,
}: {
  id: string;
  taluka: string;
  answers: Answers;
  change: (v: Answers) => void;
  missing?: string[];
  version?: number;
}) {
  const [policy, set] = useState<Policy>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    set(undefined);
    fail(false);
    apiJson<Policy>('/api/v1/policy/effective?' + new URLSearchParams({ category: id, taluka }))
      .then((p) => live && set(p))
      .catch(() => live && fail(true));
    return () => {
      live = false;
    };
  }, [id, taluka, version]);
  if (!policy)
    return (
      <p>
        {failed ? 'Policy unavailable. An officer will review missing details.' : 'Checking local rules…'}
      </p>
    );
  return (
    <section className="space-y-2 text-xs">
      <p>
        <b>
          V{policy.version} · {policy.category.responsible_department}
        </b>{' '}
        · {policy.category.sla_days} days{policy.review ? ' · Human review required' : ''}
      </p>
      {policy.fields
        .filter((f) => !missing || missing.includes(f.field_id))
        .map((f) => {
          const key = f.field_id,
            value = answers[key];
          const update = (text: string) => {
            const next = { ...answers };
            if (text === '') delete next[key];
            else
              next[key] = f.type === 'integer' ? Number(text) : f.type === 'boolean' ? text === 'true' : text;
            change(next);
          };
          return (
            <label key={key} className="block space-y-1">
              <span>
                {f.prompt} {f.type === 'integer' && `(${f.constraint})`}
              </span>
              {f.type === 'boolean' || f.type === 'enum' ? (
                <select
                  className={input}
                  value={String(value ?? '')}
                  onChange={(e) => update(e.target.value)}
                >
                  <option value="">Reply later</option>
                  {(f.type === 'enum' ? f.constraint.split('|') : ['true', 'false']).map((v) => (
                    <option key={v} value={v}>
                      {v === 'true' ? 'Yes' : v === 'false' ? 'No' : v}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className={input}
                  value={String(value ?? '')}
                  type={f.type === 'integer' ? 'number' : 'text'}
                  onChange={(e) => update(e.target.value)}
                />
              )}
            </label>
          );
        })}
    </section>
  );
}

const invalidSamples: [PolicyPreset, string][] = [
  ['bad_duplicate_id', 'Duplicate ID'], ['bad_unknown_department', 'Unknown department'],
  ['bad_unsafe_closure', 'Unsafe closure'], ['bad_unknown_field', 'Unknown field'],
];

export function PolicyUpload({ refresh, active, presets, readOnly }: {
  refresh: Refresh; active: number; presets?: boolean; readOnly?: boolean;
}) {
  const [files, set] = useState<Record<string, string>>({}),
    [preview, show] = useState<{ source: PolicySource; result: PolicyPreview }>(),
    [message, say] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const [version, choose] = useState(active + 1);
  useEffect(() => { choose(active + 1); show(undefined); }, [active]);
  const result = preview?.result;
  async function run(source: PolicySource, digest?: string) {
    if (busy || (digest && readOnly)) return;
    wait(true);
    show(undefined);
    say('');
    fail('');
    try {
      const p = digest ? await api.activatePolicyBundle(source, digest) : await api.previewPolicy(source);
      if (p.noChange || digest) {
        say(p.noChange ? `V${p.version} already active. No cases changed.`
          : `V${p.version} activated · ${p.changes.length} cases updated.${p.timersPending ? ' Deadline checks will retry shortly.' : ''}`);
        await refresh();
      } else show({ source, result: p });
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not check the policy. Please retry.');
      if (e instanceof ApiHttpError && e.status === 409) await refresh();
    } finally {
      wait(false);
    }
  }
  async function loadCsvSelection(e: React.ChangeEvent<HTMLInputElement>) {
    const inputEl = e.target;
    const list = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    show(undefined);
    say('');
    fail('');
    set({});
    if (list.length !== 4 || list.some((f) => f.size > 450000)) {
      fail('Choose four CSVs under 450 KB each. Leave out policy_cases.csv.');
      return;
    }
    wait(true);
    try {
      set(Object.fromEntries(await Promise.all(list.map(async (f) => [f.name, await f.text()]))));
    } catch {
      fail('File read failed');
    } finally {
      wait(false);
    }
  }
  const uploadedNames = Object.keys(files).sort();
  return (
    <section className={`${card} [overflow-wrap:anywhere]`} aria-busy={busy}>
      <div className="flex flex-wrap gap-2 justify-between items-center">
        <div>
          <h3 className="font-serif-editorial text-lg">
            {presets ? 'Update Policies (Bundled V2–V4)' : 'Update Policies & Rules'}
          </h3>
          <p className="text-[11px] text-[#55544F]">
            Change who handles each category, SLA deadlines, taluka local rules, and follow-up questions while the app is running — no restart needed.
          </p>
        </div>
        <b>V{active} active</b>
      </div>
      <div className="rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] p-2.5 text-[11px] text-[#465956] space-y-1">
        <p>
          <strong className="text-[#1E1E1C]">Open cases stay intact:</strong> Keep the same Case ID, submission date, and history. Deadlines recalculate from the original submission date, and citizens are asked only for missing details. Resolved cases are never changed.
        </p>
        <p>
          <strong className="text-[#1E1E1C]">Built-in safety:</strong> Bad CSVs (duplicate IDs, unknown departments/fields, or unsafe auto-close on sensitive cases) are blocked with the exact file and row, keeping V{active} active. Re-applying the same update creates zero duplicate work orders.
        </p>
      </div>
      {presets ? (
        <>
          <p>Preview how the next policy changes assignments, deadlines and follow-up questions. Apply versions in order.</p>
          <div className="flex flex-wrap gap-2">
            {(['v2', 'v3', 'v4'] as const).map(preset => (
              <button type="button" key={preset} className={button}
                disabled={busy || Number(preset[1]) > active + 1 || Number(preset[1]) < active}
                onClick={() => run({ preset })}>Preview {preset.toUpperCase()}</button>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-[#465956]">
            <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
              <strong className="text-[#1E1E1C]">V2</strong> · 40 categories, 28 depts (8 specialist cells), 160 local rules, first follow-up questions.
            </div>
            <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
              <strong className="text-[#1E1E1C]">V3</strong> · 50 categories, 200 local rules, adds <code>time_band</code> &amp; <code>access_blocked</code> + repair proof mode (<code>before_after</code> / <code>officer_note</code>).
            </div>
            <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
              <strong className="text-[#1E1E1C]">V4</strong> · 60 categories, 240 local rules, adds <code>days_seen</code> &amp; <code>channel</code>, narrows <code>affected_sites</code> (1..100), adds <code>escalation_hours</code>.
            </div>
          </div>
          <details>
            <summary className="cursor-pointer font-semibold">Check invalid CSV examples</summary>
            <p className="mt-1 text-[11px] text-[#55544F]">
              Test that broken updates are rejected atomically without changing the active policy:
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {invalidSamples.map(([preset, label]) => (
                <button type="button" className={button} key={preset} disabled={busy}
                  onClick={() => run({ preset })}>{label}</button>
              ))}
            </div>
          </details>
          <details>
            <summary className="cursor-pointer font-semibold">Or upload 4 modified CSV files (V2–V{Math.max(4, active + 1)})</summary>
            <div className="mt-2 space-y-2">
              <p className="text-[11px] text-[#55544F]">
                Upload edited <code>department_directory.csv</code>, <code>fields.csv</code>, <code>grievance_category_master.csv</code>, and <code>local_rules.csv</code> together to apply custom SLA days, local rules, or V5+ updates.
              </p>
              <div className="flex gap-2 flex-wrap items-center">
                <select
                  aria-label="Custom upload version"
                  className={button}
                  disabled={busy}
                  value={version}
                  onChange={(e) => {
                    choose(+e.target.value);
                    show(undefined);
                    fail('');
                    say('');
                  }}
                >
                  {[...new Set([2, 3, 4, active + 1])].map((n) => (
                    <option key={n} value={n}>
                      V{n}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Upload custom policy files"
                  type="file"
                  multiple
                  accept=".csv"
                  disabled={busy}
                  className="max-w-full file:mr-2 file:font-semibold"
                  onChange={(e) => void loadCsvSelection(e)}
                />
              </div>
              {uploadedNames.length > 0 && (
                <p className="text-[11px] font-mono text-[#465956]">
                  Loaded ({uploadedNames.length}/4): {uploadedNames.join(', ')}
                </p>
              )}
              {!result && (
                <button
                  type="button"
                  className={primary}
                  disabled={busy || uploadedNames.length !== 4}
                  onClick={() => run({ files, version })}
                >
                  Preview uploaded CSVs
                </button>
              )}
            </div>
          </details>
        </>
      ) : <>
      <p>Select all four configuration CSVs together (<code>department_directory.csv</code>, <code>fields.csv</code>, <code>grievance_category_master.csv</code>, <code>local_rules.csv</code> — never <code>policy_cases.csv</code>). Check the impact on open cases before activating.</p>
      <div className="flex gap-2 flex-wrap items-center">
        <select
          aria-label="Version to preview"
          className={button}
          disabled={busy}
          value={version}
          onChange={(e) => {
            choose(+e.target.value);
            show(undefined);
            fail('');
            say('');
          }}
        >
          {[...new Set([2, 3, 4, active + 1])].map((n) => (
            <option key={n} value={n}>
              V{n}
            </option>
          ))}
        </select>
        <input
          aria-label="Policy files"
          type="file"
          multiple
          accept=".csv"
          disabled={busy}
          className="max-w-full file:mr-2 file:font-semibold"
          onChange={(e) => void loadCsvSelection(e)}
        />
      </div>
      {uploadedNames.length > 0 && (
        <p className="text-[11px] font-mono text-[#465956]">
          Loaded ({uploadedNames.length}/4): {uploadedNames.join(', ')}
        </p>
      )}
      {!result && <button type="button" className={primary} disabled={busy || uploadedNames.length !== 4}
        onClick={() => run({ files, version })}>Preview changes</button>}
      </>}
      {!!result && (
        <>
          <p>
            <b>
              V{result.version} · {result.categories} categories · {result.fields} questions · {result.rules} local rules
            </b>
            <br />
            {result.changes.length} open cases · {result.changes.filter((g) => g.overdue).length} overdue
          </p>
          <ul className="max-h-48 overflow-auto divide-y divide-stone-200">
            {result.changes.map((c) => (
              <li className="py-2" key={c.id}>
                <b>
                  {c.id} · Dept {c.from} → {c.to}
                </b>{' '}
                {c.review ? ' · Officer review required' : ' · Routine eligible'}
                <br />
                Deadline: {date(c.before)} → {date(c.due)} {c.overdue ? ' · Overdue now' : ''}{' '}
                {c.missing.length > 0 ? ` · Ask citizen: ${c.missing.join(', ')}` : ''}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={busy || readOnly || result.version !== active + 1}
              onClick={() => run(preview.source, result.digest)}>Activate V{result.version}</button>
            <button type="button" className={button} onClick={() => show(undefined)}>Cancel preview</button>
          </div>
        </>
      )}
      {readOnly && <p>Activation is paused while the desk is read-only.</p>}
      {error && <p role="alert" className="bg-danger-tint text-danger-ink rounded-xl p-3">{error}</p>}
      {(busy || message) && <p role="status" className="font-medium">{busy ? 'Checking policy…' : message}</p>}
    </section>
  );
}

function fileData(f: File) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(Error('File read failed'));
    r.readAsDataURL(f);
  });
}
export function PhotoAssessment({ finding }: { finding: PhotoSummary }) {
  const needsReview = finding.suspicious.length || finding.uncertain.length;
  return (
    <div className="space-y-1 leading-relaxed">
      <p className="font-semibold">
        {finding.verdict === 'SUSPICIOUS_HUMAN_REVIEW_REQUIRED' ? 'Possible mismatch or reuse'
          : needsReview ? 'More evidence needed' : 'Plausible change · verify the repair on site'}
      </p>
      {(['matched', 'suspicious', 'uncertain'] as const).map((k) => (
        <p key={k}>
          <b className="capitalize">{k}:</b> {finding[k].join(' · ') || 'None'}
        </p>
      ))}
      {!!needsReview && !finding.reviewed && (
        <p className="font-medium text-teal-800">Ask for clearer evidence or an independent supervisor’s assessment. Missing details alone do not establish misuse.</p>
      )}
    </div>
  );
}

function SavedEvidence({ finding, userId, canSupervise, onReview }: {
  finding: Finding;
  userId?: string;
  canSupervise: boolean;
  onReview?: (reason: string) => void;
}) {
  const [assessment, setAssessment] = useState('');
  const ownUpload = !!userId && userId === finding.submittedBy;
  return (
    <div className="space-y-3 mt-3 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Saved evidence</strong>
        {finding.reviewed ? <span className="text-green-800 font-semibold">Independent review complete</span>
          : needsEvidenceReview(finding) && <span className="font-semibold text-amber-900">Independent review required</span>}
      </div>
      {finding.previews?.length && (
        <div className={`grid gap-2 ${finding.previews.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {finding.previews.map((src, i, arr) => {
            const label = ['Complaint', 'Before', 'After'][3 - arr.length + i];
            return (
              <figure key={label}>
                <img src={src} className="w-full h-auto max-h-52 object-contain rounded-lg" alt={label} />
                <figcaption className="mt-1 text-center font-medium">{label}</figcaption>
              </figure>
            );
          })}
        </div>
      )}
      <PhotoAssessment finding={finding} />
      {needsEvidenceReview(finding) && (ownUpload || !canSupervise || !onReview ? (
        <p className="font-semibold text-amber-950">
          {ownUpload ? 'You submitted these photos. Ask another supervisor or administrator to review them.'
            : 'A supervisor or administrator who did not upload these photos must review them.'}
        </p>
      ) : (
        <div className="space-y-2">
          <label className="block font-medium">Supervisor’s assessment
            <textarea rows={2} maxLength={300} className={`${input} mt-1 font-normal`} value={assessment}
              placeholder="How did you check the site and resolve the concerns above?"
              onChange={e => setAssessment(e.target.value)} />
          </label>
          <button type="button" disabled={!assessment.trim()} className={primary} onClick={() => onReview(assessment.trim())}>
            Accept after review
          </button>
        </div>
      ))}
    </div>
  );
}

function TransferTask({ task, departments, transfer }: {
  task: Task;
  departments: DepartmentDirectory[];
  transfer: (department: string, reason: string) => void;
}) {
  const [department, choose] = useState('');
  const [reason, explain] = useState('');
  return (
    <details className="basis-full min-w-0">
      <summary className="cursor-pointer font-semibold py-1">Transfer {task.id}</summary>
      <div className="space-y-2 py-1">
        <select aria-label={`New department for ${task.id}`} className={input} value={department}
          onChange={e => choose(e.target.value)}>
          <option value="">Choose a department</option>
          {departments.filter(d => d.department_id !== task.department).map(d => (
            <option key={d.department_id} value={d.department_id}>{d.department_id} · {d.department_name}</option>
          ))}
        </select>
        <input className={input} maxLength={250} aria-label={`Reason for transferring ${task.id}`}
          placeholder="Reason for transfer" value={reason} onChange={e => explain(e.target.value)} />
        {task.visited.includes(department) && <p className="font-medium text-warn-ink">
          This department has already held the task. A senior officer will need to review the return.
        </p>}
        <button type="button" className={button} disabled={!department || !reason.trim()}
          onClick={() => transfer(department, reason.trim())}>Confirm transfer</button>
      </div>
    </details>
  );
}

interface CaseWorkProps {
  g: Grievance;
  refresh: Refresh;
  onGrievanceUpdated?: (updated: Grievance) => void;
  panel?: 'tasks' | 'evidence';
  departments?: DepartmentDirectory[];
  categories?: CategoryMaster[];
  role?: NyayaRole;
  userId?: string;
  readOnly?: boolean;
  locked?: boolean;
  onSaving?: (value: boolean) => void;
}

export function CaseWork(props: CaseWorkProps) {
  const { g } = props;
  const w = g.workflow;
  if (!w) return null;
  // Keep in-progress work through live updates. Never carry files into a new
  // assignment, a different policy, or a reopened repair.
  const key = [g.id, w.assignment, w.version, alertsRestricted(g), !!w.confirmation, g.status === 'RESOLVED'].join(':');
  return <CaseForm key={key} {...props} />;
}

function CaseForm({ g, refresh, onGrievanceUpdated, panel, departments, categories, role, userId, readOnly, locked, onSaving }: CaseWorkProps) {
  const canSupervise = !role || role === 'ADMIN' || role === 'SUPERVISOR';
  const [optimisticG, setOptimisticG] = useState<Grievance | null>(null);
  useEffect(() => {
    setOptimisticG(null);
  }, [g]);
  const activeG = optimisticG ?? g;
  const [category, classify] = useState('');
  const [busy, wait] = useState(false),
    [message, say] = useState(''),
    [answers, set] = useState<Answers>({});
  const [title, name] = useState(''),
    [department, choose] = useState(g.department_id ?? ''),
    [depends, link] = useState<string[]>([]),
    [note, edit] = useState(''),
    [reason, explain] = useState('');
  const [photos, attach] = useState<Record<string, File | undefined>>({});
  const [photoBatch, setPhotoBatch] = useState(0);
  const [proof, setProof] = useState<CompressedSafeImage>();
  const [preparing, setPreparing] = useState(false);
  const [proofError, setProofError] = useState('');
  const [failed, setFailed] = useState(false);
  const [savedPhotoUrl, setSavedPhotoUrl] = useState<string | null>(null);
  const [savedPhotoSha, setSavedPhotoSha] = useState<string | null>(null);
  const [savedPhotoStatus, setSavedPhotoStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [savedPhotoErr, setSavedPhotoErr] = useState<string>('');
  useEffect(() => {
    return () => {
      if (savedPhotoUrl) URL.revokeObjectURL(savedPhotoUrl);
    };
  }, [savedPhotoUrl]);
  async function loadSavedEvidencePhoto() {
    setSavedPhotoStatus('loading');
    setSavedPhotoErr('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/v1/grievances/${encodeURIComponent(g.id)}/evidence`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 403) {
        throw Error('Evidence photo is withheld on protected cases.');
      }
      if (!res.ok) {
        throw Error('Saved complaint photo unavailable.');
      }
      const sha = res.headers.get('X-Content-Sha256');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setSavedPhotoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setSavedPhotoSha(sha);
      setSavedPhotoStatus('loaded');
    } catch (err) {
      setSavedPhotoStatus('error');
      setSavedPhotoErr(err instanceof Error ? err.message : 'Unable to load photo.');
    }
  }
  async function prepareProof(file?: File) {
    setProof(undefined);
    setProofError('');
    if (!file) return;
    setPreparing(true);
    try {
      setProof(await validateAndCompressImage(file));
    } catch (e) {
      setProofError((e as Error).message);
    } finally {
      setPreparing(false);
    }
  }
  const w = activeG.workflow!;
  const finding = w.finding;
  const awaitingApproval = needsApproval(activeG);
  const disabled = !!(busy || locked || readOnly || preparing);
  const editable = activeG.status !== 'RESOLVED' && activeG.status !== 'DRAFT' && !w.confirmation;
  const remaining = completionBlockers(activeG, note);
  const photosReady = !!(photos.after && (photos.before || activeG.evidence_photo_meta));
  const newPhotos = !!(photos.before || photos.after);
  async function act(action: string, data: Record<string, unknown> = {}) {
    if (disabled || !editable) return;
    const priorG = activeG;
    if (action === 'add' && typeof data.title === 'string' && typeof data.department === 'string') {
      const deptId = data.department;
      const deptName = departments?.find((d) => d.department_id === deptId)?.department_name ?? deptId;
      const deps = Array.isArray(data.depends) ? (data.depends as string[]) : [];
      const optimisticTask: Task = {
        id: `TASK-PENDING`,
        title: data.title.trim(),
        department: deptId,
        owner: deptName,
        due: priorG.workflow?.deadline ?? priorG.due_at,
        depends: deps,
        status: deps.length > 0 ? 'Blocked' : 'Ready',
        transfers: [],
        visited: [deptId],
      };
      setOptimisticG({
        ...priorG,
        workflow: {
          ...priorG.workflow!,
          tasks: [...priorG.workflow!.tasks, optimisticTask],
        },
      });
    } else if (action === 'done' && typeof data.id === 'string') {
      setOptimisticG({
        ...priorG,
        workflow: {
          ...priorG.workflow!,
          tasks: priorG.workflow!.tasks.map((t) =>
            t.id === data.id ? { ...t, status: 'Done' as const } : t
          ),
        },
      });
    } else if (action === 'transfer' && typeof data.id === 'string' && typeof data.department === 'string') {
      const targetDept = data.department;
      const deptName = departments?.find((d) => d.department_id === targetDept)?.department_name ?? targetDept;
      setOptimisticG({
        ...priorG,
        workflow: {
          ...priorG.workflow!,
          tasks: priorG.workflow!.tasks.map((t) => {
            if (t.id !== data.id) return t;
            const loop = t.visited.includes(targetDept);
            return {
              ...t,
              department: targetDept,
              owner: deptName,
              status: loop ? ('Escalated' as const) : t.status,
              visited: loop ? t.visited : [...t.visited, targetDept],
              transfers: [
                ...t.transfers,
                {
                  from: t.department,
                  to: targetDept,
                  at: new Date().toISOString(),
                  reason: String(data.reason ?? ''),
                },
              ],
            };
          }),
        },
      });
    } else if (action === 'completion') {
      setOptimisticG({
        ...priorG,
        status: 'RESOLVED',
        workflow: {
          ...priorG.workflow!,
          confirmation: false,
          repairedAt: new Date().toISOString(),
          note: String(data.note ?? ''),
        },
      });
    }
    wait(true);
    onSaving?.(true);
    setFailed(false);
    say('');
    try {
      if (action === 'evidence')
        for (const key of ['before', 'after']) {
          const photo = photos[key];
          if (key === 'before' && !photo && priorG.evidence_photo_meta) continue;
          if (!photo || photo.size > 1_572_864) throw Error(`Choose a ${key} photo up to 1.5 MB`);
          data[key] = await fileData(photo);
        }
      if (action === 'completion' && proof && !alertsRestricted(priorG)) {
        data.proof_base64 = proof.base64;
        data.proof_mime = proof.mimeType;
      }
      const updated = await post<Grievance>(`grievances/${priorG.id}/workflow/${action}`, { ...data, version: priorG.case_version });
      setOptimisticG(null);
      if (action === 'evidence') {
        attach({});
        setPhotoBatch(n => n + 1);
        say(needsEvidenceReview(updated.workflow?.finding)
          ? 'Photos saved. A separate supervisor must check the flagged evidence.' : 'Photo comparison saved to the case.');
      } else if (action === 'review') say('Assessment saved. You can finish the field report.');
      else if (action === 'answers') say(updated.workflow?.missing.length
        ? `Details saved. Still needed: ${updated.workflow.missing.join(', ')}.` : 'Follow-up details saved.');
      else if (action === 'transfer') say(updated.workflow?.tasks.find(t => t.id === data.id)?.status === 'Escalated'
        ? 'Transfer stopped. A senior officer must review the handoff.' : 'Task transferred.');
      else if (action === 'completion') say('Closure posted to the citizen’s ticket. They can reopen it if the issue persists.');
      else say('Case updated.');
      if (action === 'add' || action === 'pipe') { name(''); link([]); }
      if (action === 'answers') set({});
      if (action === 'classify') explain('');
      if (onGrievanceUpdated) {
        onGrievanceUpdated(updated);
      } else {
        await refresh().catch(() => say('Saved. Refresh the case to see the latest details.'));
      }
    } catch (e) {
      setOptimisticG(null);
      setFailed(true);
      if (e instanceof ApiHttpError && e.status === 409) {
        await refresh().catch(() => {});
        say('The case changed on the server (409 Conflict). Reverted to latest details — review before trying again.');
      } else say((e as Error).message);
    } finally {
      wait(false);
      onSaving?.(false);
    }
  }
  const receipt = {
    mr: 'जबाबदार अधिकारी व पुढील मुदत',
    hi: 'जिम्मेदार अधिकारी और अगली समय सीमा',
    en: 'Responsible officer and next deadline',
  }[g.language];
  const next = {
    en: [
      'Please provide the missing details below.',
      'An officer must review your report.',
      'The team is working on your report.',
      'Has the repair fixed the issue? Confirm or dispute below.',
      'This ticket is closed. If the problem is still there, reopen and continue it below.',
    ],
    mr: [
      'कृपया खालील माहिती द्या.',
      'अधिकारी तुमच्या तक्रारीची तपासणी करतील.',
      'तुमच्या तक्रारीवर काम सुरू आहे.',
      'समस्या सुटली का? खाली पुष्टी करा किंवा आक्षेप नोंदवा.',
      'ही तक्रार बंद झाली आहे. समस्या अजूनही असल्यास, तुम्ही ती खाली पुन्हा उघडून पुढे नेऊ शकता.',
    ],
    hi: [
      'कृपया नीचे दी गई जानकारी भरें।',
      'अधिकारी आपकी शिकायत की समीक्षा करेंगे।',
      'आपकी शिकायत पर काम जारी है।',
      'क्या समस्या हल हो गई? नीचे पुष्टि करें या आपत्ति दर्ज करें।',
      'यह शिकायत बंद हो गई है। यदि समस्या अभी भी है, तो आप इसे नीचे फिर से खोलकर जारी रख सकते हैं।',
    ],
  }[g.language][
    g.status === 'RESOLVED' ? 4 : w.confirmation ? 3 : w.missing.length ? 0 : awaitingApproval ? 1 : 2
  ];
  return (
    <section className={`${card} [overflow-wrap:anywhere] scroll-mt-4`} id={`work-${g.id}`} aria-busy={busy}>
      <header>
        <h3 className="font-serif-editorial text-base">
          {panel === 'tasks' ? 'Linked tasks' : panel === 'evidence' ? 'Evidence check' : departments ? 'Field work' : receipt} · V{w.version}
        </h3>
        <b>{w.owner}</b> · {date(w.deadline)}{' '}
        {w.attention && <strong className="text-[#1E1E1C]"> · Human attention</strong>}
      </header>
      {panel !== 'tasks' && g.evidence_photo_meta && (
        <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[#55544F]">
              Citizen evidence photo · {Math.round(g.evidence_photo_meta.size_bytes / 1024)} KB · EXIF stripped
            </span>
            {savedPhotoStatus !== 'loaded' ? (
              <button
                type="button"
                className={button}
                disabled={savedPhotoStatus === 'loading'}
                onClick={() => void loadSavedEvidencePhoto()}
              >
                {savedPhotoStatus === 'loading' ? 'Loading photo…' : 'View saved photo'}
              </button>
            ) : (
              <button
                type="button"
                className={button}
                onClick={() => {
                  setSavedPhotoStatus('idle');
                  setSavedPhotoUrl((prev) => {
                    if (prev) URL.revokeObjectURL(prev);
                    return null;
                  });
                }}
              >
                Hide photo
              </button>
            )}
          </div>
          {savedPhotoStatus === 'error' && (
            <p role="alert" className="text-[11px] text-[#B23A1E]">{savedPhotoErr}</p>
          )}
          {savedPhotoStatus === 'loaded' && savedPhotoUrl && (
            <figure className="space-y-1">
              <img
                src={savedPhotoUrl}
                alt={`Citizen evidence attached to ${g.id}`}
                className="w-full max-w-xs rounded-xl border border-[#D4DFDA] object-cover"
              />
              {savedPhotoSha && (
                <figcaption className="font-mono text-[10px] text-[#55544F] break-all">
                  SHA-256: {savedPhotoSha.slice(0, 24)}…
                </figcaption>
              )}
            </figure>
          )}
        </div>
      )}
      {!departments && <p lang={g.language}>{next}</p>}
      {departments && awaitingApproval && g.category_id && editable && (
        <p className="font-semibold text-teal-800">
          {panel ? 'Approve the assignment in Review & Act before closing this case.' : 'Review this assignment above before closing this case.'}
        </p>
      )}
      {departments && !panel &&
        !g.incident_id &&
        g.status !== 'RESOLVED' &&
        (!g.category_id ||
          (g.status === 'PENDING_HUMAN_REVIEW' &&
            awaitingApproval &&
            !w.tasks.length &&
            !finding &&
            !w.confirmation)) && (
          <details open={!g.category_id}>
            <summary className="cursor-pointer font-semibold">
              {g.category_id ? 'Correct the category' : 'Manual classification'}
            </summary>
            <fieldset className="space-y-2 pt-2 min-w-0" disabled={disabled}>
              <label>
                Category
                <select className={input} value={category} onChange={(e) => classify(e.target.value)}>
                  <option value="">Choose a category</option>
                  {categories
                    ?.filter((c) => c.category_id !== g.category_id)
                    .map((c) => (
                      <option key={c.category_id} value={c.category_id}>
                        {c.category_id} · {c.subcategory}
                      </option>
                    ))}
                </select>
              </label>
              <label className="block">
                Reason for classification
                <input className={input} value={reason} onChange={(e) => explain(e.target.value)} />
              </label>
              <button
                className={button}
                disabled={!category || !reason.trim()}
                onClick={() => act('classify', { category, reason })}
              >
                Apply local rules
              </button>
            </fieldset>
          </details>
        )}
      {g.status !== 'RESOLVED' && !!w.missing.length &&
        (departments ? (
          <p>
            Waiting for: {w.missing.join(', ')} · {w.reminders} reminders
          </p>
        ) : (
          <>
            <Questions
              version={w.version}
              id={g.category_id!}
              taluka={g.taluka}
              answers={answers}
              change={set}
              missing={w.missing}
            />
            <button disabled={disabled || !Object.keys(answers).length} className={primary} onClick={() => act('answers', { answers })}>
              Send details
            </button>
          </>
        ))}
      {w.confirmation && (
        <div className="flex items-center justify-between gap-2">
          <p className="font-semibold text-teal-800">Awaiting citizen confirmation · {w.reminders} reminders</p>
          {w.proof?.preview && (
            <img src={w.proof.preview} alt="Repair proof thumbnail" className="w-10 h-10 rounded object-cover border border-teal-200 shrink-0" />
          )}
        </div>
      )}
      <details>
        <summary className="cursor-pointer font-semibold">Case history · {w.events.length} events</summary>
        <ol className="border-l border-stone-300 ml-1 pl-3 space-y-3 mt-3">
          {w.events.map((e, i) => (
            <li key={i}>
              <small>
                {date(e.at)} · V{e.version}
              </small>
              <p>{e.reason}</p>
              <span className="text-stone-600">
                {e.owner} · due {date(e.deadline)}
              </span>
            </li>
          ))}
        </ol>
      </details>
      {departments && g.status !== 'RESOLVED' && !g.category_id && (
        <p className="text-xs font-semibold text-teal-800">
          Classify this case {panel ? 'in Review & Act' : 'above'} before starting field work, adding tasks, or uploading evidence.
        </p>
      )}
      {departments && !editable && (
        <div className="space-y-2">
          {w.note && <p><b>Completion note:</b> {w.note}</p>}
          {w.proof && <img src={w.proof.preview} alt="Photo shared with the citizen" className="rounded-xl max-w-full w-64" />}
          {panel !== 'evidence' && w.tasks.map(t => <p key={t.id}>{t.id} · {t.title} · {t.status} · {t.owner}</p>)}
          {panel !== 'tasks' && finding && <details open={panel === 'evidence'}><summary className="font-semibold cursor-pointer">View field evidence</summary>
            <SavedEvidence finding={finding} canSupervise={canSupervise} userId={userId} />
          </details>}
          {panel === 'evidence' && !finding && <p>No field photo comparison saved.</p>}
        </div>
      )}
      {departments && editable && g.category_id && (
        <fieldset className="space-y-3 min-w-0" disabled={disabled}>
          {panel !== 'evidence' && <details open={panel === 'tasks' || !!w.tasks.length}>
            <summary className="cursor-pointer font-semibold">
              Linked tasks · {w.tasks.filter((t) => t.status === 'Done').length}/{w.tasks.length} done
            </summary>
            <div className="space-y-2 pt-2">
              {panel && <p>Complete required tasks before closing this case. A return to a previous department triggers senior review.</p>}
              <select
                aria-label="Department for new task"
                className={input}
                value={department}
                onChange={(e) => choose(e.target.value)}
              >
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
              <input
                className={input}
                aria-label="Task title"
                maxLength={100}
                placeholder="Task title"
                value={title}
                onChange={(e) => name(e.target.value)}
              />
              {w.tasks.map((t) => (
                <div key={t.id} className="border-l-2 border-stone-300 pl-2 space-y-1">
                  <b>
                    {t.id} · {t.title} · {t.status}
                  </b>
                  <p>
                    {t.owner} · {date(t.due)} {t.depends.length ? ' · Needs ' + t.depends.join(', ') : ''}
                  </p>
                  {t.transfers.map((m, i) => (
                    <p key={i}>
                      {m.from} → {m.to} · {m.reason} · {date(m.at)}
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-1.5 items-center">
                    {!['Done', 'Blocked'].includes(t.status) && (
                      <>
                        {(t.status !== 'Escalated' || canSupervise) && (
                          <button className={button} onClick={() => act('done', { id: t.id })}>
                            Complete {t.id}
                          </button>
                        )}
                        {t.status === 'Escalated' && !canSupervise && (
                          <span className="text-[11px] font-medium">Senior review required</span>
                        )}
                        {t.status !== 'Escalated' && <TransferTask key={t.department} task={t} departments={departments}
                          transfer={(department, reason) => act('transfer', { department, id: t.id, reason })} />}
                      </>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={depends.includes(t.id)}
                        onChange={(e) =>
                          link(e.target.checked ? [...depends, t.id] : depends.filter((id) => id !== t.id))
                        }
                      />{' '}
                      New task needs {t.id}
                    </label>
                  </div>
                </div>
              ))}
              <button className={button} disabled={!title.trim() || !department} onClick={() => act('add', { title, department, depends })}>
                Add task
              </button>{' '}
              {!w.tasks.length && (
                <button className={button} onClick={() => act('pipe')}>
                  Plan pipe, light & road work
                </button>
              )}
            </div>
          </details>}
          {panel !== 'tasks' && <details open={panel === 'evidence' || w.mode === 'before_after' || !!finding} className="border-t border-[#D4DFDA] pt-3">
            <summary className="cursor-pointer font-semibold">
              Field photos · {w.mode === 'before_after' ? 'required' : 'optional'}
            </summary>
            {finding && (
              <SavedEvidence key={finding.submittedVersion ?? g.case_version} finding={finding}
                canSupervise={canSupervise} userId={userId}
                onReview={readOnly || newPhotos ? undefined : reason => void act('review', { reason })} />
            )}
            {!readOnly && <details open={!finding} className="mt-2 space-y-2">
              <summary className="cursor-pointer font-medium text-[#1E1E1C]">
                {finding ? 'Submit replacement photos' : 'Add before and after photos'}
              </summary>
              <p>Show the same site before and after the repair. JPEG, PNG or WebP, up to 1.5 MB each.</p>
              {g.evidence_photo_meta && <p>Leave Before empty to use the citizen’s original photo.</p>}
              <div className="grid sm:grid-cols-2 gap-2" key={photoBatch}>
                {['before', 'after'].map(k => (
                  <label key={k} className="block min-w-0 rounded-xl border border-dashed border-[#DCD9D2] bg-[#F4F3F0] p-2.5">
                    <span className="font-semibold capitalize">{k}</span>
                    <input className={photoInput} type="file" aria-label={k === 'before' ? 'Before photo' : 'After photo'}
                      accept="image/jpeg,image/png,image/webp"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        attach(previous => ({ ...previous, [k]: file }));
                        say('');
                      }} />
                    {!!photos[k] && <span className="text-[#55544F]">{formatBytesCompact(photos[k].size)}</span>}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 items-center">
                <button type="button" disabled={!photosReady} className={primary} onClick={() => act('evidence')}>
                  Compare &amp; save photos
                </button>
                {newPhotos && <button type="button" className={button} onClick={() => { attach({}); setPhotoBatch(n => n + 1); say(''); }}>
                  Clear selection
                </button>}
              </div>
              {finding && <p>Saving new photos replaces the current assessment. Flagged images need a fresh review.</p>}
            </details>}
          </details>}
          {!readOnly && !panel && <div className="space-y-3 pt-3 border-t border-[#D4DFDA]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-sm">Verify field work &amp; close</h4>
              {!remaining.length && !newPhotos && !proofError && !preparing && (
                <span className="font-semibold text-green-800">Ready to close &amp; notify citizen</span>
              )}
            </div>
            {(remaining.length > 0 || newPhotos) && (
              <ul aria-label="Before closing this case" className="text-[#55544F] bg-[#F4F3F0] rounded-xl pl-7 pr-3 py-2 list-disc space-y-1">
                {remaining.map(r => <li key={r}>{r}</li>)}
                {newPhotos && <li>Save or clear the selected field photos.</li>}
              </ul>
            )}
            <label className="block font-medium">Completion note
              <textarea className={`${input} mt-1 font-normal`} value={note} maxLength={500} rows={3}
                onChange={e => edit(e.target.value)} placeholder="Describe work completed and how you verified it on site…" />
            </label>
            {!alertsRestricted(g) && (
              <div className="space-y-1.5">
                <label className="block font-medium">Photo for the citizen (optional)
                  <input type="file" accept="image/jpeg,image/png,image/webp" className={photoInput}
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void prepareProof(file);
                    }} />
                </label>
                <p className="text-[#55544F]">Attach a clear view of the repair without faces or personal details. We remove photo metadata.</p>
                {preparing && <p role="status">Preparing photo…</p>}
                {proofError && <p role="alert" className="text-red-900">{proofError}</p>}
                {proof && <img src={proof.dataUrl} alt="Citizen photo preview" className="rounded-xl max-h-44 max-w-full" />}
                {(proof || proofError) && <button type="button" className={button} onClick={() => void prepareProof()}>
                  {proof ? 'Remove photo' : 'Continue without photo'}
                </button>}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#55544F]">Quick note:</span>
              {[
                'Site inspected & repaired',
                'Crew verified on location',
                'Utility restored & tested',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => edit(preset)}
                  className="px-2.5 py-0.5 text-[11px] rounded-full border border-[#D4DFDA] bg-[#F4F3F0] hover:bg-[#F1EFEA] text-[#1E1E1C]"
                >
                  {preset}
                </button>
              ))}
            </div>
            <button type="button" className={`${primary} px-4 py-2.5 font-semibold`}
              disabled={!!remaining.length || !!proofError || newPhotos}
              onClick={() => act('completion', { note })}>
              Close case &amp; notify citizen
            </button>
            <p className="text-[#55544F]">Posts a closure notice to the citizen’s ticket. Eligible Telegram reports also receive a chat update when delivery is enabled. The citizen can reopen this ticket.</p>
          </div>}
        </fieldset>
      )}
      {(busy || message) && <p role={failed ? 'alert' : 'status'} className={`rounded-lg p-2 font-medium ${failed ? 'bg-red-50 text-red-900' : 'bg-[#F1EFEA] text-[#1E1E1C]'}`}>
        {busy ? 'Saving…' : message}
      </p>}
    </section>
  );
}

function citation(e: ReportCitation) {
  return (
    <p key={e.id}>
      {e.id} · {e.category} · {date(e.date)} {e.repaired ? ' · repaired ' + date(e.repaired) : ''}
    </p>
  );
}
export function Patterns({ refresh, revision, readOnly }: { refresh: Refresh; revision: string; readOnly?: boolean }) {
  const [groups, show] = useState<RecurrenceGroup[]>([]),
    [saving, setSaving] = useState(false),
    [reload, setReload] = useState(0),
    [message, say] = useState('');
  useEffect(() => {
    let active = true;
    apiJson<RecurrenceGroup[]>('/api/v1/officer/recurrence')
      .then((data) => { if (active) show(data); })
      .catch(() => { if (active) say('Could not load incident history'); });
    return () => { active = false; };
  }, [revision, reload]);
  async function decide({ id, version }: ReportCitation, decision: string) {
    setSaving(true);
    say('');
    try {
      await post(`grievances/${id}/workflow/inspection`, { decision, version });
      await refresh();
    } catch (e) {
      say((e as Error).message);
    } finally {
      setSaving(false);
      setReload((n) => n + 1);
    }
  }
  return (
    <section className={card}>
      <h3 className="font-serif-editorial text-lg">Repairs & returns</h3>
      <p>
        Three incidents within 180 days trigger an inspection proposal when two reports follow recorded repairs.
        Reports linked to one incident count once.
      </p>
      {!groups.length && <p>No repeat reports in this scope.</p>}
      {groups.map((x) => (
        <div key={x.place} className="space-y-1 border-t border-stone-200 pt-2">
          <b>
            {x.place} · {x.reports} reports · {x.episodes.length} incidents
          </b>
          {x.episodes.map(citation)}
          {x.supporting.length > 0 && (
            <details>
              <summary className="cursor-pointer">{x.supporting.length} additional reports within these incidents</summary>
              {x.supporting.map(citation)}
            </details>
          )}
          {x.recurring ? (
            <>
              {x.related.length > 0 && <p className="font-semibold">Related reports in this locality</p>}
              {x.related.map(citation)}
              <p>{x.hypothesis}</p>
              <p>Nearby reports may concern different sites. A field inspection is needed to establish the cause.</p>
              {x.decision ||
                ['Accepted', 'Rejected'].map((d) => (
                  <button disabled={saving || readOnly} className={button} key={d} onClick={() => decide(x.episodes.at(-1)!, d)}>
                    {d === 'Accepted' ? 'Approve inspection' : 'Decline'}
                  </button>
                ))}
            </>
          ) : (
            <p>{x.episodes.length === 1
              ? 'These reports may describe one incident. No separate return after a repair is documented.'
              : 'One return after a repair. A second documented return is needed for an inspection proposal.'}</p>
          )}
        </div>
      ))}
      <p role="status">{message}</p>
    </section>
  );
}
