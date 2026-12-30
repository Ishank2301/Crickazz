import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScoreStore, feedRows, scorerInput } from '../scores.ts';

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
  assert.equal(store.edit(row.id, edit, row.updatedAt), true);
  assert.equal(store.edit(row.id, row, row.updatedAt), false);
  assert.equal(store.remove(row.id, row.updatedAt), false);
  assert.equal(store.remove(row.id, edit.updatedAt), true);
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
  const rows = feedRows({typeMatches:[{seriesMatches:[{seriesAdWrapper:{matches:[{matchInfo,matchScore}]}}]}]});
  assert.equal(rows[0].homeScore, '202/4 (31.2 ov)');
  const store = new ScoreStore(mkdtempSync(join(tmpdir(), 'crickazz-test-')));
  store.save(rows);
  store.save(rows);
  assert.equal(store.board().matches.length, 1);
  store.close();
});
