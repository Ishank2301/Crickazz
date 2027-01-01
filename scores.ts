import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface Match {
  id: string;
  competition: string;
  home: string;
  away: string;
  homeScore: string;
  awayScore: string;
  status: string;
  source: 'scorer' | 'cricbuzz';
  updatedAt: string;
  revision: number;
}

function field(value: unknown, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new TypeError('Invalid score field');
  }
  return value.trim();
}

export function scorerInput(input: Record<string, unknown>): Match {
  const home = field(input.home, 80);
  const away = field(input.away, 80);
  if (home.toLowerCase() === away.toLowerCase()) throw new TypeError('Teams must be distinct');
  return {
    id: randomUUID(), competition: field(input.competition, 120),
    home, away, homeScore: field(input.homeScore, 100, false), awayScore: field(input.awayScore, 100, false),
    status: field(input.status, 180), source: 'scorer', revision: 1, updatedAt: new Date().toISOString(),
  };
}

function object(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function innings(score: unknown) {
  if (score == null) return '';
  if (!object(score)) throw new TypeError('Invalid innings');
  return Object.values(score).map(i => {
    if (!object(i) || !Number.isSafeInteger(i.runs) || i.runs < 0 ||
        (i.wickets != null && (!Number.isSafeInteger(i.wickets) || i.wickets < 0 || i.wickets > 10)) ||
        (i.overs != null && (!Number.isFinite(i.overs) || i.overs < 0))) {
      throw new TypeError('Invalid score');
    }
    return String(i.runs) + '/' + (i.wickets ?? 0) + (i.overs == null ? '' : ' (' + i.overs + ' ov)');
  }).join(' & ');
}

// Validate the entire feed before touching storage. The last valid update for an ID wins.
export function feedRows(payload: unknown): Match[] {
  if (!object(payload) || !Array.isArray(payload.typeMatches)) throw new TypeError('Unexpected cricket feed');
  const rows = new Map<string, Match>();
  for (const group of payload.typeMatches) {
    if (!Array.isArray(group?.seriesMatches)) throw new TypeError('Invalid group');
    for (const series of group.seriesMatches) {
      if (series?.adDetail && !series.seriesAdWrapper) continue;
      const wrapper = series?.seriesAdWrapper;
      if (!Array.isArray(wrapper?.matches)) throw new TypeError('Invalid series');
      for (const match of wrapper.matches) {
        const info = match?.matchInfo;
        if (!Number.isSafeInteger(info?.matchId) || info.matchId <= 0 ||
            (match.matchScore != null && !object(match.matchScore))) throw new TypeError('Invalid match');
        const row = scorerInput({
          competition: info.seriesName ?? wrapper.seriesName,
          home: info.team1?.teamName, away: info.team2?.teamName,
          homeScore: innings(match.matchScore?.team1Score), awayScore: innings(match.matchScore?.team2Score),
          status: info.status ?? info.state,
        });
        const id = 'cricbuzz-' + info.matchId;
        rows.set(id, { ...row, id, source: 'cricbuzz' });
      }
    }
  }
  return Array.from(rows.values());
}

export type Cursor = Pick<Match, 'updatedAt' | 'id'>;
export function readCursor(token: string | null): Cursor | undefined {
  if (token === null) return;
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new TypeError('Invalid cursor');
  const parsed = JSON.parse(Buffer.from(token, 'base64url').toString());
  if (typeof parsed?.id !== 'string' || !/^[a-z0-9-]{1,50}$/.test(parsed.id) ||
      typeof parsed.updatedAt !== 'string' || !Number.isFinite(Date.parse(parsed.updatedAt)) ||
      new Date(parsed.updatedAt).toISOString() !== parsed.updatedAt) throw new TypeError('Invalid cursor');
  return { updatedAt: parsed.updatedAt, id: parsed.id };
}

export function page(rows: Match[]) {
  const matches = rows.slice(0, 100);
  const last = matches.at(-1);
  const nextCursor = rows.length > 100 && last
    ? Buffer.from(JSON.stringify({ updatedAt: last.updatedAt, id: last.id })).toString('base64url') : null;
  return { matches, nextCursor };
}

export class ScoreStore {
  private readonly db: DatabaseSync;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(join(directory, 'crickazz.sqlite3'));
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY, competition TEXT NOT NULL, home TEXT NOT NULL, away TEXT NOT NULL,
        homeScore TEXT NOT NULL, awayScore TEXT NOT NULL, status TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('scorer','cricbuzz')), updatedAt TEXT NOT NULL
      );
    `);
    if (!this.db.prepare("PRAGMA table_info(matches)").all().some(c => c.name === 'revision')) {
      this.db.exec('ALTER TABLE matches ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
    }
  }

  close() { this.db.close(); }
  ready() { this.db.prepare('SELECT 1 FROM matches LIMIT 1').get(); }

  save(rows: Match[]) {
    const put = this.db.prepare(`
      INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,1)
      ON CONFLICT(id) DO UPDATE SET competition=excluded.competition, home=excluded.home,
      away=excluded.away, homeScore=excluded.homeScore, awayScore=excluded.awayScore,
      status=excluded.status, updatedAt=excluded.updatedAt, revision=matches.revision+1
      WHERE matches.source='cricbuzz' AND excluded.source='cricbuzz'
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        put.run(row.id, row.competition, row.home, row.away, row.homeScore,
          row.awayScore, row.status, row.source, row.updatedAt);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  edit(id: string, row: Match, expected: number) {
    const result = this.db.prepare(`
      UPDATE matches SET competition=?, home=?, away=?, homeScore=?, awayScore=?, status=?, updatedAt=?, revision=revision+1
      WHERE id=? AND source='scorer' AND revision=?
    `).run(row.competition, row.home, row.away, row.homeScore, row.awayScore,
      row.status, row.updatedAt, id, expected);
    return result.changes === 1;
  }

  remove(id: string, expected: number) {
    return this.db.prepare("DELETE FROM matches WHERE id=? AND source='scorer' AND revision=?")
      .run(id, expected).changes === 1;
  }

  current(id: string) {
    return this.db.prepare('SELECT * FROM matches WHERE id=?').get(id) ?? null;
  }

  board(cursor?: Cursor) {
    const condition = cursor ? 'WHERE updatedAt < ? OR (updatedAt = ? AND id > ?)' : '';
    const args = cursor ? [cursor.updatedAt, cursor.updatedAt, cursor.id] : [];
    this.db.exec('BEGIN');
    try {
      const rows = this.db.prepare(`SELECT * FROM matches ${condition} ORDER BY updatedAt DESC, id LIMIT 101`).all(...args);
      return {
        ...page(rows as unknown as Match[]),
        summary: this.db.prepare('SELECT COUNT(*) AS total, COUNT(DISTINCT competition) AS competitions FROM matches').get(),
      };
    } finally {
      this.db.exec('COMMIT');
    }
  }
}
