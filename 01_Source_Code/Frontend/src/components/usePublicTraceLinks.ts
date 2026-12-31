import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { buildPublicTraceUrl, normalizePublicOrigin, publicLangfuseUrl, publicLangsmithUrl } from '../../../Other_Files/shared/publicUrl';

type Links = { traceId: string; url: string | null; langsmith: string | null; langfuse: string | null };

// undefined = checking, null = no anonymous page for this case on the public host.
export function usePublicTraceLinks(traceId: string, blocked: boolean, refresh = 0) {
  const [check, setCheck] = useState<Links>();

  useEffect(() => {
    if (blocked) {
      setCheck(undefined);
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    async function verify() {
      const result = await api.getPublicAuditLink(traceId).catch(() => null);
      if (stopped) return;
      const origin = normalizePublicOrigin(result?.url);
      const url = origin && result?.url === buildPublicTraceUrl(traceId, { explicitPublicUrl: origin })
        ? result.url : null;
      setCheck({ traceId, url, langsmith: publicLangsmithUrl(result?.langsmith), langfuse: publicLangfuseUrl(result?.langfuse) });
      timer = window.setTimeout(verify, url ? 60000 : 30000);
    }
    void verify();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [blocked, traceId, refresh]);

  if (blocked) return null;
  return check?.traceId === traceId ? check : undefined;
}
