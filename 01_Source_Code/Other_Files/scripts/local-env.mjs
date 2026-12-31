import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// Create a local profile on a fresh clone. Never replace an existing file or cloud settings.
if (process.env.NYAYAFLOW_SKIP_LOCAL_SETUP === '1' || process.env.DOTENV_CONFIG_PATH ||
    process.env.NYAYAFLOW_AUTH_SECRET || process.env.SUPABASE_JWT_SECRET || process.env.K_SERVICE) {
  console.log('Using settings supplied by the host.');
} else if (existsSync('.env')) {
  console.log('Existing .env retained.');
} else {
  const template = readFileSync('.env.example', 'utf8');
  const local = template
    .replace(/^NYAYAFLOW_AUTH_SECRET=""$/m, `NYAYAFLOW_AUTH_SECRET="${randomBytes(42).toString('base64url')}"`)
    .replace(/^NYAYAFLOW_ADMIN_PASSCODE=""$/m, `NYAYAFLOW_ADMIN_PASSCODE="${randomBytes(15).toString('base64url')}"`);
  writeFileSync('.env', local, { flag: 'wx', mode: 0o600 });
  console.log('Created a local .env. Sign in with NYAYAFLOW_ADMIN_EMAIL and NYAYAFLOW_ADMIN_PASSCODE from that file.');
}
