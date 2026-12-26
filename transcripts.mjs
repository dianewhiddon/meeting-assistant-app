import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Transcripts live in the vault, so they sync to your other computer and can be linked as notes.
export function folders(config = process.env) {
  const project = fileURLToPath(new URL('.', import.meta.url));
  // By default, notes are read from a local vault folder and transcripts are saved in sessions, both inside the app folder.
  const vault = config.MEETING_ASSISTANT_VAULT ?? path.join(project, 'vault');
  return { vault, directory: config.MEETING_ASSISTANT_SESSIONS ?? path.join(project, 'sessions') };
}

const journalFolder = 'journals';

function noteName(title, date) {
  const two = number => String(number).padStart(2, '0');
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
  const safe = title.replace(/[<>:"/\\|?*#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return `${day} ${two(date.getHours())}${two(date.getMinutes())} ${safe || 'Meeting notes'}`;
}

// Claims an unused name by creating its journal, so two sessions in one minute never share a file.
export async function openJournal(directory, header) {
  const name = noteName(header.title, new Date(header.startedAt));
  const journals = path.join(directory, journalFolder);
  await mkdir(journals, { recursive: true });
  for (let copy = 1; ; copy++) {
    const unique = copy === 1 ? name : `${name} (${copy})`;
    const journal = path.join(journals, `${unique}.jsonl`);
    const note = path.join(directory, `${unique}.md`);
    if (existsSync(note)) continue;
    try {
      await appendFile(journal, JSON.stringify({ ...header, computer: os.hostname() }) + '\n', { encoding: 'utf8', flag: 'wx' });
      return { journal, note };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

export function timestamp(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function markdown(session) {
  const result = [`# ${session.title}`, '', `Started ${session.startedAt}`, '', '## Transcript', ''];
  const highlights = [];
  for (const event of [...session.events].sort((a, b) => a.seconds - b.seconds)) {
    const time = timestamp(event.seconds);
    if (event.kind === 'speech') result.push(`**[${time}] ${event.speaker}**\n\n${event.text}\n`);
    if (event.kind === 'cue') result.push(`**[${time}] Live cue:** ${event.text}\n`);
    if (event.kind === 'gap') result.push(`**[${time}] Capture gap:** ${event.text}\n`);
    if (event.kind === 'state') result.push(`**[${time}] ${event.text}**\n`);
    if (event.kind === 'mark' || event.kind === 'highlight') highlights.push(`- **${time}** ${event.text}`);
  }
  result.push('', '## Highlights and bookmarks', '', ...highlights);
  return result.join('\n') + '\n';
}

// A session whose app closed before End has a journal and no note. Write the note from the journal.
// Journals can sync between computers, so one from elsewhere may still be running there: leave it alone.
export async function recover(directory) {
  const list = folder => readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const notes = new Set(await list(directory));
  const recovered = [];
  for (const file of await list(path.join(directory, journalFolder))) {
    const note = file.replace(/\.jsonl$/, '.md');
    if (note === file || notes.has(note)) continue;
    try {
      const lines = (await readFile(path.join(directory, journalFolder, file), 'utf8')).trimEnd().split('\n');
      const entries = [];
      for (const [index, line] of lines.entries()) {
        try { entries.push(JSON.parse(line)); }
        catch (error) {
          if (index !== lines.length - 1) throw error; // Only the last line can be cut off mid-write.
        }
      }
      const [metadata, ...events] = entries;
      if (metadata?.kind !== 'session' || metadata.computer !== os.hostname() || !events.length) continue;
      await writeFile(path.join(directory, note), markdown({ ...metadata, events }), { flag: 'wx' });
      recovered.push(note);
    } catch (error) { console.error(`Could not recover ${file}: ${error.message}`); }
  }
  return recovered;
}
