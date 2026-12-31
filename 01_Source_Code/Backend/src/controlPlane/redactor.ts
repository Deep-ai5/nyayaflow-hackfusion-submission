export interface RedactionContext {
  citizenName?: string;
  citizenPhone?: string;
  exactAddress?: string;
}

const PHONE_REGEX = /(?:\+91[\-\s]?)?[6-9]\d{9}\b|\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const AADHAAR_REGEX = /(?<!GRV-)\b(?:\d{4}([\s-])\d{4}\1\d{4}|\d{12})\b/g;

export function redactPiiText(input: string, ctx: RedactionContext = {}): string {
  if (!input) return '';
  let text = input;

  if (ctx.citizenPhone && ctx.citizenPhone.trim().length >= 4) {
    const escaped = escapeRegExp(ctx.citizenPhone.trim());
    text = text.replace(new RegExp(escaped, 'gi'), '[REDACTED_PHONE]');
  }
  if (ctx.citizenName && ctx.citizenName.trim().length >= 2) {
    const escaped = escapeRegExp(ctx.citizenName.trim());
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{M}])${escaped}(?![\\p{L}\\p{M}])`, 'giu'), '[REDACTED_NAME]');
  }
  if (ctx.exactAddress && ctx.exactAddress.trim().length >= 4) {
    const escaped = escapeRegExp(ctx.exactAddress.trim());
    text = text.replace(new RegExp(escaped, 'gi'), '[REDACTED_ADDRESS]');
  }

  text = text.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
  text = text.replace(AADHAAR_REGEX, '[REDACTED_ID]');
  text = text.replace(PHONE_REGEX, '[REDACTED_PHONE]');

  return text;
}

export function maskCitizenIdentity(name?: string, contact?: string): {
  maskedName: string;
  maskedContact: string;
} {
  const cleanName = (name || 'Citizen').trim();
  const maskedName =
    cleanName.length <= 2
      ? 'C***'
      : `${cleanName[0]}${'*'.repeat(Math.min(5, cleanName.length - 1))}`;

  const cleanContact = (contact || '').trim();
  let maskedContact = '***-***-****';
  if (cleanContact.length >= 4) {
    maskedContact = `${'*'.repeat(Math.max(4, cleanContact.length - 4))}${cleanContact.slice(-4)}`;
  }
  return { maskedName, maskedContact };
}

export function redactPayloadForIdentityHiding(
  payload: Record<string, unknown>,
  identityHiding: boolean,
  ctx: RedactionContext = {}
): Record<string, unknown> {
  const cloned = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const sensitiveKeys = [
    'citizen_name',
    'citizen_phone',
    'citizen_email',
    'contact',
    'phone',
    'email',
    'exact_address',
    'aadhaar',
  ];

  const scrubValue = (val: unknown): unknown => {
    if (typeof val === 'string') {
      return redactPiiText(val, ctx);
    }
    if (Array.isArray(val)) {
      return val.map(scrubValue);
    }
    if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (identityHiding && sensitiveKeys.includes(k.toLowerCase())) {
          out[k] = '[MASKED_BY_IDENTITY_HIDING_POLICY]';
        } else {
          out[k] = scrubValue(v);
        }
      }
      return out;
    }
    return val;
  };

  return scrubValue(cloned) as Record<string, unknown>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
