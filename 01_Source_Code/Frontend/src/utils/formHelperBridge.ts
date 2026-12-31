export interface FormHelperProbeResult {
  installed: boolean;
  version?: string;
  portals: string[];
}

export interface FormHelperHandoffRequest {
  form_id: string;
  values: Record<string, string>;
  auto_fill?: boolean;
  context?: {
    grievance_id?: string;
    summary?: string;
    portal_name?: string;
    source?: string;
  };
}

export interface FormHelperHandoffResult {
  ok: boolean;
  form_id?: string;
  portal_url?: string;
  saved_keys: string[];
  skipped_keys: Array<{ key: string; reason: string }>;
  tab_opened: boolean;
  auto_fill_scheduled?: boolean;
  error?: string;
}

function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `gfa-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Probe whether the Form Helper Chrome extension bridge content script is active
 * on the current NyayaFlow origin. Never exposes vault data or settings.
 */
export function probeFormHelperExtension(timeoutMs = 700): Promise<FormHelperProbeResult> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve({ installed: false, portals: [] });
  }

  const domHint = document.documentElement.dataset.gfaExtension === '1';
  const requestId = makeRequestId();
  const origin = window.location.origin;

  return new Promise<FormHelperProbeResult>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      resolve({ installed: domHint, portals: [] });
    }, timeoutMs);

    const onMessage = (event: MessageEvent) => {
      if (settled) return;
      if (event.source !== window || event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.source !== 'gfa-extension' || data.type !== 'gfa:pong') return;
      if (data.requestId && data.requestId !== requestId) return;

      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve({
        installed: Boolean(data.ok),
        version: typeof data.version === 'string' ? data.version : undefined,
        portals: Array.isArray(data.portals) ? data.portals.map(String) : [],
      });
    };

    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'nyayaflow', type: 'gfa:ping', requestId }, origin);
  });
}

/**
 * Send sanitized citizen details to the Form Helper extension local vault and
 * ask it to open the official external government portal tab.
 */
export function handoffToFormHelper(
  req: FormHelperHandoffRequest,
  timeoutMs = 3000
): Promise<FormHelperHandoffResult> {
  if (typeof window === 'undefined') {
    return Promise.resolve({
      ok: false,
      saved_keys: [],
      skipped_keys: [],
      tab_opened: false,
      error: 'Browser window unavailable',
    });
  }

  const requestId = makeRequestId();
  const origin = window.location.origin;

  return new Promise<FormHelperHandoffResult>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      resolve({
        ok: false,
        saved_keys: [],
        skipped_keys: [],
        tab_opened: false,
        error: 'Extension did not respond in time. Reload the extension and click Re-check.',
      });
    }, timeoutMs);

    const onMessage = (event: MessageEvent) => {
      if (settled) return;
      if (event.source !== window || event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.source !== 'gfa-extension' || data.type !== 'gfa:handoff-result') return;
      if (data.requestId && data.requestId !== requestId) return;

      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve({
        ok: Boolean(data.ok),
        form_id: typeof data.form_id === 'string' ? data.form_id : undefined,
        portal_url: typeof data.portal_url === 'string' ? data.portal_url : undefined,
        saved_keys: Array.isArray(data.saved_keys) ? data.saved_keys.map(String) : [],
        skipped_keys: Array.isArray(data.skipped_keys) ? data.skipped_keys : [],
        tab_opened: Boolean(data.tab_opened),
        auto_fill_scheduled: Boolean(data.auto_fill_scheduled),
        error: typeof data.error === 'string' ? data.error : undefined,
      });
    };

    window.addEventListener('message', onMessage);
    window.postMessage(
      {
        source: 'nyayaflow',
        type: 'gfa:handoff',
        requestId,
        form_id: req.form_id,
        values: req.values,
        auto_fill: Boolean(req.auto_fill),
        context: req.context,
      },
      origin
    );
  });
}

const KEY_LABELS: Record<string, string> = {
  'person.name.full': 'Name',
  'contact.mobile': 'Mobile',
  'contact.email': 'Email',
  'address.present.line1': 'Address',
  'address.present.locality': 'Locality',
  'address.present.district': 'District',
  'address.present.state': 'State',
  'address.present.pincode': 'PIN Code',
};

export function formatFallbackClipboardText(portalTitle: string, values: Record<string, string>): string {
  const lines = [`NyayaFlow Handoff — ${portalTitle}`, ''];
  for (const [key, val] of Object.entries(values)) {
    lines.push(`${KEY_LABELS[key] || key}: ${val}`);
  }
  return lines.join('\n');
}
