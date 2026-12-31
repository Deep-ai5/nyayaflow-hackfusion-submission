import { createHash } from 'node:crypto';

export function submissionKey(userId: string | undefined, key?: string) {
  return key ? createHash('sha256').update(JSON.stringify([userId ?? 'demo', key])).digest('hex') : '';
}

// The transcript and the voice tool's structured summary are different representations
// of one call. The server alone records which ticket originated in the voice tool.
export const voiceKeyPattern = /^voice-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const liveVoiceDigest = 'live-voice-tool';
