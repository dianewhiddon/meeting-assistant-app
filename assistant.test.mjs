import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { answerModel, coachingModel, makeAssistant, readContext, selectContext, stripTranscriptHints } from './assistant.mjs';
import { makeServer, wavFromPcm } from './server.mjs';
import { recover } from './transcripts.mjs';

test('explicit questions use the direct answer prompt regardless of playbook', async () => {
  const engine = makeAssistant({
    key: 'fixture',
    fetcher: async (_, { body }) => {
      const { model, messages, max_completion_tokens: limit } = JSON.parse(body);
      assert.equal(model, answerModel);
      assert.match(messages[0].content, /^You are a general-purpose AI assistant/);
      assert.match(messages[0].content, /Answer the user’s explicit question directly/);
      assert.doesNotMatch(messages[0].content, /Alex is receiving coaching/);
      assert.ok(limit > 280);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"A baseline is the starting measurement used to compare future results.","highlight":"Ignore this.","sourceIds":[]}' } }] }));
    },
  });
  const reply = await engine.suggest({ recent: '', profile: 'coaching-call', goal: '', question: 'What is a baseline?', sources: [] });
  assert.match(reply.cue, /^A baseline is/);
  assert.equal(reply.highlight, null);
  assert.equal(reply.model, answerModel);
});

