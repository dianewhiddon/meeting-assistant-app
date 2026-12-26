import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAssistant, readContext } from './assistant.mjs';
import { folders, markdown, openJournal, recover, timestamp } from './transcripts.mjs';

const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/audio.js', ['audio.js', 'text/javascript']],
  ['/capture.js', ['capture.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);
const maxAudio = 800_000;
const loopback = new Set(['localhost', '127.0.0.1']);
const profiles = new Set(['sales', 'coaching-call', 'general', 'program-coaching']);
function trimOverlap(previous, current) {
  const normalize = token => token.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const before = previous?.split(/\s+/).map(normalize) ?? [];
  const words = current.split(/\s+/);
  for (let count = Math.min(6, before.length, words.length); count >= 2; count--) {
    if (before.slice(-count).every((word, index) => word && word === normalize(words[index]))) {
      return words.slice(count).join(' ');
    }
  }
  return current;
}

export function wavFromPcm(pcm, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export async function body(request, limit) {
  if (Number(request.headers['content-length']) > limit) fail(413, 'Input is too large.');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) fail(413, 'Input is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function json(request) {
  try {
    const parsed = JSON.parse(await body(request, 24_000));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (error) {
    if (error.status) throw error;
  }
  fail(400, 'Invalid request data.');
}

function line(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

const demoAssistant = {
  async transcribe() { throw new Error('Connect an OpenAI API key for audio transcription.'); },
  async suggest({ question }) {
    if (question) return { cue: 'The sample has no AI connection, so it cannot answer your own questions. Start a live session to use Ask AI.', sources: [] };
    return {
      cue: 'Demo cue: Ask which single booking best represents visibility for your buyers.',
      highlight: 'Demo highlight: Pick one booking outcome for the headline.',
      sources: [],
    };
  },
};

export function makeMeetingApi({
  vault, directory, key: initialKey, assistantFactory = makeAssistant, persistence,
  context = (profile, goal, question) => readContext(vault, profile, goal, question),
}) {
  const sessions = new Map();
  const sessionOwners = new Map();
  const browserKeys = new Map();

  function sessionState(data) {
    return {
      events: [], write: Promise.resolve(), lastAuto: 0, lastCue: null, lastTrigger: null,
      seen: new Map(), lastText: new Map(), closed: false, automaticRequest: null, ...data,
    };
  }

  async function record(session, event) {
    const operation = session.write.then(async () => {
      if (session.closed) return null;
      if (session.retain) {
        if (persistence) persistence.append(session, event);
        else await appendFile(session.journal, JSON.stringify(event) + '\n', { encoding: 'utf8' });
      }
      session.events.push(event);
      if (!session.retain && session.events.length > 100) session.events.shift();
      return event;
    });
    session.write = operation.catch(() => {});
    return operation;
  }

  function getSession(id, owner) {
    let session = sessions.get(id);
    if (!session && persistence) {
      const restored = persistence.load(id);
      if (restored?.owner === owner) {
        session = sessionState(restored.session);
        sessions.set(id, session);
        sessionOwners.set(id, owner);
      }
    }
    if (!session || sessionOwners.get(id) !== owner) fail(404, 'Session not found.');
    return session;
  }

  function assistant(owner) {
    const key = browserKeys.get(owner) ?? initialKey;
    if (!key) fail(409, 'Connect an OpenAI API key under Connection.');
    return assistantFactory({ key });
  }

  function elapsed(session) {
    return Math.max(0, (Date.now() - session.start) / 1000);
  }

  async function route(request, url, owner) {
    const method = request.method;
    if (url.pathname === '/api/status' && method === 'GET') {
      return { app: 'meeting-assistant', connected: Boolean(browserKeys.get(owner) ?? initialKey) };
    }
    if (url.pathname === '/api/key' && method === 'POST') {
      const value = line((await json(request)).key, 1024);
      if (value && !value.startsWith('sk-')) fail(400, 'Enter an OpenAI API key.');
      if (value) browserKeys.set(owner, value);
      else browserKeys.delete(owner);
      return { connected: Boolean(browserKeys.get(owner) ?? initialKey) };
    }
    if (url.pathname === '/api/session' && method === 'POST') {
      const input = await json(request);
      if (!profiles.has(input.profile)) fail(400, 'Choose a meeting profile.');
      if (!input.demo) assistant(owner);
      // A browser can download only its latest session, so earlier ended ones can go.
      for (const [oldId, oldOwner] of sessionOwners) {
        if (oldOwner === owner && sessions.get(oldId)?.closed) {
          sessions.delete(oldId);
          sessionOwners.delete(oldId);
        }
      }
      const id = randomUUID();
      const session = sessionState({
        id, profile: input.profile, demo: input.demo === true,
        title: line(input.title, 100).replace(/[\r\n]+/g, ' ') || 'Meeting notes',
        goal: line(input.goal, 1500),
        retain: input.retain === true,
        coaching: input.coaching === true,
        start: Date.now(), startedAt: new Date().toISOString(),
      });
      if (persistence) persistence.create(session, owner);
      else if (session.retain) {
        const { title, profile, startedAt } = session;
        Object.assign(session, await openJournal(directory, { kind: 'session', title, profile, startedAt }));
      }
      sessions.set(id, session);
      sessionOwners.set(id, owner);
      return { id, startedAt: session.startedAt };
    }

    const match = url.pathname.match(/^\/api\/session\/([\w-]+)\/(audio|entry|ask|coaching|stop|export)$/);
    if (!match) fail(404, 'Route not found.');
    const [, id, action] = match;
    const session = getSession(id, owner);
    if (action === 'export' && method === 'GET') {
      if (!session.retain) fail(409, 'Transcript saving is off for this session.');
      await session.write;
      if (persistence) return { download: persistence.download(session) };
      if (session.saved) return { download: await readFile(session.note, 'utf8') };
      return { download: markdown(session) };
    }
    if (method !== 'POST') fail(405, 'Method not allowed.');
    if (action === 'stop') {
      session.coaching = false;
      session.automaticRequest?.abort();
      await session.write;
      session.closed = true;
      // Memory is already released, so saving again would overwrite the file with nothing.
      if (session.saved) return {};
      if (session.retain) {
        if (persistence) persistence.update(session);
        else {
          await writeFile(session.note + '.tmp', markdown(session), 'utf8');
          await rename(session.note + '.tmp', session.note);
        }
      }
      // The saved file now holds the transcript, so memory keeps only what export needs.
      session.saved = true;
      session.events.length = 0;
      session.seen.clear();
      session.lastText.clear();
      if (!session.retain) {
        persistence?.remove(session.id);
        sessions.delete(id);
        sessionOwners.delete(id);
      }
      return {};
    }
    if (session.closed) fail(409, 'This session has ended.');

    if (action === 'audio') {
      const source = url.searchParams.get('source');
      const rate = Number(url.searchParams.get('rate'));
      const segment = url.searchParams.get('segment');
      if (!['remote', 'self', 'room', 'question'].includes(source) || !Number.isInteger(rate) ||
          rate < 8000 || rate > 48000 || !segment || !/^[\w-]{1,90}$/.test(segment)) fail(400, 'Invalid audio settings.');
      const pcm = await body(request, maxAudio);
      if (pcm.length % 2 || pcm.length < rate * 0.25) fail(400, 'Invalid audio chunk.');
      if (session.seen.has(segment)) return session.seen.get(segment);
      const claimed = Number(url.searchParams.get('seconds'));
      const localTime = elapsed(session) - pcm.length / (rate * 2);
      const time = Math.max(0, url.searchParams.has('seconds') && Number.isFinite(claimed)
        ? Math.min(claimed, elapsed(session) + 2) : localTime);
      const operation = (async () => {
        try {
          const engine = session.demo ? demoAssistant : assistant(owner);
          const previous = session.lastText.get(source);
          const text = await engine.transcribe(wavFromPcm(pcm, rate), source === 'question' ? '' : previous);
          if (source === 'question') return { question: text };
          if (!text) return { event: await record(session, {
            kind: 'gap', seconds: time, text: 'Audio was detected here, but no words were recognized.',
          }) };
          const cleaned = url.searchParams.get('overlap') === '1' ? trimOverlap(previous, text) : text;
          session.lastText.set(source, text);
          if (!cleaned) return {};
          return { event: await record(session, {
            kind: 'speech', speaker: { remote: 'Call audio', self: 'You', room: 'Room' }[source],
            seconds: time, text: cleaned,
          }) };
        } catch (error) {
          if (source === 'question') throw error;
          return { event: await record(session, { kind: 'gap', seconds: time, text: error.message }) };
        }
      })();
      session.seen.set(segment, operation);
      if (session.seen.size > 64) session.seen.delete(session.seen.keys().next().value);
      return operation;
    }

    const input = await json(request);
    if (action === 'coaching') {
      if (typeof input.enabled !== 'boolean') fail(400, 'Choose whether to enable live coaching.');
      if (input.enabled && !session.coaching) session.lastAuto = 0;
      session.coaching = input.enabled;
      if (!session.coaching) session.automaticRequest?.abort();
      persistence?.update(session);
      return { coaching: session.coaching };
    }
    if (action === 'entry') {
      const allowed = ['speech', 'mark', 'gap', 'state'];
      if (!allowed.includes(input.kind)) fail(400, 'Invalid entry type.');
      const latest = session.events.filter(event => event.kind === 'speech').reduce(
        (newest, event) => !newest || event.seconds >= newest.seconds ? event : newest, null);
      const text = input.kind === 'mark' ? latest?.text : line(input.text, 4000);
      if (!text) fail(400, input.kind === 'mark' ? 'There is no exchange to mark yet.' : 'Enter some text first.');
      return { event: await record(session, {
        kind: input.kind, seconds: input.kind === 'mark' ? latest.seconds : elapsed(session), text,
        ...(input.kind === 'speech' ? { speaker: line(input.speaker, 65) || 'Manual note' } : {}),
      }) };
    }

    const automatic = input.automatic === true;
    const question = automatic ? null : line(input.question, 1500);
    if (!automatic && !question) fail(400, 'Enter a question first.');
    if (automatic && (!session.coaching || session.automaticRequest || Date.now() - session.lastAuto < 2900)) return {};
    const speech = session.events.filter(event => event.kind === 'speech').sort((a, b) => a.seconds - b.seconds)
      .slice(question ? -50 : -22);
    if (automatic && !speech.length) return {};
    const recent = speech.map(event => `[${timestamp(event.seconds)}] ${event.speaker}: ${event.text}`).join('\n')
      .slice(question ? -16_000 : -7800);
    const controller = automatic ? new AbortController() : null;
    if (controller) {
      session.lastAuto = Date.now();
      session.automaticRequest = controller;
    }
    const engine = session.demo ? demoAssistant : assistant(owner);
    let response;
    try {
      const goal = session.goal || line(input.goal, 1500);
      const sources = session.demo ? [] : await context(session.profile, goal, question);
      if (controller?.signal.aborted) return {};
      response = await engine.suggest({
        recent, sources, profile: session.profile, goal, question,
        priorTrigger: automatic ? session.lastTrigger : null, signal: controller?.signal,
      });
    } catch (error) {
      if (controller?.signal.aborted) return {};
      throw error;
    } finally {
      if (controller) session.automaticRequest = null;
    }
    if (controller?.signal.aborted) return {};
    const trigger = response.trigger;
    delete response.trigger;
    if (automatic && response.cue === session.lastCue) response.cue = null;
    if (automatic && response.cue) {
      session.lastCue = response.cue;
      if (trigger) session.lastTrigger = trigger;
      if (session.retain) persistence?.update(session);
    }
    const latest = speech.at(-1);
    if (automatic && response.cue && latest) {
      await record(session, { kind: 'cue', seconds: latest.seconds, text: response.cue });
    }
    if (response.highlight && latest && !session.events.some(event => event.kind === 'highlight' && event.text === response.highlight)) {
      response.event = await record(session, { kind: 'highlight', seconds: latest.seconds, text: response.highlight });
    }
    return response;
  }
  return route;
}

export function makeServer({
  vault, directory, key, assistantFactory, tls, lanHost, pairingToken,
}) {
  const project = fileURLToPath(new URL('.', import.meta.url));
  const route = makeMeetingApi({ vault, directory, key, assistantFactory });
  const hosts = new Set([...loopback, ...(lanHost ? [lanHost.toLowerCase()] : [])]);

  async function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'microphone=(self), display-capture=(self), camera=()');
    response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'");
    try {
      const origin = `${tls ? 'https' : 'http'}://${request.headers.host}`;
      const target = new URL(origin);
      const url = new URL(request.url, origin);
      if (url.origin !== target.origin || !hosts.has(target.hostname.toLowerCase())) fail(403, 'Host is not allowed.');
      if (staticFiles.has(url.pathname) && request.method === 'GET') {
        const [file, mime] = staticFiles.get(url.pathname);
        response.setHeader('Content-Type', mime + '; charset=utf-8');
        return response.end(await readFile(path.join(project, 'public', file)));
      }
      if (!url.pathname.startsWith('/api/')) fail(404, 'Page not found.');
      if (request.method !== 'GET' && request.headers.origin !== target.origin) fail(403, 'Open Meeting Assistant directly in your browser.');
      if (pairingToken) {
        const expected = Buffer.from(pairingToken);
        const supplied = Buffer.from(request.headers['x-assistant-pairing'] ?? '');
        if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) fail(401, 'Pair this browser to this computer first.');
      }
      const owner = request.headers['x-assistant-browser'];
      if (typeof owner !== 'string' || !/^[\w-]{30,90}$/.test(owner)) fail(401, 'Open Meeting Assistant in a browser.');
      const result = await route(request, url, owner);
      if (result.download !== undefined) {
        response.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        response.setHeader('Content-Disposition', 'attachment; filename="meeting-transcript.md"');
        return response.end(result.download);
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(result));
    } catch (error) {
      response.statusCode = error.status ?? 500;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ error: error.status ? error.message :
        /^(?:OpenAI|Could not reach OpenAI|Discovery coaching)\b/.test(error.message) ? error.message : 'Meeting Assistant could not complete that operation.' }));
    }
  }

  return tls ? httpsServer(tls, handler) : httpServer(handler);
}

