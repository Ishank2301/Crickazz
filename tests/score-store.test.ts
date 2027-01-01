import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgresScores } from '../postgres.ts';
import { ScoreStore, readCursor, feedRows, scorerInput } from '../scores.ts';

const sample = {
  home: 'Home', away: 'Visitors', homeScore: '12/0', awayScore: '',
  competition: 'Test match', status: 'First innings',
};
test('server persists and rejects stale changes', () => {
  const folder = mkdtempSync(join(tmpdir(), 'crickazz-test-'));
  let store = new ScoreStore(folder);
  const row = scorerInput(sample);
  store.save([row]);
  store.close();
  store = new ScoreStore(folder);
  const saved = store.board().matches[0];
  assert.equal(saved.homeScore, sample.homeScore);
  const edit = { ...row, homeScore: '66/1', updatedAt: new Date(Date.now() + 5).toISOString() };
  assert.equal(store.edit(row.id, edit, row.revision), true);
  assert.equal(store.edit(row.id, row, row.revision), false);
  assert.equal(store.remove(row.id, row.revision), false);
  assert.equal(store.remove(row.id, row.revision + 1), true);
  assert.equal(store.board().matches.length, 0);
  store.close();
});
test('invalid scores and malformed provider responses fail closed', () => {
  assert.throws(() => scorerInput({ ...sample, home: 'Visitors' }));
  assert.throws(() => scorerInput({ ...sample, status: '' }));
  assert.throws(() => feedRows({}));
});
test('feed imports match and innings data without duplicate records', () => {
  const matchInfo = { matchId: 1, seriesName: 'Test', team1: {teamName: 'Home'}, team2: {teamName: 'Away'}, state: 'Live' };
  const matchScore = { team1Score: {inngs1: { runs: 202, wickets: 4, overs: 31.2 }} };
  const rows = feedRows({typeMatches:[{seriesMatches:[{seriesAdWrapper:{matches:[{matchInfo,matchScore},{matchInfo,matchScore}]}}]}]});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].homeScore, '202/4 (31.2 ov)');
  const store = new ScoreStore(mkdtempSync(join(tmpdir(), 'crickazz-test-')));
  store.save(rows);
  store.save(rows);
  assert.equal(store.board().matches.length, 1);
  store.close();
});


test('reject malformed batch and preserve scorer rows', () => {
  const db = new ScoreStore(mkdtempSync(join(tmpdir(), 'crickazz-feed-')));
  const row = scorerInput(sample);
  db.save([row]);
  db.save([{ ...row, status: 'Provider', source: 'cricbuzz' }]);
  const matchInfo = { matchId: 2, seriesName: 'Tests', team1: {teamName: 'A'}, team2: {teamName: 'B'}, state: 'Live' };
  const invalid = {matchInfo, matchScore: { team1Score: { inngs1: {runs: -1} } }};
  assert.throws(() => db.save(feedRows({typeMatches:[{seriesMatches:[{seriesAdWrapper:{matches:[{matchInfo}, invalid]}}]}]})));
  assert.deepEqual(feedRows({ typeMatches: [] }), []);
  assert.throws(() => feedRows({ typeMatches: [{}] }));
  assert.throws(() => readCursor('no!'));
  assert.equal(db.board().matches.length, 1);
  assert.equal(db.current(row.id)?.status, sample.status);
  db.close();
});

async function exercise(store: ScoreStore | PostgresScores) {
  const rows = Array.from({length: 105}, () => ({ ...scorerInput(sample), updatedAt: '2026-10-01T09:00:00.000Z' }));
  try {
    await store.ready();
    await store.save(rows);
    const first = await store.board();
    assert.equal(first.matches.length, 100);
    assert.equal(first.summary?.total, 105);
    assert.ok(first.nextCursor);
    const second = await store.board(readCursor(first.nextCursor));
    assert.equal(second.nextCursor, null);
    assert.equal(second.matches.length, 5);
    assert.deepEqual(new Set([...first.matches,...second.matches].map(m => m.id)), new Set(rows.map(m => m.id)));
    const row = rows[0];
    const edits = await Promise.all(['First','Second'].map(status =>
      store.edit(row.id, {...row, status}, row.revision)));
    assert.equal(edits.filter(Boolean).length, 1);
    assert.equal((await store.current(row.id))?.revision, 2);
    assert.equal(await store.remove(row.id, 1), false);
    assert.equal(await store.remove(row.id, 2), true);
    assert.equal((await store.board()).summary?.total, 104);
    assert.equal(await store.edit(row.id, row, 2), false);
  } finally {
    if (store instanceof PostgresScores) {
      for (const row of rows) await store.remove(row.id, 1);
    }
    await store.close();
  }
}

test('SQLite revision races and cursor ties', () =>
  exercise(new ScoreStore(mkdtempSync(join(tmpdir(), 'crickazz-page-')))));

const testUrl = process.env.CRICKAZZ_TEST_DATABASE_URL;
test('PostgreSQL revision races and cursor ties', { skip: !testUrl }, () =>
  exercise(new PostgresScores(testUrl!)));
