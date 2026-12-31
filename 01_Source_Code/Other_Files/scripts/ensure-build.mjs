import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

if (!existsSync('dist/client/index.html') || !existsSync('dist/server/cluster.mjs')) {
  console.log('Building the client and server for first use.');
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], { stdio: 'inherit' });
}
