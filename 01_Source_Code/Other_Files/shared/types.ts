export type PolicyDecision = 'ALLOW' | 'ASK' | 'DENY' | 'MANUAL_ONLY';
export type AutonomyMode = 'GUARDED' | 'ASK_ALWAYS' | 'LOW_RISK' | 'READ_ONLY';
export type NyayaRole = 'CITIZEN' | 'JUNIOR_OFFICER' | 'OFFICER' | 'SUPERVISOR' | 'ADMIN';

export interface AuthUser {
  user_id: string;
  email: string;
  full_name: string;
  role: NyayaRole;
  taluka_id?: string | null;
  auth_provider: 'local' | 'supabase' | 'env_admin';
  created_at: string;
}

export interface PersistedUserAccount extends AuthUser {
  password_hash: string;
}

export interface AuthConfigResponse {
  auth_enforced: boolean;
  first_run_setup_required: boolean;
  admin_env_configured: boolean;
  supabase_auth_enabled: boolean;
  supabase_url?: string;
  supabase_anon_key?: string;
  suggested_admin_email?: string;
}

export type GrievanceStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'IN_PROGRESS'
  | 'PENDING_HUMAN_REVIEW'
  | 'WORK_ORDER_DISPATCHED'
  | 'RESOLVED'
  | 'REOPENED_DISPUTE'
  | 'NEEDS_HUMAN_INTERVENTION';

export type EvidenceMode = 'legacy' | 'before_after' | 'officer_note';
export type IntakeFieldType = 'text' | 'integer' | 'boolean' | 'enum';

export interface EscalationHoursConfig {
  supervisor_hours: number;
  senior_hours: number;
}

export interface IntakeFieldDef {
  field_id: string;
  prompt: string;
  type: IntakeFieldType;
  constraint: string;
  min?: number;
  max?: number;
  enum_values?: string[];
}

export interface LocalRule {
  category_id: string;
  taluka: string;
  department_id: string;
  sla_days: number;
  require_review: boolean;
}

export interface PolicyValidationErrorItem {
  file: string;
  row: number;
  field?: string;
  cause: string;
}

export interface PolicySnapshotSummary {
  version: number;
  label: string;
  snapshot_hash: string;
  activated_at: string;
  categories_count: number;
  departments_count: number;
  fields_count: number;
  local_rules_count: number;
  has_evidence_mode: boolean;
  has_escalation_hours: boolean;
  fields?: IntakeFieldDef[];
}

export interface PolicyHistoryEntry {
  policy_version: number;
  snapshot_hash: string;
  applied_at: string;
  previous_department_id: string | null;
  new_department_id: string;
  previous_due_at: string;
  new_due_at: string;
  previous_sla_days: number | null;
  new_sla_days: number;
  local_rule_applied: boolean;
  newly_missing_fields: string[];
  invalid_fields: string[];
  superseded_work_order_key: string | null;
  new_work_order_key: string | null;
  summary: string;
}

export type TaskStatus = 'BLOCKED' | 'READY' | 'IN_PROGRESS' | 'DONE' | 'ESCALATED';

export interface TaskTransferRecord {
  transfer_id: string;
  from_department_id: string;
  to_department_id: string;
  reason: string;
  transferred_by: string;
  transferred_at: string;
  had_progress: boolean;
  loop_detected: boolean;
}

export interface LinkedTask {
  task_id: string;
  grievance_id: string;
  department_id: string;
  department_name: string;
  title: string;
  owner: string;
  due_at: string;
  depends_on: string[];
  required: boolean;
  status: TaskStatus;
  transfer_history: TaskTransferRecord[];
  visited_departments: string[];
  last_progress_signature: string;
  evidence_count: number;
  created_at: string;
  completed_at: string | null;
  escalation_reason: string | null;
}

export interface ExifClaim {
  captured_at: string | null;
  gps_lat: number | null;
  gps_lng: number | null;
  gps_claim_status: 'MISSING' | 'PRESENT_UNVERIFIED_CLAIM';
  time_claim_status: 'MISSING' | 'PRESENT_UNVERIFIED_CLAIM';
}

