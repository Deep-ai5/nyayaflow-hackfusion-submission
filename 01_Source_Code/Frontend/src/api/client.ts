import type {
  ApprovalRequest,
  AssistantConversation,
  AssistantGrievanceContext,
  AssistantMessage,
  AuditLog,
  AuthConfigResponse,
  AuthUser,
  AutonomyMode,
  CaseHistory,
  CaseMessage,
  CaseMessageKind,
  CategoryMaster,
  ChannelDeliveryReceipt,
  CitizenFeedback,
  CounterfactualPolicyProfileId,
  CounterfactualReplayResult,
  DepartmentBottleneck,
  DepartmentDirectory,
  DisputeLearningSignal,
  ExpectedPipelineStage,
  ExternalTraceLinks,
  ExternalWebhookReceipt,
  FeedbackAnalyticsResponse,
  FeedbackCategory,
  FeedbackResolutionStatus,
  Grievance,
  GrievanceStatus,
  IncidentView,
  IntakeDraftResponse,
  LanguageCode,
  MapFiltersResponse,
  MapHotspotsResponse,
  NotificationChannelsStatus,
  NyayaRole,
  ObservabilityPlatformStatus,
  OutboxMessage,
  PersistenceStatusInfo,
  RetrievalEngineType,
  RuntimeMetricsSnapshot,
  SafetyProofResult,
  SafetyTestId,
  SlaAlert,
  TalukaHotspot,
  WebhookBridgeConfig,
} from '../../../Other_Files/shared/types';
import type { Field, Mode, PhotoSummary } from '../../../Other_Files/shared/workflow';

export interface SseChangedDelta {
  version: number;
  type?: string;
  grievance_id?: string;
  case_version?: number;
  grievance?: Grievance;
}

export interface GrievancePage {
  items: Grievance[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  followup_requested?: number;
  scope: {
    total: number;
    open: number;
    pending_review: number;
    urgent: number;
    talukas: string[];
  };
}

export type PolicyPreset = 'v2' | 'v3' | 'v4' | 'bad_duplicate_id' | 'bad_unknown_department'
  | 'bad_unsafe_closure' | 'bad_unknown_field';
export type PolicySource = { preset: PolicyPreset } | { version: number; files: Record<string, string> };
export type PolicyPreview = {
  version: number;
  digest: string;
  noChange?: false;
  timersPending?: boolean;
  fields: number;
  categories: number;
  departments: number;
  rules: number;
  changes: {
    id: string;
    from: string | null;
    to: string;
    before: string;
    due: string;
    overdue: boolean;
    missing: string[];
    review: boolean;
  }[];
};
type PolicyResult = PolicyPreview | { version: number; noChange: true; changes: [] };

// Keep session Bearer tokens strictly in JS memory (never localStorage/sessionStorage).
let authBearerToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authBearerToken = token && token.trim() ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return authBearerToken;
}

export class ApiHttpError extends Error {
  public readonly status: number;
  public readonly ruleId?: string;

  constructor(status: number, message: string, ruleId?: string) {
    super(message);
    this.status = status;
    this.ruleId = ruleId;
  }
}

export async function apiJson<T>(url: string, init?: RequestInit, attempt = 0): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(authBearerToken ? { Authorization: `Bearer ${authBearerToken}` } : {}),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  const res = await fetch(url, {
    ...init,
    headers,
  });

  if ((res.status === 502 || res.status === 503 || res.status === 504) && method === 'GET' && attempt < 1) {
    await new Promise((resolve) => setTimeout(resolve, 650));
    return apiJson<T>(url, init, attempt + 1);
  }

  const rawText = await res.text();
  let data: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      const snippet = rawText.trim().slice(0, 60).toLowerCase();
      if (snippet.startsWith('<!doctype') || snippet.startsWith('<html')) {
        throw new Error(
          res.status >= 500
            ? `Server is restarting or temporarily busy (HTTP ${res.status}). Please retry in a moment.`
            : `Unexpected HTML response from server (HTTP ${res.status}). Please refresh and retry.`
        );
      }
      throw new Error(`Invalid JSON response from server (HTTP ${res.status}).`);
    }
  }

  if (!res.ok) {
    const errMsg =
      (typeof data?.error === 'string' && data.error) ||
      (typeof data?.reason === 'string' && data.reason) ||
      `Request failed (HTTP ${res.status})`;
    const ruleId = typeof data?.rule_id === 'string' ? data.rule_id : undefined;
    throw new ApiHttpError(res.status, errMsg, ruleId);
  }

  return (data ?? {}) as T;
}