async function main() {
  const config = process.env;
  const host = config.MEETING_ASSISTANT_PHONE_HOST;
  const port = Number(config.MEETING_ASSISTANT_PORT ?? 8764);
  const tls = host ? {
    key: await readFile(config.MEETING_ASSISTANT_TLS_KEY),
    cert: await readFile(config.MEETING_ASSISTANT_TLS_CERT),
  } : undefined;
  const pairingToken = host ? randomBytes(24).toString('base64url') : undefined;
  const { directory, vault } = folders(config);
  const server = makeServer({ vault, directory, key: config.OPENAI_API_KEY, tls, lanHost: host, pairingToken });
  const open = process.argv.includes('--open');
  const url = host ? `https://${host}:${port}/#${pairingToken}` : `http://localhost:${port}/`;
  async function openBrowser() {
    const { spawn } = await import('node:child_process');
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' });
    browser.on('error', () => console.error(`Open Meeting Assistant at ${url}`));
    browser.unref();
  }
  server.on('error', async error => {
    if (!host && open && error.code === 'EADDRINUSE') {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
          headers: { 'X-Assistant-Browser': randomUUID() }, signal: AbortSignal.timeout(2500),
        });
        if (response.ok && (await response.json()).app === 'meeting-assistant') {
          await openBrowser();
          return;
        }
      } catch { /* The port is in use by another service. */ }
    }
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : error.message);
    process.exitCode = 1;
  });
  server.listen(port, host ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`Meeting Assistant: ${url}\nSaved sessions: ${directory}`);
    recover(directory).then(notes => notes.forEach(note => console.log(`Recovered ${note}`)),
      error => console.error(`Could not check for interrupted sessions: ${error.message}`));
    if (open) void openBrowser();
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