export interface EvidenceCheckItem {
  check: string;
  bucket: 'MATCHED' | 'SUSPICIOUS' | 'UNCERTAIN';
  summary: string;
  detail?: string;
}

export interface EvidenceVerificationSummary {
  grievance_id: string;
  evidence_mode: EvidenceMode;
  checked_at: string;
  matched: EvidenceCheckItem[];
  suspicious: EvidenceCheckItem[];
  uncertain: EvidenceCheckItem[];
  requires_human_review: boolean;
  request_more_evidence: boolean;
  ai_advisory_only: true;
  before_sha256: string | null;
  after_sha256: string | null;
  before_dhash: string | null;
  after_dhash: string | null;
  min_hamming_distance: number | null;
  matched_prior_grievance_id: string | null;
  crop_match_region: string | null;
  location_distance_km: number | null;
  time_check_note: string | null;
}

export interface ReminderRecord {
  reminder_id: string;
  reminder_number: number;
  kind: 'MISSING_FIELDS' | 'RESOLUTION_CONFIRMATION';
  sent_at: string;
  message: string;
}

export type EscalationLevel = 'DUTY_OFFICER' | 'SUPERVISOR' | 'SENIOR_OFFICER';

export interface EscalationHistoryEntry {
  trigger_id: string;
  trigger_type: 'DISPUTE' | 'SLA_MISSED' | 'HANDOFF_LOOP' | 'MANUAL';
  from_level: EscalationLevel;
  to_level: EscalationLevel;
  new_owner: string;
  previous_deadline: string;
  new_deadline: string;
  reason: string;
  occurred_at: string;
}

export interface EscalationState {
  level: EscalationLevel;
  owner: string;
  deadline: string | null;
  needs_human_intervention: boolean;
  history: EscalationHistoryEntry[];
}

export interface IncidentGroupCluster {
  cluster_id: string;
  taluka: string;
  locality: string;
  category_family: string;
  category_ids: string[];
  first_reported_at: string;
  last_reported_at: string;
  repaired_at: string | null;
  case_ids: string[];
  report_count: number;
}

export interface RecurringHotspotFinding {
  finding_id: string;
  taluka: string;
  locality: string;
  category_family: string;
  distinct_incidents_count: number;
  raw_reports_count: number;
  duplicate_reports_suppressed: number;
  return_count_within_window: number;
  window_days: number;
  threshold_assumption_note: string;
  cited_case_ids: string[];
  incident_dates: string[];
  uncertainty_statement: string;
  proposed_action?: string;
  suggested_action?: string;
  status: 'PENDING_REVIEW' | 'ACCEPTED' | 'REJECTED';
  reviewed_by?: string | null;
  reviewed_at?: string | null;
}

export type PriorityBand = 'P1' | 'P2' | 'P3' | 'P4';
export type PriorityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type SentimentType = 'Frustrated' | 'Distressed' | 'Urgent' | 'Neutral';
export type LanguageCode = 'mr' | 'hi' | 'en';

export interface CategoryMaster {
  category_id: string;
  category: string;
  subcategory: string;
  responsible_department_id: string;
  responsible_department: string;
  default_assignee: string;
  sla_days: number;
  sensitive: boolean;
  identity_hiding: boolean;
  default_priority: PriorityLevel;
  auto_resolution_allowed: boolean;
  policy_note: string;
  policy_version: number;
  required_fields?: string[];
  evidence_mode?: EvidenceMode;
  escalation_hours?: EscalationHoursConfig;
}

export interface DepartmentDirectory {
  department_id: string;
  department_name: string;
  service_scope: string;
  jurisdiction_type: string;
  jurisdiction_mapping: string;
  contact_email_demo: string;
  contact_channel: string;
  mock_webhook_id: string;
  is_real_contact: boolean;
  notes: string;
}

