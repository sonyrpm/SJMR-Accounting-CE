// Test-only connection settings for the disposable native cluster started by
// tools/test-native-engines.py. Synthetic data only; never points at SJMR books.
// Phase 1b: when PSQL_TEST_APP_PASSWORD is set, the engine under test logs in as the
// restricted runtime role over loopback TCP with SCRAM (Plan v3 6.6). The admin
// connection (superuser over the 0700 Unix socket) is used only for fixtures.
export const nativeAvailable = !!process.env.PSQL_TEST_SOCKET;
export const appRoleAvailable = !!(process.env.PSQL_TEST_SOCKET && process.env.PSQL_TEST_APP_PASSWORD);
if (process.env.PSQL_REQUIRE_NATIVE === '1' && !process.env.PSQL_TEST_SOCKET) throw new Error('PSQL_TEST_SOCKET must point to a disposable native test cluster');
export const appDatabase = process.env.PSQL_TEST_APP_DB || 'sjmr_c_test';
export function adminConnection(database = appRoleAvailable ? appDatabase : 'postgres') {
  return { host: process.env.PSQL_TEST_SOCKET, port: Number(process.env.PSQL_TEST_SOCKET_PORT) || 5432, user: 'postgres', database };
}
export function appConnection() {
  if (!appRoleAvailable) return adminConnection('postgres');
  return {
    host: process.env.PSQL_TEST_APP_HOST || '127.0.0.1',
    port: Number(process.env.PSQL_TEST_APP_PORT),
    user: process.env.PSQL_TEST_APP_USER || 'sjmr_app',
    password: process.env.PSQL_TEST_APP_PASSWORD,
    database: appDatabase,
  };
}
