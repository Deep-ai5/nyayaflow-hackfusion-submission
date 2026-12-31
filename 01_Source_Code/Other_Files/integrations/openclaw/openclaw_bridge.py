"""Normalize verified channel events. Scope each gate and API credential to one citizen."""
import hashlib
import re
import sys
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nyaya_rest import BASE, request, execute


@dataclass
class OpenClawNormalizedMessage:
    channel: str
    message_id: str
    sender_id: str
    sender_name: str
    raw_text: str
    media_type: str = 'text'
    timestamp: str = ''

    @property
    def detected_language(self):
        if re.search('आहे|पाणी|येथे|मध्ये|मराठी', self.raw_text):
            return 'mr'
        return 'hi' if re.search('[ऀ-ॿ]', self.raw_text) else 'en'


class OpenClawWebhookAdapter:
    @staticmethod
    def parse_whatsapp_webhook(payload):
        messages = []
        for entry in payload.get('entry', []):
            for change in entry.get('changes', []):
                value = change.get('value', {})
                for m in value.get('messages', []):
                    messages.append(OpenClawNormalizedMessage('WHATSAPP', m['id'], m['from'], 'Citizen',
                                    m.get('text', {}).get('body', ''), m.get('type', 'text')))
        return messages

    @staticmethod
    def parse_telegram_webhook(payload):
        callback = payload.get('callback_query', {})
        message = payload.get('message', callback.get('message', {}))
        sender = callback.get('from', message.get('from', {}))
        if not message or 'id' not in sender:
            return []
        return [OpenClawNormalizedMessage('TELEGRAM', str(message['message_id']), str(sender['id']),
                sender.get('first_name', 'Citizen'), callback.get('data', message.get('text', '')),
                'voice' if 'voice' in message else 'text')]


class CitizenConfirmationGate:
    def __init__(self, base_url=BASE):
        self.base_url = base_url
        self.sender = None
        self.draft = None

    def process_incoming_message(self, msg):
        sender = (msg.channel, msg.sender_id)
        if not msg.sender_id or not msg.message_id or (self.sender and self.sender != sender):
            raise ValueError('Expected one verified sender per gate')
        self.sender = sender
        text = msg.raw_text.strip()
        if not text or msg.media_type != 'text':
            raise ValueError('Send the transcript through the audio intake endpoint first')
        if text.casefold() in {'no', 'cancel', 'नाही', 'नहीं', 'रद्द'}:
            self.draft = None
            return {'state': 'CANCELLED'}
        if text.casefold() in {'yes', 'confirm', 'confirm_dispatch', 'हो', 'होय', 'हाँ'}:
            if not self.draft:
                raise ValueError('No outstanding draft')
            receipt = execute('submit_confirmed_grievance', {**self.draft, 'citizen_confirmed': True}, self.base_url, confirmed_by_host=True)
            self.draft = None
            return {'state': 'CONFIRMED', 'receipt': receipt}
        self.draft = None
        draft = request('/intake/draft', {'text': text, 'language': msg.detected_language}, base=self.base_url)
        key = hashlib.sha256(repr((*sender, msg.message_id)).encode()).hexdigest()
        self.draft = {**draft, 'submission_id': key, 'category_id': draft['proposed_category_id'],
                      'intake_model_used': draft.get('model_used')}
        return {'state': 'AWAITING_CITIZEN_CONFIRMATION', 'readback': draft['readback_' + draft['language']],
                'department': draft['proposed_department_name']}
