import { getDatabaseSyncConfig } from './database.config';

describe('getDatabaseSyncConfig', () => {
  it('defaults to synchronize off outside development', () => {
    expect(getDatabaseSyncConfig({}).synchronize).toBe(false);
    expect(getDatabaseSyncConfig({ nodeEnv: 'production' }).synchronize).toBe(
      false,
    );
    expect(getDatabaseSyncConfig({ nodeEnv: 'staging' }).synchronize).toBe(
      false,
    );
  });

  it('defaults to synchronize on in development', () => {
    expect(getDatabaseSyncConfig({ nodeEnv: 'development' }).synchronize).toBe(
      true,
    );
  });

  it('lets DB_SYNCHRONIZE force synchronize on outside development', () => {
    const config = getDatabaseSyncConfig({
      nodeEnv: 'production',
      dbSynchronize: 'true',
    });
    expect(config.synchronize).toBe(true);
  });

  it('lets DB_SYNCHRONIZE force synchronize off in development', () => {
    const config = getDatabaseSyncConfig({
      nodeEnv: 'development',
      dbSynchronize: 'false',
    });
    expect(config.synchronize).toBe(false);
  });

  it('runs migrations on boot exactly when synchronize is off', () => {
    expect(
      getDatabaseSyncConfig({ nodeEnv: 'development' }).migrationsRun,
    ).toBe(false);
    expect(getDatabaseSyncConfig({ nodeEnv: 'production' }).migrationsRun).toBe(
      true,
    );
  });
});
