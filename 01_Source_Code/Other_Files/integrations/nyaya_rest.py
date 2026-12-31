"""Authenticated, bounded NyayaFlow client shared by the three optional bridges."""
import json
import os
import re
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener

BASE = os.getenv('NYAYAFLOW_API_URL', 'http://localhost:3000/api/v1')
TOOLS = json.loads((Path(__file__).parent / 'hermes-agent/hermes_tool_definitions.json').read_text('utf8'))
WRITES = {'create_policy_gated_work_order', 'submit_confirmed_grievance'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(path, payload=None, *, base=BASE, key=None):
    target = urlsplit(base)
    if target.scheme != 'https' and not (target.scheme == 'http' and target.hostname in {'localhost', '127.0.0.1', '::1'}):
        raise ValueError('Use HTTPS or a loopback API')
    token = os.getenv('NYAYAFLOW_API_TOKEN', '').strip()
    if not token:
        raise ValueError('NYAYAFLOW_API_TOKEN is required')
    headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token}
    if key:
        headers['X-Idempotency-Key'] = key
    data = json.dumps(payload, sort_keys=True).encode() if payload is not None else None
    req = Request(base.rstrip('/') + path, data=data, headers=headers)
    try:
        with build_opener(NoRedirect()).open(req, timeout=20) as response:
            return json.loads(response.read(4_000_000))
    except HTTPError as exc:
        raise RuntimeError(f'NyayaFlow HTTP {exc.code}') from None
    except (URLError, TimeoutError, OSError) as exc:
        raise RuntimeError('NyayaFlow unavailable; retry with the same submission ID') from exc


def execute(name, args, base=BASE, *, confirmed_by_host=False):
    if not isinstance(args, dict) or not isinstance(name, str):
        raise ValueError('Expected tool name and argument object')
    if name in WRITES and confirmed_by_host is not True:
        raise ValueError('Host confirmation required')
    if name == 'get_category_rules':
        catalog = request('/categories', base=base)
        if args.get('category_id'):
            return {'categories': [c for c in catalog['categories'] if c['category_id'] == args['category_id']]}
        return catalog
    if name == 'search_historical_cases':
        if not isinstance(args.get('query'), str) or not args['query'].strip():
            raise ValueError('Search query required')
        return request('/intelligence/retrieve', args, base=base)
    if name == 'inspect_public_sanitized_trace' and re.fullmatch(r'[\w-]+', args.get('trace_id', '')):
        return request('/traces/' + args['trace_id'], base=base)
    if name == 'submit_confirmed_grievance':
        body = dict(args)
        key = body.pop('submission_id', None)
        if body.get('citizen_confirmed') is not True or not isinstance(key, str) or not key.strip():
            raise ValueError('Explicit confirmation and stable submission_id required')
        body.pop('citizen_session_id', None)
        result = request('/grievances', body, key=key, base=base)
        return {k: result[k] for k in ('id', 'trace_id', 'department_id', 'due_at', 'status', 'policy_decision')}
    if name == 'create_policy_gated_work_order':
        return request('/work-orders', {'grievance_id': args['grievance_id'], 'actor': 'AI_SYSTEM', 'note': args.get('note', '')}, base=base)
    raise ValueError('Unsupported tool; no action taken')
