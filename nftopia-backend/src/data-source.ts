import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { join } from 'path';

/**
 * Standalone DataSource for the TypeORM CLI (migration:generate/run/revert,
 * #815) — kept separate from app.module.ts's TypeOrmModule.forRootAsync
 * because the CLI needs a plain DataSource export, not a Nest module. Uses
 * the same connection env vars and glob-loads every `*.entity.ts` so it
 * sees exactly what autoLoadEntities assembles for the running app.
 */
export const AppDataSource = new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT || '5432', 10),
  username: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  entities: [join(__dirname, '**', '*.entity.{ts,js}')],
  migrations: [join(__dirname, 'migrations', '*.{ts,js}')],
  synchronize: false,
});
