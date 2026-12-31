import { redactPiiText } from '../controlPlane/redactor.ts';
import type { AgentSpan, Grievance } from '../../../Other_Files/shared/types.ts';

function enabled(): boolean {
  return Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);
}

export function emitLangfuseTrace(grievance: Grievance): void {
  if (!enabled()) return;
  const baseUrl = (process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com').replace(/\/$/, '');
  const auth = Buffer.from(`${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`).toString('base64');
  const observations = grievance.spans.flatMap((span: AgentSpan) => [
    {
      id: span.span_id,
      traceId: grievance.trace_id,
      type: 'SPAN',
      name: span.agent_name,
      startTime: grievance.submitted_at,
      endTime: new Date(Date.parse(grievance.submitted_at) + span.latency_ms).toISOString(),
      metadata: {
        status: span.status,
        confidence: span.confidence,
        summary: redactPiiText(span.summary),
        tool_count: span.tool_calls?.length ?? 0,
      },
    },
    ...(span.tool_calls ?? []).map((call) => ({
      id: call.tool_call_id,
      traceId: grievance.trace_id,
      type: 'EVENT',
      name: `tool:${call.tool_name}`,
      startTime: call.timestamp,
      metadata: {
        mode: call.tool_mode,
        policy_decision: call.policy_decision,
        rule_id: call.rule_id,
        status: call.status,
        duration_ms: call.duration_ms,
        result_summary: redactPiiText(call.result_summary),
      },
    })),
  ]);
  const body = JSON.stringify({
    batch: [
      {
        id: grievance.trace_id,
        type: 'trace-create',
        timestamp: grievance.submitted_at,
        body: {
          id: grievance.trace_id,
          name: 'nyayaflow.grievance_pipeline',
          userId: 'AI_SYSTEM',
          sessionId: grievance.citizen_session_id,
          metadata: {
            grievance_id: grievance.id,
            policy_decision: grievance.policy_decision,
            policy_rule_id: grievance.policy_rule_id,
            status: grievance.status,
            language: grievance.language,
            model: 'gemini-4-hydrogen + deterministic-control-plane',
          },
        },
      },
      ...observations.map((observation) => ({
        id: observation.id,
        type: observation.type === 'SPAN' ? 'span-create' : 'event-create',
        timestamp: observation.startTime,
        body: observation,
      })),
    ],
  });
  void fetch(`${baseUrl}/api/public/ingestion`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body,
  }).then((response) => {
    if (!response.ok) console.warn(`Langfuse ingestion returned ${response.status}.`);
  }).catch((error) => {
    console.warn(`Langfuse ingestion unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
}
