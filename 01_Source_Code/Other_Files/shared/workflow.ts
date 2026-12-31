import type { CategoryMaster, DepartmentDirectory } from './types';

export type Answer = string | boolean | number;
export type Field = {
  field_id: string;
  prompt: string;
  type: 'integer' | 'enum' | 'boolean' | 'text';
  constraint: string;
};
export type Mode = 'original' | 'before_after' | 'officer_note';
export type Category = CategoryMaster & { fields: string[]; mode: Mode; hours: number[] };
export type Snapshot = {
  history?: { version: number; digest: string; at: string; cases: number }[];
  version: number;
  digest: string;
  departments: DepartmentDirectory[];
  categories: Category[];
  fields: Record<string, Field>;
  rules: Record<string, { department_id: string; sla_days: number; review: boolean }>;
};
export type Task = {
  id: string;
  title: string;
  department: string;
  owner: string;
  due: string;
  depends: string[];
  status: 'Ready' | 'Blocked' | 'In progress' | 'Done' | 'Escalated';
  transfers: { from: string; to: string; at: string; reason: string }[];
  visited: string[];
};
export type Finding = {
  verdict?: 'SUSPICIOUS_HUMAN_REVIEW_REQUIRED' | 'NEEDS_MORE_EVIDENCE' | 'PLAUSIBLE_NEEDS_OFFICER_SIGN_OFF';
  requires_human_review?: true;
  matched: string[];
  suspicious: string[];
  uncertain: string[];
  hashes: string[];
  reviewed?: boolean;
  submittedBy?: string;
  submittedVersion?: number;
  previews?: string[];
};
export type PhotoSummary = Omit<Finding, 'hashes' | 'previews' | 'submittedBy'>;
export type ReportCitation = {
  id: string;
  category: string;
  date: string;
  repaired?: string;
  version: number;
};
export type RecurrenceGroup = {
  place: string;
  reports: number;
  episodes: ReportCitation[];
  supporting: ReportCitation[];
  related: ReportCitation[];
  recurring: boolean;
  hypothesis?: string;
  decision?: 'Accepted' | 'Rejected';
};
export type CompletionProof = {
  preview: string;
  uploadedAt: string;
  uploadedBy: string;
  sha256: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
};
export type Workflow = {
  version: number;
  answers: Record<string, Answer>;
  missing: string[];
  mode: Mode;
  hours: number[];
  review: boolean;
  level: 'Duty' | 'Supervisor' | 'Senior' | 'Human intervention';
  deadline: string;
  owner: string;
  tasks: Task[];
  events: {
    at: string;
    actor: string;
    reason: string;
    owner: string;
    deadline: string;
    version: number;
    lifecycle?: 'closed' | 'reopened';
  }[];
  waitingSince?: string;
  reminders: number;
  attention?: boolean;
  confirmation?: boolean;
  note?: string;
  proof?: CompletionProof;
  finding?: Finding;
  repairedAt?: string;
  assignment: number;
  inspection?: 'Accepted' | 'Rejected';
  priorFindings?: Finding[];
  approvalId?: string;
  approvedAssignment?: number;
  manualDepartment?: string;
};
