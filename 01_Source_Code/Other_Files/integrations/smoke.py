"""Run via npm run smoke against the isolated production server only."""
import sys
import os
from pathlib import Path

root = Path(__file__).parent
for folder in ('hermes-agent', 'hermes-opencode', 'openclaw'):
    sys.path.insert(0, str(root / folder))

from hermes_runner import HermesToolCaller
from mcp_server import NyayaFlowMcpServer
from openclaw_bridge import CitizenConfirmationGate, OpenClawNormalizedMessage
from nyaya_rest import request

hermes = HermesToolCaller()
initial_count = int(sys.argv[2]) if len(sys.argv) > 2 else 1
assert len(hermes.execute_tool('get_category_rules', {})['categories']) == int(sys.argv[1])
assert hermes.execute_tool('search_historical_cases', {'query': 'pothole'})['results']
try:
    hermes.execute_tool('submit_confirmed_grievance', {'citizen_confirmed': True})
    raise AssertionError('Missing host confirmation')
except ValueError:
    pass

gate = CitizenConfirmationGate()
def message(mid, body):
    return OpenClawNormalizedMessage('TELEGRAM', mid, 'test', 'Citizen', body)

result = gate.process_incoming_message(message('1', 'Water pipe leaking at Vazirabad Nanded'))
assert result['state'] == 'AWAITING_CITIZEN_CONFIRMATION'
assert request('/grievances')['total'] == initial_count
retry = {**gate.draft, 'citizen_confirmed': True}
receipt = gate.process_incoming_message(message('2', 'yes'))['receipt']
assert hermes.execute_tool('submit_confirmed_grievance', retry, confirmed_by_host=True)['id'] == receipt['id']
assert request('/grievances')['total'] == initial_count + 1
server = NyayaFlowMcpServer()
def call(name, args):
    return server.handle_request({'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})['result']

assert call('submit_confirmed_grievance', {})['isError']
assert call('get_category_rules', [])['isError']
order = {'grievance_id': receipt['id']}
assert call('create_policy_gated_work_order', order)['isError']
try:
    hermes.execute_tool('create_policy_gated_work_order', order, confirmed_by_host=True)
    raise AssertionError('Citizen must not authorize a work order')
except RuntimeError as error:
    assert str(error) == 'NyayaFlow HTTP 403', error
assert request('/grievances')['total'] == initial_count + 1
assert receipt['id'] in call('inspect_public_sanitized_trace', {'trace_id': receipt['trace_id']})['content'][0]['text']
os.environ.pop('NYAYAFLOW_API_TOKEN')
assert call('get_category_rules', {})['isError']
print('PASS: Hermes retrieval, OpenClaw readback and confirmation, MCP trace and write guard')
