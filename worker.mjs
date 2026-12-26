import { DurableObject } from 'cloudflare:workers';
import { makeAssistant } from './assistant.mjs';
import { verifyAccess } from './cloud-access.mjs';
import coachingMarkdown from './coaching/discovery-close.md';
import { body, makeMeetingApi } from './server.mjs';
import { markdown } from './transcripts.mjs';
import { attachedNotes, coachingPlaybooks } from './vault-context.mjs';
import { verifyVaultSync } from './vault-sync-auth.mjs';

const securityHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), display-capture=(self), camera=()',
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
};
const problem = (status, error) => Response.json({ error }, { status });
const maxContext = 2_000_000;
const sessionId = '[a-f0-9-]{36}';

function asInput(request) {
  return Object.assign(request.body ?? [], {
    headers: Object.fromEntries(request.headers),
    method: request.method,
  });
}

function noteSources(input) {
  if (input?.version !== 1 || !Array.isArray(input.sources) || !input.sources.length || input.sources.length > 1500) {
    throw Object.assign(new Error('Choose a Meeting Assistant Obsidian context export.'), { status: 400 });
  }
  const kinds = new Set(['canon', 'price authority', 'method', 'published case study', 'discovery practice',
    'working note', 'founder record', 'attached note']);
  return input.sources.map(item => {
    const { name, heading, body: excerpt, kind } = item ?? {};
    if (typeof name !== 'string' || name.length > 320 || !name.endsWith('.md') ||
        /[:\\\0]/.test(name) || name.split('/').some(part => !part || part.startsWith('.')) ||
        typeof heading !== 'string' || heading.length > 300 ||
        typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 1800 || !kinds.has(kind)) {
      throw Object.assign(new Error('The context export contains an invalid note excerpt.'), { status: 400 });
    }
    return { name, heading, body: excerpt, kind };
  });
}

async function contextInput(request) {
  const raw = await body(asInput(request), maxContext);
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw Object.assign(new Error('Choose a valid Meeting Assistant context export.'), { status: 400 }); }
}

