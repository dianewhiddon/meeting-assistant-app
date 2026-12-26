import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const canon = ['brand', 'offers', 'audience', 'proof', 'process', 'voice', 'visual'].map(name => `canon/${name}.md`);
// Playbooks in which the user is the one receiving coaching.
export const coachingPlaybooks = new Set(['coaching-call', 'program-coaching']);
const pricing = 'ops/pricing.md';
const sales = 'sales/discovery-call-practice.md';
const staleSalesCue = /price check|minute\s*2|first two minutes|put this into a proposal/i;

// An older discovery practice note may still say to price-check in minute 2 and
// "put this into a proposal." Discovery now plays back before any price, so those lines
// are dropped here instead of editing the vault.
export function staleSalesLine(source) {
  if (source.name !== sales && source.kind !== 'discovery practice') return false;
  return staleSalesCue.test(`${source.heading ?? ''} ${source.body ?? ''}`);
}
const method = 'canon/reference/branding-method.md';
const founder = 'canon/reference/founder-and-bios.md';
const identitySections = new Set(['What we do', 'Founder', 'The current ambition']);
const coachingNotes = 'coaching-notes';
const caseStudyFolder = 'case-studies';
const decisionNote = /^(?:\d{4}-\d{2}-\d{2} .*(?:business model|mission and ICP|final ICP|workshop prep|client benefit themes|offer ladder)\b.*)\.md$/i;

const topics = [
  { test: /\b(?:price|pricing|cost|fee|budget|invoice|payment|deposit|invest(?:ment)?|how much|second payment)\b/i,
    files: [pricing, 'canon/offers.md'] },
  { test: /\b(?:pilot|experiment|open decision|still open|decided|settled|hypothes\w*|business model|next move)\b/i,
    files: ['canon/offers.md'], working: /workshop prep|business model|strategies/i, coaching: true },
  { test: /\b(?:scope|included|inclusions|deliver(?:y|ables?)?|timeline|kickoff)\b/i,
    files: ['canon/offers.md', 'canon/process.md'] },
  { test: /\b(?:evidence|proof|testimonials?|case stud(?:y|ies)|results?|measur\w*|baseline|metrics?|outcomes?)\b/i,
    files: ['canon/proof.md'], evidence: true },
  { test: /\b(?:fit|buyers?|audience|icp|qualif\w*|capacity|decision.maker|triggers?|why now)\b/i,
    files: ['canon/audience.md', sales, 'canon/process.md'] },
  { test: /\b(?:positioning|differen\w*|brand(?:ing)? method|distinctive|market tension|disruptive angle)\b/i,
    files: ['canon/brand.md', method] },
  { test: /\b(?:visual\w*|typography|palette|photograph\w*|colou?rs?|layout)\b/i,
    files: ['canon/visual.md'] },
  { test: /\b(?:voice of customer|client language|customer language|client words|what .*clients .*say|benefit themes)\b/i,
    files: ['canon/proof.md'], working: /client benefit themes/i },
  { test: /\b(?:wording|headline|tone|say this|phrase this|sound like me)\b/i,
    files: ['canon/voice.md'] },
];

const common = new Set('about actually after again already also another are been can could did does from get had has have here how just know like many more most next only other our said say she should some than that the their them then there they thing this very want was were what when where which while who will with would you your'.split(' '));
const skipped = /^(?:retired\b|historical\b|legacy arrangements\b|copy that failed\b|claims that are out\b|private email praise\b)/i;

function words(text) {
  return new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
    .filter(word => !common.has(word))
    .map(word => word.length > 4 ? word.replace(/(?:ies|s)$/, ending => ending === 'ies' ? 'y' : '') : word));
}