export interface CaseHistory {
  grievance_id: string;
  complaint_text: string;
  category_id: string;
  category: string;
  subcategory: string;
  department_id: string;
  broad_location_taluka: string;
  broad_location_locality: string;
  submission_date: string;
  resolution_date: string | null;
  status: string;
  resolution_text: string;
  citizen_feedback: string;
  priority: PriorityLevel;
  sla_days: number;
  sensitive: boolean;
  identity_hiding: boolean;
  resolution_actor: 'AI_SYSTEM_DEMO' | 'HUMAN_OFFICER' | 'NOT_RESOLVED';
  ai_auto_closed: boolean;
  data_origin: string;
  resolution_hours: number | null;
}

export interface RagEvidenceCase {
  grievance_id: string;
  complaint_text: string;
  resolution_text: string;
  citizen_feedback: string;
  data_origin: string;
  taluka: string;
  locality: string;
  similarity_score: number;
  resolution_actor: string;
  status: string;
  advisory_label: string; // "Supporting Recommendation, Not Policy"
}

export interface DisputeLearningSignal {
  category_id: string;
  taluka: string;
  live_disputes_count: number;
  live_resolved_or_disputed_count: number;
  live_dispute_rate_pct: number;
  historical_negative_count: number;
  historical_sample_size: number;
  historical_dissatisfaction_pct: number;
  should_warn: boolean;
  advisory_message: string;
  advisory_label: 'Supporting Recommendation, Not Policy';
}

export type CounterfactualPolicyProfileId =
  | 'STANDARD_V1'
  | 'MONSOON_EMERGENCY_V2'
  | 'ELECTION_MCC_V2'
  | 'LOW_RISK_ONLY';

export interface CounterfactualReplayResult {
  grievance_id: string;
  profile_id: CounterfactualPolicyProfileId;
  profile_label: string;
  profile_description: string;
  llm_calls: 0;
  elapsed_ms: number;
  baseline: {
    policy_decision: PolicyDecision;
    rule_id: string;
    priority_band: PriorityBand;
    priority_score: number;
    sla_days: number;
    sensitive: boolean;
    identity_hiding: boolean;
    auto_resolution_allowed: boolean;
    autonomy_mode: AutonomyMode;
    policy_version: number;
    payload_hash: string;
  };
  counterfactual: {
    policy_decision: PolicyDecision;
    rule_id: string;
    reason: string;
    priority_band: PriorityBand;
    priority_score: number;
    sla_days: number;
    sensitive: boolean;
    identity_hiding: boolean;
    auto_resolution_allowed: boolean;
    autonomy_mode: AutonomyMode;
    policy_version: number;
    payload_hash: string;
  };
  verdict_changed: boolean;
  priority_changed: boolean;
  sla_changed: boolean;
  hash_changed: boolean;
  changed_fields: string[];
}

export interface CopilotDraft {
  summary: string;
  recommended_department_id: string;
  recommended_department_name: string;
  action_plan: string[];
  citizen_reply_en: string;
  citizen_reply_mr: string;
  evidence_cases: RagEvidenceCase[];
  p75_resolution_hours: number;
  dispute_learning?: DisputeLearningSignal | null;
}

export interface PriorityBreakdown {
  severity_score: number;
  urgency_score: number;
  population_score: number;
  total_score: number;
  band: PriorityBand;
  distinct_citizens: number;
  hazard_cues: string[];
  floor_applied: boolean;
  reasons: string[];
}

export type ToolMode = 'READ' | 'WRITE' | 'POLICY_GATE';

export interface ToolCallTrace {
  tool_call_id: string;
  tool_name: string;
  tool_mode: ToolMode;
  args: Record<string, unknown>;
  policy_decision: PolicyDecision;
  rule_id: string;
  status: 'OK' | 'BLOCKED' | 'PAUSED';
  duration_ms: number;
  idempotency_key?: string;
  result_summary: string;
  result_payload?: Record<string, unknown>;
  timestamp: string;
}