async function contextDigest(sources) {
  const encoded = new TextEncoder().encode(JSON.stringify(sources));
  const hash = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class HostedMeetings extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, retain INTEGER NOT NULL, started INTEGER NOT NULL, metadata TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, session TEXT NOT NULL, event TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_events ON events (session, seq);
      CREATE TABLE IF NOT EXISTS context (
        ordinal INTEGER PRIMARY KEY, source TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS context_sync (
        id INTEGER PRIMARY KEY CHECK (id = 1), run INTEGER NOT NULL, attempt INTEGER NOT NULL,
        commit_sha TEXT NOT NULL, digest TEXT NOT NULL, notes INTEGER NOT NULL,
        synced_at TEXT NOT NULL, manual_edit INTEGER NOT NULL DEFAULT 0
      );
    `);
    const save = session => {
      const { id, profile, title, goal, start, startedAt, closed, coaching, lastCue, lastTrigger, retain, demo } = session;
      return JSON.stringify({ id, profile, start, startedAt, closed, coaching, demo, retain,
        ...(retain ? { title, goal, lastCue, lastTrigger } : {}) });
    };
    this.route = makeMeetingApi({
      key: env.OPENAI_API_KEY,
      assistantFactory: options => makeAssistant({ ...options, coachingMarkdown }),
      context: (profile, goal, question) => {
        const selectedNotes = new Set([...attachedNotes(question ?? ''), ...attachedNotes(goal)].slice(0, 5));
        return this.sql.exec('SELECT source FROM context ORDER BY ordinal').toArray().map(row => JSON.parse(row.source))
          .filter(source => selectedNotes.has(source.name) || (
            (source.kind !== 'founder record' || question) &&
            (source.kind !== 'discovery practice' || profile === 'sales') &&
            (source.kind !== 'working note' || question || coachingPlaybooks.has(profile)) &&
            (source.kind !== 'attached note')
          )).map(source => ({ ...source, attached: selectedNotes.has(source.name) }));
      },
      persistence: {
        create: (session, owner) => {
          this.sql.exec('DELETE FROM sessions WHERE retain = 0 AND started < ?', Date.now() - 24 * 60 * 60 * 1000);
          this.sql.exec('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', session.id, owner, Number(session.retain),
            session.start, save(session));
        },
        update: session => this.sql.exec('UPDATE sessions SET metadata = ? WHERE id = ?', save(session), session.id),
        remove: id => this.sql.exec('DELETE FROM sessions WHERE id = ?', id),
        append: (session, event) => this.sql.exec('INSERT INTO events (session, event) VALUES (?, ?)', session.id, JSON.stringify(event)),
        load: id => {
          const stored = this.sql.exec('SELECT owner, metadata FROM sessions WHERE id = ?', id).toArray()[0];
          return stored ? { owner: stored.owner, session: { ...JSON.parse(stored.metadata), events: this.events(id) } } : null;
        },
        download: session => markdown({ ...session, events: this.events(session.id) }),
      },
    });
  }

  events(id) {
    return this.sql.exec('SELECT event FROM events WHERE session = ? ORDER BY seq', id).toArray()
      .map(row => JSON.parse(row.event));
  }

  contextReceipt() {
    return this.sql.exec('SELECT run, attempt, commit_sha AS commitSha, digest, notes, synced_at AS syncedAt, manual_edit AS manualEdit FROM context_sync WHERE id = 1')
      .toArray()[0] ?? null;
  }

  saveContext(sources) {
    this.sql.exec('DELETE FROM context');
    for (const source of sources) this.sql.exec('INSERT INTO context (source) VALUES (?)', JSON.stringify(source));
  }

  async syncObsidian(request, identity) {
    if (request.method === 'GET') return Response.json({ receipt: this.contextReceipt() });
    const input = await contextInput(request);
    const sources = noteSources(input);
    const names = new Set(sources.map(source => source.name));
    if (input.commit !== identity.commit || sources.some(source => ['published case study', 'attached note'].includes(source.kind))) {
      return problem(400, 'The signed note set does not match the vault sync.');
    }
    const digest = await contextDigest(sources);
    if (input.digest !== digest) return problem(400, 'The note set checksum does not match.');
    return this.ctx.storage.transactionSync(() => {
      const previous = this.contextReceipt();
      if (previous && (identity.run < previous.run || identity.run === previous.run && identity.attempt < previous.attempt)) {
        return problem(409, 'A newer vault sync already finished.');
      }
      const sameRun = previous && identity.run === previous.run && identity.attempt === previous.attempt;
      if (sameRun && (previous.commitSha !== identity.commit || previous.digest !== digest)) {
        return problem(409, 'That signed run already published a different note set.');
      }
      if (sameRun && !previous.manualEdit) return Response.json({ receipt: previous });
      if (!previous || previous.digest !== digest || previous.manualEdit) {
        const retained = this.sql.exec('SELECT source FROM context ORDER BY ordinal').toArray().map(row => JSON.parse(row.source))
          .filter(source => !names.has(source.name));
        const merged = [...sources, ...retained];
        if (merged.length > 1500) return problem(413, 'The combined Obsidian context is too large.');
        this.saveContext(merged);
      }
      this.sql.exec(`INSERT OR REPLACE INTO context_sync
        (id, run, attempt, commit_sha, digest, notes, synced_at, manual_edit) VALUES (1, ?, ?, ?, ?, ?, ?, 0)`,
      identity.run, identity.attempt, identity.commit, digest, names.size, new Date().toISOString());
      return Response.json({ receipt: this.contextReceipt() });
    });
  }

  async handle(request) {
    try {
      const url = new URL(request.url);
      const owner = request.headers.get('X-Assistant-Browser');
      const method = request.method;
      if (!owner || !/^[\w-]{30,90}$/.test(owner)) return problem(401, 'Open Meeting Assistant in a browser.');
      if (url.pathname === '/api/obsidian' && method === 'POST') {
        const sources = noteSources(await contextInput(request));
        this.ctx.storage.transactionSync(() => {
          this.saveContext(sources);
          this.sql.exec('UPDATE context_sync SET manual_edit = 1 WHERE id = 1');
        });
        return Response.json({ notes: new Set(sources.map(source => source.name)).size });
      }
      if (url.pathname === '/api/saved' && method === 'GET') {
        const sessions = this.sql.exec('SELECT metadata FROM sessions WHERE retain = 1 ORDER BY rowid DESC LIMIT 25').toArray()
          .map(row => {
            const { id, title, startedAt } = JSON.parse(row.metadata);
            return { id, title, startedAt };
          });
        return Response.json({ sessions });
      }
      const saved = url.pathname.match(new RegExp(`^/api/saved/(${sessionId})/export$`));
      if (saved && method === 'GET') {
        const entry = this.sql.exec('SELECT metadata FROM sessions WHERE id = ? AND retain = 1', saved[1]).toArray()[0];
        if (!entry) return problem(404, 'Transcript not found.');
        return download(markdown({ ...JSON.parse(entry.metadata), events: this.events(saved[1]) }));
      }
      const result = await this.route(asInput(request), url, owner);
      if (url.pathname === '/api/status') {
        const count = this.sql.exec('SELECT COUNT(*) AS count FROM context').one().count;
        const receipt = this.contextReceipt();
        return Response.json({ ...result, hosted: true, contextReady: count > 0, managedKey: Boolean(this.env.OPENAI_API_KEY),
          contextSync: receipt && { syncedAt: receipt.syncedAt, notes: receipt.notes, manualEdit: Boolean(receipt.manualEdit) } });
      }
      return result.download === undefined ? Response.json(result) : download(result.download);
    } catch (error) {
      return problem(error.status ?? 500, error.status ||
        /^(?:OpenAI|Could not reach OpenAI|Discovery coaching)\b/.test(error.message)
        ? error.message : 'Meeting Assistant could not complete that operation.');
    }
  }
}

function download(text) {
  return new Response(text, { headers: {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Disposition': 'attachment; filename="meeting-transcript.md"',
  } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin === env.VAULT_SYNC_ORIGIN && url.pathname === '/api/obsidian-sync' && !url.search &&
        ['GET', 'POST'].includes(request.method)) {
      const identity = await verifyVaultSync(request, env.VAULT_SYNC_ISSUER, env);
      if (!identity) return Response.json({ error: 'Signed vault workflow required.' }, { status: 401, headers: securityHeaders });
      try {
        const result = await env.MEETINGS.getByName(env.ACCESS_EMAIL.toLowerCase()).syncObsidian(request, identity);
        const headers = new Headers(result.headers);
        for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
        return new Response(result.body, { status: result.status, headers });
      } catch (error) {
        return Response.json({ error: 'Vault context sync could not be applied.' }, { status: error.status ?? 500, headers: securityHeaders });
      }
    }
    if (url.origin !== env.APP_ORIGIN) return new Response('Not found', { status: 404, headers: securityHeaders });
    const user = await verifyAccess(request, env);
    let response;
    if (!user) response = problem(403, 'Sign in to Meeting Assistant with your approved account.');
    else if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) {
        response = problem(403, 'Open Meeting Assistant directly in your browser.');
      } else {
        response = await env.MEETINGS.getByName(user).handle(request);
      }
    } else response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};