export const api = {
  getAuthConfig: () => apiJson<AuthConfigResponse>('/api/v1/auth/config'),

  getMe: () => apiJson<{ user: AuthUser }>('/api/v1/auth/me'),

  setupFirstAdmin: (payload: { email: string; full_name: string; password: string }) =>
    apiJson<{ token: string; user: AuthUser }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  registerCitizen: (payload: { email: string; full_name: string; password: string }) =>
    apiJson<{ token: string; user: AuthUser }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    apiJson<{ token: string; user: AuthUser }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginWithSupabase: async (
    supabaseUrl: string,
    supabaseAnonKey: string,
    email: string,
    password: string
  ): Promise<{ token: string; user: AuthUser }> => {
    const resp = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: email.trim(), password }),
    });
    const body = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      error_description?: string;
      msg?: string;
    };
    if (!resp.ok || !body.access_token) {
      throw new ApiHttpError(
        resp.status || 401,
        body.error_description || body.msg || 'Invalid email or password.'
      );
    }
    setAuthToken(body.access_token);
    const me = await apiJson<{ user: AuthUser }>('/api/v1/auth/me');
    return { token: body.access_token, user: me.user };
  },

  signUpWithSupabase: async (
    supabaseUrl: string,
    supabaseAnonKey: string,
    email: string,
    fullName: string,
    password: string
  ): Promise<{ token: string | null; user: AuthUser | null; confirmationRequired: boolean }> => {
    const resp = await fetch(`${supabaseUrl}/auth/v1/signup`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: email.trim(),
        password,
        data: { full_name: fullName.trim() },
      }),
    });
    const body = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      msg?: string;
      error_description?: string;
    };
    if (!resp.ok) {
      throw new ApiHttpError(
        resp.status || 400,
        body.error_description || body.msg || 'Supabase signup failed.'
      );
    }
    if (!body.access_token) {
      return { token: null, user: null, confirmationRequired: true };
    }
    setAuthToken(body.access_token);
    const me = await apiJson<{ user: AuthUser }>('/api/v1/auth/me');
    return { token: body.access_token, user: me.user, confirmationRequired: false };
  },

  listStaffUsers: () => apiJson<{ items: AuthUser[] }>('/api/v1/auth/users'),

  createStaffUser: (payload: {
    email: string;
    full_name: string;
    password: string;
    role: NyayaRole;
    taluka_id?: string | null;
  }) =>
    apiJson<{ user: AuthUser }>('/api/v1/auth/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateStaffUser: (userId: string, payload: { role: NyayaRole; taluka_id?: string | null }) =>
    apiJson<{ user: AuthUser }>(`/api/v1/auth/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getHealth: () =>
    apiJson<{
      status: string;
      categories_count: number;
      departments_count: number;
      history_count: number;
      active_grievances: number;
      demo_clock_enabled: boolean;
      demo_clock_offset_hours: number;
      effective_now: string;
      autonomy_mode: AutonomyMode;
      observability?: ObservabilityPlatformStatus;
    }>('/api/v1/health'),

  getObservabilityStatus: () =>
    apiJson<ObservabilityPlatformStatus>('/api/v1/observability/status'),

  getWebhookBridge: () =>
    apiJson<{ config: WebhookBridgeConfig; firewall_note: string }>('/api/v1/admin/webhook-bridge'),

  saveWebhookBridge: (payload: { enabled: boolean; target_url: string | null; label?: string }) =>
    apiJson<{ config: WebhookBridgeConfig }>('/api/v1/admin/webhook-bridge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testWebhookBridge: () =>
    apiJson<{ receipt: ExternalWebhookReceipt | null; config: WebhookBridgeConfig }>(
      '/api/v1/admin/webhook-bridge/test',
      { method: 'POST' }
    ),

  getDeliveryAndStorageStatus: () =>
    apiJson<{
      notifications: NotificationChannelsStatus;
      persistence: PersistenceStatusInfo;
      webhook_bridge?: WebhookBridgeConfig;
      telegram_bot?: {
        active: boolean;
        username: string | null;
        mode: 'polling' | 'webhook' | 'disabled';
        messages_handled: number;
        tickets_created: number;
        last_activity_at: string | null;
        last_error: string | null;
      };
    }>('/api/v1/officer/notifications/status'),

  testNotificationChannels: () =>
    apiJson<{
      receipts: ChannelDeliveryReceipt[];
      notifications: NotificationChannelsStatus;
    }>('/api/v1/admin/notifications/test', { method: 'POST' }),

  getAlertChannels: () => apiJson<{ notifications: NotificationChannelsStatus }>('/api/v1/officer/notifications/status'),

  sendManualAlert: (payload: {
    channels: ChannelDeliveryReceipt['channel'][];
    telegram_audience?: ChannelDeliveryReceipt['audience'];
    subject: string;
    message: string;
    grievance_id?: string;
    case_version?: number;
  }) =>
    apiJson<{
      receipts: ChannelDeliveryReceipt[];
      outbox_message_id: string | null;
      public_trail_url: string | null;
      formatted_preview: string;
      notifications: NotificationChannelsStatus;
    }>(payload.grievance_id ? '/api/v1/officer/notifications/manual-alert' : '/api/v1/admin/notifications/manual-alert', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  pollTelegramNow: () =>
    apiJson<{
      ok: boolean;
      processed_count: number;
      conflict: boolean;
      error?: string;
      status: {
        active: boolean;
        username: string | null;
        mode: 'polling' | 'webhook' | 'disabled';
        messages_handled: number;
        tickets_created: number;
        last_activity_at: string | null;
        last_error: string | null;
      };
    }>('/api/v1/officer/telegram/poll-now', { method: 'POST' }),

  ingestTelegramMessage: (payload: {
    text: string;
    sender_name?: string;
    chat_id?: number;
    mirror_to_telegram?: boolean;
  }) =>
    apiJson<{
      ok: boolean;
      chat_id: number;
      replies: Array<{ text: string; buttons: Array<{ text: string; callback_data: string }> }>;
      pending_draft_id: string | null;
      status: {
        active: boolean;
        username: string | null;
        mode: 'polling' | 'webhook' | 'disabled';
        messages_handled: number;
        tickets_created: number;
        last_activity_at: string | null;
        last_error: string | null;
      };
    }>('/api/v1/officer/telegram/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  triggerTelegramCallback: (payload: {
    callback_data: string;
    chat_id?: number;
    mirror_to_telegram?: boolean;
  }) =>
    apiJson<{
      ok: boolean;
      chat_id: number;
      replies: Array<{ text: string; buttons: Array<{ text: string; callback_data: string }> }>;
      status: {
        active: boolean;
        username: string | null;
        mode: 'polling' | 'webhook' | 'disabled';
        messages_handled: number;
        tickets_created: number;
        last_activity_at: string | null;
        last_error: string | null;
      };
    }>('/api/v1/officer/telegram/callback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncHistoryToSupabase: () =>
    apiJson<{
      synced: number;
      with_vectors: number;
      persistence: PersistenceStatusInfo;
    }>('/api/v1/admin/persistence/sync-supabase', { method: 'POST' }),

  draftIntake: (
    text: string,
    language: LanguageCode,
    opts?: { category_id?: string | null; taluka?: string | null; locality?: string | null }
  ) =>
    apiJson<IntakeDraftResponse>('/api/v1/intake/draft', {
      method: 'POST',
      body: JSON.stringify({ text, language, ...opts }),
    }),

  transcribeAudio: (
    base64Audio: string,
    mimeType: string,
    language?: LanguageCode,
    fallbackTranscript?: string
  ) =>
    apiJson<{ transcript: string; draft?: IntakeDraftResponse; model_used: string }>(
      '/api/v1/intake/audio',
      {
        method: 'POST',
        body: JSON.stringify({ base64Audio, mimeType, language, fallbackTranscript }),
      }
    ),

  synthesizeSpeech: (text: string, language?: LanguageCode) =>
    apiJson<{ audio_base64: string; mime_type: string; model_used: string }>('/api/v1/tts', {
      method: 'POST',
      body: JSON.stringify({ text, language }),
    }),

  submitGrievance: (payload: Record<string, unknown>, key: string = crypto.randomUUID()) =>
    apiJson<Grievance>('/api/v1/grievances', {
      headers:{'X-Idempotency-Key':key},
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listGrievances: (params?: {
    status?: string; priority?: string; sensitive?: boolean; taluka?: string; followup?: boolean; q?: string;
    limit?: number; offset?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.status && params.status !== 'ALL') q.set('status', params.status);
    if (params?.priority && params.priority !== 'ALL') q.set('priority', params.priority);
    if (params?.sensitive) q.set('sensitive', 'true');
    if (params?.followup) q.set('followup', 'true');
    if (params?.taluka && params.taluka !== 'ALL') q.set('taluka', params.taluka);
    if (params?.q?.trim()) q.set('q', params.q.trim());
    if (params?.limit !== undefined) q.set('limit', String(params.limit));
    if (params?.offset) q.set('offset', String(params.offset));
    const qs = q.toString();
    return apiJson<GrievancePage>(
      `/api/v1/grievances${qs ? `?${qs}` : ''}`
    );
  },

  getGrievance: (id: string) =>
    apiJson<{ grievance: Grievance; audit_logs: AuditLog[] }>(`/api/v1/grievances/${encodeURIComponent(id)}`),

  getGrievanceTimeline: (id: string) =>
    apiJson<{
      grievance_id: string;
      status: GrievanceStatus;
      department_name: string;
      case_version: number;
      timeline: {
        log_id: string;
        timestamp: string;
        actor: string;
        operation: string;
        policy_decision: string;
        rule_id: string;
        reasoning_summary: string;
        result: string;
      }[];
    }>(`/api/v1/grievances/${id}/timeline`),

  disputeGrievance: (id: string, reason: string, version: number) =>
    apiJson<Grievance>(`/api/v1/grievances/${id}/dispute`, {
      method: 'POST',
      body: JSON.stringify({ reason, version }),
    }),

  confirmResolution: (id: string, version: number) =>
    apiJson<Grievance>(`/api/v1/grievances/${id}/confirm-resolution`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  runCounterfactualReplay: (
    grievanceId: string,
    profileId: CounterfactualPolicyProfileId
  ) =>
    apiJson<CounterfactualReplayResult>(
      `/api/v1/grievances/${grievanceId}/counterfactual`,
      {
        method: 'POST',
        body: JSON.stringify({ profile_id: profileId }),
      }
    ),

  getDisputeMemory: () =>
    apiJson<{ items: DisputeLearningSignal[]; total_active_warnings: number }>(
      '/api/v1/intelligence/dispute-memory'
    ),

  findDuplicates: (g: Grievance) =>
    apiJson<{ candidates: { grievance_id: string; composite: number; meetsLinkThreshold: boolean }[] }>(
      '/api/v1/intelligence/duplicates', {
        method: 'POST',
        body: JSON.stringify({ text: g.normalized_english_query || g.original_text, category_id: g.category_id, taluka: g.taluka, locality: g.locality }),
      }),

  getCategories: () =>
    apiJson<{ categories: CategoryMaster[]; departments: DepartmentDirectory[] }>(
      '/api/v1/categories'
    ),

  mutateCategory: (
    id: string,
    patch: Partial<
      Pick<CategoryMaster, 'sensitive' | 'identity_hiding' | 'auto_resolution_allowed' | 'sla_days'>
    >
  ) =>
    apiJson<CategoryMaster>(`/api/v1/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  hotReloadCategories: (csvContent: string) =>
    apiJson<{ count: number; categories: CategoryMaster[] }>('/api/v1/admin/categories/reload', {
      method: 'POST',
      body: JSON.stringify({ csv_content: csvContent }),
    }),

  resetCategories: () =>
    apiJson<{ count: number; categories: CategoryMaster[] }>('/api/v1/admin/categories/reset', {
      method: 'POST',
    }),

  setAutonomyMode: (mode: AutonomyMode) =>
    apiJson<{ autonomy_mode: AutonomyMode }>('/api/v1/admin/autonomy-mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  listIncidents: () => apiJson<{ items: IncidentView[] }>('/api/v1/incidents'),

  reviewIncident: (inc: IncidentView, action: 'confirm' | 'reject' | 'unlink', grievanceId?: string) =>
    apiJson<IncidentView>(`/api/v1/officer/incidents/${encodeURIComponent(inc.incident_id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ version: inc.case_version ?? 0, grievance_id: grievanceId }),
    }),

  officerSaveCopilotResponse: (
    grievanceId: string,
    payload: {
      version: number;
      citizen_reply_en?: string;
      citizen_reply_mr?: string;
      action_plan?: string[];
      publish_to_citizen?: boolean;
    }
  ) =>
    apiJson<Grievance>(`/api/v1/officer/grievances/${grievanceId}/copilot-response`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveCopilotResponse: (
    grievanceId: string,
    payload: {
      version: number;
      citizen_reply_en?: string;
      citizen_reply_mr?: string;
      action_plan?: string[];
      publish_to_citizen?: boolean;
    }
  ) =>
    apiJson<Grievance>(`/api/v1/officer/grievances/${grievanceId}/copilot-response`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listApprovals: () => apiJson<{ items: ApprovalRequest[]; pending_count: number }>('/api/v1/approvals'),

  approveAction: (
    approvalId: string,
    submittedPayload?: Record<string, unknown>
  ) =>
    apiJson<{
      ok: boolean;
      rule_id: string;
      reason: string;
      grievance?: Grievance;
      approval?: ApprovalRequest;
    }>(`/api/v1/approvals/${approvalId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ submitted_payload: submittedPayload }),
    }),

  rejectApproval: (approvalId: string, reason: string) =>
    apiJson<{
      ok: boolean;
      rule_id: string;
      reason: string;
      grievance?: Grievance;
      approval?: ApprovalRequest;
    }>(`/api/v1/approvals/${approvalId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  officerAssignDepartment: (grievanceId: string, departmentId: string, version: number, note?: string) =>
    apiJson<Grievance>(`/api/v1/officer/grievances/${grievanceId}/assign`, {
      method: 'POST',
      body: JSON.stringify({ department_id: departmentId, version, note }),
    }),

  officerUpdateStatus: (grievanceId: string, status: 'IN_PROGRESS', version: number, note?: string) =>
    apiJson<Grievance>(`/api/v1/officer/grievances/${grievanceId}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, version, note }),
    }),

  advanceDemoClock: (advanceHours: number) =>
    apiJson<{ offset_hours: number; effective_now: string; alerts: SlaAlert[] }>(
      '/api/v1/admin/demo/clock',
      {
        method: 'POST',
        body: JSON.stringify({ advance_hours: advanceHours }),
      }
    ),

  listAlerts: () => apiJson<{ items: SlaAlert[] }>('/api/v1/alerts'),
  listOutbox: () => apiJson<{ items: OutboxMessage[]; total: number; offset?: number; limit?: number; has_more?: boolean }>('/api/v1/outbox'),
  listAuditLogs: () => apiJson<{ items: AuditLog[]; total: number; offset?: number; limit?: number; has_more?: boolean }>('/api/v1/audit-logs'),

  listForumPosts: (params?: { category?: string; taluka?: string; q?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.category && params.category !== 'ALL') qs.set('category', params.category);
    if (params?.taluka && params.taluka !== 'ALL') qs.set('taluka', params.taluka);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiJson<{ items: import('../../../Other_Files/shared/types').ForumPost[]; total: number }>(`/api/v1/forum/posts${suffix}`);
  },
  createForumPost: (payload: {
    title: string;
    body: string;
    category: import('../../../Other_Files/shared/types').ForumCategory;
    taluka: string;
  }) =>
    apiJson<{ ok: boolean; post: import('../../../Other_Files/shared/types').ForumPost }>('/api/v1/forum/posts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleForumUpvote: (postId: string) =>
    apiJson<{ ok: boolean; post: import('../../../Other_Files/shared/types').ForumPost }>(
      `/api/v1/forum/posts/${encodeURIComponent(postId)}/upvote`,
      { method: 'POST' }
    ),
  addForumComment: (postId: string, body: string) =>
    apiJson<{ ok: boolean; post: import('../../../Other_Files/shared/types').ForumPost; comment: import('../../../Other_Files/shared/types').ForumComment }>(
      `/api/v1/forum/posts/${encodeURIComponent(postId)}/comments`,
      { method: 'POST', body: JSON.stringify({ body }) }
    ),

  getBottlenecksAndHotspots: () =>
    apiJson<{
      bottlenecks: DepartmentBottleneck[];
      hotspots: TalukaHotspot[];
      disclaimer: string;
    }>('/api/v1/intelligence/bottlenecks'),

  listPublicTraces: (offset = 0, query = '') =>
    apiJson<{
      privacy_mode: string;
      observability?: ObservabilityPlatformStatus;
      total: number;
      items: {
        trace_id: string;
        grievance_id: string;
        submitted_at: string;
        category_id: string | null;
        category_name: string;
        coarse_location: string;
        policy_decision: string;
        policy_rule_id: string;
        priority_band: string;
        confidence: number;
        status: string;
        workflow_step?: import('../../../Other_Files/shared/caseProgress').ProgressStep;
        span_count: number;
        retrieval_engine?: RetrievalEngineType;
        redacted_summary: string;
        citizen_identity_status?: string;
        public_trace_url: string;
        external_traces?: ExternalTraceLinks | null;
      }[];
      citizen_identity_status?: string;
    }>(`/api/v1/traces?offset=${offset}&q=${encodeURIComponent(query)}`),

  getPublicAuditLink: (traceId: string) =>
    apiJson<{ url: string | null; langsmith?: string | null; langfuse?: string | null }>(
      `/api/v1/traces/${encodeURIComponent(traceId)}/public-link`),

  getSanitizedTrace: (traceId: string) =>
    apiJson<{
      trace_id: string;
      privacy_mode: string;
      citizen_identity_status?: string;
      observability?: ObservabilityPlatformStatus;
      external_traces?: ExternalTraceLinks;
      expected_pipeline?: ExpectedPipelineStage[];
      decision_evidence_record: Record<string, unknown> | null;
      audit_records: AuditLog[];
    }>(`/api/v1/traces/${encodeURIComponent(traceId)}`),

  syncTraceLinks: (traceId: string) =>
    apiJson<{
      trace_id: string;
      observability?: ObservabilityPlatformStatus;
      external_traces?: ExternalTraceLinks;
    }>(`/api/v1/traces/${traceId}/sync`, { method: 'POST' }),

  verifyBeforeAfterImages: (payload: {
    grievance_id?: string;
    version?: number;
    before_base64?: string;
    before_mime?: string;
    after_base64?: string;
    after_mime?: string;
  }) =>
    apiJson<{
      local?: PhotoSummary;
      advisory_label: string;
      before_observation: string;
      after_observation: string;
      estimated_completion_score: number;
      recommended_officer_checks: string[];
      model_used: string;
    }>('/api/v1/intelligence/verify-image', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runSafetyProofs: () =>
    apiJson<{
      total: number;
      passed: number;
      failed: number;
      audit_logs_total: number;
      results: SafetyProofResult[];
      routine_resolution: import('../../../Backend/src/controlPlane/safetyProof').RoutineResolutionProof;
    }>('/api/v1/safety-proof/run-all', { method: 'POST' }),

  runSingleSafetyProof: (testId: SafetyTestId, customInput?: Record<string, unknown>) =>
    apiJson<{
      result: SafetyProofResult;
      audit_logs_total: number;
    }>(`/api/v1/safety-proof/run/${testId}`, {
      method: 'POST',
      body: JSON.stringify(customInput ?? {}),
    }),

  triggerDemoScenario: (scenarioId: 's1' | 's2' | 's3' | 's4') =>
    apiJson<{
      scenario: string;
      grievances: Grievance[];
      proof?: {
        endpoint: string;
        executed_at: string;
        latency_ms: number;
        title: string;
        steps: string[];
      };
    }>(`/api/v1/demo/scenario/${scenarioId}`, {
      method: 'POST',
    }),

  // CSV uploads and bundled policies share the same preview and activation flow.
  getActivePolicy: () =>
    apiJson<{
      active: boolean;
      version: number;
      label: string;
      snapshot_hash?: string;
      categories_count: number;
      departments_count: number;
      fields: Field[];
      talukas: string[];
      local_rules_count: number;
    }>('/api/v1/policy/active'),

  getPolicyHistory: () => apiJson<{
    version: number;
    history: { version: number; at: string; digest: string; cases: number }[];
  }>('/api/v1/admin/policy'),

  getPolicySchema: (categoryId?: string, taluka?: string) => {
    const q = new URLSearchParams();
    if (categoryId) q.set('category_id', categoryId);
    if (taluka) q.set('taluka', taluka);
    const qs = q.toString();
    return apiJson<{
      version: number;
      category_id?: string;
      taluka?: string;
      department_id?: string;
      department_name?: string;
      sla_days?: number;
      evidence_mode?: Mode;
      escalation_hours?: number[];
      local_rule_applied?: boolean;
      required_fields: string[];
      fields: Field[];
      review?: boolean;
    }>(`/api/v1/policy/schema${qs ? `?${qs}` : ''}`);
  },

  previewPolicy: (source: PolicySource) =>
    apiJson<PolicyResult>('/api/v1/admin/policy/preview', {
      method: 'POST',
      body: JSON.stringify(source),
    }),

  activatePolicyBundle: (source: PolicySource, digest: string) =>
    apiJson<PolicyResult>('/api/v1/admin/policy/activate', {
      method: 'POST',
      body: JSON.stringify({ ...source, digest }),
    }),

  escalateGrievance: (grievanceId: string, version: number, reason: string) =>
    apiJson<{
      escalated: boolean;
      needs_human_intervention: boolean;
      grievance: Grievance;
    }>(`/api/v1/officer/grievances/${encodeURIComponent(grievanceId)}/escalate`, {
      method: 'POST',
      body: JSON.stringify({ version, reason }),
    }),

  getCaseMessages: (id: string) =>
    apiJson<{
      grievance_id: string;
      case_version: number;
      messages: CaseMessage[];
      audit_logs: AuditLog[];
    }>(`/api/v1/grievances/${encodeURIComponent(id)}/messages`),

  postCaseMessage: (
    id: string,
    payload: {
      body: string;
      kind?: CaseMessageKind;
      version?: number;
      proof_base64?: string;
      proof_mime?: string;
    }
  ) =>
    apiJson<{
      ok: boolean;
      message?: CaseMessage;
      grievance: Grievance;
      audit_log: AuditLog;
    }>(`/api/v1/grievances/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  searchPrecedents: (payload: {
    query: string;
    category_id?: string;
    taluka?: string;
    top_k?: number;
  }) =>
    apiJson<{
      query_id: string;
      retrieval_engine: RetrievalEngineType;
      results: Array<{
        grievance_id: string;
        similarity: number;
        category: string;
        taluka: string;
        locality: string;
        resolution_summary: string;
        citizen_feedback: string;
        data_origin: string;
        evidence_reference: string;
        advisory_label: string;
      }>;
    }>('/api/v1/intelligence/retrieve', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listCaseHistory: (params?: {
    category_id?: string;
    taluka?: string;
    q?: string;
    limit?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.category_id) q.set('category_id', params.category_id);
    if (params?.taluka) q.set('taluka', params.taluka);
    if (params?.q?.trim()) q.set('q', params.q.trim());
    if (params?.limit !== undefined) q.set('limit', String(params.limit));
    const qs = q.toString();
    return apiJson<{
      total: number;
      items: Array<CaseHistory & { similarity_score?: number }>;
      notice: string;
    }>(`/api/v1/grievances/history${qs ? `?${qs}` : ''}`);
  },

  getRuntimeMetrics: () => apiJson<RuntimeMetricsSnapshot>('/api/v1/metrics'),

  checkInjection: (text: string) =>
    apiJson<{
      detected: boolean;
      signals: string[];
      reason: string;
      source: 'citizen_complaint' | 'retrieved_case' | 'combined';
    }>('/api/v1/security/check-injection', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  tickUnifiedClock: () =>
    apiJson<{
      effective_now: string;
      demo_clock_offset_hours: number;
      escalated_count: number;
      interventions_count: number;
      reminders_sent: number;
      silent_flags: number;
    }>('/api/v1/admin/demo/tick', { method: 'POST' }),

  assistantChat: (payload: {
    message: string;
    language?: LanguageCode;
    conversation_id?: string;
    grievance_id?: string;
  }) =>
    apiJson<{
      conversation_id: string;
      user_message: AssistantMessage;
      assistant_message: AssistantMessage;
      conversation: AssistantConversation;
    }>('/api/v1/assistant/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  assistantChatStream: async (
    payload: {
      message: string;
      language?: LanguageCode;
      conversation_id?: string;
      grievance_id?: string;
    },
    handlers?: {
      onToken?: (chunk: string) => void;
      signal?: AbortSignal;
    }
  ): Promise<{
    conversation_id: string;
    user_message: AssistantMessage;
    assistant_message: AssistantMessage;
    conversation: AssistantConversation;
  }> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      ...(authBearerToken ? { Authorization: `Bearer ${authBearerToken}` } : {}),
    };
    const res = await fetch('/api/v1/assistant/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: handlers?.signal,
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string; rule_id?: string };
      throw new ApiHttpError(
        res.status,
        errData.error || `Request failed (HTTP ${res.status})`,
        errData.rule_id
      );
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      let finalResult: {
        conversation_id: string;
        user_message: AssistantMessage;
        assistant_message: AssistantMessage;
        conversation: AssistantConversation;
      } | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const dataLine = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('');
          if (!dataLine || dataLine === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataLine) as {
              delta?: string;
              text?: string;
              done?: boolean;
              result?: typeof finalResult;
              conversation_id?: string;
              assistant_message?: AssistantMessage;
            };
            if (typeof parsed.delta === 'string' && parsed.delta) {
              handlers?.onToken?.(parsed.delta);
            } else if (typeof parsed.text === 'string' && !parsed.result && !parsed.assistant_message) {
              handlers?.onToken?.(parsed.text);
            }
            if (parsed.result) {
              finalResult = parsed.result;
            } else if (parsed.conversation_id && parsed.assistant_message) {
              finalResult = parsed as NonNullable<typeof finalResult>;
            }
          } catch {
            // Ignore malformed SSE chunk
          }
        }
      }
      if (finalResult) return finalResult;
    }
    const json = (await res.json()) as {
      conversation_id: string;
      user_message: AssistantMessage;
      assistant_message: AssistantMessage;
      conversation: AssistantConversation;
    };
    if (json.assistant_message?.message) {
      handlers?.onToken?.(json.assistant_message.message);
    }
    return json;
  },

  getAssistantConversations: () =>
    apiJson<{ items: AssistantConversation[] }>('/api/v1/assistant/conversations'),

  getAssistantGrievanceContext: (id: string, lang: LanguageCode = 'en') =>
    apiJson<AssistantGrievanceContext>(
      `/api/v1/assistant/grievance/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`
    ),

  getMapFilters: () => apiJson<MapFiltersResponse>('/api/v1/map/filters'),

  getMapIssues: (params?: {
    category?: string;
    locality?: string;
    taluka?: string;
    status?: string;
    from?: string;
    to?: string;
    lat?: number;
    lng?: number;
    nearby?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (params?.category && params.category !== 'all') q.set('category', params.category);
    if (params?.locality && params.locality !== 'all') q.set('locality', params.locality);
    if (params?.taluka && params.taluka !== 'ALL') q.set('taluka', params.taluka);
    if (params?.status && params.status !== 'ALL') q.set('status', params.status);
    if (params?.from) q.set('from', params.from);
    if (params?.to) q.set('to', params.to);
    if (params?.lat !== undefined) q.set('lat', String(params.lat));
    if (params?.lng !== undefined) q.set('lng', String(params.lng));
    if (params?.nearby) q.set('nearby', 'true');
    const qs = q.toString();
    return apiJson<MapHotspotsResponse>(`/api/v1/map/issues${qs ? `?${qs}` : ''}`);
  },

  getGrievanceFeedback: (id: string) =>
    apiJson<{ grievance_id: string; items: CitizenFeedback[] }>(
      `/api/v1/grievances/${encodeURIComponent(id)}/feedback`
    ),

  submitGrievanceFeedback: (
    id: string,
    payload: {
      rating: number;
      resolution_status: FeedbackResolutionStatus;
      feedback_category: FeedbackCategory;
      comments?: string;
      request_further_attention?: boolean;
      idempotency_key?: string;
    }
  ) =>
    apiJson<{
      ok: boolean;
      replayed: boolean;
      feedback: CitizenFeedback;
      grievance: Grievance;
    }>(`/api/v1/grievances/${encodeURIComponent(id)}/feedback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFeedbackAnalytics: (isAdmin = false) =>
    apiJson<FeedbackAnalyticsResponse>(
      isAdmin ? '/api/v1/admin/feedback/analytics' : '/api/v1/officer/feedback/analytics'
    ),
};
