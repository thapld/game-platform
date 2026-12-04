import { spawnSync } from 'node:child_process';
import process from 'node:process';

const args = process.argv.slice(2);
const perf = args[0] === '--project=perf' || (args[0] === '--project' && args[1] === 'perf');
if (perf) {
  const additional = args.slice(args[0] === '--project' ? 2 : 1);
  const result = spawnSync(process.execPath, ['scripts/prod-smoke.mjs', '--perf', ...additional], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
const deployed = args[0] === '--project=deployed' || (args[0] === '--project' && args[1] === 'deployed');
if (deployed) args.splice(0, args[0] === '--project' ? 2 : 1, '--config=playwright.deployed.config.ts');
const selected = deployed || args.some((arg) => arg === '--project' || arg.startsWith('--project='));
const result = spawnSync('pnpm', ['--filter', '@gp/e2e', 'exec', 'playwright', 'test',
  ...(selected ? [] : ['--project=smoke']), ...args], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
