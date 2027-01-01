import React, { useCallback, useEffect, useState } from 'react';
import type { Match } from '../scores';

type Board = {
  matches: Match[];
  nextCursor: string | null;
  summary: { total: number; competitions: number };
  feedConfigured: boolean;
};
const api = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');
const action = 'rounded-xl border border-slate-600 px-4 py-2 font-semibold hover:bg-slate-800 disabled:opacity-50';
const control = 'block w-full mt-1 rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-white';
const fields = [
  ['competition', 'Competition', 120], ['status', 'Match status', 180],
  ['home', 'Home team', 80], ['homeScore', 'Home score', 100],
  ['away', 'Away team', 80], ['awayScore', 'Away score', 100],
] as const;

async function call(path: string, method = 'GET', token?: string, payload?: unknown) {
  const response = await fetch(api + path, {
    method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(22000),
    headers: method === 'GET' ? {} : { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json().catch(() => { throw Error('Cannot reach the scores API.'); });
  if (response.status === 409) throw Object.assign(Error(data.error), { current: data.current });
  if (!response.ok) throw Error(data.error || 'Score request failed.');
  return data;
}

export function Scoreboard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [edit, setEdit] = useState<Match | null>(null);
  const [conflict, setConflict] = useState<Match | null>();
  const [showForm, setShowForm] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [query, setQuery] = useState('');
  const refresh = useCallback(async (cursor?: string) => {
    const next = await call('/matches' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
    setBoard(next);
    setError('');
  }, []);
  useEffect(() => {
    refresh().catch(e => setError(e.message));
  }, [refresh]);

  async function update(operation: () => Promise<string>, cursor?: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await operation();
      setMessage(result);
      await refresh(cursor);
    } catch (e) {
      if (e instanceof Error && 'current' in e) setConflict(e.current as Match | null);
      setError(e instanceof Error ? e.message : 'Unable to update match data.');
    } finally {
      setBusy(false);
    }
  }

  const matches = board?.matches.filter(m =>
    [m.competition, m.home, m.away, m.status].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );

  return <main className="mx-auto max-w-5xl p-5 md:p-10 text-slate-100">
    <header className="flex flex-wrap gap-4 justify-between items-end border-b border-slate-700 pb-6">
      <div>
        <div className="uppercase text-xs tracking-[0.28em] text-emerald-400 font-bold">Crickazz</div>
        <h1 className="text-4xl font-bold mt-2">Match centre</h1>
        <p className="text-slate-400 mt-3">{board ? board.summary.total + ' matches across ' + board.summary.competitions + ' competitions' : 'Connect to the score service'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={action} disabled={busy} onClick={() => update(async () => '')}>Refresh</button>
        <button className={action} disabled={busy || !board} onClick={() => { setConflict(undefined); setEdit(null); setShowForm(true); }}>Scorer tools</button>
      </div>
    </header>
    {showForm && <section className="my-6 rounded-2xl bg-slate-800/50 p-5">
      <div className="flex justify-between items-center gap-3">
        <h2 className="font-semibold text-xl">{edit ? 'Edit match' : 'Record match'}</h2>
        <button className={action} onClick={() => {setShowForm(false); setConflict(undefined); setEdit(null); setToken('');}}>Close</button>
      </div>
      <p className="text-slate-400 my-3">Scores are public. Only authorized scorers can change them.</p>
      <label>Scorer token<input className={control} type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} /></label>
      {board?.feedConfigured && <button className={action+' mt-4'} disabled={busy || !token}
        onClick={() => update(async () => {
          const data = await call('/sync', 'POST', token);
          return data.empty ? 'No live matches in the schedule.' : data.count + ' Cricbuzz matches imported.';
        })}>Import Cricbuzz scores</button>}
      {conflict !== undefined && <div className="my-3 rounded-xl border border-amber-400 p-3" role="alert">
        <p>{conflict ? `Server revision ${conflict.revision}: ${conflict.home} ${conflict.homeScore} vs ${conflict.away} ${conflict.awayScore} · ${conflict.status}` : 'This match was deleted.'}</p>
        <button className={action} disabled={busy} onClick={() => {
          setEdit(conflict); setShowForm(Boolean(conflict)); setConflict(undefined);
          if (!conflict) setToken('');
          void update(async () => '');
        }}>{conflict ? 'Reload saved version' : 'Dismiss and refresh'}</button>
      </div>}
      <form key={edit ? edit.id + ':' + edit.revision : 'new'} className="grid gap-4 mt-5 sm:grid-cols-2" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const entry = Object.fromEntries(new FormData(form));
        void update(async () => {
          await call('/matches' + (edit ? '/' + edit.id : ''), edit ? 'PUT' : 'POST', token, { ...entry, revision: edit?.revision });
          setConflict(undefined); setEdit(null);
          form.reset();
          setShowForm(false);
          setToken('');
          return 'Match saved.';
        });
      }}>
        {fields.map(([name, label, limit]) => <label key={name}>{label}
          <input className={control} name={name} maxLength={limit} required={!name.endsWith('Score')} defaultValue={edit?.[name] ?? ''} />
        </label>)}
        <button className="rounded-xl px-4 py-3 bg-emerald-400 text-slate-950 font-bold disabled:opacity-50" disabled={busy || !token}>Save match</button>
        {edit && <button className={action + ' text-red-300'} type="button" disabled={busy || !token} onClick={() => {
          if (!confirm('Remove this match permanently?')) return;
          void update(async () => {
            await call('/matches/' + edit.id, 'DELETE', token, { revision: edit.revision });
            setConflict(undefined); setEdit(null); setShowForm(false); setToken('');
            return 'Match removed.';
          });
        }}>Delete match</button>}
      </form>
    </section>}
    {error && <p role="alert" className="my-4 text-red-300">{error}</p>}
    {message && <p role="status" className="my-4 text-emerald-300">{message}</p>}
    <label className="block my-6">Search this page ({board?.matches.length ?? 0} matches)
      <input type="search" className={control} placeholder="Team or competition" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    {matches && !matches.length && <p className="py-10 text-slate-400">{board?.summary.total ? 'No matches found.' : 'No scores recorded yet. Use scorer tools to publish the first match.'}</p>}
    <section className="grid gap-4 md:grid-cols-2">
      {matches?.map(m => <article key={m.id} className="bg-slate-900 rounded-2xl border border-slate-800 p-5 wrap-anywhere">
        <h2 className="text-emerald-300 font-semibold mb-5">{m.competition}</h2>
        {[[m.home, m.homeScore], [m.away, m.awayScore]].map(([team, score], i) =>
          <div key={i} className="flex justify-between font-bold text-xl gap-4 my-3">
            <span>{team}</span><span className="tabular-nums">{score || '—'}</span>
          </div>)}
        <p className="text-slate-200 mt-5">{m.status}</p>
        <p className="mt-2 text-sm text-slate-400">{m.source === 'scorer' ? 'Scorer' : 'Cricbuzz'} · {new Date(m.updatedAt).toLocaleString()}</p>
        {m.source === 'scorer' && <button className={action + ' mt-3'} disabled={busy} onClick={() => {setConflict(undefined); setEdit(m); setShowForm(true); window.scrollTo(0, 0);}}>Edit score</button>}
      </article>)}
    </section>
    {board?.nextCursor && <button className={action + ' mt-4'} disabled={busy}
      onClick={() => update(async () => '', board.nextCursor ?? undefined)}>Older matches</button>}
  </main>;
}
