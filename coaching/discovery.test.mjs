import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAskCue, detectDiscovery, loadCoaching, matchOffer } from './discovery.mjs';

const coaching = await loadCoaching();
const { sections } = coaching;

function at(seconds, speaker, text) {
  const pad = number => String(number).padStart(2, '0');
  const stamp = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':');
  return `[${stamp}] ${speaker}: ${text}`;
}

function hear(lines, priorTrigger = null) {
  return detectDiscovery(lines.join('\n'), { priorTrigger, sections });
}

const goal = 'I want to be known as the person who helps founders hire without the panic.';
const blocker = "I don't know my ideal market, so I keep writing to everyone.";
const stand = 'Most people in my field think hiring is a posting problem. I think it is a trust problem.';
const playback = 'You want to be known for helping founders hire without the panic. You do not know your ideal market yet. You think the field treats hiring as a posting problem. Is that right?';
const ask = 'Foundation package gets your market, your point of view, and your message clear. It starts at $1,200. Want to get started?';

function discovered() {
  return [
    at(60, 'You', 'What brought you here today?'),
    at(80, 'Call audio', 'Things are just kind of busy.'),
    at(180, 'You', 'Tell me a bit more.'),
    at(200, 'Call audio', 'We have been doing the same thing for years.'),
    at(240, 'You', 'What does that look like?'),
    at(270, 'Call audio', 'Mostly referrals and a lot of guessing.'),
    at(490, 'Call audio', goal),
    at(550, 'Call audio', blocker),
    at(600, 'Call audio', stand),
  ];
}

test('discovery coaching keeps the editable lines and slots', () => {
  assert.match(sections['loop-0'], /\[goal\]/);
  assert.match(sections['hypothetical'], /\[reason\]/);
  assert.match(sections['ask-outcome'], /\[price\]/);
  assert.equal(sections['stop-talking'], 'Now stop talking.');
  assert.doesNotMatch(sections['ask-outcome'], /Recap|logo|pages/);
  for (const key of ['loop-0', 'book-next', 'ask-outcome', 'vague-more', 'stop-talking']) {
    assert.doesNotMatch(sections[key], /—|reskin|stand out|let me know|WordPress|guest spot|Lives/i, key);
  }
});

test('offer choice follows the prospect goal and blocker', () => {
  assert.equal(matchOffer("I don't know my ideal market"), 'foundation');
  assert.equal(matchOffer("I don't know my ideal market and I want a full brand and a site"), 'foundation');
  assert.equal(matchOffer('We are ready for a full brand and a site'), 'full-engagement');
  assert.equal(matchOffer('Could we start with a quick diagnostic?'), 'audit');
  assert.equal(matchOffer('I want a new website'), 'website');
});

test('a discovery call cues the approved move at each stage', () => {
  const ordinary = hear([
    at(60, 'You', 'What brought you here today?'),
    at(90, 'Call audio', 'I run a hiring practice for founders who are scaling.'),
  ]);
  assert.equal(ordinary.trigger, null);
  assert.equal(ordinary.stage, 'rapport');

  const early = hear([
    at(60, 'You', 'What brought you here today?'),
    at(80, 'Call audio', 'Things are just kind of busy.'),
  ]);
  assert.equal(early.stage, 'rapport');
  assert.equal(early.trigger, 'vague-more');
  assert.equal(early.cue, sections['vague-more']);

  const mid = hear(discovered().slice(0, 6));
  assert.equal(mid.stage, 'discovery');
  assert.equal(mid.trigger, 'missing-goal');
  assert.equal(mid.cue, sections['missing-goal']);

  const afterGoal = hear(discovered().slice(0, 7));
  assert.equal(afterGoal.trigger, 'missing-blocker');
  assert.match(afterGoal.goalPhrase, /being known as the person who helps founders hire without the panic/);

  const afterBlocker = hear(discovered().slice(0, 8));
  assert.equal(afterBlocker.trigger, 'missing-stand');
  assert.equal(afterBlocker.offer, 'foundation');

  const ready = hear(discovered());
  assert.equal(ready.stage, 'playback');
  assert.equal(ready.trigger, 'playback');
  assert.equal(ready.cue, null);
  assert.equal(ready.goal && ready.blocker && ready.stand, true);

  const yes = hear([...discovered(), at(660, 'You', playback), at(680, 'Call audio', 'Yes, exactly.')]);
  assert.equal(yes.stage, 'ask');
  assert.equal(yes.trigger, 'ask');

  const asked = hear([
    ...discovered(), at(660, 'You', playback), at(680, 'Call audio', 'Yes, exactly.'), at(700, 'You', ask),
  ]);
  assert.equal(asked.trigger, 'stop-talking');
  assert.equal(asked.cue, 'Now stop talking.');
});

