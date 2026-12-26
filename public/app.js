import { createCapture } from './capture.js';

let floatWindow;
const el = id => document.getElementById(id) ?? floatWindow?.document.getElementById(id);
const launchCode = location.hash.slice(1);
if (launchCode) {
  sessionStorage.setItem('assistant-pair', launchCode);
  history.replaceState(null, '', location.pathname);
}
const browser = sessionStorage.getItem('assistant-browser') ?? crypto.randomUUID();
sessionStorage.setItem('assistant-browser', browser);

let session;
let capture;
let voice;
let running = false;
let coachingEnabled = false;
let coachingVersion = 0;
let busy = false;
let dictating = false;
let noticeTimer;
let retained = false;
let queue = [];
let sending = false;
let lost = 0;
let talking = 0;
let voiceUploads = [];
let askVersion = 0;
let automaticRunning = false;
let automaticNeeded = false;
let nextAuto = 0;
let manualPending = false;
let autoTimer;
let expires;
let lastActivity = {};
let started = 0;
let wakeLock;
let connected = false;
let hosted = false;
const idleCue = () => coachingEnabled
  ? 'Watching for a moment where a cue could help.'
  : 'Live coaching is off. You can still use Ask AI.';

async function api(url, input, contentType = 'application/json') {
  const headers = {
    'X-Assistant-Browser': browser,
    'X-Assistant-Pairing': sessionStorage.getItem('assistant-pair') ?? '',
  };
  if (input !== undefined) headers['Content-Type'] = contentType;
  const response = await fetch(url, {
    method: input === undefined ? 'GET' : 'POST',
    headers,
    body: input === undefined || contentType !== 'application/json' ? input : JSON.stringify(input),
  });
  if (response.ok) return url.endsWith('/export') ? response.blob() : response.json();
  const problem = await response.json().catch(() => ({}));
  throw new Error(problem.error ?? 'Meeting Assistant is unavailable. Try again.');
}

function endpoint(action) {
  return `/api/session/${session}/${action}`;
}

function notice(message = '', error = false) {
  // Confirmations fade on their own; errors stay until the next notice, start, or end.
  clearTimeout(noticeTimer);
  if (message && !error) noticeTimer = setTimeout(() => notice(), 5000);
  for (const id of ['notice', 'float-notice']) {
    const target = el(id);
    if (!target) continue;
    target.textContent = message;
    target.hidden = !message;
    target.classList.toggle('error', error);
  }
}

function setStatus(message, active = false) {
  el('status-text').textContent = message;
  el('session-state').classList.toggle('active', active);
}

function formatTime(seconds) {
  const entries = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  return entries.slice(entries[0] ? 0 : 1).map(part => String(part).padStart(2, '0')).join(':');
}

function showEvent(event) {
  if (!event) return;
  const isHighlight = event.kind === 'mark' || event.kind === 'highlight';
  const target = el(isHighlight ? 'highlights' : 'transcript');
  el(isHighlight ? 'highlights-empty' : 'transcript-empty').hidden = true;
  const item = document.createElement('li');
  item.dataset.seconds = event.seconds;
  const label = document.createElement('div');
  label.className = 'item-label';
  const time = document.createElement('time');
  time.textContent = formatTime(event.seconds);
  label.append(time);
  const speaker = event.speaker ?? { gap: 'Capture gap', state: 'Listening', mark: 'Bookmark', highlight: 'AI highlight' }[event.kind];
  if (speaker) {
    const name = document.createElement('strong');
    name.textContent = speaker;
    label.append(name);
  }
  const paragraph = document.createElement('p');
  paragraph.textContent = event.text;
  item.append(label, paragraph);
  if (event.kind === 'gap') item.classList.add('gap');
  if (isHighlight) target.prepend(item);
  else {
    // Keep the newest speech within a glance, placing late uploads by capture time.
    const older = Array.from(target.children).find(row => Number(row.dataset.seconds) < event.seconds);
    target.insertBefore(item, older ?? null);
  }
  if (!retained && target.children.length > 100) target.lastChild.remove();
}

function showSources(id, refs = []) {
  el(id).replaceChildren(...refs.map(({ name, heading }) => {
    const item = document.createElement('li');
    item.textContent = heading ? `${name.split('/').at(-1).replace(/\.md$/, '')} · ${heading}` : name;
    item.title = name;
    return item;
  }));
}

