import { spawnSync } from 'node:child_process';
const result = spawnSync(process.execPath, ['--import', './scripts/test-alias.mjs', '--test', 'experimental/engines/contract.test.mjs', 'experimental/engines/native-lost-ack.test.mjs', 'experimental/engines/persistent-recovery.test.mjs', 'experimental/engines/staff-parity.test.mjs', 'experimental/engines/phase1b.test.mjs'], {
  stdio: 'inherit', env: { ...process.env, PSQL_REQUIRE_NATIVE: '1' },
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
