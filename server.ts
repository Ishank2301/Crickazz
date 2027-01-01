import { PostgresScores } from './postgres.ts';
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ScoreStore, readCursor, feedRows, scorerInput } from './scores.ts';

const port = Number(process.env.PORT || '3000');
const scorer = process.env.SCORER_TOKEN || '';
const rapid = process.env.RAPIDAPI_KEY;
const allowedOrigin = process.env.DASHBOARD_ORIGIN;
const root = path.resolve('dist');
if (process.env.VERCEL && !process.env.DATABASE_URL) throw Error('Production requires DATABASE_URL');
const db = process.env.DATABASE_URL ? new PostgresScores(process.env.DATABASE_URL) : new ScoreStore(process.env.DATA_DIR || './data');
const files: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
const ready = () => scorer.length >= 32;
function authenticated(input?: string) {
  const actual = Buffer.from(input || '');
  const required = Buffer.from('Bearer ' + scorer);
  return ready() && actual.length === required.length && timingSafeEqual(actual, required);
}

async function body(req: http.IncomingMessage, limit = 8192) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new TypeError();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) throw new TypeError();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

let nextSync = 0;
async function syncFeed() {
  const host = 'cricbuzz-cricket.p.rapidapi.com';
  const response = await fetch('https://' + host + '/matches/v1/live', {
    redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'x-rapidapi-key': rapid!, 'x-rapidapi-host': host },
  });
  if (!response.ok) throw new Error('Upstream denied request');
  return feedRows(await response.json());
}

export async function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  function send(code: number, value: unknown) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  }
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method;
    if (allowedOrigin && req.headers.origin === allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE');
    }
    if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (['/health','/healthz','/api/health'].includes(pathname)) {
      await db.ready();
      if (!ready()) return send(503, { error: 'Scorer access must be configured.' });
      return send(200, { status: 'ok', database: 'ok', engine: db instanceof PostgresScores ? 'postgresql' : 'sqlite', feedConfigured: Boolean(rapid) });
    }
    if (pathname === '/api/matches' && method === 'GET') {
      await db.ready();
      return send(200, { ...await db.board(readCursor(url.searchParams.get('cursor'))), feedConfigured: Boolean(rapid) });
    }
    if (pathname.startsWith('/api/')) {
      if (!authenticated(req.headers.authorization)) return send(401, { error: 'Enter a valid scorer token.' });
      await db.ready();
      if (pathname === '/api/transcribe' && method === 'POST') {
        const apiKey = process.env.GEMINI_API_KEY;
        const model = process.env.GEMINI_TRANSCRIBE_MODEL;
        if (!apiKey || !model) return send(503, { error: 'Transcription unavailable.' });
        const input = await body(req, 3 * 1024 * 1024);
        const mimeType = input.mimeType || 'audio/webm';
        if (typeof input.audio !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(input.audio) ||
          !['audio/webm', 'audio/wav', 'audio/mp3', 'audio/mpeg', 'audio/ogg'].includes(mimeType)) {
          return send(400, { error: 'Provide a compatible audio recording.' });
        }
        try {
          const { GoogleGenAI } = await import('@google/genai');
          const ai = new GoogleGenAI({ apiKey });
          const response = await ai.models.generateContent({
            model, contents: { parts: [
              { inlineData: { mimeType, data: input.audio } },
              { text: 'Transcribe this sports query. Return only the transcription.' },
            ] },
          });
          if (!response.text) throw new Error('Empty transcript');
          return send(200, { transcription: response.text.trim() });
        } catch {
          return send(502, { error: 'Transcription service failed.' });
        }
      }
      if (pathname === '/api/sync' && method === 'POST') {
        if (!rapid) return send(503, { error: 'Configure RAPIDAPI_KEY on the server.' });
        if (db instanceof PostgresScores ? !(await db.claimSync()) : Date.now() < nextSync) return send(429, { error: 'Wait one minute between imports.' });
        nextSync = Date.now() + 60000;
        let rows;
        try { rows = await syncFeed(); }
        catch { return send(502, { error: 'Feed unavailable. Existing records are unchanged.' }); }
        await db.save(rows);
        return send(200, { count: rows.length, empty: rows.length === 0 });
      }
      if (pathname === '/api/matches' && method === 'POST') {
        const row = scorerInput(await body(req));
        await db.save([row]);
        return send(201, row);
      }
      const id = pathname.match(/^\/api\/matches\/([a-f0-9-]{36})$/)?.[1];
      if (id && (method === 'PUT' || method === 'DELETE')) {
        const input = await body(req);
        if (!Number.isSafeInteger(input?.revision) || input.revision < 1 || input.revision > 2147483647) return send(400, { error: 'Missing record version.' });
        const saved = method === 'PUT' ? await db.edit(id, scorerInput(input), input.revision) : await db.remove(id, input.revision);
        if (!saved) return send(409, { error: 'This match changed. Reload before editing.', current: await db.current(id) });
        return send(200, { status: 'ok' });
      }
      return send(404, { error: 'Unknown endpoint' });
    }
    if (method !== 'GET' && method !== 'HEAD') return send(405, { error: 'Method unavailable' });
    const file = path.resolve(root, pathname === '/' ? 'index.html' : '.' + pathname);
    const type = files[path.extname(file)];
    if (!file.startsWith(root + path.sep) || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(404, { error: 'File unavailable' });
    }
    res.setHeader('Content-Type', type);
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch (e) {
    if (e instanceof TypeError || e instanceof SyntaxError || e instanceof URIError) {
      return send(400, { error: 'Check teams, competition, scores and status.' });
    }
    return send(503, { error: 'Score database unavailable.' });
  }
}
if (!process.env.VERCEL) http.createServer(handler).listen(port, process.env.HOST || '127.0.0.1');