function showAnswer(text, refs, model, reviewed) {
  const answer = el('ai-answer');
  answer.textContent = text;
  answer.hidden = !text;
  showSources('ai-sources', refs);
  const context = el('ai-context');
  context.open = false;
  context.hidden = !model;
  el('ai-model').textContent = model ? `${model} · Recent transcript and meeting focus` : '';
  showSources('ai-reviewed', reviewed);
}

function setCue(text, idle = true) {
  el('cue').textContent = text;
  el('cue').classList.toggle('idle', idle);
}

function showCue(result) {
  clearTimeout(expires);
  setCue(result.cue, false);
  el('cue-time').textContent = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(new Date());
  showSources('sources', result.sources);
  expires = setTimeout(() => {
    setCue(idleCue());
    el('cue-time').textContent = '';
    el('sources').replaceChildren();
  }, 32_000);
}

async function ask(input, automatic = false) {
  if (!running || (automatic && !coachingEnabled)) return;
  const currentSession = session;
  const coachingAtRequest = coachingVersion;
  const version = automatic ? askVersion : ++askVersion;
  if (!automatic) {
    manualPending = true;
    showAnswer('Finding an answer…');
  }
  try {
    const result = await api(endpoint('ask'), { ...input, automatic, goal: el('goal').value });
    if (!running || session !== currentSession || (automatic && coachingAtRequest !== coachingVersion)) return;
    showEvent(result.event);
    if (automatic && result.cue) showCue(result);
    if (!automatic && version === askVersion) {
      showAnswer(result.cue ?? 'No answer came back. Try asking again.', result.sources, result.model, result.reviewed);
    }
  } catch (error) {
    if (running && session === currentSession) {
      if (!automatic && version === askVersion) showAnswer(error.message);
      else if (automatic && coachingAtRequest === coachingVersion) notice(error.message, true);
    }
  } finally {
    if (!automatic && version === askVersion) manualPending = false;
  }
}

function scheduleAutomatic(delay = 650) {
  if (!running || !coachingEnabled) return;
  automaticNeeded = true;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(async () => {
    if (!running || !coachingEnabled || !automaticNeeded) return;
    if (automaticRunning || manualPending || performance.now() - talking < 750) {
      scheduleAutomatic(800);
      return;
    }
    automaticNeeded = false;
    automaticRunning = true;
    nextAuto = performance.now() + 3400;
    try { await ask({}, true); }
    finally {
      automaticRunning = false;
      if (automaticNeeded) scheduleAutomatic();
    }
  }, Math.max(delay, nextAuto - performance.now()));
}

function receive(segment, source) {
  if (queue.length >= 36) {
    lost++;
    notice('Audio is arriving faster than it can be transcribed. Some segments were missed.', true);
    return;
  }
  queue.push({
    ...segment, source, id: crypto.randomUUID(),
    seconds: Math.max(0, (performance.now() - started) / 1000 - segment.pcm.byteLength / (segment.rate * 2)),
  });
  if (session) void sendAudio();
}

async function upload({ pcm, rate, source, id, seconds, overlap }) {
  const params = new URLSearchParams({ source, rate, segment: id });
  if (seconds !== undefined) params.set('seconds', seconds);
  if (overlap) params.set('overlap', '1');
  return api(endpoint(`audio?${params}`), pcm, 'application/octet-stream');
}

async function sendAudio() {
  if (sending) return;
  sending = true;
  try {
    while (queue.length) {
      const item = queue.shift();
      let result;
      try {
        try { result = await upload(item); }
        catch { result = await upload(item); }
        showEvent(result.event);
        if (result.event?.kind === 'speech') scheduleAutomatic(item.source === 'self' ? 1100 : 320);
        if (result.event?.kind === 'gap') notice('A speech segment could not be transcribed. See Transcript for the gap.', true);
      } catch {
        lost++;
      }
      if (lost) {
        const missed = lost;
        try {
          const entry = await api(endpoint('entry'), { kind: 'gap', text: `${missed} audio segment(s) could not be processed.` });
          showEvent(entry.event);
          lost -= missed;
        } catch {
          notice('Meeting Assistant lost its connection. Some audio could not be saved.', true);
        }
      }
    }
  } finally { sending = false; }
}

function activeLevel(level, source) {
  lastActivity[source] = level;
  if (source === 'self' && level > 0.055) talking = performance.now();
  const remote = lastActivity.remote ?? 0;
  const self = lastActivity.self ?? 0;
  el('meter-label').textContent = remote >= self && remote > 0.03 ? 'Call audio' : self > 0.03 ? 'My mic' : 'Audio';
  el('meter').value = Math.max(remote, self, lastActivity.room ?? 0);
}

