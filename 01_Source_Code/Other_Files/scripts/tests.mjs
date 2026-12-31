import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';

const alerts = process.argv[2] === 'alerts';
const files = alerts ? [
  'Backend/src/controlPlane/notificationChannels.test.ts',
  'Backend/src/controlPlane/manualAlertRoutes.test.ts',
  'Backend/src/controlPlane/outboxDelivery.test.ts',
  'Backend/src/db/sqliteOutboxRetry.test.ts',
  'Backend/src/integrations/telegramBot.test.ts',
  'Backend/src/observability/publicShares.test.ts',
] : globSync(['Backend/**/*.test.ts', 'Frontend/**/*.test.ts', 'Other_Files/shared/**/*.test.ts']);

if (!files.length) throw Error('No test files found. Run this in 01_Source_Code.');
// Tests opt in to mock transports inside the test case. Never inherit a real bot or a live DB.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(path|systemroot|temp|tmp|tmpdir|windir|userprofile|home|appdata|localappdata|pathext|comspec|lang|term|ci)$/i.test(k)));
env.DOTENV_CONFIG_PATH = '.env.tests-disabled';
env.NO_PROXY = 'localhost,127.0.0.1';
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files.sort()], {env, stdio:'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