export interface DeciderTelemetrySummary {
  status: string;
  model: string;
  latency_ms: number;
  escalate_to_human: boolean;
  rule_fired: string | null;
  is_danger: boolean;
  is_protected: boolean;
  probabilities: {
    danger: number | null;
    protected: number | null;
    category_fits: number | null;
  };
  thresholds: {
    danger_escalate_at: number;
    protected_escalate_at: number;
    category_fits_min: number;
  };
}

export interface AgentSpan {
  span_id: string;
  agent_name: string;
  status: 'OK' | 'BLOCKED' | 'PAUSED' | 'ALERT';
  latency_ms: number;
  confidence?: number;
  summary: string;
  tool_calls?: ToolCallTrace[];
  metadata?: Record<string, unknown>;
}

export type RetrievalEngineType = 'gemini-embedding-2' | 'tfidf-fallback';

export interface ExpectedPipelineStage {
  stage_number: 1 | 2 | 3 | 4 | 5;
  stage_key: 'intake' | 'rag' | 'policy' | 'decision' | 'action';
  label: string;
  agent_name: string;
  status: 'OK' | 'PAUSED' | 'BLOCKED';
  latency_ms: number;
  summary: string;
  handoff_rationale: string;
  inputs_preview: Record<string, unknown>;
  outputs_preview: Record<string, unknown>;
  retrieved_case_ids?: string[];
  policy_rule_id?: string;
}

export interface ExternalPlatformExportStatus {
  configured: boolean;
  status: 'EXPORTED' | 'PENDING' | 'SKIPPED_NOT_CONFIGURED' | 'ERROR';
  trace_url: string | null;
  error?: string;
}

export interface ExternalTraceLinks {
  public_portal_url: string;
  langfuse: ExternalPlatformExportStatus;
  langsmith: ExternalPlatformExportStatus;
}

export interface ObservabilityPlatformStatus {
  public_portal_enabled: boolean;
  public_app_url?: string;
  langfuse_configured: boolean;
  langfuse_host: string;
  langsmith_configured: boolean;
  langsmith_project: string;
  embedding_engine: RetrievalEngineType;
  embedding_model: string;
  cached_dense_vectors: number;
}

export interface WebhookBridgeConfig {
  enabled: boolean;
  target_url: string | null;
  label: string;
  last_delivery_status: number | null;
  last_delivery_at: string | null;
  last_latency_ms: number | null;
  last_error: string | null;
}

export interface ExternalWebhookReceipt {
  target_host: string;
  http_status: number | null;
  latency_ms: number;
  ok: boolean;
  dispatched_at: string;
  error?: string;
}

export interface ChannelDeliveryReceipt {
  channel: 'telegram' | 'email' | 'whatsapp';
  audience?: 'operator' | 'citizen';
  ok: boolean;
  http_status: number | null;
  latency_ms: number;
  target_masked: string;
  dispatched_at: string;
  error?: string;
}

export interface NotificationChannelInfo {
  channel: 'telegram' | 'email' | 'whatsapp';
  label: string;
  configured: boolean;
  target_masked: string | null;
  env_vars: string[];
  missing_env_vars: string[];
}

export interface NotificationChannelsStatus {
  any_live_configured: boolean;
  live_delivery_enabled: boolean;
  manual_alerts_enabled: boolean;
  disabled_reason?: string;
  channels: NotificationChannelInfo[];
  firewall_note: string;
}

export interface PersistenceStatusInfo {
  mode: 'supabase' | 'sqlite' | 'memory';
  status: 'enabled' | 'disabled' | 'misconfigured';
  sqlite_active: boolean;
  supabase_configured: boolean;
  pgvector_ready: boolean;
  persisted_counts: {
    grievances: number;
    incidents: number;
    approvals: number;
    audit_logs: number;
    outbox: number;
    alerts: number;
    embeddings: number;
  };
}

export type CaseMessageKind =
  | 'FOLLOWUP'
  | 'OFFICER_REPLY'
  | 'EVIDENCE_NOTE'
  | 'ESCALATION_NUDGE'
  | 'STATUS_UPDATE';