async function addLine(input, auto = true) {
  const result = await api(endpoint('entry'), input);
  showEvent(result.event);
  if (auto && input.kind === 'speech') scheduleAutomatic();
}

function ended(source) {
  if (!running) return;
  notice('An audio source stopped. End this session and restart capture when you are ready.', true);
  void addLine({ kind: 'gap', text: `The ${source} audio source stopped.` }, false).catch(() => {});
}

async function keepDisplayAwake() {
  if (!running || !capture || wakeLock || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!running) {
      await lock.release();
      return;
    }
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = undefined; });
  } catch {
    // The OS can deny wake lock. Capture still works while the page is on screen.
  }
}

function clearWorkspace() {
  el('cue-label').textContent = 'Live cue';
  setCue(idleCue());
  el('cue-time').textContent = '';
  showAnswer('');
  el('voice').textContent = 'Dictate question';
  el('voice').setAttribute('aria-pressed', 'false');
  for (const id of ['transcript', 'highlights', 'sources']) el(id).replaceChildren();
  for (const id of ['transcript-empty', 'highlights-empty']) el(id).hidden = false;
  for (const element of el('workspace').querySelectorAll('button, input, textarea')) element.disabled = false;
}

function renderCoaching() {
  el('live-coaching').textContent = coachingEnabled ? 'Turn off coaching' : 'Turn on coaching';
  setCue(idleCue());
  el('cue-time').textContent = '';
  showSources('sources');
}

async function toggleCoaching() {
  if (!running) return;
  const button = el('live-coaching');
  const enabled = !coachingEnabled;
  const currentSession = session;
  button.disabled = true;
  coachingEnabled = false;
  coachingVersion++;
  automaticNeeded = false;
  clearTimeout(autoTimer);
  clearTimeout(expires);
  renderCoaching();
  try {
    const result = await api(endpoint('coaching'), { enabled });
    if (!running || session !== currentSession) return;
    coachingEnabled = result.coaching;
    renderCoaching();
  } catch (error) {
    if (running && session === currentSession) notice(error.message, true);
  } finally {
    if (running && session === currentSession) button.disabled = false;
  }
}

async function toggleFloat() {
  const button = el('float-cues');
  if (floatWindow) {
    floatWindow.close();
    return;
  }
  button.disabled = true;
  try {
    const windowForCues = await window.documentPictureInPicture.requestWindow({ width: 410, height: 435 });
    if (!running) {
      windowForCues.close();
      return;
    }
    const panel = el('cue-tools');
    floatWindow = windowForCues;
    const floating = windowForCues.document;
    floating.title = 'Meeting Assistant';
    floating.documentElement.lang = document.documentElement.lang;
    floating.body.className = 'float-body';
    const stylesheet = floating.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = document.querySelector('link[rel="stylesheet"]').href;
    floating.head.append(stylesheet);
    const message = floating.createElement('p');
    message.id = 'float-notice';
    message.className = 'notice';
    message.setAttribute('role', 'status');
    message.hidden = true;
    floating.body.append(message, panel);
    el('cues-floating').hidden = false;
    button.textContent = 'Dock cues';
    button.setAttribute('aria-pressed', 'true');
    windowForCues.addEventListener('pagehide', () => {
      el('cue-home').prepend(panel);
      floatWindow = undefined;
      el('cues-floating').hidden = true;
      button.textContent = 'Float cues';
      button.setAttribute('aria-pressed', 'false');
    }, { once: true });
    if (!el('notice').hidden) notice(el('notice').textContent, el('notice').classList.contains('error'));
  } catch {
    notice('Could not float the cues. Open Meeting Assistant in a full Chrome or Edge tab and try again.', true);
  } finally { button.disabled = false; }
}

