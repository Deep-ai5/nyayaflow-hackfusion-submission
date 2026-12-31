import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CaseWork, Patterns, PhotoAssessment, PolicyUpload } from './CaseWork';
import { api, ApiHttpError, type GrievancePage } from '../api/client';
import { QueuePages, useOfficerQueue } from './OfficerQueue';
import { alertsRestricted, caseProgress, currentApproval, needsApproval, progressLabels } from '../../../Other_Files/shared/caseProgress';
import { tracePath } from '../../../Other_Files/shared/publicUrl';
import type {
  ApprovalRequest,
  AuditLog,
  AutonomyMode,
  CategoryMaster,
  DepartmentBottleneck,
  DepartmentDirectory,
  Grievance,
  IncidentView,
  NyayaRole,
  OutboxMessage,
  SlaAlert,
  TalukaHotspot,
} from '../../../Other_Files/shared/types';
import {
  SvgCheckBadge,
  SvgChevron,
  SvgClockDial,
  SvgCrossBadge,
  SvgNodeGraph,
  SvgShieldSeal,
  SvgSliders,
} from './icons/BespokeIcons';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import { GrievanceJourneyTimeline } from './GrievanceJourneyTimeline';
import { NandedGisMap } from './NandedGisMap';
import { PolicyTimeMachinePanel } from './PolicyTimeMachinePanel';
import { WebhookBridgePanel } from './WebhookBridgePanel';
import { ManualAlertModal, type AlertTemplateKey } from './ManualAlertModal';
import { RecentCaseDeliveries } from './DeliveryReceipts';
import { TelegramIntegrationModal } from './TelegramIntegrationModal';
import { DemoClock, ExtensionsWorkbench } from './ExtensionsWorkbench';
import { DepartmentSlaChart, SortedKpiTile } from './SortedKpiStrip';
import { CaseThreadPanel } from './CaseThreadPanel';
import { RagPrecedentExplorer } from './RagPrecedentExplorer';
import { ControlPlaneTelemetryPanel } from './ControlPlaneTelemetryPanel';
import { OssIntegrationsModal } from './OssIntegrationsModal';
import { OfficerIntelligenceStrip } from './OfficerIntelligenceStrip';
import { StaffAccessManager } from './StaffAccessManager';
import { FeedbackAnalyticsDashboard } from './FeedbackAnalyticsDashboard';
import { formatBytesCompact, validateAndCompressImage } from '../utils/imageSecurity';

const CivicIssueMapPanel = lazy(() =>
  import('./CivicIssueMapPanel').then((m) => ({ default: m.CivicIssueMapPanel }))
);

export type OfficerTab =
  | 'queue'
  | 'copilot'
  | 'incidents'
  | 'map'
  | 'feedback'
  | 'policy'
  | 'extensions'
  | 'team';

