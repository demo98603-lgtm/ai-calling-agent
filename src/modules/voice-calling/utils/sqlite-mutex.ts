const dataSourceMutexes = new WeakMap<object, Promise<void>>();

/**
 * Serializes explicit SQLite transactions per TypeORM DataSource instance inside the Node process.
 * On SQLite (better-sqlite3), multiple concurrent async transactions (even across separate service instances)
 * share one underlying connection; serializing per DataSource prevents "cannot start a transaction within a transaction".
 */
export function withSqliteDataSourceMutex<T>(key: object | undefined, fn: () => Promise<T>): Promise<T> {
  if (!key) return fn();
  const prev = dataSourceMutexes.get(key) ?? Promise.resolve();
  const next = prev.then(fn);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  dataSourceMutexes.set(key, settled);
  return next.finally(() => {
    if (dataSourceMutexes.get(key) === settled) {
      dataSourceMutexes.delete(key);
    }
  });
}