async function start({ demo = false } = {}) {
  if (busy || running) return;
  if (!demo && !connected) {
    notice('Connect an OpenAI API key under Connection, or try the sample.', true);
    return;
  }
  busy = true;
  const profile = el('profile').value;
  const mode = demo ? 'manual' : el('mode').value;
  const playbook = el('profile').selectedOptions[0].textContent;
  const title = demo ? 'Sample session' : playbook;
  session = undefined;
  retained = !demo && el('retain').checked;
  queue = [];
  lost = 0;
  lastActivity = {};
  started = performance.now();
  talking = 0;
  nextAuto = 0;
  notice();
  for (const id of ['start', 'demo']) el(id).disabled = true;
  setStatus('Starting');
  try {
    if (mode !== 'manual') capture = await createCapture(mode, { segment: receive, level: activeLevel, ended });
    const result = await api('/api/session', {
      title, profile, goal: el('goal').value, retain: retained, demo, coaching: demo,
    });
    session = result.id;
    running = true;
    coachingEnabled = demo;
    clearWorkspace();
    el('page-title').textContent = title;
    el('transcript-heading').textContent = 'Transcript';
    el('workspace').classList.remove('ended');
    el('workspace').hidden = false;
    el('setup').hidden = true;
    el('stop').hidden = false;
    el('float-cues').hidden = !window.documentPictureInPicture;
    el('export').hidden = !retained;
    el('voice').hidden = demo || mode === 'manual';
    renderCoaching();
    el('audio-meter').hidden = mode === 'manual';
    el('manual-panel').open = mode === 'manual' && !demo;
    el('context-label').textContent = profile === 'program-coaching' ? 'Program coaching' : 'Meeting Assistant';
    setStatus(demo ? 'Sample' : mode === 'manual' ? 'Manual notes' : 'Listening', true);
    void keepDisplayAwake();
    void sendAudio();
    if (demo) {
      await addLine({ kind: 'speech', speaker: 'Coach · Sample', text: 'If you could pick one thing that your audience wants to book more of, which would it be?' });
    }
  } catch (error) {
    await capture?.stop().catch(() => {});
    capture = undefined;
    queue = [];
    notice(error.name === 'NotAllowedError' ? 'Audio permission was declined. Try again or select manual notes.' : error.message, true);
    setStatus('Ready');
  } finally {
    for (const id of ['start', 'demo']) el(id).disabled = false;
    busy = false;
  }
}

async function stop() {
  if (!running || busy) return;
  busy = true;
  running = false;
  coachingVersion++;
  notice();
  floatWindow?.close();
  ++askVersion;
  manualPending = false;
  automaticNeeded = false;
  setStatus('Finishing…');
  el('stop').disabled = true;
  clearTimeout(autoTimer);
  clearTimeout(expires);
  await wakeLock?.release().catch(() => {});
  try {
    await voice?.stop();
    await Promise.allSettled(voiceUploads);
    voice = undefined;
    await capture?.stop();
    capture = undefined;
    void sendAudio();
    while (sending) await new Promise(resolve => setTimeout(resolve, 80));
    await api(endpoint('stop'), {});
    setStatus('Ended');
    if (!retained) clearWorkspace();
  } catch (error) {
    notice(error.message, true);
    setStatus('Capture ended');
  } finally {
    capture = undefined;
    voice = undefined;
    el('stop').disabled = false;
    el('stop').hidden = true;
    el('float-cues').hidden = true;
    el('setup').hidden = false;
    el('workspace').hidden = !retained;
    el('workspace').classList.add('ended');
    el('page-title').textContent = 'New session';
    if (retained) el('transcript-heading').textContent = `Last session: ${el('profile').selectedOptions[0].textContent}`;
    el('audio-meter').hidden = true;
    for (const control of el('workspace').querySelectorAll('button, input, textarea')) control.disabled = control.id !== 'export';
    busy = false;
  }
}

async function checkConnection() {
  const status = await api('/api/status');
  connected = status.connected;
  hosted = status.hosted === true;
  el('connection').textContent = status.managedKey ? 'OpenAI is connected.'
    : connected ? 'An API key is available for this run.' : 'Connect an API key for live cues and transcription. The sample works without one.';
  el('key-form').hidden = connected;
  el('change-key').hidden = !connected || status.managedKey === true;
  if (hosted) {
    el('hosted-data').hidden = false;
    el('retain-label').textContent = 'Save the transcript and highlights for download';
    el('focus-help').textContent = 'Add a link like [[folder/note]] to include a note in Meeting Assistant’s Obsidian context.';
    const sync = status.contextSync;
    el('hosted-context-status').textContent = sync && !sync.manualEdit
      ? `Automatic sync checked ${sync.notes} Obsidian notes on ${new Date(sync.syncedAt).toLocaleString()}.`
      : status.contextReady ? 'Obsidian context is available for Ask AI.'
        : 'Obsidian context will be available after the first vault sync.';
  }
}

async function refreshSaved() {
  if (!hosted) return;
  const { sessions } = await api('/api/saved');
  const entries = sessions.map(({ id, title, startedAt }) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-button';
    button.textContent = `${title} · ${new Date(startedAt).toLocaleString()}`;
    button.addEventListener('click', () => downloadTranscript(`/api/saved/${id}/export`));
    item.append(button);
    return item;
  });
  el('saved-transcripts').replaceChildren(...entries);
}