// Published case studies keep their copy in frontmatter: a summary, section titles with copy lists, and quotes.
function caseStudyChunks(input) {
  const front = input.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  const clean = value => value.trim().replace(/^(['"])([\s\S]*)\1$/, '$2').replace(/''/g, "'").replace(/<[^>]+>/g, '').trim();
  const title = clean(front.match(/^title:\s*(.+)$/m)?.[1] ?? '');
  const summary = front.match(/^summary:\s*(.+)$/m)?.[1];
  const chunks = summary ? [{ heading: title, body: clean(summary) }] : [];
  let current;
  for (const line of front.split(/\r?\n/)) {
    if (/^ {2}- type:/.test(line)) current = undefined;
    const heading = line.match(/^ {4}title:\s*(.+)$/);
    const quote = line.match(/^ {4}text:\s*(.+)$/);
    const who = line.match(/^ {4}who:\s*(.+)$/);
    const item = line.match(/^ {6}-\s+(.+)$/);
    if (heading) chunks.push(current = { heading: clean(heading[1]), body: '' });
    else if (quote) chunks.push(current = { heading: `${title} testimonial`, body: clean(quote[1]) });
    else if (who && current) current.body += ` (${clean(who[1])})`;
    else if (item && current) current.body += (current.body ? ' ' : '') + clean(item[1]);
  }
  return chunks.filter(chunk => chunk.body.length >= 25).map(chunk => ({ ...chunk, body: chunk.body.slice(0, 1200) }));
}

function splitNote(input, name) {
  if (name.startsWith(`${caseStudyFolder}/`)) return caseStudyChunks(input);
  if (name === pricing) {
    const section = input.match(/^## Service model & exact pricing\s*$([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? '';
    // This table is marked as the price canon. The prose below includes historical scope.
    return section.split(/\r?\n/).filter(row => /^\|/.test(row) && /\$\d/.test(row)).map(body => ({
      heading: body.split('|')[1].replace(/\*/g, '').trim(), body: body.trim(),
    }));
  }
  const text = input.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\s*/, '');
  const chunks = [];
  let heading = '';
  let hiddenLevel = 0;
  let paragraph = [];
  function finish() {
    const content = paragraph.join('\n').trim();
    paragraph = [];
    if (hiddenLevel || content.length < 25) return;
    let body = '';
    for (const block of content.match(/[\s\S]{1,1200}(?:\s|$)|[\s\S]{1,1200}/g) ?? []) {
      body = block.trim();
      if (body.length >= 25) chunks.push({ heading, body });
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const section = line.match(/^(#{1,6}) +(.+)/);
    if (!section) {
      paragraph.push(line);
      continue;
    }
    finish();
    const level = section[1].length;
    if (hiddenLevel && level <= hiddenLevel) hiddenLevel = 0;
    heading = section[2].trim();
    if (!hiddenLevel && skipped.test(heading)) hiddenLevel = level;
  }
  finish();
  if (name === sales) return chunks.filter(chunk => !staleSalesLine({ ...chunk, name }));
  return chunks;
}

export function attachedNotes(goal) {
  return [...goal.matchAll(/\[\[([^\]#|]+)(?:[#|][^\]]*)?\]\]/g)].map(match => match[1].trim())
    .filter(name => name && !/[:\\\0]/.test(name) && !name.split('/').some(part => !part || part.startsWith('.')))
    .map(name => name.endsWith('.md') ? name : name + '.md').slice(0, 5);
}

export async function readContext(vault, profile, goal = '', question = '') {
  const root = await realpath(vault);
  const candidates = new Map();
  const attached = new Set([...attachedNotes(question ?? ''), ...attachedNotes(goal)].slice(0, 5));
  const add = (files, kind) => files.forEach(name => candidates.set(name, kind));
  add(canon, 'canon');
  add([pricing], 'price authority');
  add([method], 'method');
  const listNotes = folder => readdir(path.join(root, folder)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  add((await listNotes(caseStudyFolder)).filter(name => name.toLowerCase().endsWith('.md')).sort()
    .map(name => `${caseStudyFolder}/${name}`), 'published case study');
  if (question) add([founder], 'founder record');
  if (profile === 'sales') add([sales], 'discovery practice');
  if (question || coachingPlaybooks.has(profile)) {
    const files = await listNotes(coachingNotes);
    add(files.filter(name => decisionNote.test(name)).sort().reverse().slice(0, 12)
      .map(name => `${coachingNotes}/${name}`), 'working note');
    if (profile === 'program-coaching') add([`${coachingNotes}/strategies.md`], 'working note');
  }
  for (const note of attached) {
    if (!candidates.has(note)) candidates.set(note, 'attached note');
  }

  const sources = await Promise.all([...candidates].map(async ([name, kind]) => {
    try {
      const file = await realpath(path.join(root, name));
      const relative = path.relative(root, file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) ||
          relative.split(path.sep).some(part => part.startsWith('.')) || !file.toLowerCase().endsWith('.md')) return [];
      const info = await stat(file);
      if (!info.isFile() || info.size > 750_000) return [];
      const input = await readFile(file, 'utf8');
      return splitNote(input, name).map(section => ({ ...section, name, kind, attached: attached.has(name) }));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
      throw error;
    }
  }));
  return sources.flat();
}

const matches = (topic, source) => topic.files.includes(source.name) || topic.working?.test(source.name) ||
  Boolean(topic.evidence && source.kind === 'published case study');

export function selectContext(sources, query, profile, goal = '', earlier = '', manual = false) {
  const queryWords = words(query);
  const goalWords = words(goal.replace(/\[\[[^\]]*\]\]/g, ''));
  const recentWords = words(earlier);
  const active = topics.filter(topic => (!topic.coaching || manual || coachingPlaybooks.has(profile)) && topic.test.test(query));
  const wantsMeasurement = /\b(?:measured|results?|metrics?|baseline|numbers?|percent)\b/i.test(query);
  const wantsExperiment = /\b(?:pilot|experiment)\b/i.test(query);
  const wantsPilot = wantsExperiment || /\bbaseline\b/i.test(query);
  const scoreWords = (set, heading, body) => [...set].reduce((score, word) =>
    score + (heading.has(word) ? 3 : 0) + (body.has(word) ? 1 : 0), 0);

  const ranked = sources.flatMap(source => {
    const heading = words(source.heading);
    const body = words(source.body);
    const exact = scoreWords(queryWords, heading, body);
    const support = scoreWords(goalWords, heading, body) + scoreWords(recentWords, heading, body) * .5;
    const applicable = active.filter(topic => matches(topic, source));
    if (!exact && !support && !applicable.length && !source.attached) return [];
    let score = exact * 3 + Math.min(support, 10);
    if (source.name.startsWith('canon/') && !source.name.includes('/reference/')) score += 2;
    if (source.kind === 'discovery practice' && profile === 'sales' && exact) score += 4;
    if (source.attached) score += 4;
    if (applicable.length) score += 8;
    if (wantsMeasurement && (source.name === 'canon/proof.md' || source.kind === 'published case study') &&
        /\b(?:inquiries|traffic|visits|revenue|bookings|leads)\b/i.test(source.body) &&
        /\d+\s*(?:%|to \d)/.test(source.body)) score += 15;
    if (applicable.some(topic => topic.coaching) && /\b(?:pilot|baseline|details still open|questions)\b/i.test(source.heading)) score += 6;
    if (wantsPilot && applicable.some(topic => topic.coaching) &&
        /\b(?:pilot|experiment|baseline)\b/i.test(source.body)) score += 9;
    if (wantsExperiment && applicable.some(topic => topic.coaching) &&
        /\b(?:pilot|experiment)\b/i.test(source.body)) score += 7;
    if (source.name === pricing) score = applicable.length && (exact || support) ? score + 12 : 0;
    if (source.name.startsWith('canon/visual') && !applicable.length && !source.attached) score = 0;
    if (!manual && profile === 'general' && !applicable.length && exact < 2 && !support && !source.attached) score = 0;
    return score >= 3 ? [{ ...source, score, applicable }] : [];
  }).sort((a, b) => b.score - a.score);

  const chosen = [];
  const add = source => {
    if (!source || chosen.includes(source) || chosen.length >= (manual ? 10 : 7) ||
        chosen.some(item => item.name === source.name && item.heading === source.heading) ||
        chosen.filter(item => item.name === source.name).length >= 2) return;
    chosen.push(source);
  };
  if (manual) {
    for (const name of new Set(ranked.filter(source => source.attached).map(source => source.name))) {
      add(ranked.find(source => source.attached && source.name === name));
    }
  }
  // Give each clear intent a source of its own before filling the remaining slots.
  for (const topic of active) {
    const exactPrice = topic === topics[0];
    add(ranked.find(source => source.applicable.includes(topic) && (!exactPrice || source.name === pricing)) ??
      ranked.find(source => source.applicable.includes(topic)));
  }
  if (manual) {
    const brand = sources.filter(source => source.name === 'canon/brand.md' && identitySections.has(source.heading));
    add(brand.find(source => source.heading === 'What we do'));
    add(brand.find(source => source.heading === (/\b(?:doing|working on|priorities|direction)\b/i.test(query)
      ? 'The current ambition' : 'Founder')));
  }
  ranked.forEach(add);
  return chosen.map(({ applicable, ...source }) => source);
}
