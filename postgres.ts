import postgres from 'postgres';
import { page, type Cursor, type Match } from './scores.ts';

export class PostgresScores {
  private readonly sql;
  private initialized?: Promise<void>;

  constructor(url: string) {
    const endpoint = new URL(url);
    this.sql = postgres({
      host: endpoint.hostname, port: Number(endpoint.port || 5432),
      database: decodeURIComponent(endpoint.pathname.slice(1)),
      username: decodeURIComponent(endpoint.username), password: decodeURIComponent(endpoint.password),
      ssl: endpoint.hostname === '127.0.0.1' && endpoint.searchParams.get('sslmode') === 'disable'
        ? false : { rejectUnauthorized: true },
      prepare: false, max: 3, idle_timeout: 10, connect_timeout: 10,
      onnotice: () => {},
    });
  }

  private async setup() {
    await this.sql.begin(async sql => {
      await sql`SELECT pg_advisory_xact_lock(985120)`;
      await sql`CREATE TABLE IF NOT EXISTS matches (
        id text PRIMARY KEY, competition text NOT NULL, home text NOT NULL, away text NOT NULL,
        "homeScore" text NOT NULL, "awayScore" text NOT NULL, status text NOT NULL,
        source text NOT NULL CHECK (source IN ('scorer','cricbuzz')), "updatedAt" text NOT NULL
      )`;
      await sql`ALTER TABLE matches ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1`;
      await sql`CREATE TABLE IF NOT EXISTS feed_limits (name text PRIMARY KEY, last_sync timestamptz NOT NULL)`;
    });
  }

  async ready() {
    this.initialized ??= this.setup().catch(error => { this.initialized = undefined; throw error; });
    await this.initialized;
    await this.sql`SELECT 1 FROM matches LIMIT 1`;
  }

  async claimSync() {
    const result = await this.sql`INSERT INTO feed_limits VALUES ('cricbuzz', now())
      ON CONFLICT(name) DO UPDATE SET last_sync=now()
      WHERE feed_limits.last_sync < now() - interval '60 seconds'`;
    return result.count === 1;
  }

  async save(rows: Match[]) {
    if (!rows.length) return;
    const sql = this.sql;
    await sql`INSERT INTO matches ${sql(rows.map(row => ({ ...row })))}
      ON CONFLICT(id) DO UPDATE SET competition=excluded.competition, home=excluded.home,
      away=excluded.away, "homeScore"=excluded."homeScore", "awayScore"=excluded."awayScore",
      status=excluded.status, "updatedAt"=excluded."updatedAt", revision=matches.revision+1
      WHERE matches.source='cricbuzz' AND excluded.source='cricbuzz'`;
  }

  async edit(id: string, row: Match, expected: number) {
    const result = await this.sql`UPDATE matches SET competition=${row.competition}, home=${row.home},
      away=${row.away}, "homeScore"=${row.homeScore}, "awayScore"=${row.awayScore},
      status=${row.status}, "updatedAt"=${row.updatedAt}, revision=revision+1
      WHERE id=${id} AND source='scorer' AND revision=${expected}`;
    return result.count === 1;
  }

  async remove(id: string, expected: number) {
    const result = await this.sql`DELETE FROM matches WHERE id=${id}
      AND source='scorer' AND revision=${expected}`;
    return result.count === 1;
  }

  async close() { await this.sql.end(); }

  async current(id: string) {
    const [row] = await this.sql`SELECT * FROM matches WHERE id=${id}`;
    return row ?? null;
  }

  async board(cursor?: Cursor) {
    return this.sql.begin('isolation level repeatable read read only', async sql => {
      const where = cursor
        ? sql`WHERE "updatedAt" < ${cursor.updatedAt} OR ("updatedAt" = ${cursor.updatedAt} AND id > ${cursor.id})`
        : sql``;
      const matches = await sql<Match[]>`SELECT * FROM matches ${where} ORDER BY "updatedAt" DESC, id LIMIT 101`;
      const [summary] = await sql`SELECT COUNT(*)::int AS total,
        COUNT(DISTINCT competition)::int AS competitions FROM matches`;
      return { ...page(matches), summary };
    });
  }
}