el('hosted-data').addEventListener('toggle', () => {
  if (el('hosted-data').open) void Promise.all([checkConnection(), refreshSaved()])
    .catch(error => notice(error.message, true));
});
el('obsidian-form').addEventListener('submit', async event => {
  event.preventDefault();
  const file = el('obsidian-file').files[0];
  if (!file) return;
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    const { notes } = await api('/api/obsidian', file, 'application/octet-stream');
    el('obsidian-file').value = '';
    el('hosted-context-status').textContent = `Obsidian context is available from ${notes} notes.`;
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

el('key-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const key = el('api-key').value.trim();
    if (!key) throw new Error('Enter an OpenAI API key.');
    await api('/api/key', { key });
    el('api-key').value = '';
    await checkConnection();
    notice('API key is available until the app closes.');
  } catch (error) { notice(error.message, true); }
});
el('change-key').addEventListener('click', () => {
  el('change-key').hidden = true;
  el('key-form').hidden = false;
  el('api-key').focus();
});
el('start-form').addEventListener('submit', event => { event.preventDefault(); void start(); });
el('stop').addEventListener('click', stop);
el('live-coaching').addEventListener('click', toggleCoaching);
el('float-cues').addEventListener('click', toggleFloat);
el('demo').addEventListener('click', () => start({ demo: true }));
el('ask-form').addEventListener('submit', event => {
  event.preventDefault();
  const question = el('question').value.trim();
  if (!question) return;
  el('question').value = '';
  void ask({ question });
});
el('mark').addEventListener('click', async () => {
  try {
    await addLine({ kind: 'mark' });
    if (floatWindow) notice('Marked in Highlights.');
  } catch (error) { notice(error.message, true); }
});
el('note-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await addLine({ kind: 'speech', text: el('note').value });
    el('note').value = '';
  } catch (error) { notice(error.message, true); }
});
async function downloadTranscript(url) {
  try {
    const blob = await api(url);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'meeting-transcript.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  } catch (error) { notice(error.message, true); }
}
el('export').addEventListener('click', () => downloadTranscript(endpoint('export')));
el('voice').addEventListener('click', async () => {
  if (busy || dictating || !running) return;
  dictating = true;
  const button = el('voice');
  const currentSession = session;
  const live = () => running && session === currentSession;
  try {
    if (!voice) {
      voiceUploads = [];
      const questionCapture = await createCapture('room', {
        voiceOnly: true,
        segment: (chunk, source) => {
          if (!live()) return;
          const pending = upload({ ...chunk, source, id: crypto.randomUUID() });
          pending.catch(() => {});
          voiceUploads.push(pending);
        },
      });
      if (!live()) {
        questionCapture.setListening(false);
        await questionCapture.stop();
        return;
      }
      voice = questionCapture;
      button.textContent = 'Send voice question';
      button.setAttribute('aria-pressed', 'true');
      setStatus('Listening to your question', true);
    } else {
      const questionCapture = voice;
      voice = undefined;
      await questionCapture.stop();
      const pieces = await Promise.all(voiceUploads);
      const question = pieces.map(piece => piece.question).filter(Boolean).join(' ');
      if (question && live()) void ask({ question });
      else if (live()) notice('No voice question was heard. Try again or type it.', true);
    }
  } catch (error) {
    await voice?.stop().catch(() => {});
    voice = undefined;
    if (live()) notice(error.message, true);
  } finally {
    if (!voice) {
      button.textContent = 'Dictate question';
      button.setAttribute('aria-pressed', 'false');
      if (live()) setStatus('Listening', true);
    }
    dictating = false;
  }
});
el('mode').addEventListener('change', () => {
  el('capture-help').textContent = {
    desktop: 'Choose the meeting tab or screen in the browser picker and enable audio sharing.',
    room: 'Use the room mic or put the phone beside the laptop speakers. Keep this page on screen.',
    manual: 'Type or paste an exchange and get help without opening the mic.',
  }[el('mode').value];
});
if (!navigator.mediaDevices?.getDisplayMedia) {
  el('mode').querySelector('[value="desktop"]').disabled = true;
  el('mode').value = 'room';
  el('mode').dispatchEvent(new Event('change'));
}
window.addEventListener('beforeunload', event => {
  if (running) { event.preventDefault(); event.returnValue = ''; }
});
document.addEventListener('visibilitychange', keepDisplayAwake);
void checkConnection().catch(error => { el('connection').textContent = error.message; });