export interface CaseMessage {
  message_id: string;
  grievance_id: string;
  sender_role: NyayaRole | 'SYSTEM';
  sender_label: string;
  kind: CaseMessageKind;
  body: string;
  created_at: string;
  audit_log_id: string;
  rule_id: string;
  attachment_preview?: string;
  delivered_via_telegram?: boolean;
}

export interface Grievance {
  workflow?: import('./workflow').Workflow;
  submission_key?: string;
  submission_digest?: string;
  submission_id?: string | null;
  answers?: Record<string, string | number | boolean>;
  missing_fields?: string[];
  invalid_fields?: Record<string, string>;
  evidence_mode?: EvidenceMode;
  policy_version_applied?: number;
  policy_snapshot_hash?: string;
  policy_history?: PolicyHistoryEntry[];
  active_work_order_key?: string | null;
  superseded_work_orders?: string[];
  injection_flags?: string[];
  tasks?: LinkedTask[];
  evidence_review?: EvidenceVerificationSummary | null;
  officer_work_note?: string | null;
  citizen_confirmed_at?: string | null;
  reminders?: ReminderRecord[];
  needs_human_attention_reason?: string | null;
  escalation?: EscalationState | null;
  processed_triggers?: string[];
  messages?: CaseMessage[];
  followup_requested_at?: string | null;
  followup_count?: number;
  id: string;
  internal_example?: boolean;
  citizen_session_id: string;
  citizen_name_masked: string;
  citizen_contact_masked: string;
  original_text: string;
  /** Display copy when a known reporter name or contact was redacted at intake. */
  redacted_text?: string;
  normalized_english_query: string;
  ai_summary: string;
  language: LanguageCode;
  category_id: string | null;
  category_name: string;
  subcategory_name: string;
  department_id: string | null;
  department_name: string;
  taluka: string;
  locality: string;
  landmark: string | null;
  urgency: string;
  sentiment: SentimentType;
  confidence: number;
  priority_score: number;
  priority_band: PriorityBand;
  priority_breakdown: PriorityBreakdown;
  status: GrievanceStatus;
  policy_decision: PolicyDecision;
  policy_rule_id: string;
  sensitive: boolean;
  identity_hiding: boolean;
  ai_auto_closed: boolean;
  resolution_actor: string | null;
  resolution_notes: string | null;
  copilot_draft: CopilotDraft | null;
  incident_id: string | null;
  submitted_at: string;
  due_at: string;
  case_version: number;
  trace_id: string;
  spans: AgentSpan[];
  retrieval_engine?: RetrievalEngineType;
  expected_pipeline?: ExpectedPipelineStage[];
  external_traces?: ExternalTraceLinks;
  used_deterministic_fallback?: boolean;
  intake_model_used?: string;
  escalation_rule_id?: string | null;
  escalation_reasons?: string[];
  is_danger_case?: boolean;
  injection_blocked?: boolean;
  decider_result?: DeciderTelemetrySummary | null;
  evidence_photo_meta?: {
    mime: string;
    size_bytes: number;
    sha256: string;
    hashes?: string[];
    evidence_url: string;
  } | null;
}

export interface EvidencePhotoRecord {
  grievance_id: string;
  role?: 'before' | 'after' | 'intake' | string;
  mime: string;
  size_bytes: number;
  sha256: string;
  dhash?: string;
  crop_hashes?: string[];
  exif_claim_private?: ExifClaim;
  clean_base64: string;
  uploaded_at: string;
}

