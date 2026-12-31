import type { RequestHandler } from 'express';
import { globalStore } from '../db/store.ts';

// Local admission control spans async evidence decoding and database commits.
// Different cases can proceed in parallel. Activation needs a quiet write window.
const busy = new Set<string>();
let writers = 0,
  exclusive = false;
export function writingCases() {
  return writers !== 0;
}
export const guardWrites: RequestHandler = (req, res, next) => {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    next();
    return;
  }
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (
    !/^\/(?:admin|categories|officer|grievances|approvals|demo|work-orders|tools|webhooks)(?:\/|$)/.test(path)
  ) {
    next();
    return;
  }
  const barrier =
    path === '/admin/policy/activate' ||
    path === '/admin/demo/tick' ||
    path.startsWith('/demo/scenario/') ||
    path.includes('/clock') ||
    path.includes('/categories') ||
    path.startsWith('/officer/incidents/');
  const match = req.path.match(/\/(grievances|approvals|hotspots)\/([^/]+)/i);
  const id =
    match?.[1].toLowerCase() === 'approvals'
      ? globalStore.approvals.get(match[2])?.grievance_id
      : (match?.[2] ?? req.body?.grievance_id ?? req.body?.arguments?.grievance_id);
  if (exclusive || (barrier && writers) || (id && busy.has(id))) {
    res.status(409).json({ error: 'A related update is in progress. Refresh and retry.' });
    return;
  }
  if (id) busy.add(id);
  writers++;
  exclusive = barrier;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    writers--;
    if (id) busy.delete(id);
    if (barrier) exclusive = false;
  };
  res.once('finish', finish);
  res.once('close', finish);
  next();
};
