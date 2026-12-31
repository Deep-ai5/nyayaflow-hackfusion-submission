"""Minimal newline-delimited JSON-RPC MCP adapter. Writes require host approval."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nyaya_rest import TOOLS, WRITES, execute


class NyayaFlowMcpServer:
    def __init__(self, approve=None):
        self.approve = approve
        self.tools = [{'name': f['name'], 'description': f['description'], 'inputSchema': f['parameters']}
                      for f in (t['function'] for t in TOOLS) if approve or f['name'] not in WRITES]

    def handle_request(self, req):
        if 'id' not in req:
            return None
        response = {'jsonrpc': '2.0', 'id': req['id']}
        method, params = req.get('method'), req.get('params', {})
        if method == 'initialize':
            response['result'] = {'protocolVersion': '2024-11-05', 'capabilities': {'tools': {}},
                                  'serverInfo': {'name': 'nyayaflow', 'version': '1.0'}}
        elif method == 'tools/list':
            response['result'] = {'tools': self.tools}
        elif method == 'tools/call':
            try:
                name, args = params['name'], params.get('arguments', {})
                if not isinstance(args, dict):
                    raise ValueError('Expected argument object')
                if name in WRITES and (not self.approve or self.approve(name, args) is not True):
                    raise ValueError('Host confirmation required')
                result = execute(name, args, confirmed_by_host=name in WRITES)
                response['result'] = {'content': [{'type': 'text', 'text': json.dumps(result, ensure_ascii=False)}]}
            except (RuntimeError, ValueError, KeyError, TypeError) as exc:
                response['result'] = {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
        else:
            response['error'] = {'code': -32601, 'message': 'Unsupported method'}
        return response


def run_stdio_server():
    server = NyayaFlowMcpServer()
    for line in sys.stdin:
        try:
            response = server.handle_request(json.loads(line))
        except (ValueError, TypeError, AttributeError):
            response = {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Invalid request'}}
        if response:
            print(json.dumps(response), flush=True)


if __name__ == '__main__':
    run_stdio_server()
