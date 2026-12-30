export interface QueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  fields: { name: string; dataTypeID: number }[];
  command: string;
  affectedRows: number;
}
export interface SessionOptions {
  signal?: AbortSignal;
  requireServerTimeout?: boolean;
}
export interface EngineSession {
  query<Row = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<Row>>;
  exec(sql: string): Promise<QueryResult[]>;
  begin(): Promise<QueryResult>;
  commit(): Promise<QueryResult>;
  rollback(): Promise<QueryResult>;
  close(): Promise<void>;
}
export interface BooksEngine {
  kind: 'pglite' | 'native';
  capabilities: Readonly<{
    serializedSessions: true;
    exactNumericText: true;
    physicalBackup: false;
    immediateAbort: boolean;
    operationDeadline: boolean;
    serverStatementTimeout: boolean;
  }>;
  openSession(options?: SessionOptions): Promise<EngineSession>;
  query<Row = Record<string, unknown>>(sql: string, params?: unknown[], options?: SessionOptions): Promise<QueryResult<Row>>;
  exec(sql: string, options?: SessionOptions): Promise<QueryResult[]>;
  transaction<T>(work: (session: EngineSession) => Promise<T>, options?: SessionOptions): Promise<T>;
  close(): Promise<void>;
}