function DuplicateLookup({ g, select }: { g: Grievance; select: (id: string) => void }) {
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof api.findDuplicates>>['candidates']>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function search() {
    setBusy(true);
    setError('');
    setMatches(undefined);
    try {
      const result = await api.findDuplicates(g);
      setMatches(result.candidates.filter(item => item.grievance_id !== g.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not compare reports. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return <section className="tactile-card rounded-2xl p-4 space-y-2 text-[13px]" aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-semibold">Similar reports</h3>
      <button className="tactile-btn-secondary px-3 py-2" type="button" disabled={busy} onClick={search}>
        {busy ? 'Comparing…' : 'Check for duplicates'}
      </button>
    </div>
    <p className="text-dim">Compare wording, location and time. Opening a match keeps the reports separate.</p>
    {error && <p role="alert" className="text-danger-ink">{error}</p>}
    {matches && <p role="status">{matches.length ? `${matches.length} possible matches` : 'No other matching reports.'}</p>}
    <div className="flex flex-wrap gap-2 max-h-48 overflow-auto">
      {matches?.map(item => <button type="button" className="tactile-btn-secondary px-3 py-2" key={item.grievance_id}
        onClick={() => select(item.grievance_id)}>{item.grievance_id} · {Math.round(item.composite * 100)}% similarity</button>)}
    </div>
  </section>;
}

interface OfficerConsoleProps {
  firstPage: GrievancePage;
  selectedGrievance: Grievance | null;
  onSelectGrievance: (id: string) => void;
  incidents: IncidentView[];
  approvals: ApprovalRequest[];
  pendingApprovalsCount: number;
  taluka?: string | null;
  alerts: SlaAlert[];
  categories: CategoryMaster[];
  departments: DepartmentDirectory[];
  bottlenecks: DepartmentBottleneck[];
  hotspots: TalukaHotspot[];
  autonomyMode: AutonomyMode;
  auditLogs: AuditLog[];
  outbox: OutboxMessage[];
  demoClockHours: number;
  demoClockEnabled: boolean;
  effectiveNow: string;
  activeTab: OfficerTab;
  onTabChange: (tab: OfficerTab) => void;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (updated: Grievance) => void;
  onOptimisticGrievance?: (id: string, patchFn: (g: Grievance) => Grievance) => () => void;
  onCategoryUpdated?: (updated: CategoryMaster) => void;
  onOptimisticCategory?: (categoryId: string, patch: Partial<CategoryMaster>) => () => void;
  onApprovalUpdated?: (updated: ApprovalRequest) => void;
  role?: NyayaRole;
  userId?: string;
  onOpenCitizenView?: () => void;
  fullWidth?: boolean;
}

export const OfficerConsole: React.FC<OfficerConsoleProps> = ({
  firstPage,
  selectedGrievance,
  onSelectGrievance,
  incidents,
  approvals,
  pendingApprovalsCount,
  taluka,
  alerts,
  categories,
  departments,
  bottlenecks,
  hotspots,
  autonomyMode,
  auditLogs,
  outbox,
  demoClockHours,
  demoClockEnabled,
  effectiveNow,
  activeTab,
  onTabChange,
  onRefreshAll,
  onGrievanceUpdated,
  onOptimisticGrievance,
  onCategoryUpdated,
  onOptimisticCategory,
  onApprovalUpdated,
  role,
  userId,
  onOpenCitizenView,
  fullWidth = false,
}) => {
  // No role prop means an unconfigured/local session; explicit roles match server permissions.
  const canAdmin = !role || role === 'ADMIN';
  const canManageTeam = role === 'ADMIN' || role === 'SUPERVISOR';
  const readOnly = autonomyMode === 'READ_ONLY';
  const canSimulate = canAdmin && demoClockEnabled && !readOnly;
  const queue = useOfficerQueue(firstPage);
  const { priority: priorityFilter, status: statusFilter, taluka: talukaFilter, followup: followupFilter, q: searchQuery } = queue.query;
  const { page } = queue;
  const setTalukaFilter = (taluka: string) => queue.filter({ taluka });
  const [actionMessage, setActionMessage] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [csvText, setCsvText] = useState('');
  const [showHotSwap, setShowHotSwap] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [draftReplyEn, setDraftReplyEn] = useState('');
  const [draftReplyMr, setDraftReplyMr] = useState('');

  // Progressive disclosure collapsible states
  const [showQueueFilters, setShowQueueFilters] = useState(false);
  const [showHashDetails, setShowHashDetails] = useState(false);
  const [showEditDrafts, setShowEditDrafts] = useState(false);
  const [showRagEvidence, setShowRagEvidence] = useState(false);
  const [showOverrideAndMath, setShowOverrideAndMath] = useState(false);
  const [showSlaClock, setShowSlaClock] = useState(false);
  const [showDistrictIntel, setShowDistrictIntel] = useState(true);
  const [hotspotViewMode, setHotspotViewMode] = useState<'map' | 'grid'>('map');
  const [expandedIncidentId, setExpandedIncidentId] = useState<string | null>(null);

  // Manual Alert Composer & Two-Way Telegram Bridge Modals
  // Keep the case the officer clicked, even if selection is still loading on another page.
  const [showManualAlertModal, setShowManualAlertModal] = useState(false);
  const [alertModalContext, setAlertModalContext] = useState<{
    grievance?: Grievance | null;
    template?: AlertTemplateKey;
  }>({});
  const [showTelegramModal, setShowTelegramModal] = useState(false);
  const [ossModalOpen, setOssModalOpen] = useState(false);
  const [showPrecedentExplorer, setShowPrecedentExplorer] = useState(false);
  const [actionStepsDraft, setActionStepsDraft] = useState<string[]>([]);
  const [officerActionNote, setOfficerActionNote] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [manualReviewId, setManualReviewId] = useState<string | null>(null);
  const [savingReply, setSavingReply] = useState(false);
  const [savingWork, setSavingWork] = useState(false);
  const [busyIncidentAction, setBusyIncidentAction] = useState<string | null>(null);

  const alertTarget =
    alertModalContext.grievance &&
    selectedGrievance?.id === alertModalContext.grievance.id &&
    selectedGrievance.case_version >= alertModalContext.grievance.case_version
      ? selectedGrievance
      : (alertModalContext.grievance ?? null);

  const openAlertModal = (
    targetGrievance?: Grievance | null,
    template: AlertTemplateKey = 'update'
  ) => {
    if (readOnly) return;
    const target = targetGrievance === undefined ? selectedGrievance : targetGrievance;
    if (target && alertsRestricted(target)) return;
    if (target && target.id !== selectedGrievance?.id) {
      onSelectGrievance(target.id);
    }
    setAlertModalContext({
      grievance: target ?? null,
      template,
    });
    setShowManualAlertModal(true);
  };

  // P2 Advisory Before/After Image Verification state (strictly non-closing)
  const [showImageVerify, setShowImageVerify] = useState(false);
  const [beforeImgName, setBeforeImgName] = useState<string>('');
  const [afterImgName, setAfterImgName] = useState<string>('');
  const [beforeImgMeta, setBeforeImgMeta] = useState<string>('');
  const [afterImgMeta, setAfterImgMeta] = useState<string>('');
  const [beforeImgBase64, setBeforeImgBase64] = useState<string | undefined>(undefined);
  const [beforeImgMime, setBeforeImgMime] = useState<string | undefined>(undefined);
  const [afterImgBase64, setAfterImgBase64] = useState<string | undefined>(undefined);
  const [afterImgMime, setAfterImgMime] = useState<string | undefined>(undefined);
  const [verifyingImages, setVerifyingImages] = useState(false);
  const [imageAdvisory, setImageAdvisory] = useState<Awaited<ReturnType<typeof api.verifyBeforeAfterImages>> | null>(null);
  const photoRevision = useRef(0);

  useEffect(() => {
    if (selectedGrievance?.copilot_draft) {
      setDraftReplyEn(selectedGrievance.copilot_draft.citizen_reply_en);
      setDraftReplyMr(selectedGrievance.copilot_draft.citizen_reply_mr);
      setActionStepsDraft(selectedGrievance.copilot_draft.action_plan ?? []);
    } else {
      setActionStepsDraft([]);
    }
    photoRevision.current++;
    setBeforeImgName('');
    setAfterImgName('');
    setBeforeImgBase64(undefined);
    setAfterImgBase64(undefined);
    setBeforeImgMime(undefined);
    setAfterImgMime(undefined);
    setVerifyingImages(false);
    setImageAdvisory(null);
  }, [selectedGrievance?.id, selectedGrievance?.case_version]);

  const handleImageFileSelect = async (
    file: File | undefined,
    which: 'before' | 'after'
  ) => {
    if (!file) return;
    const revision = photoRevision.current;
    setActionMessage(null);
    setImageAdvisory(null);
    try {
      const safe = await validateAndCompressImage(file);
      if (revision !== photoRevision.current) return;
      const summary = `${formatBytesCompact(safe.originalBytes)} -> ${formatBytesCompact(safe.compressedBytes)} (-${safe.savingsPct}%) · ${safe.width}x${safe.height} · EXIF stripped`;
      if (which === 'before') {
        setBeforeImgName(safe.originalName);
        setBeforeImgMeta(summary);
        setBeforeImgBase64(safe.base64);
        setBeforeImgMime(safe.mimeType);
      } else {
        setAfterImgName(safe.originalName);
        setAfterImgMeta(summary);
        setAfterImgBase64(safe.base64);
        setAfterImgMime(safe.mimeType);
      }
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Photo rejected by security validator.',
      });
    }
  };

  const handleRunImageAdvisory = async () => {
    if (!selectedGrievance) return;
    const revision = photoRevision.current;
    setVerifyingImages(true);
    setActionMessage(null);
    try {
      const res = await api.verifyBeforeAfterImages({
        grievance_id: selectedGrievance.id,
        version: selectedGrievance.case_version,
        before_base64: beforeImgBase64,
        before_mime: beforeImgMime,
        after_base64: afterImgBase64,
        after_mime: afterImgMime,
      });
      if (revision !== photoRevision.current) return;
      setImageAdvisory(res);
      await onRefreshAll();
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Image advisory verification failed.',
      });
    } finally {
      if (revision === photoRevision.current) setVerifyingImages(false);
    }
  };

  const {
    pending_review: pendingReviewCount,
    urgent: highPriorityCount,
    talukas: distinctTalukas,
  } = firstPage.scope;
  const followupRequestedCount = firstPage.followup_requested ?? 0;
  const scopedTaluka = role === 'JUNIOR_OFFICER' || role === 'OFFICER' ? taluka : null;
  const activeIncidents = incidents.filter(i => i.status === 'AI_PROPOSED' || i.status === 'CONFIRMED');

  const selectedApprovals = selectedGrievance
    ? approvals.filter((a) => a.grievance_id === selectedGrievance.id)
    : [];
  const proposalFor = (g: Grievance) => currentApproval(g, approvals, effectiveNow,
    categories.find(c => c.category_id === g.category_id)?.policy_version);
  const proposal = selectedGrievance && proposalFor(selectedGrievance);
  const actionDisabled = readOnly || updatingStatus || !!busyApprovalId || savingReply || savingWork;
  const editable = selectedGrievance && !['DRAFT', 'RESOLVED'].includes(selectedGrievance.status) && !selectedGrievance.workflow?.confirmation;
  const canStart = editable && selectedGrievance.status !== 'IN_PROGRESS' && selectedGrievance.category_id &&
    !selectedGrievance.workflow?.missing.length && !needsApproval(selectedGrievance);

  const formatSlaRemaining = (dueIso: string) => {
    const diffH = (Date.parse(dueIso) - Date.parse(effectiveNow)) / (1000 * 60 * 60);
    if (Number.isNaN(diffH)) return '—';
    if (diffH < 0) return `Breached ${Math.abs(diffH).toFixed(0)}h ago`;
    return `${diffH.toFixed(0)}h left`;
  };

  const handleApprove = async (approvalId: string) => {
    if (actionDisabled) return;
    setBusyApprovalId(approvalId);
    setActionMessage(null);
    try {
      const res = await api.approveAction(approvalId);
      setActionMessage({
        ok: true,
        text: res.grievance ? `${res.grievance.id} approved. Work order recorded for ${res.grievance.department_name}.` : res.reason,
      });
      if (res.grievance && onGrievanceUpdated) {
        onGrievanceUpdated(res.grievance);
        if (res.approval) onApprovalUpdated?.(res.approval);
      } else {
        await onRefreshAll();
      }
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Approval rejected.',
      });
      if (err instanceof ApiHttpError && [403, 409].includes(err.status)) await onRefreshAll();
    } finally {
      setBusyApprovalId(null);
    }
  };

  useEffect(() => {
    setOfficerActionNote('');
    setShowHashDetails(false);
    setShowImageVerify(false);
  }, [selectedGrievance?.id]);
  useEffect(() => {
    setRejectReason('');
    setManualReviewId(null);
  }, [proposal?.approval_id]);

  const updateAssignment = async (departmentId?: string) => {
    if (!selectedGrievance || actionDisabled || (!departmentId && !canStart)) return;
    const { id, case_version } = selectedGrievance;
    setUpdatingStatus(true);
    setActionMessage(null);
    const prevNote = officerActionNote;
    let rollback: (() => void) | undefined;
    if (departmentId) {
      const targetDept = departments.find((d) => d.department_id === departmentId);
      rollback = onOptimisticGrievance?.(id, (g) => ({
        ...g,
        department_id: departmentId,
        department_name: targetDept?.department_name ?? g.department_name,
      }));
    } else {
      rollback = onOptimisticGrievance?.(id, (g) => ({
        ...g,
        status: 'IN_PROGRESS',
      }));
      setOfficerActionNote('');
    }
    try {
      if (departmentId) {
        const result = await api.officerAssignDepartment(id, departmentId, case_version);
        const outcome = needsApproval(result) ? 'Review the new assignment before dispatch.' : 'Replacement work order recorded.';
        setActionMessage({ ok: true, text: `${id} reassigned to ${result.department_name}. ${outcome}` });
        if (onGrievanceUpdated) onGrievanceUpdated(result);
        else await onRefreshAll();
      } else {
        const updated = await api.officerUpdateStatus(id, 'IN_PROGRESS', case_version, prevNote.trim() || undefined);
        setActionMessage({ ok: true, text: `Field work started for ${id}.` });
        if (onGrievanceUpdated) onGrievanceUpdated(updated);
        else await onRefreshAll();
      }
    } catch (err) {
      rollback?.();
      if (!departmentId) setOfficerActionNote(prevNote);
      setActionMessage({
        ok: false,
        text:
          err instanceof ApiHttpError && err.status === 409
            ? 'Case changed on the server (409 Conflict). Reverted to latest server state.'
            : err instanceof Error
              ? err.message
              : 'Could not update the assignment.',
      });
      if (err instanceof ApiHttpError && err.status === 409) await onRefreshAll();
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleIncident = async (inc: IncidentView, action: 'confirm' | 'reject' | 'unlink', member?: string) => {
    const id = inc.incident_id;
    setBusyIncidentAction(`${id}:${action}`);
    setActionMessage(null);
    try {
      const updated = await api.reviewIncident(inc, action, member);
      const text = action === 'confirm'
        ? `Confirmed ${id}. A notice was posted to each newly linked ticket.`
        : action === 'reject' ? `Rejected the link for ${id}. All cases remain separate.`
        : updated.status === 'REJECTED' ? `Removed ${member}. No group remains for ${id}.`
        : `Removed ${member} from ${id}. The case keeps its history.`;
      setActionMessage({ ok: true, text });
      await onRefreshAll();
    } catch (err) {
      setActionMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not update the incident.' });
      if (err instanceof ApiHttpError && err.status === 409) await onRefreshAll();
    } finally {
      setBusyIncidentAction(null);
    }
  };

  const handleSaveCopilotDraft = async (publishToCitizen = false) => {
    if (!selectedGrievance || !editable || actionDisabled) return;
    setSavingReply(true);
    setActionMessage(null);
    const rollback = onOptimisticGrievance?.(selectedGrievance.id, (g) => ({
      ...g,
      copilot_draft: g.copilot_draft
        ? {
            ...g.copilot_draft,
            citizen_reply_en: draftReplyEn,
            citizen_reply_mr: draftReplyMr,
            ...(actionStepsDraft.length > 0 ? { action_plan: actionStepsDraft } : {}),
          }
        : g.copilot_draft,
    }));
    try {
      const updated = await api.officerSaveCopilotResponse(selectedGrievance.id, {
        version: selectedGrievance.case_version,
        citizen_reply_en: draftReplyEn,
        citizen_reply_mr: draftReplyMr,
        ...(actionStepsDraft.length > 0 ? { action_plan: actionStepsDraft } : {}),
        ...(publishToCitizen ? { publish_to_citizen: true } : {}),
      });
      setActionMessage({
        ok: true,
        text: publishToCitizen
          ? `Published Officer Copilot reply to Citizen Thread for ${updated.id} (case_version=v${updated.case_version}).`
          : `Saved bilingual Officer Copilot response for ${updated.id} (case_version=v${updated.case_version}).`,
      });
      if (onGrievanceUpdated) onGrievanceUpdated(updated);
      else await onRefreshAll();
    } catch (err) {
      rollback?.();
      setActionMessage({
        ok: false,
        text:
          err instanceof ApiHttpError && err.status === 409
            ? 'Case changed on the server (409 Conflict). Reverted Copilot draft.'
            : err instanceof Error
              ? err.message
              : 'Failed to save Copilot response.',
      });
      if (err instanceof ApiHttpError && err.status === 409) await onRefreshAll();
    } finally {
      setSavingReply(false);
    }
  };

  const handleToggleFlag = async (
    cat: CategoryMaster,
    field: 'sensitive' | 'identity_hiding' | 'auto_resolution_allowed'
  ) => {
    setActionMessage(null);
    const nextVal = !cat[field];
    const rollback = onOptimisticCategory?.(cat.category_id, { [field]: nextVal });
    try {
      const updated = await api.mutateCategory(cat.category_id, {
        [field]: nextVal,
      });
      setActionMessage({
        ok: true,
        text: `Updated ${updated.category_id} (${field}=${updated[field]}) at policy_version=${updated.policy_version}.`,
      });
      if (onCategoryUpdated) onCategoryUpdated(updated);
      else await onRefreshAll();
    } catch (err) {
      rollback?.();
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Mutation failed.',
      });
      if (err instanceof ApiHttpError && err.status === 409) await onRefreshAll();
    }
  };

  const handleHotSwapCsv = async () => {
    if (!csvText.trim()) return;
    setActionMessage(null);
    try {
      const res = await api.hotReloadCategories(csvText);
      setActionMessage({
        ok: true,
        text: `Hot-reloaded ${res.count} unseen Category Master rules at runtime.`,
      });
      setShowHotSwap(false);
      await onRefreshAll();
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'CSV reload failed.',
      });
    }
  };

  const handleLoadSampleUnseenCsv = () => {
    const sample = [
      'category_id,category,subcategory,responsible_department_id,responsible_department,default_assignee,sla_days,sensitive,identity_hiding,default_priority,auto_resolution_allowed,policy_note',
      'C003,Water Supply,Pipeline leakage,D002,Water Supply Department,Water Supply Duty Officer (Demo),1,True,True,CRITICAL,False,Unseen Eval Policy Override: Water leaks now sensitive + 1d SLA',
      'C009,Street Lighting and Electricity,Streetlight not working,D005,Electricity Distribution Department,Electricity Duty Officer (Demo),5,False,False,MEDIUM,True,Routine eligible',
    ].join('\n');
    setCsvText(sample);
  };

  const selectedAuditLogs = selectedGrievance
    ? auditLogs.filter((l) => l.grievance_id === selectedGrievance.id)
    : [];

  const handleRejectApproval = async (approvalId: string) => {
    if (actionDisabled || proposal?.approval_id !== approvalId) return;
    setBusyApprovalId(approvalId);
    setActionMessage(null);
    try {
      const res = await api.rejectApproval(
        approvalId,
        rejectReason.trim() || 'Officer requested manual site verification before dispatch.'
      );
      setRejectReason('');
      setActionMessage({ ok: true, text: `${res.grievance?.id ?? selectedGrievance?.id} is now in progress. You took responsibility for the field work. No order was dispatched.` });
      if (res.grievance && onGrievanceUpdated) {
        onGrievanceUpdated(res.grievance);
        if (res.approval) onApprovalUpdated?.(res.approval);
      } else {
        await onRefreshAll();
      }
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Rejection failed.',
      });
      if (err instanceof ApiHttpError && [403, 409].includes(err.status)) await onRefreshAll();
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleResetCategories = async () => {
    setActionMessage(null);
    try {
      const res = await api.resetCategories();
      setActionMessage({
        ok: true,
        text: `Restored ${res.count} default Nanded Category Master rules.`,
      });
      await onRefreshAll();
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Reset failed.',
      });
    }
  };

  const handleSetAutonomyMode = async (mode: AutonomyMode) => {
    setActionMessage(null);
    try {
      const res = await api.setAutonomyMode(mode);
      setActionMessage({
        ok: true,
        text: `Control Plane autonomy mode switched to ${res.autonomy_mode}.`,
      });
      await onRefreshAll();
    } catch (err) {
      setActionMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to update autonomy mode.',
      });
    }
  };

  return (
    <section
      aria-label="Officer Command Center"
      className={`@container flex flex-col gap-4 min-w-0 ${fullWidth ? 'w-full' : 'min-h-full'}`}
    >
      <div className="grid grid-cols-2 @min-[640px]:grid-cols-4 gap-2.5 @min-[640px]:gap-3.5">
        <SortedKpiTile label="Open cases" value={firstPage.scope.open} look="dark"
          sub={`${pendingReviewCount} awaiting review`} />
        <SortedKpiTile label="Urgent priority" value={highPriorityCount} look="note"
          sub="Open P1 and P2 cases" />
        <SortedKpiTile label="Pending approvals" value={pendingApprovalsCount}
          sub="Awaiting sign-off" />
        <SortedKpiTile label="Grouped incidents" value={activeIncidents.length}
          sub={`${activeIncidents.filter(i => i.status === 'AI_PROPOSED').length} proposed`} />
      </div>

      <div className="tactile-panel flex-1 min-w-0 overflow-clip">
      <div className="p-3 sm:px-5 sm:pt-4 border-b border-border bg-white space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-foreground">
                  {fullWidth ? 'Case overview' : 'Officer command desk'}
                </h2>
                {role && (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-column text-dim">
                    {role.replaceAll('_', ' ')} · {scopedTaluka || (role === 'JUNIOR_OFFICER' ? 'Taluka unassigned' : 'District-wide')}
                  </span>
                )}
              </div>
              <p className="text-[12.5px] text-dim">
                Review assignments, verify repairs and send updates.
              </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px] tabular-nums text-dim">
            {alerts.length > 0 ? (
              <span className="rounded-full px-3 py-1 bg-warn-tint text-warn-ink font-semibold">
                {alerts.length} deadline alert{alerts.length > 1 ? 's' : ''}
              </span>
            ) : (
              <span className="rounded-full px-3 py-1 bg-success-tint text-success-ink font-semibold">No active alerts</span>
            )}
            {readOnly && (
              <span className="font-semibold text-amber-900" role="status">
                Read-only · case actions and alerts paused
              </span>
            )}
            {selectedGrievance && (
              <a
                href={tracePath(selectedGrievance.trace_id)}
                target="_blank"
                rel="noreferrer"
                className="tactile-btn-secondary min-h-9 px-3 whitespace-nowrap inline-flex items-center"
              >
                View trace →
              </a>
            )}
            <button
              type="button"
              onClick={() => setOssModalOpen(true)}
              className="tactile-btn-secondary min-h-9 px-3 whitespace-nowrap"
            >
              Agent Tools (MCP)
            </button>
            <button
              type="button"
              onClick={() => setShowTelegramModal(true)}
              className="tactile-btn-secondary min-h-9 px-3 whitespace-nowrap"
            >
              Telegram Bot
            </button>
            <button
              type="button"
              disabled={readOnly || (selectedGrievance ? alertsRestricted(selectedGrievance) : !canAdmin)}
              onClick={() => openAlertModal(selectedGrievance, 'update')}
              className="tactile-btn-primary min-h-9 px-3 whitespace-nowrap disabled:opacity-50"
            >
              Send Update
            </button>
          </div>
        </div>

        <AnimatedTabs
          ariaLabel="Officer workspace views"
          className="@max-[780px]:grid! grid-cols-2 @min-[520px]:grid-cols-3 @max-[780px]:[&>button]:px-1 @max-[780px]:[&>button]:min-h-10"
          value={activeTab}
          onChange={onTabChange}
          items={[
            { id: 'queue', label: 'All Cases', count: firstPage.total },
            { id: 'copilot', label: 'Review & Act', count: pendingReviewCount || undefined },
            { id: 'incidents', label: 'Grouped Issues', count: incidents.length },
            { id: 'map', label: 'Civic Map' },
            { id: 'feedback', label: 'Feedback' },
            { id: 'policy', label: 'Rules & SLA' },
            { id: 'extensions', label: 'Extensions' },
            ...(canManageTeam ? [{ id: 'team' as const, label: 'Team & Roles' }] : []),
          ]}
        />
      </div>

      {actionMessage && (
        <div
          role="status"
          className={`mx-4 mt-3 px-4 py-2.5 text-[12.5px] font-medium rounded-2xl [overflow-wrap:anywhere] ${
            actionMessage.ok
              ? 'bg-success-tint text-success-ink'
              : 'bg-danger-tint text-danger-ink'
          }`}
        >
          {actionMessage.text}
        </div>
      )}

      {/* Tab Contents */}
      <div className="min-w-0 p-3 sm:p-5">
        {/* TAB 1: PRIORITY QUEUE */}
        {activeTab === 'queue' && (
          <div className="space-y-3">
            <div className="grid gap-3 @min-[780px]:grid-cols-[1.25fr_1fr]">
              <DepartmentSlaChart bottlenecks={bottlenecks} />
              <OfficerIntelligenceStrip mode="sla" revision={`${alerts.length}:${demoClockHours}`} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#55544F]">
              <p>Open a complaint to review the case and verify field work.</p>
              <div className="flex flex-wrap items-center gap-2">
                {pendingReviewCount > 0 && (
                  <button
                    type="button"
                    aria-pressed={statusFilter === 'PENDING_HUMAN_REVIEW'}
                    onClick={() => queue.filter({ status: statusFilter === 'PENDING_HUMAN_REVIEW' ? 'ALL' : 'PENDING_HUMAN_REVIEW' })}
                    className={`${statusFilter === 'PENDING_HUMAN_REVIEW' ? 'tactile-btn-primary' : 'tactile-btn-secondary'} rounded-full px-3 py-1.5`}
                  >
                    {statusFilter === 'PENDING_HUMAN_REVIEW' ? 'Show all statuses' : 'Needs review'}
                  </button>
                )}
                {(followupRequestedCount > 0 || followupFilter) && (
                  <button
                    type="button"
                    aria-pressed={followupFilter}
                    onClick={() => queue.filter({ followup: !followupFilter })}
                    className={`${followupFilter ? 'tactile-btn-primary' : 'tactile-btn-secondary'} rounded-full px-3 py-1.5`}
                  >
                    {followupFilter ? 'Show all tickets' : `Follow-ups requested (${followupRequestedCount})`}
                  </button>
                )}
                {(() => {
                  const pendingApprovalsInQueue = approvals.filter((a) => a.status === 'PENDING');
                  if (pendingApprovalsInQueue.length === 0) return null;
                  const firstPending = pendingApprovalsInQueue[0];
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectGrievance(firstPending.grievance_id);
                        onTabChange('copilot');
                      }}
                      className="tactile-btn-primary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                    >
                      Review Next Pending ({pendingApprovalsInQueue.length})
                    </button>
                  );
                })()}
              </div>
            </div>
            {/* Collapsible Search & Filter Bar */}
            <div className="tactile-recessed rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowQueueFilters((prev) => !prev)}
                aria-expanded={showQueueFilters}
                className="w-full px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-[#E8EFEA] transition-colors"
              >
                <div className="flex items-center gap-2 text-[#1E1E1C]">
                  <SvgSliders className="w-3.5 h-3.5 text-[#55544F]" />
                  <span className="font-medium tabular-nums" aria-live="polite">
                    {page ? page.total ? `Showing ${page.offset + 1}–${page.offset + page.items.length} of ${page.total} cases` : '0 cases' : queue.error ? 'Queue unavailable' : 'Loading cases…'}
                  </span>
                  {queue.filtered && (
                    <span className="px-2 py-0.5 text-[10px] font-mono bg-[#1E1E1C] text-white rounded-full">
                      Filtered
                    </span>
                  )}
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                  <span>{showQueueFilters ? 'Hide Filters' : 'Search & Filter'}</span>
                  <SvgChevron open={showQueueFilters} className="w-3.5 h-3.5" />
                </div>
              </button>

              {showQueueFilters && (
                <div className="p-3 border-t border-[#D4DFDA] bg-[#F4F3F0] flex flex-wrap items-center gap-2.5">
                  <input
                    type="text"
                    aria-label="Search grievances by ID, locality, or keyword"
                    value={searchQuery}
                    maxLength={200}
                    onChange={(e) => queue.filter({ q: e.target.value })}
                    placeholder="Search GRV ID, locality, keyword..."
                    className="flex-1 min-w-[150px] px-3 py-1 text-xs tactile-input rounded-full"
                  />

                  <label className="text-xs font-medium text-[#55544F] flex items-center gap-1">
                    Priority
                    <select
                      aria-label="Filter by priority"
                      value={priorityFilter}
                      onChange={(e) => queue.filter({ priority: e.target.value })}
                      className="px-2 py-1 text-xs tactile-input rounded-full"
                    >
                      <option value="ALL">All</option>
                      <option value="P1">P1 Critical</option>
                      <option value="P2">P2 High</option>
                      <option value="P3">P3 Medium</option>
                      <option value="P4">P4 Low</option>
                    </select>
                  </label>

                  <label className="text-xs font-medium text-[#55544F] flex items-center gap-1">
                    Taluka
                    <select
                      aria-label="Filter by taluka"
                      value={talukaFilter}
                      onChange={(e) => setTalukaFilter(e.target.value)}
                      className="px-2 py-1 text-xs tactile-input rounded-full"
                    >
                      <option value="ALL">All Talukas</option>
                      {distinctTalukas.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="text-xs font-medium text-[#55544F] flex items-center gap-1">
                    Status
                    <select
                      aria-label="Filter by status"
                      value={statusFilter}
                      onChange={(e) => queue.filter({ status: e.target.value })}
                      className="px-2 py-1 text-xs tactile-input rounded-full"
                    >
                      <option value="ALL">All</option>
                      <option value="SUBMITTED">Submitted</option>
                      <option value="IN_PROGRESS">In progress</option>
                      <option value="PENDING_HUMAN_REVIEW">Pending Human Review</option>
                      <option value="RESOLVED">Resolved</option>
                      <option value="WORK_ORDER_DISPATCHED">Dispatched</option>
                      <option value="REOPENED_DISPUTE">Reopened Dispute</option>
                    </select>
                  </label>
                  {queue.filtered && <button type="button" className="tactile-btn-secondary text-xs rounded-full px-3 py-1.5" onClick={queue.clear}>Clear filters</button>}
                </div>
              )}
            </div>

            {page && <QueuePages page={page} goTo={queue.goTo} />}
            {queue.error ? (
              <div role="alert" className="text-sm text-[#C81E1E]">{queue.error}{' '}
                <button className="underline" type="button" onClick={() => queue.goTo(queue.query.offset)}>Retry</button>
              </div>
            ) : !page ? null : page.items.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
                No grievances match the selected filters.
              </div>
            ) : (
              <div className="space-y-2.5">
                {page.items.map((g) => {
                  const isSelected = selectedGrievance?.id === g.id;
                  const caseAlert = alerts.find((a) => a.grievance_id === g.id);
                  const pendingApr = proposalFor(g);
                  const progress = caseProgress(g);
                  const missingDetails = g.workflow?.missing ?? [];
                  const openRow = () => {
                    onSelectGrievance(g.id);
                    onTabChange('copilot');
                  };
                  return (
                    <article key={g.id} className={`tactile-card p-3.5 rounded-xl space-y-2.5 ${isSelected ? 'ring-2 ring-[#1E1E1C] bg-white' : ''}`}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={openRow}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          openRow();
                        }
                      }}
                      className="w-full text-left rounded-lg cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-800 space-y-1.5 [overflow-wrap:anywhere]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-xs font-mono font-semibold text-[#1E1E1C]">
                            {g.id}
                          </span>
                          <span
                            className={`text-xs font-mono font-semibold ${
                              g.priority_band === 'P1'
                                ? 'text-[#C81E1E]'
                                : g.priority_band === 'P2'
                                ? 'text-[#1E1E1C]'
                                : 'text-[#1E1E1C]'
                            }`}
                          >
                            {g.priority_band} ({g.priority_score.toFixed(2)})
                          </span>
                          {g.sensitive && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#C81E1E]">
                              <SvgShieldSeal className="w-3.5 h-3.5" />
                              Sensitive
                            </span>
                          )}
                          {g.identity_hiding && (
                            <span className="text-xs font-mono font-semibold text-[#1E1E1C]">
                              Identity Masked
                            </span>
                          )}
                          {(g.followup_count ?? 0) > 0 && g.status !== 'RESOLVED' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FDF0DA] text-[#7A4F08] border border-[#FCD34D]">
                              Follow-up requested ({g.followup_count})
                            </span>
                          )}
                        </div>

                        <span title={progress.detail} className={`px-2 py-1 text-xs font-semibold rounded-lg ${
                          progress.step === 'resolved' ? 'bg-[#DDF1E5] text-[#1C7A4C]' : progress.step === 'review' ? 'bg-amber-50 text-amber-900' : 'bg-[#F1EFEA] text-[#1E1E1C]'
                        }`}>
                          {!g.category_id && g.status !== 'RESOLVED' ? 'Classify case' : missingDetails.length ? 'Awaiting details' : progressLabels[progress.step]}
                        </span>
                      </div>

                      <p className="text-xs text-[#1E1E1C] line-clamp-2 leading-relaxed">{g.ai_summary}</p>

                      <div className="text-xs text-[#55544F] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{g.taluka} / {g.locality}</span>
                        {!g.identity_hiding && !g.sensitive && g.citizen_name_masked !== 'Withheld' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              Citizen: <strong className="font-medium text-[#1E1E1C]">{g.citizen_name_masked}</strong>
                              {g.citizen_contact_masked && g.citizen_contact_masked !== 'Withheld'
                                ? ` (${g.citizen_contact_masked})`
                                : ''}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{g.sentiment}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {Math.round(g.confidence * 100)}% conf
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[#2C3D3A]">Intake: {g.policy_decision}</span>
                        {g.incident_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#1E1E1C] font-mono font-semibold">{g.incident_id}</span>
                          </>
                        )}
                      </div>

                      {(g.status === 'PENDING_HUMAN_REVIEW' ||
                        (g.escalation_reasons && g.escalation_reasons.length > 0)) && (
                        <div className="text-[11px] font-medium text-[#1E1E1C] bg-[#F1EFEA] border border-[#B2CFCB] rounded-lg px-2 py-1">
                          <span className="font-mono font-semibold">
                            Rule Fired: {g.escalation_rule_id ?? g.policy_rule_id}
                          </span>
                          {g.is_danger_case && (
                            <span className="ml-2 font-semibold text-[#C81E1E]">
                              [Danger · 112 Advisory Shown]
                            </span>
                          )}
                          {g.escalation_reasons && g.escalation_reasons[0] && (
                            <span className="block text-[10px] text-[#1E1E1C] truncate mt-0.5">
                              {g.escalation_reasons[0]}
                            </span>
                          )}
                        </div>
                      )}

                      {g.priority_breakdown.hazard_cues.length > 0 && (
                        <div className="text-[11px] font-medium text-[#1E1E1C]">
                          Holistic Impact: {g.priority_breakdown.hazard_cues.slice(0, 3).join(', ')} ·{' '}
                          {g.priority_breakdown.floor_applied
                            ? `Severity-elevated to ${g.priority_band} (${g.priority_breakdown.distinct_citizens} citizen${g.priority_breakdown.distinct_citizens > 1 ? 's' : ''})`
                            : `${g.priority_breakdown.distinct_citizens} citizen${g.priority_breakdown.distinct_citizens > 1 ? 's' : ''} affected`}
                        </div>
                      )}

                        <p className="text-xs text-[#55544F]">
                          {g.department_name} ({g.status})
                        </p>
                    </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs pt-2.5 border-t border-[#E8EFEA]">
                          <span
                            className={`mr-auto font-mono tabular-nums ${
                              caseAlert ? 'text-[#1E1E1C] font-semibold' : 'text-[#55544F]'
                            }`}
                          >
                            {g.status === 'RESOLVED' ? 'Closed' : caseAlert ? caseAlert.alert_type : formatSlaRemaining(g.workflow?.deadline || g.due_at)}
                          </span>
                          {pendingApr && missingDetails.length === 0 && g.category_id && (
                            <button
                              type="button"
                              title={`Approve and dispatch to ${g.department_name}`}
                              disabled={actionDisabled}
                              onClick={() => {
                                openRow();
                                void handleApprove(pendingApr.approval_id);
                              }}
                              className="tactile-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full disabled:opacity-50"
                            >
                              <SvgCheckBadge className="w-3 h-3" />
                              <span>
                                {busyApprovalId === pendingApr.approval_id
                                  ? 'Approving...'
                                  : 'Approve'}
                              </span>
                            </button>
                          )}
                          {['field', 'review', 'verification', 'evidence'].includes(progress.step) && (
                            <button type="button" onClick={openRow} className="tactile-btn-secondary text-xs px-3 py-2 rounded-full">
                              {progress.step === 'review' ? 'Review evidence' : 'Field work'}
                            </button>
                          )}
                          {alertsRestricted(g) ? <span className="text-[#55544F]">Internal only</span> : (
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => openAlertModal(g, caseAlert ? 'escalation' : 'update')}
                              className="tactile-btn-secondary px-3 py-2 text-xs font-medium rounded-full disabled:opacity-50"
                            >
                              Send Alert
                            </button>
                          )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: OFFICER COPILOT & CRYPTOGRAPHIC APPROVALS */}
        {activeTab === 'copilot' && (
          <div className="space-y-3">
            {!selectedGrievance ? (
              <div className="p-8 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
                Select a grievance from the Priority Queue to inspect Copilot evidence and approvals.
              </div>
            ) : (
              <>
                {/* Essential Case Summary Card (Always Visible) */}
                <div className="p-4 tactile-card rounded-2xl space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-xs font-mono font-semibold text-[#1E1E1C]">
                        {selectedGrievance.id}
                      </span>
                      <span className="text-xs text-[#55544F] truncate">
                        {selectedGrievance.category_id} · {selectedGrievance.subcategory_name}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {alertsRestricted(selectedGrievance) ? (
                        <span className="text-xs text-[#55544F]">External alerts restricted</span>
                      ) : (
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => openAlertModal(selectedGrievance, 'update')}
                          className="tactile-btn-secondary px-3.5 py-2 text-xs font-medium rounded-full disabled:opacity-50"
                        >
                          Send Alert
                        </button>
                      )}
                      <span title="Original intake policy and current case version"
                        className={`text-xs font-mono font-semibold ${
                          selectedGrievance.policy_decision === 'ALLOW'
                            ? 'text-[#1C7A4C]'
                            : selectedGrievance.policy_decision === 'ASK'
                            ? 'text-[#1E1E1C]'
                            : 'text-[#C81E1E]'
                        }`}
                      >
                        Intake: <span>{selectedGrievance.policy_decision} · v{selectedGrievance.case_version}</span>
                      </span>
                    </div>
                  </div>

                  {!alertsRestricted(selectedGrievance) && <RecentCaseDeliveries key={selectedGrievance.id}
                    messages={outbox.filter(m => m.grievance_id === selectedGrievance.id)} />}

                  {selectedGrievance.identity_hiding || selectedGrievance.sensitive || selectedGrievance.citizen_name_masked === 'Withheld' ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs bg-[#F1EFEA] border border-[#B2CFCB] rounded-xl text-[#1E1E1C]">
                      <div className="flex items-center gap-2">
                        <SvgShieldSeal className="w-4 h-4 shrink-0 text-[#1E1E1C]" />
                        <span>
                          <strong className="font-semibold">Identity Masked:</strong> Citizen PII (
                          {selectedGrievance.citizen_name_masked} · {selectedGrievance.citizen_contact_masked}) withheld
                          from downstream department work orders.
                        </span>
                      </div>
                      {(selectedGrievance.followup_count ?? 0) > 0 && selectedGrievance.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          onClick={() =>
                            document
                              .getElementById(`case-thread-${selectedGrievance.id}`)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#FDF0DA] text-[#7A4F08] border border-[#FCD34D] hover:bg-[#FCE6BA]"
                        >
                          Review Follow-up ({selectedGrievance.followup_count}) ↓
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs bg-[#F4F3F0] border border-[#D4DFDA] rounded-xl text-[#2C3D3A]">
                      <span>
                        <strong className="font-semibold text-[#1E1E1C]">Reporter:</strong>{' '}
                        {selectedGrievance.citizen_name_masked}
                        {selectedGrievance.citizen_contact_masked && selectedGrievance.citizen_contact_masked !== 'Withheld'
                          ? ` · ${selectedGrievance.citizen_contact_masked}`
                          : ''}
                      </span>
                      {(selectedGrievance.followup_count ?? 0) > 0 && selectedGrievance.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          onClick={() =>
                            document
                              .getElementById(`case-thread-${selectedGrievance.id}`)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#FDF0DA] text-[#7A4F08] border border-[#FCD34D] hover:bg-[#FCE6BA]"
                        >
                          Review Follow-up ({selectedGrievance.followup_count}) ↓
                        </button>
                      )}
                    </div>
                  )}

                  <div className="space-y-1 text-xs">
                    <div className="text-[#55544F] font-medium flex flex-wrap items-center justify-between gap-1">
                      <span>Original Citizen Input ({selectedGrievance.language.toUpperCase()})</span>
                      <span className="font-mono text-[#55544F]">
                        {selectedGrievance.taluka} / {selectedGrievance.locality}
                      </span>
                    </div>
                    <p className="text-[#1E1E1C] bg-[#F4F3F0] p-2.5 rounded-xl border border-[#D4DFDA] leading-relaxed [overflow-wrap:anywhere]">
                      {selectedGrievance.original_text}
                    </p>
                  </div>

                  {/* Step-by-Step Visual Grievance Journey Timeline */}
                  <GrievanceJourneyTimeline grievance={selectedGrievance} />
                </div>

                {/* Primary Action Panel: Pending Human Approval OR Officer Lifecycle Actions (Above Field Details for instant 1-click access) */}
                {(() => {
                  const apr = proposal;
                  const processedApprovals = selectedApprovals.filter((a) => a.status !== 'PENDING');
                  const missingDetails = selectedGrievance.workflow?.missing ?? [];
                  const manual = manualReviewId === apr?.approval_id;
                  const awaitingAssignment = editable && needsApproval(selectedGrievance);
                  const lastDecision = processedApprovals.find(a => a.approval_id === selectedGrievance.workflow?.approvalId);

                  return (
                    <div className="space-y-3">
                      {/* 1. Pending Human Approval Card (Only when genuinely awaiting approval) */}
                      {apr && (
                        <div
                          className="p-4 tactile-card rounded-2xl space-y-3 border-[#B2CFCB]"
                          style={{ background: 'linear-gradient(135deg, #FFFFFF 0%, #F1EFEA 100%)' }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-sm font-semibold text-[#1E1E1C]">
                              <SvgShieldSeal className="w-4 h-4 shrink-0" />
                              <span>Review assignment</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowHashDetails((v) => !v)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E1E1C] hover:underline whitespace-nowrap"
                            >
                              <span>{showHashDetails ? 'Hide SHA-256' : 'Inspect SHA-256'}</span>
                              <SvgChevron open={showHashDetails} className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {missingDetails.length > 0 && (
                            <div className="px-3 py-2 rounded-xl bg-white border border-[#B2CFCB] text-[11px] text-[#1E1E1C]">
                              <strong className="font-semibold text-[#1E1E1C]">Waiting on citizen answers:</strong>{' '}
                              {missingDetails.join(', ')}. Dispatch approval unlocks once required policy answers are submitted.
                            </div>
                          )}

                            <div key={apr.approval_id} className="space-y-2.5 text-xs [overflow-wrap:anywhere]">
                              <div className="p-2.5 rounded-xl bg-white/80 border border-[#B2CFCB] text-xs text-[#2C3D3A] space-y-1.5">
                                <div>
                                  Dispatch work order to{' '}
                                  <span className="font-semibold text-[#1E1E1C]">
                                    {selectedGrievance.department_name}
                                  </span>{' '}
                                  ({selectedGrievance.priority_band} · {selectedGrievance.taluka} /{' '}
                                  {selectedGrievance.locality})
                                </div>
                                <div className="font-mono text-[11px] text-[#1E1E1C]">
                                  {selectedGrievance.escalation_rule_id ?? selectedGrievance.policy_rule_id} · {alertsRestricted(selectedGrievance) ? 'Internal only' : 'Work order'}
                                </div>
                                {selectedGrievance.escalation_reasons &&
                                  selectedGrievance.escalation_reasons.length > 0 && (
                                    <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-[#1E1E1C]">
                                      {selectedGrievance.escalation_reasons.map((r, i) => (
                                        <li key={i}>{r}</li>
                                      ))}
                                    </ul>
                                  )}
                                {showHashDetails && selectedGrievance.decider_result && (
                                  <div className="font-mono text-[10px] text-[#55544F] pt-1 border-t border-[#B2CFCB]/70">
                                    Decider ({selectedGrievance.decider_result.model} · {selectedGrievance.decider_result.status} · {selectedGrievance.decider_result.latency_ms}ms): danger={selectedGrievance.decider_result.probabilities.danger ?? 'n/a'}, protected={selectedGrievance.decider_result.probabilities.protected ?? 'n/a'}, category_fits={selectedGrievance.decider_result.probabilities.category_fits ?? 'n/a'}
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={actionDisabled || missingDetails.length > 0 || !selectedGrievance.department_id}
                                  onClick={() => handleApprove(apr.approval_id)}
                                  className="tactile-btn-primary inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-full disabled:opacity-60"
                                >
                                  <SvgCheckBadge className="w-3.5 h-3.5" />
                                  <span>
                                    {busyApprovalId === apr.approval_id
                                      ? 'Saving decision…'
                                      : 'Approve & Dispatch Work Order'}
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  disabled={actionDisabled}
                                  aria-expanded={manual}
                                  onClick={() => setManualReviewId(manual ? null : apr.approval_id)}
                                  className="tactile-btn-secondary inline-flex items-center gap-1 px-3 py-2.5 text-xs rounded-full disabled:opacity-60"
                                >
                                  <SvgCrossBadge className="w-3.5 h-3.5" />
                                  <span>{manual ? 'Cancel' : 'Handle manually'}</span>
                                </button>
                              </div>

                              {manual && (
                                <fieldset disabled={actionDisabled} className="space-y-2 min-w-0 p-3 rounded-xl border border-[#D4DFDA] bg-white">
                                  <p>This rejects the proposed dispatch. You take responsibility for field work and the case moves to In progress.</p>
                                  <input type="text" aria-label="Approval rejection reason" value={rejectReason}
                                    maxLength={300} onChange={e => setRejectReason(e.target.value)} placeholder="Reason for manual handling (optional)"
                                    className="w-full px-3 py-2 tactile-input rounded-lg" />
                                  <button type="button" onClick={() => handleRejectApproval(apr.approval_id)}
                                    className="tactile-btn-secondary px-3 py-2 rounded-full">Reject dispatch &amp; take responsibility</button>
                                </fieldset>
                              )}

                              {showHashDetails && (
                                <div className="pt-2 border-t border-[#B2CFCB] space-y-2">
                                  <div className="flex items-center justify-between text-[11px] font-mono text-[#55544F]">
                                    <span>
                                      {apr.approval_id} · case_v{apr.case_version} · policy_v{apr.policy_version}
                                    </span>
                                    <span className="font-semibold text-[#1E1E1C]">{apr.status}</span>
                                  </div>
                                  <div className="text-[#55544F] font-mono break-all text-[10px] bg-[#F4F3F0] p-2 rounded-lg border border-[#D4DFDA]">
                                    SHA-256: {apr.payload_hash}
                                  </div>
                                  {canSimulate && <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={actionDisabled}
                                      onClick={() =>
                                        api
                                          .approveAction(apr.approval_id, {
                                            ...apr.action_payload,
                                            department_id: 'D999_TAMPERED',
                                          })
                                          .catch((err) =>
                                            setActionMessage({
                                              ok: false,
                                              text: err instanceof Error ? err.message : 'Tamper blocked',
                                            })
                                          )
                                      }
                                      className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-[#C81E1E] rounded-full whitespace-nowrap"
                                    >
                                      <SvgShieldSeal className="w-3 h-3" />
                                      <span>Simulate Tamper Attack</span>
                                    </button>
                                  </div>}
                                </div>
                              )}
                            </div>
                        </div>
                      )}

                      {/* 2. Officer Workflow Next-Step Actions (Always available once approved or when no pending token) */}
                      {!apr && (
                        <div className="p-4 tactile-card rounded-2xl space-y-3 border-[#DCD9D2] bg-white">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1E1E1C]">
                              <SvgCheckBadge
                                className={`w-4 h-4 shrink-0 ${
                                  selectedGrievance.status === 'RESOLVED'
                                    ? 'text-[#1C7A4C]'
                                    : selectedGrievance.workflow?.confirmation
                                    ? 'text-[#0F766E]'
                                    : 'text-[#1E1E1C]'
                                }`}
                              />
                              <span>
                                {selectedGrievance.status === 'RESOLVED' ? 'Case resolved'
                                  : selectedGrievance.workflow?.confirmation ? 'Waiting for the citizen’s decision'
                                  : !selectedGrievance.category_id ? 'Classify this case below'
                                  : awaitingAssignment ? 'Waiting for a current approval request'
                                  : selectedGrievance.status === 'REOPENED_DISPUTE' ? 'Reopened for a new site check'
                                  : lastDecision?.status === 'REJECTED' ? 'Manual field work · dispatch declined'
                                  : lastDecision?.status === 'CONSUMED' ? 'Assignment approved · work order dispatched'
                                  : 'Field work'}
                              </span>
                            </div>

                            {processedApprovals.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setShowHashDetails((v) => !v)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] hover:text-[#1E1E1C] whitespace-nowrap"
                              >
                                <span>
                                  {showHashDetails ? 'Hide SHA-256 Proof' : 'SHA-256 Proof'}
                                </span>
                                <SvgChevron open={showHashDetails} className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {selectedGrievance.status === 'RESOLVED' && (
                            <div className="p-3 rounded-xl bg-[#DDF1E5] border border-[#BFE3CD] space-y-2 text-xs">
                              <div className="flex items-start justify-between gap-3">
                                <div className="space-y-1">
                                  <div className="font-semibold text-[#1C7A4C]">
                                    {selectedGrievance.workflow?.events.at(-1)?.actor === 'Citizen'
                                      ? 'Repair confirmed by citizen'
                                      : 'Case closed · update posted to ticket'}
                                  </div>
                                  <p className="text-[11px] text-[#14532D]/80">
                                    Citizen can reopen and continue this same ticket if the issue persists.
                                  </p>
                                  {(selectedGrievance.workflow?.note || selectedGrievance.resolution_notes) && (
                                    <p className="text-[#14532D] leading-relaxed">
                                      {selectedGrievance.workflow?.note || selectedGrievance.resolution_notes}
                                    </p>
                                  )}
                                </div>
                                {selectedGrievance.workflow?.proof?.preview && (
                                  <img
                                    src={selectedGrievance.workflow.proof.preview}
                                    alt="Officer completion proof"
                                    className="w-16 h-16 rounded-lg object-cover border border-[#BFE3CD] shrink-0"
                                  />
                                )}
                              </div>
                              {!alertsRestricted(selectedGrievance) && !readOnly && (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => openAlertModal(selectedGrievance, 'update')}
                                    className="tactile-btn-secondary px-3 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                                  >
                                    Send Closure Alert
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {selectedGrievance.status !== 'RESOLVED' && selectedGrievance.workflow?.confirmation && (
                            <div className="p-3 rounded-xl bg-[#F1EFEA] border border-[#B2CFCB] space-y-2.5 text-xs">
                              <div className="flex items-start justify-between gap-3">
                                <div className="space-y-1 min-w-0">
                                  <div className="font-semibold text-[#1E1E1C]">
                                    Officer repair verification submitted — Citizen confirms next to close
                                  </div>
                                  {selectedGrievance.workflow.note && (
                                    <p className="text-[#2C3D3A] leading-relaxed">
                                      <strong>Recorded note:</strong> {selectedGrievance.workflow.note}
                                    </p>
                                  )}
                                  <p className="text-[11px] text-[#55544F]">
                                    Safeguard: Only the reporting citizen can confirm final resolution (1-tap via Telegram or Citizen Portal).
                                  </p>
                                </div>
                                {selectedGrievance.workflow.proof?.preview && (
                                  <img
                                    src={selectedGrievance.workflow.proof.preview}
                                    alt="Submitted repair proof"
                                    className="w-16 h-16 rounded-lg object-cover border border-[#B2CFCB] shrink-0"
                                  />
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                {!alertsRestricted(selectedGrievance) && !readOnly && (
                                  <button
                                    type="button"
                                    onClick={() => openAlertModal(selectedGrievance, 'confirm_request')}
                                    className="tactile-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap"
                                  >
                                    <span>Compose repair confirmation request</span>
                                  </button>
                                )}
                                {onOpenCitizenView && (
                                  <button
                                    type="button"
                                    onClick={onOpenCitizenView}
                                    className="tactile-btn-secondary inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap"
                                  >
                                    <span>Open Citizen View to Confirm &rarr;</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {awaitingAssignment && selectedGrievance.category_id && (
                            <p className="text-xs text-[#55544F]">This version has no current proposal.{' '}
                              <button type="button" className="underline" onClick={onRefreshAll}>Refresh case</button>
                            </p>
                          )}
                          {editable && !awaitingAssignment && <div className="space-y-2.5 text-xs">
                            {canStart && <input
                              type="text"
                              aria-label="Field start note"
                              maxLength={1000}
                              disabled={actionDisabled}
                              value={officerActionNote}
                              onChange={(e) => setOfficerActionNote(e.target.value)}
                              placeholder="Optional start note, e.g. crew arrived on site"
                              className="w-full px-3 py-1.5 text-xs tactile-input rounded-xl"
                            />}

                            <div className="flex flex-wrap items-center gap-2">
                              {canStart && (
                                  <button
                                    type="button"
                                    disabled={actionDisabled}
                                    onClick={() => updateAssignment()}
                                    className="tactile-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                                  >
                                    <span>{updatingStatus ? 'Starting…' : 'Start field work'}</span>
                                  </button>
                              )}

                              <button
                                type="button"
                                className="tactile-btn-secondary px-3 py-1.5 rounded-full text-xs font-medium"
                                onClick={() =>
                                  document
                                    .getElementById(`work-${selectedGrievance.id}`)
                                    ?.scrollIntoView({ block: 'start' })
                                }
                              >
                                {readOnly ? 'View field work' : 'Verify field work & photos'} ↓
                              </button>
                            </div>
                          </div>}

                          {/* Collapsible SHA-256 Consumption Proof & Red-Team Replay Defense Check */}
                          {showHashDetails && processedApprovals.length > 0 && (
                            <div className="pt-2.5 border-t border-[#D4DFDA] space-y-2 text-xs">
                              {processedApprovals.map((apr) => (
                                <div
                                  key={apr.approval_id}
                                  className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA] space-y-2"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#55544F]">
                                    <span>
                                      {apr.approval_id} · case_v{apr.case_version} · policy_v{apr.policy_version}
                                    </span>
                                    <span className="font-semibold text-[#1C7A4C]">{apr.status}</span>
                                  </div>
                                  <div className="text-[#55544F] font-mono break-all text-[10px]">
                                    SHA-256: {apr.payload_hash}
                                  </div>
                                  {canSimulate && apr.status === 'CONSUMED' && (
                                    <button
                                      type="button"
                                      disabled={actionDisabled || !editable}
                                      onClick={() => handleApprove(apr.approval_id)}
                                      className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-[#C81E1E] rounded-full whitespace-nowrap"
                                    >
                                      <SvgShieldSeal className="w-3 h-3" />
                                      <span>Test Replay Attack (Expect 403)</span>
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Field Verification & Task Workflow */}
                <CaseWork
                  key={selectedGrievance.id}
                  g={selectedGrievance}
                  departments={departments}
                  categories={categories}
                  refresh={onRefreshAll}
                  onGrievanceUpdated={onGrievanceUpdated}
                  role={role}
                  userId={userId}
                  readOnly={readOnly}
                  locked={actionDisabled}
                  onSaving={setSavingWork}
                />

                {/* Closed-Loop Dispute Learning Memory Caution (Advisory Only) */}
                {selectedGrievance.copilot_draft?.dispute_learning?.should_warn && (
                  <div
                    role="status"
                    aria-label="Closed-loop dispute learning caution"
                    className="p-3.5 rounded-2xl bg-[#F1EFEA] border border-[#B2CFCB] space-y-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#1E1E1C] flex items-center gap-1.5">
                        <SvgShieldSeal className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />
                        <span>Closed-Loop Dispute Memory Caution</span>
                      </span>
                      <span className="font-mono text-[10px] font-semibold text-[#1E1E1C]">
                        {selectedGrievance.copilot_draft.dispute_learning.advisory_label}
                      </span>
                    </div>
                    <p className="text-[#1E1E1C] leading-relaxed">
                      {selectedGrievance.copilot_draft.dispute_learning.advisory_message}
                    </p>
                    <div className="font-mono text-[11px] text-[#1E1E1C] tabular-nums">
                      Live disputes: {selectedGrievance.copilot_draft.dispute_learning.live_disputes_count}/
                      {selectedGrievance.copilot_draft.dispute_learning.live_resolved_or_disputed_count} (
                      {selectedGrievance.copilot_draft.dispute_learning.live_dispute_rate_pct}%) · Historical
                      dissatisfaction: {selectedGrievance.copilot_draft.dispute_learning.historical_negative_count}/
                      {selectedGrievance.copilot_draft.dispute_learning.historical_sample_size} (
                      {selectedGrievance.copilot_draft.dispute_learning.historical_dissatisfaction_pct}%)
                    </div>
                  </div>
                )}

                <CaseThreadPanel
                  grievance={selectedGrievance}
                  mode="officer"
                  readOnly={readOnly}
                  onGrievanceUpdated={(updated) => {
                    if (onGrievanceUpdated) onGrievanceUpdated(updated);
                    else void onRefreshAll();
                  }}
                />

                {/* Officer Resolution Copilot Plan (Concise 3 Steps) */}
                {selectedGrievance.copilot_draft && (
                  <div className="p-4 tactile-card rounded-2xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                        Officer Resolution Copilot Plan
                      </h3>
                      <span className="text-xs font-mono tabular-nums text-[#55544F]">
                        P75: {selectedGrievance.copilot_draft.p75_resolution_hours > 0 ? `${selectedGrievance.copilot_draft.p75_resolution_hours}h` : 'Unavailable'}
                      </span>
                    </div>

                    <ol className="space-y-1 text-xs text-[#1E1E1C]">
                      {(actionStepsDraft.length > 0
                        ? actionStepsDraft
                        : selectedGrievance.copilot_draft.action_plan
                      ).map((step, idx) => (
                        <li key={idx}>
                          <span className="font-mono font-semibold text-[#55544F]">{idx + 1}.</span> {step}
                        </li>
                      ))}
                    </ol>

                    {/* Collapsible 1: Editable Marathi & English Citizen Responses */}
                    <div className="pt-2 border-t border-[#D4DFDA]">
                      <button
                        type="button"
                        onClick={() => setShowEditDrafts((v) => !v)}
                        aria-expanded={showEditDrafts}
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 tactile-recessed rounded-xl text-xs hover:bg-[#E8EFEA] transition-colors"
                      >
                        <span className="font-medium text-[#1E1E1C]">
                          Citizen Reply Drafts (Marathi &amp; English)
                        </span>
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                          <span>{showEditDrafts ? 'Hide drafts' : !editable || readOnly ? 'View drafts' : 'Customize Reply'}</span>
                          <SvgChevron open={showEditDrafts} className="w-3.5 h-3.5" />
                        </div>
                      </button>

                      {showEditDrafts && (
                        <fieldset disabled={actionDisabled || !editable} className="mt-2.5 space-y-2 text-xs min-w-0">
                          <label className="block space-y-1">
                            <span className="text-[11px] text-[#55544F]">
                              Marathi Response Draft (मराठी प्रतिसाद)
                            </span>
                            <textarea
                              rows={2}
                              value={draftReplyMr}
                              onChange={(e) => setDraftReplyMr(e.target.value)}
                              className="w-full p-2 text-xs tactile-input rounded-lg"
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] text-[#55544F]">English Response Draft</span>
                            <textarea
                              rows={2}
                              value={draftReplyEn}
                              onChange={(e) => setDraftReplyEn(e.target.value)}
                              className="w-full p-2 text-xs tactile-input rounded-lg"
                            />
                          </label>
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSaveCopilotDraft(false)}
                              className="tactile-btn-secondary px-3.5 py-1.5 text-xs font-medium rounded-full"
                            >
                              {savingReply ? 'Saving…' : 'Save Edited Draft'}
                            </button>
                            <button
                              type="button"
                              disabled={!draftReplyEn.trim()}
                              onClick={() => void handleSaveCopilotDraft(true)}
                              className="tactile-btn-primary px-3.5 py-1.5 text-xs font-medium rounded-full disabled:opacity-50"
                            >
                              {savingReply ? 'Publishing…' : 'Publish Reply to Citizen Thread'}
                            </button>
                          </div>
                        </fieldset>
                      )}
                    </div>

                    {/* Collapsible 2: Top-3 Nanded Historical RAG Cases */}
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowRagEvidence((v) => !v)}
                        aria-expanded={showRagEvidence}
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 tactile-recessed rounded-xl text-xs hover:bg-[#E8EFEA] transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-medium text-[#1E1E1C]">
                            Historical RAG Evidence ({selectedGrievance.copilot_draft.evidence_cases.length} Nanded Matches)
                          </span>
                          <span className="text-[10px] text-[#1E1E1C] font-medium hidden sm:inline">
                            Advisory Only
                          </span>
                        </div>
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] shrink-0">
                          <span>{showRagEvidence ? 'Hide Cases' : 'Inspect Matches'}</span>
                          <SvgChevron open={showRagEvidence} className="w-3.5 h-3.5" />
                        </div>
                      </button>

                      {showRagEvidence && (
                        <div className="mt-2 divide-y divide-[#D4DFDA] border border-[#D4DFDA] rounded-xl bg-[#F4F3F0]">
                          {selectedGrievance.copilot_draft.evidence_cases.map((ev) => (
                            <div key={ev.grievance_id} className="p-2.5 text-xs space-y-1">
                              <div className="flex items-center justify-between text-[#1E1E1C]">
                                <span className="font-mono font-semibold">{ev.grievance_id}</span>
                                <span className="font-mono tabular-nums text-[#2C3D3A]">
                                  sim {ev.similarity_score.toFixed(2)} · {ev.taluka}/{ev.locality}
                                </span>
                              </div>
                              <p className="text-[#55544F]">{ev.complaint_text}</p>
                              <p className="text-[#1C7A4C] font-medium">
                                Resolution: {ev.resolution_text}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {!alertsRestricted(selectedGrievance) && selectedGrievance.status !== 'DRAFT' && (
                  <DuplicateLookup key={selectedGrievance.id} g={selectedGrievance} select={onSelectGrievance} />
                )}

                {/* Collapsible: Search Nanded Precedents (RAG & 800-Case History) */}
                <div className="tactile-card rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowPrecedentExplorer((v) => !v)}
                    aria-expanded={showPrecedentExplorer}
                    className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
                  >
                    <div>
                      <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                        Search Nanded Precedents (RAG &amp; 800-Case History)
                      </span>
                      <span className="ml-2 text-[10px] text-[#1E1E1C] font-medium">
                        Advisory Only
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                      <span>{showPrecedentExplorer ? 'Hide Search' : 'Explore History'}</span>
                      <SvgChevron open={showPrecedentExplorer} className="w-3.5 h-3.5" />
                    </div>
                  </button>
                  {showPrecedentExplorer && (
                    <div className="p-4 pt-2 border-t border-[#D4DFDA] bg-[#F4F3F0]/60">
                      <RagPrecedentExplorer
                        initialQuery={selectedGrievance.normalized_english_query}
                        categoryId={selectedGrievance.category_id}
                        taluka={selectedGrievance.taluka}
                        onInsertActionStep={(step) => {
                          setActionStepsDraft((prev) =>
                            prev.includes(step) ? prev : [...prev, step]
                          );
                          setActionMessage({
                            ok: true,
                            text: `Added precedent step to Copilot action plan for ${selectedGrievance.id}.`,
                          });
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Live Policy Time-Machine & Counterfactual Replay (0 LLM calls) */}
                <PolicyTimeMachinePanel grievance={selectedGrievance} />

                {/* Collapsible 3: Priority Math, Manual Department Override & Case Timeline */}
                <div className="tactile-card rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowOverrideAndMath((v) => !v)}
                    aria-expanded={showOverrideAndMath}
                    className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
                  >
                    <div>
                      <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                        Priority Math &amp; Manual Officer Override
                      </span>
                      <span className="ml-2 font-mono text-[#55544F]">
                        ({selectedGrievance.priority_band} · {selectedGrievance.priority_score.toFixed(2)})
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                      <span>{showOverrideAndMath ? 'Collapse' : 'Expand Controls'}</span>
                      <SvgChevron open={showOverrideAndMath} className="w-3.5 h-3.5" />
                    </div>
                  </button>

                  {showOverrideAndMath && (
                    <div className="p-4 pt-2 border-t border-[#D4DFDA] space-y-3 bg-[#F4F3F0]/60">
                      <div className="text-xs text-[#55544F] space-y-1">
                        <div className="font-semibold text-[#1E1E1C]">
                          Deterministic Priority Formula Breakdown:
                        </div>
                        <ul className="space-y-0.5 text-[#55544F]">
                          {selectedGrievance.priority_breakdown.reasons.map((r, i) => (
                            <li key={i}>• {r}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs pt-2 border-t border-[#D4DFDA]">
                        <label className="space-y-1 text-[#55544F]">
                          <span>Reassign Department</span>
                          <select
                            aria-label="Reassign department"
                            value={selectedGrievance.department_id ?? ''}
                            disabled={actionDisabled || !selectedGrievance.category_id || selectedGrievance.status === 'RESOLVED'}
                            onChange={(e) => updateAssignment(e.target.value)}
                            className="w-full px-2.5 py-1.5 tactile-input rounded-lg"
                          >
                            {departments.map((d) => (
                              <option key={d.department_id} value={d.department_id}>
                                {d.department_id} · {d.department_name}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="space-y-1 text-[#55544F]">
                          <span>Work status</span>
                          <select
                            aria-label="Update grievance status"
                            value={selectedGrievance.status}
                            disabled={actionDisabled || !canStart}
                            onChange={() => updateAssignment()}
                            className="w-full px-2.5 py-1.5 tactile-input rounded-lg"
                          >
                            {selectedGrievance.status!=='IN_PROGRESS'&&<option disabled value={selectedGrievance.status}>{selectedGrievance.status}</option>}
                            <option value="IN_PROGRESS" disabled={!selectedGrievance.category_id}>
                              {selectedGrievance.category_id ? 'IN_PROGRESS' : 'IN_PROGRESS (classify first)'}
                            </option>
                          </select>
                        </label>
                      </div>

                      {selectedAuditLogs.length > 0 && (
                        <div className="pt-2 border-t border-[#D4DFDA] space-y-1 text-[11px]">
                          <div className="text-[#55544F] font-medium">
                            Action History (AI_SYSTEM vs Human)
                          </div>
                          {selectedAuditLogs.slice(0, 5).map((log) => (
                            <div
                              key={log.log_id}
                              className="flex items-center justify-between gap-2 text-[#1E1E1C] font-mono"
                            >
                              <span className="truncate">
                                {log.operation} ({log.rule_id})
                              </span>
                              <span className="text-[#55544F] shrink-0">{log.actor}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Collapsible 4: Before / After Image Verification (P2 Advisory Only) */}
                {selectedGrievance.category_id && editable && !readOnly && !alertsRestricted(selectedGrievance) && (
                <div className="tactile-card rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowImageVerify((v) => !v)}
                    aria-expanded={showImageVerify}
                    className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <SvgShieldSeal className="w-3.5 h-3.5 text-[#55544F] shrink-0" />
                      <span className="font-medium text-[#1E1E1C] truncate">
                        Photo preview · advisory only
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F] shrink-0">
                      <span>{showImageVerify ? 'Hide' : 'Inspect Photos'}</span>
                      <SvgChevron open={showImageVerify} className="w-3.5 h-3.5" />
                    </div>
                  </button>

                  {showImageVerify && (
                    <div className="p-3.5 pt-2 border-t border-[#D4DFDA] space-y-3 text-xs bg-[#F4F3F0]/70">
                      <p className="text-[11px] text-[#55544F] leading-relaxed">
                        Preview a comparison without changing the case. This tool strips metadata and may send the selected images to a configured vision provider.
                        Use <strong>Field work</strong> above to record evidence and check available time and location data.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <label className="block space-y-1 p-2.5 bg-white border border-[#D4DFDA] rounded-xl">
                          <span className="text-[11px] font-medium text-[#55544F]">
                            Before Photo (JPG/PNG/WebP · Max 8MB · Auto-Compressed)
                          </span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => {
                              void handleImageFileSelect(e.target.files?.[0], 'before');
                              e.target.value = '';
                            }}
                            className="block w-full text-[11px] text-[#2C3D3A]"
                          />
                          {beforeImgName && (
                            <span className="text-[10px] font-mono text-[#1C7A4C] block truncate">
                              {beforeImgName} · {beforeImgMeta}
                            </span>
                          )}
                        </label>
                        <label className="block space-y-1 p-2.5 bg-white border border-[#D4DFDA] rounded-xl">
                          <span className="text-[11px] font-medium text-[#55544F]">
                            After Photo (JPG/PNG/WebP · Max 8MB · Auto-Compressed)
                          </span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => {
                              void handleImageFileSelect(e.target.files?.[0], 'after');
                              e.target.value = '';
                            }}
                            className="block w-full text-[11px] text-[#2C3D3A]"
                          />
                          {afterImgName && (
                            <span className="text-[10px] font-mono text-[#1C7A4C] block truncate">
                              {afterImgName} · {afterImgMeta}
                            </span>
                          )}
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={verifyingImages || !afterImgBase64 || !beforeImgBase64}
                          onClick={handleRunImageAdvisory}
                          className="tactile-btn-primary px-3 py-1.5 text-xs rounded-full disabled:opacity-50"
                        >
                          {verifyingImages ? 'Analyzing…' : 'Preview comparison'}
                        </button>
                      </div>

                      {imageAdvisory && (
                        <div className="p-3 rounded-xl bg-white border border-[#B2CFCB] space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-mono font-semibold text-[#1E1E1C]">
                              {imageAdvisory.advisory_label}
                            </span>
                            <span className="text-[11px] font-mono text-[#55544F]">
                              {imageAdvisory.model_used.endsWith('(Vision Advisory)')
                                ? `Estimated visual progress: ${Math.round(imageAdvisory.estimated_completion_score * 100)}%`
                                : 'Manual inspection required'}
                            </span>
                          </div>
                          {imageAdvisory.local && <PhotoAssessment finding={imageAdvisory.local} />}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-[#1E1E1C]">
                            <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
                              <div className="font-semibold text-[#55544F] mb-0.5">Before Observation</div>
                              <p>{imageAdvisory.before_observation}</p>
                            </div>
                            <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
                              <div className="font-semibold text-[#55544F] mb-0.5">After Observation</div>
                              <p>{imageAdvisory.after_observation}</p>
                            </div>
                          </div>
                          <div className="text-[11px] text-[#2C3D3A]">
                            <div className="font-semibold text-[#1E1E1C] mb-1">
                              Officer Verification Checklist ({imageAdvisory.model_used})
                            </div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {imageAdvisory.recommended_officer_checks.map((chk, idx) => (
                                <li key={idx}>{chk}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: INCIDENT INTELLIGENCE & DEMO SLA CLOCK */}
        {activeTab === 'incidents' && (
          <div className="space-y-3.5">
            <OfficerIntelligenceStrip mode="disputes" revision={firstPage.items.map((g) => g.id + g.case_version).join(':')} />
            <Patterns readOnly={readOnly} refresh={onRefreshAll} revision={firstPage.items.map(g=>g.id+g.case_version).join(':')}/>
            {/* Primary Focus: Duplicate Incident Clusters (Zero Silent Merge) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C] flex items-center gap-1.5">
                  <SvgNodeGraph className="w-4 h-4 text-[#1E1E1C]" />
                  <span>Related reports</span>
                </h3>
                <span className="text-xs text-[#55544F]">
                  All individual IDs preserved
                </span>
              </div>

              {incidents.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
                  No related reports to review yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {incidents.map((inc) => {
                    const isIncOpen = expandedIncidentId === inc.incident_id;
                    const disabled = !!busyIncidentAction || autonomyMode === 'READ_ONLY';
                    const bandOrder = { P1: 1, P2: 2, P3: 3, P4: 4 };
                    const topMember = [...inc.members].sort(
                      (a, b) => bandOrder[a.priority_band] - bandOrder[b.priority_band] || b.priority_score - a.priority_score
                    )[0];
                    const clusterHazards = [...new Set(inc.members.flatMap(m => m.hazard_cues))].slice(0, 3);
                    const resolved = inc.members.filter(m => m.case_status === 'RESOLVED').length;
                    return (
                      <div
                        key={inc.incident_id}
                        className="p-4 tactile-card rounded-2xl space-y-2.5 [overflow-wrap:anywhere]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="text-xs font-mono font-semibold text-[#1E1E1C]">
                              {inc.incident_id}
                            </span>
                            <span className="mx-1.5 text-[#647874]">·</span>
                            <span className="text-xs font-medium text-[#1E1E1C]">{inc.title}</span>
                          </div>
                          <span className={`text-xs font-mono font-semibold ${inc.status === 'RESOLVED' ? 'text-[#1C7A4C]' : 'text-[#1E1E1C]'}`}>
                            {inc.status}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="text-xs text-[#55544F] space-y-0.5">
                            <div>
                              Reporters:{' '}
                              <span className="font-mono tabular-nums font-semibold text-[#1E1E1C]">
                                {inc.distinct_citizen_count}
                              </span>{' '}
                              · Resolved:{' '}
                              <span className="font-mono font-semibold text-[#1E1E1C]">
                                {resolved}/{inc.members.length}
                              </span>
                            </div>
                            {topMember && (
                              <div className="text-[11px] text-[#1E1E1C] font-medium">
                                Highest priority: {topMember.priority_band} ({topMember.priority_score.toFixed(2)}) ·{' '}
                                {inc.taluka} / {inc.locality}
                                {clusterHazards.length > 0 ? ` · Cues: ${clusterHazards.join(', ')}` : ''}
                              </div>
                            )}
                            <p>Each reporter confirms their own repair. Linking keeps every reference open for tracking.</p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={disabled || inc.status === 'CONFIRMED' || inc.status === 'RESOLVED' || inc.members.length < 2}
                              onClick={() => handleIncident(inc, 'confirm')}
                              className={`inline-flex items-center gap-1 px-3 py-1 text-xs font-medium rounded-full whitespace-nowrap disabled:opacity-60 ${
                                inc.status === 'CONFIRMED' || inc.status === 'RESOLVED'
                                  ? 'bg-[#1C7A4C] text-white border border-[#1C7A4C] shadow-sm'
                                  : 'tactile-btn-primary'
                              }`}
                            >
                              <SvgCheckBadge className="w-3.5 h-3.5" />
                              <span>
                                {busyIncidentAction === `${inc.incident_id}:confirm`
                                  ? 'Confirming...'
                                  : inc.status === 'CONFIRMED' || inc.status === 'RESOLVED'
                                  ? 'Cluster Confirmed'
                                  : inc.members.length < 2 ? 'Group dissolved'
                                  : inc.status === 'REJECTED'
                                  ? 'Re-Confirm Cluster'
                                  : 'Confirm Cluster'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={disabled || inc.status === 'REJECTED'}
                              onClick={() => handleIncident(inc, 'reject')}
                              className={`inline-flex items-center gap-1 px-3 py-1 text-xs font-medium rounded-full whitespace-nowrap disabled:opacity-60 ${
                                inc.status === 'REJECTED'
                                  ? 'bg-[#FBE7E1] text-[#C81E1E] border border-[#F3C4B7] shadow-sm'
                                  : 'tactile-btn-secondary'
                              }`}
                            >
                              <SvgCrossBadge className="w-3.5 h-3.5" />
                              <span>
                                {busyIncidentAction === `${inc.incident_id}:reject`
                                  ? 'Rejecting...'
                                  : inc.status === 'REJECTED'
                                  ? 'Link Rejected'
                                  : 'Reject Link'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {/* Collapsible Member Tickets & Unlink Controls */}
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedIncidentId((prev) =>
                                prev === inc.incident_id ? null : inc.incident_id
                              )
                            }
                            aria-expanded={isIncOpen}
                            className="w-full flex items-center justify-between gap-2 px-3 py-1.5 tactile-recessed rounded-xl text-xs hover:bg-[#E8EFEA] transition-colors"
                          >
                            <span className="font-medium text-[#1E1E1C]">
                              Member Tickets ({inc.members.length})
                            </span>
                            <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                              <span>{isIncOpen ? 'Hide Members' : inc.status === 'REJECTED' ? 'Inspect' : 'Inspect / Unlink'}</span>
                              <SvgChevron open={isIncOpen} className="w-3.5 h-3.5" />
                            </div>
                          </button>

                          {isIncOpen && (
                            <div className="mt-2 divide-y divide-[#D4DFDA] border border-[#D4DFDA] rounded-xl bg-[#F4F3F0]">
                              {inc.members.map((m) => (
                                <div
                                  key={m.id}
                                  className="p-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#55544F]"
                                >
                                  <div className="min-w-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onSelectGrievance(m.grievance_id);
                                        onTabChange('copilot');
                                      }}
                                      className="font-semibold text-[#1E1E1C] hover:underline"
                                    >
                                      {m.grievance_id}
                                    </button>
                                    <span> · {m.case_status} · {m.link_state}</span>
                                    <div className="font-sans mt-1">Match {m.composite_score.toFixed(2)} · text {m.similarity_score.toFixed(2)} · location {m.geo_score.toFixed(2)} · time {m.temporal_score.toFixed(2)}</div>
                                  </div>
                                  {inc.status !== 'REJECTED' && <button
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => handleIncident(inc, 'unlink', m.grievance_id)}
                                    className="tactile-btn-secondary px-3 py-1.5 text-xs font-sans rounded-full disabled:opacity-60"
                                  >
                                    Unlink Ticket
                                  </button>}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Collapsible: Proactive SLA Intelligence & Demo Clock */}
            <div className="tactile-card rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSlaClock((v) => !v)}
                aria-expanded={showSlaClock}
                className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <SvgClockDial className="w-4 h-4 text-[#1E1E1C]" />
                  <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                    SLA alerts &amp; forecasts{canSimulate && ' · Demo clock'}
                  </span>
                  <span className="font-mono font-semibold text-[#1E1E1C]">
                    ({demoClockHours > 0 && `+${demoClockHours}h · `}{alerts.length} Alert{alerts.length === 1 ? '' : 's'})
                  </span>
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                  <span>{showSlaClock ? 'Collapse' : canSimulate ? 'Simulate Time' : 'View alerts'}</span>
                  <SvgChevron open={showSlaClock} className="w-3.5 h-3.5" />
                </div>
              </button>

              {showSlaClock && (
                <div className="p-4 pt-2 border-t border-[#D4DFDA] space-y-3 bg-[#F4F3F0]/60">
                  <p className="text-[11px] text-[#55544F]">
                    Deadlines follow the active policy. Forecasts use synthetic historical records and are estimates.
                  </p>
                  <DemoClock demoClockHours={demoClockHours} effectiveNow={effectiveNow}
                    canSimulate={canSimulate} onRefreshAll={onRefreshAll} />

                  {alerts.length > 0 && (
                    <div className="divide-y divide-[#B2CFCB] border border-[#B2CFCB] rounded-xl bg-[#F1EFEA]">
                      {alerts.map((al) => {
                        const matchedCase =
                          firstPage.items.find((g) => g.id === al.grievance_id) ?? null;
                        return (
                          <div key={al.alert_id} className="p-2.5 text-xs space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[#1E1E1C] font-semibold">
                              <span>
                                {al.alert_type} · {al.grievance_id}
                              </span>
                              <span>
                                {al.alert_type !== 'SLA_BREACHED' &&
                                  (al.predicted_hours > 0
                                    ? `Conditional P75: ${al.predicted_hours}h · `
                                    : 'Forecast unavailable · ')}
                                SLA {al.sla_hours}h
                              </span>
                            </div>
                            <p className="text-[#2C3D3A]">{al.evidence_summary}</p>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {matchedCase && !alertsRestricted(matchedCase) && (
                                <button
                                  type="button"
                                  disabled={readOnly}
                                  onClick={() => openAlertModal(matchedCase, 'escalation')}
                                  className="tactile-btn-primary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap disabled:opacity-50"
                                >
                                  Quick SLA Alert
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectGrievance(al.grievance_id);
                                  onTabChange('copilot');
                                }}
                                className="tactile-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-full whitespace-nowrap"
                              >
                                Open Case
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Collapsible: Department Bottlenecks & Nanded 16-Taluka Hotspots */}
            <div className="tactile-card rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowDistrictIntel((v) => !v)}
                aria-expanded={showDistrictIntel}
                className="w-full px-4 py-3 flex items-center justify-between gap-2 text-xs text-left hover:bg-[#F4F3F0] transition-colors"
              >
                <div>
                  <span className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                    Department Bottlenecks &amp; 16-Taluka Hotspots
                  </span>
                  <span className="ml-2 text-[11px] text-[#1E1E1C] font-medium">
                    (Active cases and synthetic history)
                  </span>
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[#55544F]">
                  <span>{showDistrictIntel ? 'Collapse' : 'View Analytics'}</span>
                  <SvgChevron open={showDistrictIntel} className="w-3.5 h-3.5" />
                </div>
              </button>

              {showDistrictIntel && (
                <div className="p-4 pt-2 border-t border-[#D4DFDA] space-y-3 bg-[#F4F3F0]/60">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    {bottlenecks.slice(0, 4).map((b) => (
                      <div
                        key={b.department_id}
                        className="p-2.5 bg-white border border-[#D4DFDA] rounded-xl space-y-0.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-[#1E1E1C]">
                            {b.department_id}
                          </span>
                          <span
                            className={`font-mono font-semibold ${
                              b.risk_level === 'HIGH'
                                ? 'text-[#C81E1E]'
                                : b.risk_level === 'MODERATE'
                                ? 'text-[#1E1E1C]'
                                : 'text-[#1C7A4C]'
                            }`}
                          >
                            {b.risk_level}{b.p75_hours > 0 && b.sla_hours > 0 ? ` (${b.bottleneck_ratio}x)` : ''}
                          </span>
                        </div>
                        <div className="text-[#1E1E1C] truncate font-medium">
                          {b.department_name}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-[#55544F]">
                          Open: {b.active_open_cases} · P75: {b.p75_hours > 0 ? `${b.p75_hours}h` : 'Unavailable'} · SLA {b.sla_hours > 0 ? `${b.sla_hours}h` : 'Unavailable'}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="pt-2 border-t border-[#D4DFDA] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-[#1E1E1C]">
                        All 16 Nanded Taluka Hotspots (GIS Spatial View)
                      </span>
                      <AnimatedTabs
                        size="sm"
                        ariaLabel="Taluka hotspot visualization mode"
                        value={hotspotViewMode}
                        onChange={setHotspotViewMode}
                        items={[
                          { id: 'map', label: 'GIS Map' },
                          { id: 'grid', label: '16-Taluka Grid' },
                        ]}
                      />
                    </div>

                    {hotspotViewMode === 'map' ? (
                      <NandedGisMap
                        hotspots={hotspots}
                        selectedTaluka={talukaFilter}
                        onSelectTaluka={(taluka) => {
                          setTalukaFilter(taluka);
                          if (taluka !== 'ALL') {
                            setShowQueueFilters(true);
                            onTabChange('queue');
                          }
                        }}
                      />
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        {hotspots.map((h) => {
                          const isHigh = h.active_cases >= 2 || h.historical_cases >= 65;
                          const isMed = !isHigh && (h.active_cases >= 1 || h.historical_cases >= 45);
                          return (
                            <button
                              key={h.taluka}
                              type="button"
                              onClick={() => {
                                setTalukaFilter(h.taluka);
                                setShowQueueFilters(true);
                                onTabChange('queue');
                              }}
                              className={`p-2 text-left rounded-lg border transition-[background-color,border-color,color,opacity,transform,box-shadow] hover:shadow-sm ${
                                talukaFilter === h.taluka
                                  ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                                  : isHigh
                                  ? 'bg-[#FBE7E1] border-[#F3C4B7] hover:border-[#F87171]'
                                  : isMed
                                  ? 'bg-[#F1EFEA] border-[#B2CFCB] hover:border-[#8EDDC6]'
                                  : 'bg-white border-[#D4DFDA] hover:border-[#D4DFDA]'
                              }`}
                            >
                              <div
                                className={`font-semibold truncate ${
                                  talukaFilter === h.taluka ? 'text-white' : 'text-[#1E1E1C]'
                                }`}
                              >
                                {h.taluka}
                              </div>
                              <div
                                className={`font-mono tabular-nums ${
                                  talukaFilter === h.taluka ? 'text-[#D4DFDA]' : 'text-[#55544F]'
                                }`}
                              >
                                {h.active_cases} act · {h.historical_cases} hist
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: LIVE POLICY MUTATOR (UNSEEN DATA PROOF) */}
        {activeTab === 'policy' && (
          <div className="space-y-3.5">
            {canAdmin ? (
              <>
            <OfficerIntelligenceStrip mode="stats" revision={String(firstPage.total)} />
            <div className="p-3.5 tactile-card rounded-2xl space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                    How Policies, SLAs &amp; Local Rules Work
                  </h3>
                  <p className="text-[11px] text-[#55544F]">
                    Plain-English guide to what this screen controls while the app is running.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onTabChange('extensions')}
                  className="tactile-btn-secondary px-3 py-1.5 text-[11px] font-medium rounded-full whitespace-nowrap"
                >
                  Open V2–V4 Presets &amp; Rule Checker
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] text-[#55544F]">
                <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                  <strong className="text-[#1E1E1C] block mb-0.5">1. Update Policies (V1 → V4)</strong>
                  Upload the 4 policy CSVs together (never <code>policy_cases.csv</code>) or use V2–V4 presets in Extensions. Open cases keep their Case ID, date, and history, and ask only for newly missing details.
                </div>
                <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                  <strong className="text-[#1E1E1C] block mb-0.5">2. SLA Deadlines &amp; Local Rules</strong>
                  Deadline = original submission date + effective SLA calendar days. A matching taluka row in <code>local_rules.csv</code> overrides department &amp; SLA, but can never turn off master safety locks.
                </div>
                <div className="p-2.5 rounded-xl bg-[#F4F3F0] border border-[#D4DFDA]">
                  <strong className="text-[#1E1E1C] block mb-0.5">3. Proof &amp; Escalation Rules</strong>
                  V3 adds <code>before_after</code> vs <code>officer_note</code> repair proof rules. V4 adds <code>escalation_hours</code> (Supervisor | Senior, default 24h | 12h) before flagging Human Intervention.
                </div>
              </div>
            </div>
            <PolicyUpload refresh={onRefreshAll} active={categories.find(c=>'fields' in c)?.policy_version??1} readOnly={readOnly} />
            <div className="p-3.5 tactile-card rounded-2xl space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#1E1E1C]">
                  Control Plane Autonomy Mode
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['GUARDED', 'ASK_ALWAYS', 'LOW_RISK', 'READ_ONLY'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleSetAutonomyMode(m)}
                      className={`px-2.5 py-1 text-[11px] font-mono rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] ${
                        autonomyMode === m
                          ? 'tactile-btn-primary text-white'
                          : 'tactile-btn-secondary'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-[#55544F]">
                {autonomyMode === 'GUARDED' &&
                  'Eligible routine work orders go to configured operators. Sensitive or uncertain cases require officer review. Protected cases stay internal. Citizens can reopen a ticket after field completion.'}
                {autonomyMode === 'ASK_ALWAYS' &&
                  'Strict human-in-the-loop mode: every AI write action pauses in PENDING_HUMAN_REVIEW awaiting officer approval.'}
                {autonomyMode === 'LOW_RISK' &&
                  'Only eligible low and medium priority cases can dispatch automatically. High and critical cases require officer approval.'}
                {autonomyMode === 'READ_ONLY' &&
                  'Observation-only mode: all AI write operations and outbound dispatches are hard-blocked (DENY) for manual handling.'}
              </p>
            </div>

            <WebhookBridgePanel readOnly={readOnly} onConfigUpdated={onRefreshAll} />
            {categories.some(c=>'fields' in c) ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                      Active Policy Rules, SLA &amp; Evidence Table (V{categories.find(c => 'fields' in c)?.policy_version ?? 2})
                    </div>
                    <p className="text-[11px] text-[#55544F]">
                      Showing {categories.length} categories from the live policy snapshot. Upload a newer policy pack above to change rules safely without restarting.
                    </p>
                  </div>
                </div>
                <div className="tactile-card rounded-2xl overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F4F3F0] border-b border-[#D4DFDA] text-[#55544F]">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">ID</th>
                        <th className="py-2.5 px-3 font-medium">Subcategory</th>
                        <th className="py-2.5 px-3 font-medium">Default Dept</th>
                        <th className="py-2.5 px-2 font-medium text-center">SLA</th>
                        <th className="py-2.5 px-2 font-medium text-center">Proof Mode</th>
                        <th className="py-2.5 px-2 font-medium text-center">Escalation</th>
                        <th className="py-2.5 px-3 font-medium">Questions</th>
                        <th className="py-2.5 px-2 font-medium text-center">Safety</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#D4DFDA]">
                      {categories.map((cat) => {
                        const versioned = cat as CategoryMaster & {
                          fields?: string[];
                          mode?: string;
                          hours?: number[];
                        };
                        return (
                          <tr key={cat.category_id} className="hover:bg-[#F4F3F0]">
                            <td className="py-2 px-3 font-mono font-semibold text-[#1E1E1C] whitespace-nowrap">
                              {cat.category_id}
                            </td>
                            <td className="py-2 px-3 text-[#1E1E1C] max-w-[180px] truncate" title={cat.subcategory}>
                              {cat.subcategory}
                            </td>
                            <td className="py-2 px-3 text-[#55544F] max-w-[180px] truncate" title={cat.responsible_department}>
                              <span className="font-mono text-[#1E1E1C]">{cat.responsible_department_id}</span> · {cat.responsible_department}
                            </td>
                            <td className="py-2 px-2 text-center font-mono tabular-nums text-[#1E1E1C]">
                              {cat.sla_days}d
                            </td>
                            <td className="py-2 px-2 text-center font-mono text-[11px] text-[#55544F]">
                              {versioned.mode ?? 'original'}
                            </td>
                            <td className="py-2 px-2 text-center font-mono text-[11px] text-[#55544F] whitespace-nowrap">
                              {versioned.hours?.length === 2 ? `${versioned.hours[0]}h | ${versioned.hours[1]}h` : '24h | 12h'}
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-[#55544F]">
                              {versioned.fields?.length ? versioned.fields.join(', ') : 'None'}
                            </td>
                            <td className="py-2 px-2 text-center whitespace-nowrap">
                              {cat.sensitive || cat.identity_hiding || !cat.auto_resolution_allowed ? (
                                <span className="px-2 py-0.5 font-mono rounded-full text-[10px] border bg-[#FBE7E1] text-[#B23A1E] border-[#F3C4B7]">
                                  {cat.sensitive ? 'Sensitive' : cat.identity_hiding ? 'Mask ID' : 'Review'}
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 font-mono rounded-full text-[10px] border bg-[#DDF1E5] text-[#1C7A4C] border-[#BFE3CD]">
                                  Auto-eligible
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : <>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                Category Master Runtime Policy Flags
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleResetCategories}
                  className="tactile-btn-secondary px-3 py-1.5 text-xs rounded-full whitespace-nowrap"
                >
                  Reset 30 CSV
                </button>
                <button
                  type="button"
                  onClick={() => setShowHotSwap((v) => !v)}
                  className="tactile-btn-primary px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap"
                >
                  Hot-Swap CSV
                </button>
              </div>
            </div>

            {showHotSwap && (
              <div className="p-4 tactile-card rounded-2xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1E1E1C]">
                    Hot-Reload Unseen Category Master CSV (Zero Restart)
                  </span>
                  <button
                    type="button"
                    onClick={handleLoadSampleUnseenCsv}
                    className="text-xs font-medium text-[#1E1E1C] underline"
                  >
                    Load Unseen Eval Sample
                  </button>
                </div>
                <textarea
                  rows={4}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="Paste grievance_category_master.csv content..."
                  className="w-full p-2.5 text-xs font-mono tactile-input rounded-xl"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleHotSwapCsv}
                    className="tactile-btn-primary px-3.5 py-1.5 text-xs font-medium rounded-full"
                  >
                    Apply Hot-Reload
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHotSwap(false)}
                    className="tactile-btn-secondary px-3 py-1.5 text-xs rounded-full"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="tactile-card rounded-2xl overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F3F0] border-b border-[#D4DFDA] text-[#55544F]">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">ID</th>
                    <th className="py-2.5 px-3 font-medium">Subcategory</th>
                    <th className="py-2.5 px-2 font-medium text-center">SLA</th>
                    <th className="py-2.5 px-2 font-medium text-center">Sensitive</th>
                    <th className="py-2.5 px-2 font-medium text-center">Mask ID</th>
                    <th className="py-2.5 px-2 font-medium text-center">Auto-Close</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D4DFDA]">
                  {categories.map((cat) => (
                    <tr key={cat.category_id} className="hover:bg-[#F4F3F0]">
                      <td className="py-2 px-3 font-mono font-semibold text-[#1E1E1C]">
                        {cat.category_id}{' '}
                        <span className="text-[10px] text-[#55544F]">v{cat.policy_version}</span>
                      </td>
                      <td className="py-2 px-3 text-[#1E1E1C] max-w-[180px] truncate">
                        {cat.subcategory}
                      </td>
                      <td className="py-2 px-2 text-center font-mono tabular-nums text-[#55544F]">
                        {cat.sla_days}d
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          aria-label={`Toggle sensitive for ${cat.category_id}`}
                          onClick={() => handleToggleFlag(cat, 'sensitive')}
                          className={`px-2.5 py-0.5 font-mono rounded-full text-xs border ${
                            cat.sensitive
                              ? 'bg-[#FBE7E1] text-[#B23A1E] border-[#F3C4B7]'
                              : 'bg-[#F4F3F0] text-[#55544F] border-[#D4DFDA]'
                          }`}
                        >
                          {String(cat.sensitive)}
                        </button>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          aria-label={`Toggle identity_hiding for ${cat.category_id}`}
                          onClick={() => handleToggleFlag(cat, 'identity_hiding')}
                          className={`px-2.5 py-0.5 font-mono rounded-full text-xs border ${
                            cat.identity_hiding
                              ? 'bg-[#F1EFEA] text-[#1E1E1C] border-[#B2CFCB]'
                              : 'bg-[#F4F3F0] text-[#55544F] border-[#D4DFDA]'
                          }`}
                        >
                          {String(cat.identity_hiding)}
                        </button>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          aria-label={`Toggle auto_resolution_allowed for ${cat.category_id}`}
                          onClick={() => handleToggleFlag(cat, 'auto_resolution_allowed')}
                          className={`px-2.5 py-0.5 font-mono rounded-full text-xs border ${
                            cat.auto_resolution_allowed
                              ? 'bg-[#DDF1E5] text-[#1C7A4C] border-[#BFE3CD]'
                              : 'bg-[#F4F3F0] text-[#55544F] border-[#D4DFDA]'
                          }`}
                        >
                          {String(cat.auto_resolution_allowed)}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>}
              </>
            ) : (
              <div className="p-4 tactile-card rounded-2xl space-y-1.5 text-xs leading-relaxed">
                <h3 className="font-serif-editorial text-base font-medium text-[#1E1E1C]">
                  Policy &amp; district controls
                </h3>
                <p className="text-[#55544F]">
                  Policy pack activation, district statistics, category flags, autonomy settings and notification
                  controls require an administrator account. You can still review cases, evidence, transfers and case
                  history from the other tabs.
                </p>
              </div>
            )}
          </div>
        )}

        {activeTab === 'extensions' && (
          <div className="space-y-4">
            <ExtensionsWorkbench
              selectedGrievance={selectedGrievance}
              departments={departments}
              categories={categories}
              talukas={firstPage.scope.talukas}
              role={role}
              userId={userId}
              readOnly={readOnly}
              canSimulate={canSimulate}
              demoClockHours={demoClockHours}
              effectiveNow={effectiveNow}
              onRefreshAll={onRefreshAll}
              onGrievanceUpdated={onGrievanceUpdated}
              canAdmin={canAdmin}
              grievances={page?.items ?? firstPage.items}
              onSelectGrievanceId={onSelectGrievance}
              onReview={() => onTabChange('copilot')}
            />
            <ControlPlaneTelemetryPanel />
          </div>
        )}

        {activeTab === 'map' && (
          <Suspense
            fallback={
              <div role="status" className="p-6 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
                Loading civic issue map…
              </div>
            }
          >
            <CivicIssueMapPanel
              isStaff
              onSelectTalukaForQueue={(taluka) => {
                setTalukaFilter(taluka);
                setShowQueueFilters(true);
                onTabChange('queue');
              }}
            />
          </Suspense>
        )}

        {activeTab === 'feedback' && (
          <FeedbackAnalyticsDashboard
            isAdmin={canAdmin}
            onSelectGrievance={(id) => {
              onSelectGrievance(id);
              onTabChange('copilot');
            }}
          />
        )}

        {activeTab === 'team' && canManageTeam && (
          <div className="tactile-card p-4 sm:p-5 rounded-2xl space-y-4">
            <div className="space-y-1">
              <h3 className="text-lg font-semibold text-foreground">
                Team &amp; Roles
              </h3>
              <p className="text-sm text-dim leading-relaxed">
                Junior officers work in their assigned taluka. Supervisors and administrators cover the district.
              </p>
            </div>
            <StaffAccessManager currentRole={role} />
          </div>
        )}
      </div>
      </div>

      {showManualAlertModal && (
        <ManualAlertModal
          open
          readOnly={readOnly}
          onClose={() => setShowManualAlertModal(false)}
          grievance={alertTarget}
          initialTemplate={alertModalContext.template ?? 'update'}
          onSent={onRefreshAll}
        />
      )}
      <OssIntegrationsModal
        isOpen={ossModalOpen}
        onClose={() => setOssModalOpen(false)}
      />
      <TelegramIntegrationModal
        open={showTelegramModal}
        onClose={() => setShowTelegramModal(false)}
        onTicketsUpdated={onRefreshAll}
      />
    </section>
  );
};
