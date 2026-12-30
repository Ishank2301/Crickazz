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
    status: field(input.status, 180), source: 'scorer', updatedAt: new Date().toISOString(),
  };
}

function innings(score?: Record<string, {runs: number; wickets?: number; overs?: number}>) {
  return Object.values(score ?? {}).filter(i => Number.isFinite(i?.runs))
    .map(i => String(i.runs) + '/' + (i.wickets ?? 0) + (i.overs == null ? '' : ' (' + i.overs + ' ov)'))
    .join(' & ');
}

// The provider groups each competition inside a match-type block and intersperses ads.
export function feedRows(payload: any): Match[] {
  if (!Array.isArray(payload?.typeMatches)) throw new TypeError('Unexpected cricket feed');
  const rows: Match[] = [];
  for (const group of payload.typeMatches) {
    for (const series of group.seriesMatches ?? []) {
      const wrapper = series.seriesAdWrapper;
      if (!wrapper) continue;
      for (const match of wrapper.matches ?? []) {
        const info = match.matchInfo;
        if (!Number.isSafeInteger(info?.matchId)) throw new TypeError('Invalid match identifier');
        const row = scorerInput({
          competition: info.seriesName || wrapper.seriesName,
          home: info.team1?.teamName, away: info.team2?.teamName,
          homeScore: innings(match.matchScore?.team1Score), awayScore: innings(match.matchScore?.team2Score),
          status: info.status || info.state,
        });
        rows.push({ ...row, id: 'cricbuzz-' + info.matchId, source: 'cricbuzz' });
      }
    }
  }
  return rows;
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
  }

  close() { this.db.close(); }
  ready() { this.db.prepare('SELECT 1 FROM matches LIMIT 1').get(); }

  save(rows: Match[]) {
    const put = this.db.prepare(`
      INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET competition=excluded.competition, home=excluded.home,
      away=excluded.away, homeScore=excluded.homeScore, awayScore=excluded.awayScore,
      status=excluded.status, updatedAt=excluded.updatedAt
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

  edit(id: string, row: Match, expected: string) {
    const result = this.db.prepare(`
      UPDATE matches SET competition=?, home=?, away=?, homeScore=?, awayScore=?, status=?, updatedAt=?
      WHERE id=? AND source='scorer' AND updatedAt=?
    `).run(row.competition, row.home, row.away, row.homeScore, row.awayScore,
      row.status, row.updatedAt, id, expected);
    return result.changes === 1;
  }

  remove(id: string, expected: string) {
    return this.db.prepare("DELETE FROM matches WHERE id=? AND source='scorer' AND updatedAt=?")
      .run(id, expected).changes === 1;
  }

  board() {
    return {
      matches: this.db.prepare('SELECT * FROM matches ORDER BY updatedAt DESC, id LIMIT 100').all(),
      summary: this.db.prepare('SELECT COUNT(*) AS total, COUNT(DISTINCT competition) AS competitions FROM matches').get(),
    };
  }
}