test('hesitation after the ask cues Loop 0 with their goal, then the rest of the ladder', () => {
  const pitched = [
    ...discovered(),
    at(660, 'You', playback),
    at(680, 'Call audio', 'Yes, exactly.'),
    at(700, 'You', ask),
  ];
  const stall = hear([...pitched, at(730, 'Call audio', 'I need to think about it.')]);
  assert.equal(stall.stage, 'objection');
  assert.equal(stall.trigger, 'loop-0');
  assert.equal(stall.cue, sections['loop-0'].replace('[goal]', stall.goalPhrase));
  assert.match(stall.cue, /^Totally hear you\. Can I ask you something real quick\? Do you think this gets you closer to /);
  assert.match(stall.cue, /without the panic\?$/);

  const husband = hear([
    ...pitched,
    at(740, 'You', stall.cue),
    at(780, 'Call audio', 'I should talk to my husband.'),
  ]);
  assert.equal(husband.trigger, 'loop-1');
  assert.equal(husband.cue, sections['loop-1']);

  const fromMemory = hear([...pitched, at(780, 'Call audio', 'I should talk to my husband.')], 'loop-0');
  assert.equal(fromMemory.trigger, 'loop-1');

  const agreed = hear([
    ...pitched,
    at(740, 'You', stall.cue),
    at(770, 'Call audio', 'Yes, I do.'),
  ]);
  assert.equal(agreed.trigger, 'loop-0-yes');
  assert.equal(agreed.cue, 'Want to get started?');

  const money = 'The money feels like a lot this quarter.';
  const named = hear([
    ...pitched,
    at(740, 'You', stall.cue),
    at(800, 'You', "What's the main thing holding you back?"),
    at(830, 'Call audio', money),
  ], 'loop-1');
  assert.equal(named.trigger, 'reason-close');
  assert.match(named.reasonPhrase, /money feels like a lot/);

  const still = hear([
    ...pitched,
    at(800, 'You', "What's the main thing holding you back?"),
    at(830, 'Call audio', money),
    at(900, 'Call audio', 'I still need to think about it.'),
  ], 'reason-close');
  assert.equal(still.trigger, 'hypothetical');
  assert.match(still.cue, /If the money feels like a lot this quarter weren't an issue, would you do it\?/);

  assert.equal(hear([...pitched, at(910, 'Call audio', 'Maybe later.')], 'hypothetical').trigger, 'zoom-out');
  assert.equal(hear([...pitched, at(920, 'Call audio', 'Maybe later.')], 'zoom-out').trigger, 'scale');
  const done = hear([...pitched, at(930, 'Call audio', 'Maybe later.')], 'scale');
  assert.equal(done.trigger, 'book-next');
  assert.equal(done.stage, 'next-step');
  assert.doesNotMatch(done.cue, /let me know/i);
});

test('three nos or a hard stop book the next call, and a late call still plays back once the three are known', () => {
  const pitched = [
    ...discovered(),
    at(660, 'You', playback),
    at(680, 'Call audio', 'Yes, exactly.'),
    at(700, 'You', ask),
  ];
  const nos = hear([
    ...pitched,
    at(760, 'Call audio', 'No.'),
    at(790, 'Call audio', 'No, I do not think so.'),
    at(820, 'Call audio', 'No thanks.'),
  ]);
  assert.equal(nos.trigger, 'book-next');
  assert.equal(nos.cue, sections['book-next']);

  const leaving = hear([
    at(60, 'You', 'What brought you here today?'),
    at(90, 'Call audio', 'I have a hard stop.'),
  ]);
  assert.equal(leaving.trigger, 'book-next');

  const late = hear([
    ...discovered().slice(0, 6),
    at(46 * 60, 'Call audio', 'We are still circling the same story.'),
  ]);
  assert.equal(late.trigger, 'book-next');

  const lateButReady = hear([...discovered().slice(6), at(46 * 60, 'Call audio', stand)]);
  assert.equal(lateButReady.trigger, 'playback');
});

test('the ask quotes the matched price row and not Foundation package inclusions', () => {
  const foundation = {
    name: 'ops/pricing.md', heading: 'Foundation package',
    body: '| **Foundation package** | from $1,200 | Do not quote inclusions. Includes a logo and 12 pages. |',
  };
  const full = {
    name: 'ops/pricing.md', heading: 'Full engagement',
    body: '| **Full engagement** | $6,000 | Paid in two parts. |',
  };
  const audit = {
    name: 'ops/pricing.md', heading: 'Audit',
    body: '| **Audit** | $300 | A short diagnostic. |',
  };
  const outcome = buildAskCue('foundation', foundation, sections);
  assert.match(outcome, /Foundation package gets your market, your point of view, and your message clear\. It starts at \$1,200\. Want to get started\?/);
  assert.doesNotMatch(outcome, /logo|12 pages/);
  assert.equal(buildAskCue('full-engagement', full, sections), 'Full engagement is $6,000. Want to get started?');
  assert.equal(buildAskCue('audit', audit, sections), 'Audit is $300. Want to get started?');
});
