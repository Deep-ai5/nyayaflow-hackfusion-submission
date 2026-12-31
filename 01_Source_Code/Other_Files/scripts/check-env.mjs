import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';

// This command reads and validates one file locally. It never contacts any provider.
const file = process.argv[2] || process.env.DOTENV_CONFIG_PATH || '.env';
const env = parse(readFileSync(file));
const val = key => env[key]?.trim() || '';
const has = (...keys) => keys.every(k => !!val(k));
const any = (...keys) => keys.some(k => !!val(k));
const pg = any('PGBOUNCER_URL', 'DATABASE_URL', 'SUPABASE_DB_URL');
const auth = val('NYAYAFLOW_AUTH_REQUIRED') === 'true' &&
  (val('SUPABASE_JWT_SECRET') || val('NYAYAFLOW_AUTH_SECRET')).length >= 32 &&
  has('NYAYAFLOW_ADMIN_EMAIL') && val('NYAYAFLOW_ADMIN_PASSCODE').length >= 12;
const port = !val('PORT') || (/^\d+$/.test(val('PORT')) && Number(val('PORT')) >= 1 && Number(val('PORT')) <= 65535);
const features = {
  'Telegram operator': has('TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID'),
  'Resend operator': has('RESEND_API_KEY') && any('NOTIFY_EMAIL_TO','NYAYAFLOW_ADMIN_EMAIL') && !/\.invalid$/i.test(val('NOTIFY_EMAIL_TO') || val('NYAYAFLOW_ADMIN_EMAIL')),
  'Twilio WhatsApp': has('TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_WHATSAPP_FROM','TWILIO_WHATSAPP_TO'),
  Gemini: has('GEMINI_API_KEY'), DeepSeek: has('DEEPSEEK_API_KEY'), Inception: has('INCEPTION_API_KEY'),
  Anam: has('ANAM_API_KEY') && any('ANAM_PERSONA_ID','ANAM_AVATAR_ID'),
  LangSmith: has('LANGSMITH_API_KEY'), Langfuse: has('LANGFUSE_PUBLIC_KEY','LANGFUSE_SECRET_KEY'),
  'Supabase REST': has('SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY'), PostgreSQL: pg, Redis: has('REDIS_URL'),
  R2: has('R2_ENDPOINT','R2_BUCKET','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY'),
};
console.log('Local file check only. No network requests.');
console.log('Local authentication:',auth?'ready':'missing or too short','| Port:',port?'valid or automatic':'invalid');
console.log('Live alert flag:',val('NYAYAFLOW_ENABLE_LIVE_ALERTS') === 'true', '| Test flag:',val('NYAYAFLOW_ENABLE_TEST_FANOUT') === 'true');
for (const [label, flag] of [['Present',true],['Optional and absent',false]]) {
  console.log(label+':',Object.keys(features).filter(k=>features[k]===flag).join(', ') || 'none');
}
if (!auth || !port) process.exitCode = 1;
