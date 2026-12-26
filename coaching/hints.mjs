const HINT_ITEMS = [
  'Meeting Assistant',
  'Discovery call',
  'Coaching call',
  'General meeting',
  'Program coaching',
  'Obsidian',
];

// gpt-4o-mini-transcribe echoes this vocabulary list into the transcript, especially on
// the user's own mic. Strip ordered runs of the list without
// removing a single real mention such as "the discovery call".
export function stripTranscriptHints(text) {
  if (typeof text !== 'string') return '';
  const escaped = HINT_ITEMS.map(item => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  let result = text;
  for (let length = escaped.length; length >= 3; length--) {
    for (let start = 0; start + length <= escaped.length; start++) {
      const run = escaped.slice(start, start + length).join(',\\s*');
      result = result.replace(new RegExp(`\\b${run}\\b\\.?`, 'gi'), ' ');
    }
  }
  result = result.replace(/\s+/g, ' ').trim().replace(/^(?:[.,;]\s*)+/, '').replace(/\s+([,.;!?])/g, '$1').trim();
  return /[a-z0-9]/i.test(result) ? result : '';
}

export const transcriptHint = HINT_ITEMS.join(', ');