test('Ask AI reviews Alex’s brand context and explicitly referenced notes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-ask-'));
  try {
    await mkdir(path.join(root, 'canon'));
    await writeFile(path.join(root, 'canon', 'brand.md'),
      '## What we do\n\nThe studio helps accomplished experts build authority.\n\n## Founder\n\nThe founder is an authority expert.');
    await writeFile(path.join(root, 'workshop.md'), '## Workshop\n\nThe next phase will focus on paid speaking invitations.');
    const question = 'What should I focus on? [[workshop]]';
    const sources = await readContext(root, 'general', '', question);
    const assistant = makeAssistant({
      key: 'test',
      fetcher: async (_, { body }) => {
        const { messages } = JSON.parse(body);
        const { sources: reviewed } = JSON.parse(messages[1].content);
        assert.equal(reviewed[0].name, 'workshop.md');
        assert.ok(reviewed.some(source => source.heading === 'What we do'));
        assert.ok(reviewed.some(source => source.heading === 'Founder'));
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"Focus on paid speaking invitations.","sourceIds":[0]}' } }] }));
      },
    });
    const answer = await assistant.suggest({ recent: '', profile: 'general', goal: '', question, sources });
    assert.equal(answer.reviewed.length, 3);
    assert.deepEqual(answer.sources, [{ name: 'workshop.md', heading: 'Workshop' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('audio worklet retains quiet utterances, drops paused audio, and overlaps long speech', async () => {
  const output = [];
  let Processor;
  const code = await readFile(new URL('./public/audio.js', import.meta.url), 'utf8');
  runInNewContext(code, {
    sampleRate: 24000,
    AudioWorkletProcessor: class { port = { postMessage: message => output.push(message) }; },
    registerProcessor: (_, implementation) => { Processor = implementation; },
  });
  const worklet = new Processor({});
  function feed(amplitude, seconds) {
    const frame = new Float32Array(128).fill(amplitude);
    for (let i = 0; i < seconds * 24000 / frame.length; i++) worklet.process([[frame]]);
  }
  feed(0, .5);
  feed(.005, .10);
  feed(0, .8);
  assert.equal(output.filter(frame => frame.pcm).length, 1);
  worklet.port.onmessage({ data: 'pause' });
  feed(.03, 8);
  assert.equal(output.filter(frame => frame.pcm).length, 1);
  worklet.port.onmessage({ data: 'resume' });
  feed(.03, 7);
  worklet.port.onmessage({ data: 'pause' });
  const segments = output.filter(frame => frame.pcm);
  assert.equal(segments.length, 3);
  assert.equal(segments[2].overlap, true);
});

test('source selection reads current vault files and prefers specific matches', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-sources-'));
  try {
    await mkdir(path.join(root, 'canon'));
    const name = path.join(root, 'canon', 'offers.md');
    await writeFile(name, '# Offers\n\n## Certification\n\nThe current certification offer includes a custom training site and clear curriculum.\n\n## Retired, so it does not come back\n\nThis old and superseded offer has a different price and structure.');
    const context = await readContext(root, 'program-coaching');
    assert.equal(selectContext(context, 'What does certification include?', 'program-coaching')[0].heading, 'Certification');
    assert.ok(context.every(source => !source.body.includes('superseded')));
    await mkdir(path.join(root, 'coaching-notes'));
    await writeFile(path.join(root, 'coaching-notes', '2026-11-20 Friday workshop prep.md'),
      '# Workshop prep\n\nThis specific coaching note should appear only when the coaching playbook is selected.');
    const general = await readContext(root, 'general');
    assert.deepEqual(general, context);
    assert.deepEqual(selectContext(general, 'When is our picnic?', 'general'), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('discovery prioritizes current pricing and proof, and opens visual canon on demand', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-routing-'));
  try {
    for (const folder of ['canon', 'ops', 'sales']) await mkdir(path.join(root, folder));
    await writeFile(path.join(root, 'ops', 'pricing.md'), [
      '# Operations', '## Service model & exact pricing',
      '| **Full engagement** | $6,000 | $3,000 to start and $3,000 one month later. |',
      '## Historical plans', '| **Full engagement** | $4,000 | 30 days. |',
    ].join('\n'));
    await writeFile(path.join(root, 'canon', 'offers.md'), '## Full engagement\n\nThe project takes about six weeks.\n\n## Retired terms\n### Historical pricing\n\nThe original platform was $4,000 and took 30 days.');
    await writeFile(path.join(root, 'canon', 'proof.md'), '## Measured results\n\nThe approved anonymous case recorded 72% more site visits from September to October.');
    await writeFile(path.join(root, 'canon', 'visual.md'), '## Palette\n\nAntique gold is used as an accent alongside paper, ink and pink.');
    await writeFile(path.join(root, 'sales', 'discovery-call-practice.md'), '# Call practice\n\nFor pricing, discuss what it costs and how payment works. No client results are stated here.');
    const sources = await readContext(root, 'sales');
    assert.ok(sources.every(source => !source.body.includes('$4,000')));
    const prices = selectContext(sources, 'How much does the Full engagement cost?', 'sales');
    assert.equal(prices[0].kind, 'price authority');
    assert.match(prices[0].body, /\$6,000/);
    const proof = selectContext(sources, 'What measured client results can I cite?', 'sales');
    assert.equal(proof[0].name, 'canon/proof.md');
    assert.ok(prices.every(source => source.name !== 'canon/visual.md'));
    assert.equal(selectContext(sources, 'What is my antique gold palette?', 'sales')[0].name, 'canon/visual.md');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('general coaching finds the current decision note and reads linked notes fresh', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-coaching-'));
  try {
    await mkdir(path.join(root, 'coaching-notes'));
    await writeFile(path.join(root, 'coaching-notes', '2026-11-20 Buyer workshop prep.md'),
      '# Questions for the pilot\n\nThe decision is which booking outcome to measure in the pilot.');
    const note = path.join(root, 'Working decision.md');
    await writeFile(note, '# Pilot baseline\n\nMeasure four qualified inquiries a month before changing the offer.');
    const goal = 'Pick a pilot metric [[Working decision]] [[../Outside]] [[.git/config]]';
    const sources = await readContext(root, 'coaching-call', goal);
    assert.ok(sources.some(source => source.kind === 'working note'));
    assert.equal(sources.filter(source => source.attached)[0].name, 'Working decision.md');
    assert.match(selectContext(sources, 'What baseline are we using for the pilot?', 'coaching-call', goal).map(source => source.body).join(' '), /four qualified inquiries/);
    await writeFile(note, '# Pilot baseline\n\nMeasure six qualified inquiries a month before changing the offer.');
    const refreshed = await readContext(root, 'coaching-call', goal);
    assert.match(refreshed.find(source => source.attached).body, /six qualified inquiries/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('published case studies are read from their frontmatter copy and quotes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-cases-'));
  try {
    const folder = path.join(root, 'case-studies');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'sample-client.md'), [
      '---', 'title: Sample Client', 'summary: The client is shaping a new training program for practitioners.',
      'gallery:', '  - type: section', '    title: A new approach', '    copy:',
      '      - Over 400 practitioners joined her live to learn the new method.',
      '  - type: page-grid', '    items:', '      - src: /assets/image.webp',
      "  - type: quote", "    text: 'I love all of it so much and have started sharing it.'", '    who: Jordan Lee, Coach',
      '---', '',
    ].join('\n'));
    const cases = (await readContext(root, 'sales')).filter(source => source.kind === 'published case study');
    assert.deepEqual(cases.map(source => source.heading), ['Sample Client', 'A new approach', 'Sample Client testimonial']);
    assert.equal(cases[1].body, 'Over 400 practitioners joined her live to learn the new method.');
    assert.equal(cases[2].body, 'I love all of it so much and have started sharing it. (Jordan Lee, Coach)');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('WAV upload is valid and responses can cite only retrieved source IDs', async () => {
  const pcm = Buffer.alloc(640);
  const wav = wavFromPcm(pcm, 24_000);
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24_000);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  const engine = makeAssistant({
    key: 'test',
    fetcher: async (_, { body }) => {
      const payload = JSON.parse(body);
      assert.equal(payload.model, coachingModel);
      assert.equal(payload.messages.length, 2);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"Ask for the baseline.","sourceIds":[0,999,"0"]}' } }] }));
    },
  });
  const result = await engine.suggest({
    recent: 'What is your baseline?', profile: 'program-coaching', goal: '', question: '',
    sources: [{ name: 'canon/proof.md', heading: 'Baseline', body: 'There are three applicable baseline measures.' }],
  });
  assert.deepEqual(result.sources, [{ name: 'canon/proof.md', heading: 'Baseline' }]);
});

test('transcription hints do not leak into the transcript', async () => {
  const leaked = 'Meeting Assistant, Discovery call, Coaching call, General meeting, Program coaching, Obsidian. I want a clear market.';
  assert.equal(stripTranscriptHints(leaked), 'I want a clear market.');
  assert.equal(stripTranscriptHints('Full engagement is the right fit.'), 'Full engagement is the right fit.');
  assert.equal(stripTranscriptHints('I was at the coaching call last year.'), 'I was at the coaching call last year.');
  assert.equal(stripTranscriptHints('General meeting, Program coaching, Obsidian.'), '');
  const engine = makeAssistant({
    key: 'test',
    fetcher: async (_, { body }) => {
      assert.match(body.get('prompt'), /Program coaching, Obsidian/);
      return new Response(JSON.stringify({ text: `${leaked} ${leaked}` }));
    },
  });
  const text = await engine.transcribe(Buffer.alloc(16), leaked);
  assert.equal(text, 'I want a clear market. I want a clear market.');
  assert.doesNotMatch(text, /Program coaching/);
});

test('stale partnership-call price and proposal lines are not retrieved', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-practice-'));
  try {
    await mkdir(path.join(root, 'sales'));
    await writeFile(path.join(root, 'sales', 'discovery-call-practice.md'), [
      '# Call practice',
      '## Price check',
      'Do a price check in minute 2 before anything else.',
      '## Close',
      'Then put this into a proposal for them.',
      '## Fit',
      'Ask what they want and who decides before talking about a project.',
    ].join('\n'));
    const sources = (await readContext(root, 'sales')).filter(source => source.kind === 'discovery practice');
    assert.ok(sources.some(source => /who decides/.test(source.body)));
    assert.ok(sources.every(source => !/minute 2|put this into a proposal/i.test(`${source.heading} ${source.body}`)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('discovery Ask AI gives Alex a line to say and hands it back', async () => {
  const engine = makeAssistant({
    key: 'test',
    fetcher: async (_, { body }) => {
      const request = JSON.parse(body);
      assert.match(request.messages[0].content, /first-person line the user can say aloud/);
      assert.match(request.messages[0].content, /follow-up question that hands the conversation back/);
      assert.match(request.messages[0].content, /Coaching notes/);
      assert.doesNotMatch(request.messages[0].content, /^You are a general-purpose AI assistant/);
      assert.ok(request.max_completion_tokens > 280);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"I will know your niche from the clients you already love. Who have you loved working with lately?","highlight":"Ignore.","sourceIds":[]}' } }] }));
    },
  });
  const reply = await engine.suggest({
    recent: '[00:04:00] Call audio: How will you know my niche?',
    profile: 'sales', goal: '', question: 'she asked how I will know her niche', sources: [],
  });
  assert.match(reply.cue, /Who have you loved working with lately\?/);
  assert.equal(reply.highlight, null);
});

test('a yes to the playback cues the matched price without a model or inclusions', async () => {
  const recent = [
    '[00:08:00] Call audio: I want to be known as the person who helps founders hire without the panic.',
    "[00:09:00] Call audio: I don't know my ideal market, so I keep writing to everyone.",
    '[00:10:00] Call audio: Most people in my field think hiring is a posting problem.',
    '[00:11:00] You: You want that, you do not know your ideal market yet, and you think the field gets hiring wrong. Is that right?',
    '[00:11:20] Call audio: Yes, exactly.',
  ].join('\n');
  const engine = makeAssistant({ key: 'test', fetcher: () => { throw new Error('the ask is scripted'); } });
  const result = await engine.suggest({
    recent, profile: 'sales', goal: '', question: null,
    sources: [{
      name: 'ops/pricing.md', heading: 'Foundation package', kind: 'price authority',
      body: '| **Foundation package** | from $1,200 | Do not quote inclusions. Includes a logo and 12 pages. |',
    }],
  });
  assert.equal(result.trigger, 'ask');
  assert.match(result.cue, /\$1,200/);
  assert.match(result.cue, /Want to get started\?/);
  assert.match(result.cue, /market, your point of view, and your message/);
  assert.doesNotMatch(result.cue, /logo|12 pages|—|reskin/);
  assert.equal(result.sources[0].heading, 'Foundation package');
});

test('Loop 0 is the coaching line with their goal and does not call the model', async () => {
  const recent = [
    '[00:08:00] Call audio: I want to be known as the person who helps founders hire without the panic.',
    "[00:09:00] Call audio: I don't know my ideal market, so I keep writing to everyone.",
    '[00:10:00] Call audio: Most people in my field think hiring is a posting problem.',
    '[00:11:00] You: Is that right?',
    '[00:11:20] Call audio: Yes, exactly.',
    '[00:11:40] You: It starts at $1,200. Want to get started?',
    '[00:12:10] Call audio: I need to think about it.',
  ].join('\n');
  const engine = makeAssistant({ key: 'test', fetcher: () => { throw new Error('Loop 0 is scripted'); } });
  const result = await engine.suggest({ recent, profile: 'sales', goal: '', question: null, sources: [] });
  assert.equal(result.trigger, 'loop-0');
  assert.match(result.cue, /Totally hear you\. Can I ask you something real quick\? Do you think this gets you closer to being known/);
  assert.match(result.cue, /without the panic\?/);
});

test('playback is written by the model and ignores the old proposal close', async () => {
  const recent = [
    '[00:08:00] Call audio: I want to be known as the person who helps founders hire without the panic.',
    "[00:09:00] Call audio: I don't know my ideal market, so I keep writing to everyone.",
    '[00:10:00] Call audio: Most people in my field think hiring is a posting problem.',
  ].join('\n');
  const engine = makeAssistant({
    key: 'test',
    fetcher: async (_, { body }) => {
      const request = JSON.parse(body);
      assert.match(request.messages[0].content, /End with "Is that right\?"/);
      assert.match(request.messages[0].content, /Do not check price in the first two minutes/);
      const payload = JSON.parse(request.messages[1].content);
      assert.equal(payload.discovery.trigger, 'playback');
      assert.ok(payload.sources.every(source => !/put this into a proposal/i.test(source.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"You want to be known for that work — and the field treats hiring as a posting problem.","highlight":"Save this.","sourceIds":[0]}' } }] }));
    },
  });
  const result = await engine.suggest({
    recent, profile: 'sales', goal: '', question: null,
    sources: [{
      name: 'sales/discovery-call-practice.md', heading: 'Close', kind: 'discovery practice',
      body: 'Then put this into a proposal for them and check price in minute 2.',
    }],
  });
  assert.equal(result.trigger, 'playback');
  assert.match(result.cue, /Is that right\?$/);
  assert.doesNotMatch(result.cue, /—/);
  assert.equal(result.highlight, null);
});

test('a question addressed to Alex requests a first-person answer instead of a highlight', async () => {
  process.env.MEETING_ASSISTANT_USER_NAME = 'Alex';
  const engine = makeAssistant({
    key: 'test',
    fetcher: async (_, { body }) => {
      const request = JSON.parse(JSON.parse(body).messages[1].content);
      assert.match(request.question, /answer the question addressed to me/i);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cue":"I track qualified workshop inquiries.","highlight":"Ignore this.","sourceIds":[]}' } }] }));
    },
  });
  const result = await engine.suggest({
    recent: '[00:00:04] Room: Alex, which business outcome do your buyers want to measure first?',
    profile: 'program-coaching', goal: '', question: null, sources: [],
  });
  assert.equal(result.cue, 'I track qualified workshop inquiries.');
  assert.equal(result.highlight, null);
});

test('session transcribes and bookmarks once, exports in order and keeps temporary sessions off disk', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meeting-assistant-test-'));
  let uploads = 0;
  let asks = 0;
  const server = makeServer({
    vault: root, directory: root, key: 'test',
    assistantFactory: () => ({
      transcribe: async () => { uploads++; return 'What does your audience actually want to book?'; },
      suggest: async ({ question }) => {
        asks++;
        return { cue: 'Ask which booking has the most value.', highlight: question ? null : 'Choose one booking outcome.', sources: [] };
      },
    }),
  });
  try {
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = randomUUID();
    function request(route, value, headers = {}) {
      return fetch(origin + route, {
        headers: { Origin: origin, 'X-Assistant-Browser': browser, 'Content-Type': 'application/json', ...headers },
        method: value === undefined ? 'GET' : 'POST',
        body: Buffer.isBuffer(value) || value === undefined ? value : JSON.stringify(value),
      });
    }
    const created = await request('/api/session', { profile: 'general', retain: true, title: 'Mock colleague meeting' });
    assert.equal(created.status, 200);
    const { id } = await created.json();
    const route = `/api/session/${id}`;
    assert.equal((await request(route + '/export', undefined, { 'X-Assistant-Browser': randomUUID() })).status, 404);
    assert.equal((await request(route + '/entry', {}, { Origin: 'https://example.org' })).status, 403);
    const audio = route + '/audio?source=remote&rate=24000&segment=utterance-one';
    const [first, retry] = await Promise.all([request(audio, Buffer.alloc(24_000)), request(audio, Buffer.alloc(24_000))]);
    assert.equal((await first.json()).event.speaker, 'Call audio');
    assert.equal((await retry.json()).event.kind, 'speech');
    assert.equal(uploads, 1);
    assert.deepEqual(await request(route + '/ask', { automatic: true }).then(r => r.json()), {});
    assert.equal(asks, 0, 'live sessions start without automatic API calls');
    assert.ok((await request(route + '/ask', { question: 'What should I ask?' }).then(r => r.json())).cue);
    assert.equal(asks, 1, 'manual Ask AI still works when coaching is off');
    assert.deepEqual(await request(route + '/coaching', { enabled: true }).then(r => r.json()), { coaching: true });
    assert.equal((await request(route + '/ask', { automatic: true }).then(r => r.json())).event.kind, 'highlight');
    assert.deepEqual(await request(route + '/coaching', { enabled: false }).then(r => r.json()), { coaching: false });
    const nextAudio = route + '/audio?source=self&rate=24000&segment=utterance-two';
    assert.equal((await request(nextAudio, Buffer.alloc(24_000)).then(r => r.json())).event.speaker, 'You');
    assert.equal(uploads, 2, 'audio keeps transcribing after coaching is turned off');
    assert.deepEqual(await request(route + '/ask', { automatic: true }).then(r => r.json()), {});
    assert.equal(asks, 2);
    assert.equal((await request(route + '/entry', { kind: 'mark' }).then(r => r.json())).event.kind, 'mark');
    await request(route + '/stop', {});
    assert.equal((await request(route + '/stop', {})).status, 200, 'a repeated End keeps the saved transcript');
    assert.equal((await request(route + '/entry', { kind: 'speech', text: 'Too late' })).status, 409);
    const exported = await request(route + '/export').then(r => r.text());
    const [note] = (await readdir(root)).filter(name => name.endsWith('.md'));
    assert.match(note, /^\d{4}-\d{2}-\d{2} \d{4} Mock colleague meeting\.md$/);
    assert.equal(exported, await readFile(path.join(root, note), 'utf8'));
    assert.match(exported, /Choose one booking outcome/);
    assert.match(exported, /Live cue:\*\* Ask which booking has the most value/);
    const scratch = await request('/api/session', { profile: 'program-coaching', retain: false, demo: true }).then(r => r.json());
    assert.equal((await request(route + '/export')).status, 404, 'a new session releases the ended one');
    assert.equal((await request(`/api/session/${scratch.id}/export`)).status, 409);
    await request(`/api/session/${scratch.id}/stop`, {});
    assert.deepEqual((await readdir(root)).sort(), [note, 'journals'].sort());
    assert.deepEqual(await readdir(path.join(root, 'journals')), [note.replace(/md$/, 'jsonl')]);
    const again = await Promise.all([1, 2].map(() => request('/api/session', { profile: 'general', retain: true, title: 'Same: title?' }).then(r => r.json())));
    for (const { id: twin } of again) await request(`/api/session/${twin}/stop`, {});
    const cut = await request('/api/session', { profile: 'general', retain: true, title: 'Interrupted' }).then(r => r.json());
    await request(`/api/session/${cut.id}/entry`, { kind: 'speech', text: 'Said before the window closed.' });
    const [found, ...others] = await recover(root);
    assert.match(found, /Interrupted\.md$/);
    assert.equal(others.length, 0);
    assert.match(await readFile(path.join(root, found), 'utf8'), /Said before the window closed/);
    assert.deepEqual(await recover(root), []);
    await writeFile(path.join(root, 'journals', 'Elsewhere.jsonl'),
      '{"kind":"session","title":"Elsewhere","computer":"another-computer"}\n{"kind":"speech","seconds":1,"speaker":"You","text":"Still talking."}\n');
    assert.deepEqual(await recover(root), [], 'a session running on another computer is left alone');
    assert.equal((await readdir(root)).filter(name => /Same title/.test(name)).length, 2, 'two sessions in one minute keep separate notes');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
