/**
 * Config resolution for TypeOrmModule's `synchronize`/`migrationsRun`
 * (#815) — pure function over an env-like object, same convention as
 * mongo.config.ts/stellar.config.ts, so it's cheap to unit test.
 *
 * `synchronize` auto-applies entity changes directly to the database with
 * no history and no review — safe for a disposable local dev database,
 * destructive against anything shared. It now defaults to on only in
 * development, and DB_SYNCHRONIZE can force it either way in any
 * environment. `migrationsRun` is the complement: run the committed
 * migrations on boot whenever synchronize isn't already doing the job,
 * so staging/production schemas come from reviewed migrations instead.
 */
export interface DatabaseEnvironment {
  nodeEnv?: string;
  dbSynchronize?: string;
}

export interface DatabaseSyncConfig {
  synchronize: boolean;
  migrationsRun: boolean;
}

export function getDatabaseSyncConfig(
  env: DatabaseEnvironment,
): DatabaseSyncConfig {
  const synchronize =
    env.dbSynchronize !== undefined
      ? env.dbSynchronize === 'true'
      : env.nodeEnv === 'development';

  return {
    synchronize,
    migrationsRun: !synchronize,
  };
}