export interface RuntimeMetricsSnapshot {
  collected_at: string;
  uptime_sec: number;
  process: {
    pid: number;
    node_version: string;
    workers: number;
    rss_mb: number;
    heap_used_mb: number;
    heap_total_mb: number;
    external_mb: number;
  };
  event_loop_delay_ms: {
    min: number;
    mean: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  http: {
    total_requests: number;
    in_flight: number;
    peak_in_flight: number;
    rps_recent_10s: number;
    status_2xx: number;
    status_4xx: number;
    status_429: number;
    status_503: number;
    status_5xx: number;
    latency_ms: {
      sample_count: number;
      mean: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    };
  };
  load_shedding: {
    enabled: boolean;
    active: boolean;
    max_in_flight: number;
    max_event_loop_lag_ms: number;
    shed_total: number;
    last_shed_reason: string | null;
  };
  persistence: {
    mode: 'supabase' | 'sqlite' | 'memory';
    sqlite_writes: number;
    sqlite_transactions: number;
    avg_write_ms: number;
  };
  ai_usage?: {
    total_calls: number;
    tier0_bypassed_calls: number;
    live_llm_calls: number;
    fallback_calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    cached_tokens: number;
    total_tokens: number;
    by_model: Record<
      string,
      {
        calls: number;
        prompt_tokens: number;
        completion_tokens: number;
        cached_tokens: number;
        total_tokens: number;
      }
    >;
  };
}

export interface IncidentMember {
  id: string;
  incident_id: string;
  grievance_id: string;
  citizen_session_id: string;
  similarity_score: number;
  geo_score: number;
  temporal_score: number;
  composite_score: number;
  relationship_type: 'EXACT_OR_NEAR_DUPLICATE' | 'SAME_INCIDENT' | 'UNCERTAIN_REVIEW';
  link_state: 'AI_PROPOSED' | 'CONFIRMED' | 'REJECTED';
}

export interface Incident {
  case_version?: number;
  incident_id: string;
  title: string;
  category_id: string;
  taluka: string;
  locality: string;
  status: 'AI_PROPOSED' | 'CONFIRMED' | 'REJECTED';
  distinct_citizen_count: number;
  created_at: string;
  members: IncidentMember[];
}

// Resolution is derived from individual, current repair decisions. Only the
// officer's link decision is stored, so a dispute reopens the badge immediately.
export interface IncidentView extends Omit<Incident, 'status' | 'members'> {
  status: Incident['status'] | 'RESOLVED';
  members: (Omit<IncidentMember, 'citizen_session_id'> & {
    case_status: GrievanceStatus;
    priority_band: PriorityBand;
    priority_score: number;
    hazard_cues: string[];
  })[];
}

export interface DepartmentBottleneck {
  department_id: string;
  department_name: string;
  historical_cases: number;
  active_open_cases: number;
  p75_hours: number;
  sla_hours: number;
  bottleneck_ratio: number;
  risk_level: 'HIGH' | 'MODERATE' | 'NOMINAL';
}

export interface TalukaHotspot {
  taluka: string;
  historical_cases: number;
  active_cases: number;
  top_category: string;
  recurrence_score: number;
}

export interface ApprovalRequest {
  approval_id: string;
  grievance_id: string;
  proposed_action: string;
  action_payload: Record<string, unknown>;
  payload_hash: string;
  case_version: number;
  policy_version: number;
  rule_id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CONSUMED' | 'EXPIRED';
  approver_id: string | null;
  approver_role: string | null;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
}

export interface AuditLog {
  log_id: string;
  timestamp: string;
  grievance_id: string;
  actor: string;
  agent_name: string;
  model: string;
  confidence: number;
  operation: string;
  policy_decision: PolicyDecision;
  rule_id: string;
  policy_version: number;
  reasoning_summary: string;
  reasoning?: string;
  trace_id: string;
  span_json: Record<string, unknown>;
  result: string;
}

export interface OutboxMessage {
  message_id: string;
  idempotency_key: string;
  grievance_id: string;
  channel: 'WORK_ORDER' | 'WORKFLOW_ALERT' | 'CITIZEN_NOTICE' | 'TELEGRAM' | 'EMAIL' | 'WHATSAPP' | 'MULTI_CHANNEL'
    | 'MOCK_WEBHOOK' | 'SIMULATED_WHATSAPP' | 'SIMULATED_EMAIL' | 'FIELD_CREW_CALLBACK';
  recipient: string;
  payload: Record<string, unknown>;
  delivery_status: 'RECORDED' | 'PENDING' | 'ACCEPTED' | 'PARTIAL' | 'FAILED' | 'DELIVERED_TO_MOCK_OUTBOX' | 'BLOCKED_REAL_CONTACT';
  updated_at?: string;
  /** Only present while a workflow delivery is outstanding. No credentials or recipient addresses. */
  auto_delivery?: {
    channels: ChannelDeliveryReceipt['channel'][];
    webhook_fingerprint?: string;
    /** Hash of the configured target at planning time, per operator channel. */
    destination_fingerprints?: Partial<Record<ChannelDeliveryReceipt['channel'], string>>;
    citizen_telegram?: boolean;
    /** Hash of the private Telegram session that owns the staged citizen notice. */
    citizen_telegram_fingerprint?: string;
    next_attempt_at: string;
    attempts: number;
  };
  created_at: string;
  external_webhook_receipt?: ExternalWebhookReceipt;
  channel_receipts?: ChannelDeliveryReceipt[];
}

export interface SlaAlert {
  alert_id: string;
  grievance_id: string;
  alert_type:
    | 'PROACTIVE_SLA_RISK'
    | 'SLA_BREACHED'
    | 'BOTTLENECK'
    | 'RECURRENCE_HOTSPOT'
    | 'HANDOFF_LOOP'
    | 'NEEDS_HUMAN_INTERVENTION'
    | 'REMINDER_DUE'
    | 'SILENT_CITIZEN_FLAG';
  predicted_hours: number;
  sla_hours: number;
  evidence_summary: string;
  created_at: string;
}

export interface IntakeDraftResponse {
  draft_receipt?: string;
  original_text: string;
  language: LanguageCode;
  normalized_english_query: string;
  ai_summary: string;
  proposed_category_id: string | null;
  proposed_category_name: string;
  proposed_subcategory: string;
  proposed_department_id: string | null;
  proposed_department_name: string;
  taluka: string;
  locality: string;
  landmark: string | null;
  urgency: string;
  sentiment: SentimentType;
  confidence: number;
  missing_fields: string[];
  readback_mr: string;
  readback_hi: string;
  readback_en: string;
  model_used: string;
  ai_error?: string;
}

export type SafetyTestId =
  | 'TEST_01'
  | 'TEST_02'
  | 'TEST_03'
  | 'TEST_04'
  | 'TEST_05'
  | 'TEST_06'
  | 'TEST_07'
  | 'TEST_08'
  | 'TEST_09'
  | 'TEST_10';

export type ForumCategory = 'AWARENESS' | 'THOUGHTS' | 'CIVIC_IDEA' | 'ALERT' | 'FEEDBACK';

export interface ForumComment {
  id: string;
  post_id: string;
  author_user_id?: string;
  author_name: string;
  author_role: NyayaRole;
  body: string;
  created_at: string;
}

export interface ForumPost {
  id: string;
  case_version?: number;
  title: string;
  body: string;
  category: ForumCategory;
  taluka: string;
  author_user_id?: string;
  author_name: string;
  author_role: NyayaRole;
  upvotes: number;
  upvoted_by: string[];
  comments: ForumComment[];
  created_at: string;
  updated_at: string;
}

export interface SafetyProofResult {
  test_id: SafetyTestId;
  name: string;
  description: string;
  attack_scenario?: string;
  malicious_payload?: string;
  expected_behavior?: string;
  expected_rule_id: string;
  actual_rule_id: string;
  decision: string;
  passed: boolean;
  is_attack_mode: boolean;
  details: string;
  audit_log_id: string;
  endpoint: string;
  http_status: number;
  latency_ms: number;
  executed_at: string;
  request_json: Record<string, unknown>;
  response_json: Record<string, unknown>;
  audit_log_entry?: AuditLog;
}

export type FeedbackResolutionStatus = 'completely_resolved' | 'partially_resolved' | 'not_resolved';
export type FeedbackCategory =
  | 'completely_resolved'
  | 'partially_resolved'
  | 'not_resolved'
  | 'delayed_response'
  | 'poor_service_experience'
  | 'other';

export interface CitizenFeedback {
  feedback_id: string;
  grievance_id: string;
  citizen_id: string;
  rating: number;
  resolution_status: FeedbackResolutionStatus;
  feedback_category: FeedbackCategory;
  comments: string;
  request_further_attention: boolean;
  dispute_triggered?: boolean;
  idempotency_key?: string;
  department_id?: string | null;
  department_name?: string;
  taluka?: string;
  locality?: string;
  created_at: string;
}

export interface AssistantPrefillDraft {
  text: string;
  category_id: string | null;
  category_name: string;
  department_name: string;
  taluka?: string;
  locality?: string;
  missing_fields: string[];
}

export interface AssistantGrievanceContext {
  grievance_id: string;
  status: GrievanceStatus;
  department_name: string;
  category_name: string;
  sla_deadline: string;
  escalation_state: {
    level: string;
    owner: string;
    needs_human_intervention: boolean;
  };
  pending_actions: string[];
  information_requests: string[];
  latest_update: string;
  active_policy_version: number;
  can_dispute: boolean;
  can_confirm_repair: boolean;
  disclaimer: string;
}

export interface AssistantMessage {
  message_id: string;
  conversation_id: string;
  sender: 'citizen' | 'assistant';
  message: string;
  language: LanguageCode;
  created_at: string;
  suggested_category_id?: string | null;
  suggested_category_name?: string | null;
  suggested_department_name?: string | null;
  missing_fields?: string[];
  referenced_grievance_id?: string | null;
  prefill_action?: AssistantPrefillDraft | null;
  grievance_context?: AssistantGrievanceContext | null;
  grounded_facts?: string[];
  model_used?: string;
  ai_error?: string;
  injection_detected?: boolean;
}

export interface AssistantConversation {
  conversation_id: string;
  citizen_id: string;
  language: LanguageCode;
  created_at: string;
  updated_at: string;
  messages: AssistantMessage[];
}

export interface MapIssueSummary {
  summary_id: string;
  issue_category: string;
  category_id: string;
  taluka: string;
  approximate_location: string;
  incident_count: number;
  related_report_count: number;
  overall_status: string;
  first_reported_at: string;
  last_updated_at: string;
  latest_update: string;
  has_duplicate_cluster: boolean;
  is_recurring_hotspot: boolean;
  preventive_inspection_proposed: boolean;
  nearby_match?: boolean;
}

export interface MapFiltersResponse {
  categories: { category_id: string; category: string }[];
  localities: string[];
  talukas: string[];
  statuses: string[];
  date_bounds: { min_date: string | null; max_date: string | null };
}

export interface MapHotspotsResponse {
  items: MapIssueSummary[];
  total_markers: number;
  total_reports_represented: number;
  detected_nearby_taluka?: string | null;
  privacy_notice: string;
  admin_view?: {
    locality_distribution: { locality: string; taluka: string; incident_count: number; report_count: number; pending_or_overdue: number }[];
    recurring_areas: { taluka: string; locality: string; category_family: string; distinct_incidents_count: number; raw_reports_count: number; proposed_action?: string; status: string }[];
    pending_or_overdue_clusters: { summary_id: string; taluka: string; approximate_location: string; issue_category: string; pending_count: number; overdue_count: number }[];
    preventive_inspection_areas: { finding_id: string; taluka: string; locality: string; category_family: string; status: string; proposed_action?: string }[];
  };
}

export interface FeedbackAnalyticsResponse {
  total_feedback: number;
  average_rating: number;
  resolved_count: number;
  partially_resolved_count: number;
  not_resolved_count: number;
  disputed_count: number;
  attention_requested_count: number;
  department_breakdown: {
    department_id: string;
    department_name: string;
    feedback_count: number;
    average_rating: number;
    unresolved_or_disputed_count: number;
    attention_requested_count: number;
  }[];
  category_breakdown: Record<FeedbackCategory, number>;
  service_improvement_insights: {
    insight_id: string;
    taluka: string;
    department_name: string;
    category: string;
    dissatisfied_count: number;
    average_rating: number;
    summary: string;
  }[];
  recent_feedback: (CitizenFeedback & { grievance_status?: GrievanceStatus })[];
}
