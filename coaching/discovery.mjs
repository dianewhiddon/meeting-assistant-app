import { readFile } from 'node:fs/promises';

// Optional: set MEETING_ASSISTANT_USER_NAME so lines labeled with your own name count as yours.
const LINE = /^\[(\d\d):(\d\d):(\d\d)\]\s*([^:]+):\s*(.*)$/;
const HARD_STALL = /\b(think about it|think it over|talk to my (?:husband|wife|partner|spouse)|run it by|too expensive|can(?:not|'t) afford|not the right time|bad timing|maybe later|circle back|get back to you|sleep on it|needs? more time)\b/i;
const BLOCKER = /\b((?:i (?:don'?t|do not) know|i(?:'m| am) not sure) (?:my|the|who|what|how)|i(?:'m| am) stuck|holding me back|the (?:problem|hard part|blocker) is|i struggle|what(?:'s| is) in the way|keeps? me)\b/i;
const STAND = /\b(most (?:people|folks)|everyone else|other (?:people|consultants|coaches)|in my field|in (?:this|my) industry|people get wrong|what (?:people|others|everybody|everyone) (?:get|gets|got) wrong|they all think|nobody else (?:talks|tells|says))\b/i;
const ASK_SPOKEN = /\b(want to get started|it starts at|starts at \$)\b/i;
const BOOKED = /\b(?:on the calendar|calendar invite|(?:book|schedule|put|get)(?:\s+\w+){0,4}\s+(?:the )?next call)\b/i;
const LADDER = ['loop-0', 'loop-0-yes', 'loop-1', 'reason-close', 'hypothetical', 'zoom-out', 'scale'];
const CLOSE_PRIOR = new Set(['ask', 'stop-talking', ...LADDER, 'book-next']);
const LITERAL = new Set([
  'vague-example', 'vague-more', 'missing-goal', 'missing-blocker', 'missing-stand',
  'stop-talking', 'loop-0', 'loop-0-yes', 'loop-1', 'book-next', 'hypothetical', 'zoom-out', 'scale',
]);
const GERUND = {
  get: 'getting', have: 'having', build: 'building', grow: 'growing', find: 'finding', make: 'making',
  become: 'becoming', feel: 'feeling', fill: 'filling', land: 'landing', book: 'booking',
  attract: 'attracting', reach: 'reaching', help: 'helping',
};
export const OFFER_LABEL = {
  audit: 'audit',
  foundation: 'Foundation package',
  'full-engagement': 'Full engagement',
  website: 'website project',
};

const spoken = text => text.replace(/\s+/g, ' ').trim();

export function parseCoaching(markdown) {
  const sections = {};
  let key = null;
  let buf = [];
  const flush = () => {
    if (!key) return;
    sections[key] = buf.join('\n').trim();
    buf = [];
  };
  for (const line of String(markdown).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^#{1,2}\s+/.test(line)) {
      flush();
      key = null;
      continue;
    }
    const heading = line.match(/^###\s+(.+?)\s*$/);
    if (heading) {
      flush();
      key = heading[1].trim().toLowerCase().replace(/\s+/g, '-');
      continue;
    }
    if (key) buf.push(line);
  }
  flush();
  return sections;
}

export async function loadCoaching() {
  const raw = await readFile(new URL('./discovery-close.md', import.meta.url), 'utf8');
  return { raw, sections: parseCoaching(raw) };
}

export function polishCue(text) {
  if (typeof text !== 'string') return null;
  let cue = text.replace(/\s*[—–]\s*/g, ', ').replace(/\breskins?\b/gi, match => /s$/i.test(match) ? 'uplevels' : 'uplevel');
  cue = cue.replace(/[^.!?\n]*\blet me know\b[^.!?\n]*[.!?]?/gi, ' ');
  cue = spoken(cue).replace(/\s+,/g, ',').replace(/,\s*,/g, ',').trim();
  if (!/[a-z0-9]/i.test(cue)) return null;
  return cue;
}

function fill(template, vars) {
  return template.replace(/\[(goal|reason|price|offer)\]/gi, (_, key) => {
    const value = vars[key.toLowerCase()];
    if (value) return String(value);
    if (key.toLowerCase() === 'goal') return 'what you want';
    if (key.toLowerCase() === 'reason') return 'that';
    return '';
  });
}

export function parseTranscript(recent) {
  return String(recent ?? '').split(/\r?\n/).flatMap(line => {
    const match = line.match(LINE);
    if (!match) return [];
    const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    const speaker = match[4].trim();
    const text = match[5].trim();
    if (!text) return [];
    return [{ seconds, speaker, who: whoOf(speaker, text), text }];
  });
}

function configuredName() {
  return (typeof process !== 'undefined' && process.env?.MEETING_ASSISTANT_USER_NAME || '').trim().toLowerCase();
}

function whoOf(speaker, text) {
  if (/^(?:you|me)$/i.test(speaker) || (configuredName() && speaker.toLowerCase() === configuredName())) return 'user';
  if (/^room$/i.test(speaker) && (/is that right\?|want to get started|gets you closer to|holding you back/i.test(text) ||
    (/\?\s*$/.test(text) && /\b(you|your)\b/i.test(text)))) return 'user';
  return 'prospect';
}

function isWrap(text) {
  return /\b(out of time|hard stop|need to wrap|have another call|gotta go|have to (?:jump|run))\b/i.test(text) ||
    /\bi have to go[.!\s]*$/i.test(text);
}

function isHardStall(text) {
  return HARD_STALL.test(text);
}

function isStall(text, started) {
  if (isHardStall(text)) return true;
  if (!started) return false;
  return /\b(not sure|budget|afford)\b/i.test(text);
}

function isRefusal(text) {
  const words = text.trim().split(/\s+/);
  if (/^(no|nope|nah)\b/i.test(text) && words.length <= 10) return true;
  return /\b(no thanks|not interested|i(?:'ll| will) pass)\b/i.test(text);
}

function isYes(text) {
  if (isHardStall(text) || isRefusal(text)) return false;
  const words = text.trim().replace(/[.!]+$/, '');
  const count = words.split(/\s+/).length;
  if (/^(yes|yeah|yep|yup|exactly|absolutely|correct|right)\b/i.test(words) && count <= 8) return true;
  return /\b(that(?:'s| is) (?:right|it|correct)|you got it|that(?:'s| is) me|nailed it)\b/i.test(words) && count <= 12;
}

function isVague(text) {
  if (isYes(text) || isRefusal(text) || BLOCKER.test(text) || STAND.test(text) || extractGoal(text)) return false;
  const count = text.trim().split(/\s+/).length;
  if (count > 16) return false;
  if (/\b(stuff|things|whatever|kind of|sort of|i don'?t know|it(?:'s| is) (?:fine|complicated)|pretty good|just busy|you know|good question)\b/i.test(text)) return true;
  return count <= 4;
}

function vagueKey(text) {
  const count = text.trim().split(/\s+/).length;
  return /\bdon'?t know\b/i.test(text) || count <= 4 ? 'vague-example' : 'vague-more';
}

function extractGoal(text) {
  const match = text.match(/\b(?:i want to|i need to|i hope to|i(?:'d| would) like to|i(?:'m| am) trying to|my goal is(?: to)?|what i want is(?: to)?)\s+(.+)/i);
  if (!match || isHardStall(text)) return null;
  let phrase = match[1].replace(/[.?!].*$/, '').trim();
  if (!phrase || /^(?:think|talk|wait|see|check|circle)\b/i.test(phrase) || isHardStall(phrase)) return null;
  phrase = phrase.replace(/^be\b/i, 'being');
  const [first, ...rest] = phrase.split(/\s+/);
  const swapped = GERUND[first.toLowerCase()];
  if (swapped) phrase = [swapped, ...rest].join(' ');
  return phrase.split(/\s+/).slice(0, 14).join(' ');
}

function asReason(text) {
  const short = text.replace(/[.?!].*$/, '').trim();
  if (!short) return null;
  const words = short.split(/\s+/).slice(0, 10).join(' ');
  return words.charAt(0).toLowerCase() + words.slice(1);
}

function clip(text) {
  return text.replace(/\s+/g, ' ').trim().split(/\s+/).slice(0, 18).join(' ');
}

function said(lines, pattern) {
  return lines.some(line => line.who === 'user' && pattern.test(line.text));
}

function reached(prior, id) {
  const index = LADDER.indexOf(prior);
  const target = LADDER.indexOf(id);
  return index >= 0 && target >= 0 && index >= target;
}

function playbackGiven(lines) {
  return said(lines, /is that right\?/i);
}

function playbackConfirmed(lines) {
  const index = lines.findIndex(line => line.who === 'user' && /is that right\?/i.test(line.text));
  if (index < 0) return false;
  const reply = lines.slice(index + 1).find(line => line.who === 'prospect');
  return Boolean(reply && isYes(reply.text));
}

function askStarted(lines, priorTrigger) {
  return CLOSE_PRIOR.has(priorTrigger) || said(lines, ASK_SPOKEN);
}

function collect(lines) {
  let goalPhrase = null;
  let blocker = null;
  let standText = null;
  for (const line of lines) {
    if (line.who !== 'prospect') continue;
    const goal = extractGoal(line.text);
    if (goal) goalPhrase = goal;
    if (BLOCKER.test(line.text)) blocker = clip(line.text);
    else if (!blocker && isHardStall(line.text)) blocker = clip(line.text);
    if (STAND.test(line.text)) standText = clip(line.text);
  }
  return {
    goal: Boolean(goalPhrase), stand: Boolean(standText),
    goalPhrase, blocker, standText, reasonPhrase: reasonFrom(lines),
  };
}

function reasonFrom(lines) {
  const question = lines.findLastIndex(line => line.who === 'user' && /holding you back/i.test(line.text));
  if (question >= 0) {
    const reply = lines.slice(question + 1).find(line => line.who === 'prospect');
    if (reply) return asReason(reply.text);
  }
  const askedAt = lines.findIndex(line => line.who === 'user' && ASK_SPOKEN.test(line.text));
  const pool = (askedAt >= 0 ? lines.slice(askedAt + 1) : []).filter(line => line.who === 'prospect' &&
    !isYes(line.text) && !isRefusal(line.text) && !isHardStall(line.text) && line.text.split(/\s+/).length >= 4);
  const picked = pool.at(-1);
  return picked ? asReason(picked.text) : null;
}

function phaseOf(lines, priorTrigger) {
  return {
    loop0: reached(priorTrigger, 'loop-0') || said(lines, /gets you closer to/i),
    loop1: reached(priorTrigger, 'loop-1') || said(lines, /holding you back/i),
    reason: reached(priorTrigger, 'reason-close'),
    hypo: reached(priorTrigger, 'hypothetical') || said(lines, /weren'?t an issue/i),
    zoom: reached(priorTrigger, 'zoom-out') || said(lines, /stay where you are/i),
    scale: reached(priorTrigger, 'scale') || said(lines, /\b1 to 10\b|one to ten/i),
  };
}

function objectionMove(phase, latest) {
  if (!phase.loop0) return 'loop-0';
  if (!phase.loop1 && isYes(latest.text)) return 'loop-0-yes';
  if (!phase.loop1) return 'loop-1';
  if (!phase.reason) return 'reason-close';
  if (!phase.hypo) return 'hypothetical';
  if (!phase.zoom) return 'zoom-out';
  if (!phase.scale) return 'scale';
  return 'book-next';
}

function chooseTrigger(lines, heard, priorTrigger) {
  const latest = lines.at(-1);
  const started = askStarted(lines, priorTrigger);
  const given = playbackGiven(lines) || priorTrigger === 'playback' || started;
  const confirmed = playbackConfirmed(lines) || (priorTrigger === 'playback' && latest.who === 'prospect' && isYes(latest.text));
  const booked = lines.some(line => BOOKED.test(line.text));
  const nos = started ? lines.filter(line => line.who === 'prospect' && isRefusal(line.text)).length : 0;
  const phase = phaseOf(lines, priorTrigger);
  const known = heard.goal && heard.blocker && heard.stand;

  if (latest.who === 'user') {
    if (ASK_SPOKEN.test(latest.text) && priorTrigger !== 'stop-talking') return 'stop-talking';
    if (!booked && isWrap(latest.text)) return 'book-next';
    return null;
  }
  if (started && nos >= 3 && !booked) return 'book-next';
  if (!booked && isWrap(latest.text) && !(confirmed && !started)) return 'book-next';
  if (!booked && latest.seconds >= 45 * 60 && !started && !confirmed && !known) return 'book-next';
  if (started && phase.loop0 && !phase.loop1 && isYes(latest.text) && priorTrigger !== 'loop-0-yes' && priorTrigger !== 'stop-talking') {
    return 'loop-0-yes';
  }
  if (started && (isStall(latest.text, true) || isRefusal(latest.text))) return objectionMove(phase, latest);
  if (started && phase.loop1 && !phase.reason && !isYes(latest.text)) return 'reason-close';
  if (confirmed && !started) return 'ask';
  if (priorTrigger === 'ask') return 'stop-talking';
  if ((priorTrigger === 'loop-0-yes' || priorTrigger === 'stop-talking') && isYes(latest.text)) {
    return priorTrigger === 'loop-0-yes' ? 'stop-talking' : null;
  }
  if (priorTrigger === 'playback' && !confirmed) return isVague(latest.text) || isHardStall(latest.text) ? 'vague-more' : null;
  if (!given && known) return 'playback';
  if (!started && !confirmed && isVague(latest.text)) return vagueKey(latest.text);
  const mid = lines.filter(line => line.who === 'prospect').length >= 3 || latest.seconds >= 8 * 60;
  if (!given && !started && mid) {
    if (!heard.goal) return 'missing-goal';
    if (!heard.blocker) return 'missing-blocker';
    if (!heard.stand) return 'missing-stand';
  }
  return null;
}

function chooseStage(lines, heard, trigger) {
  if (!lines.length) return 'rapport';
  if (trigger === 'book-next') return 'next-step';
  if (['loop-0', 'loop-1', 'reason-close', 'hypothetical', 'zoom-out', 'scale'].includes(trigger)) return 'objection';
  if (['ask', 'stop-talking', 'loop-0-yes'].includes(trigger)) return 'ask';
  if (trigger === 'playback') return 'playback';
  if (playbackGiven(lines) && !playbackConfirmed(lines)) return 'playback';
  if (playbackConfirmed(lines)) return 'ask';
  const latest = lines.at(-1);
  const early = lines.filter(line => line.who === 'prospect').length < 3 && latest.seconds < 8 * 60;
  return early ? 'rapport' : 'discovery';
}

function literalCue(trigger, heard, sections) {
  if (!LITERAL.has(trigger)) return null;
  const template = sections?.[trigger];
  if (!template) return null;
  const line = spoken(template);
  if (trigger === 'loop-0') return fill(line, { goal: heard.goalPhrase });
  if (trigger === 'hypothetical') return fill(line, { reason: heard.reasonPhrase });
  return line;
}

export function detectDiscovery(recent, { priorTrigger = null, sections } = {}) {
  const lines = parseTranscript(recent);
  const heard = collect(lines);
  const prospect = lines.filter(line => line.who === 'prospect').map(line => line.text).join(' ');
  const offer = matchOffer(prospect);
  const trigger = lines.length ? chooseTrigger(lines, heard, priorTrigger) : null;
  return {
    stage: chooseStage(lines, heard, trigger),
    trigger,
    offer,
    offerLabel: OFFER_LABEL[offer] ?? null,
    cue: literalCue(trigger, heard, sections),
    ...heard,
  };
}

export function matchOffer(text) {
  const source = String(text ?? '').toLowerCase();
  const unclearMarket = /\b(?:don'?t|do not) know my ideal market\b/.test(source) ||
    (/\b(ideal market|my niche|ideal client|who i serve)\b/.test(source) && /\b(don'?t|do not|not sure|no idea|unclear)\b/.test(source));
  if (unclearMarket) return 'foundation';
  if (/\b(audit|diagnostic)\b/.test(source)) return 'audit';
  if (/\b(full brand|full engagement|brand and (?:a |the )?(?:site|website)|whole brand and)\b/.test(source)) return 'full-engagement';
  if (/\b(my website|my site|new website|website project|website redesign)\b/.test(source)) return 'website';
  return null;
}

export function choosePriceRow(sources, offerLabel) {
  const rows = (sources ?? []).filter(source =>
    source.name === 'ops/pricing.md' && /\$\d/.test(`${source.heading} ${source.body}`));
  if (!rows.length || !offerLabel) return null;
  const labels = offerLabel.toLowerCase().split(/\s+/).filter(word => word.length > 3);
  if (!labels.length) return null;
  const ranked = rows.map(row => {
    const text = `${row.heading} ${row.body}`.toLowerCase();
    return { row, score: labels.reduce((score, word) => score + (text.includes(word) ? 1 : 0), 0) };
  }).sort((a, b) => b.score - a.score);
  return ranked[0].score ? ranked[0].row : null;
}

export function shapeModelCue(trigger, text) {
  let cue = polishCue(text);
  if (!cue) return null;
  if (trigger === 'playback') {
    const core = cue.replace(/\bis that right\??$/i, '').replace(/[.?\s]+$/, '');
    const words = core.split(/\s+/).filter(Boolean).slice(0, 36).join(' ').replace(/[,:;]\s*$/, '');
    return polishCue(words ? `${words}. Is that right?` : 'Is that right?');
  }
  if (trigger === 'reason-close') {
    if (!/want to get started\??$/i.test(cue)) cue = `${cue.replace(/[.?\s]*$/, '')}. Want to get started?`;
    const words = cue.split(/\s+/);
    if (words.length > 42) cue = `${words.slice(0, 32).join(' ').replace(/[,:;]\s*$/, '')}. Want to get started?`;
  }
  return polishCue(cue);
}

export function buildAskCue(offer, row, sections) {
  if (!row || !sections) return null;
  const body = `${row.heading} ${row.body}`;
  const amount = body.match(/\$\d[\d,]*/)?.[0];
  if (!amount) return null;
  const name = row.heading.replace(/\*/g, '').trim();
  const hide = offer === 'foundation' || /do not quote inclusions/i.test(body);
  const starts = hide || /\bfrom\b|\bstarts at\b/i.test(body);
  const key = hide ? 'ask-outcome' : starts ? 'ask-starts' : 'ask-flat';
  const template = sections[key];
  if (!template) return null;
  return fill(spoken(template), { price: amount, offer: name });
}
