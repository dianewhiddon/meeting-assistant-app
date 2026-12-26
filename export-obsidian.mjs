import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { folders } from './transcripts.mjs';
import { readContext } from './vault-context.mjs';

const [destination, ...extraNotes] = process.argv.slice(2);
if (!destination || path.extname(destination).toLowerCase() !== '.json' || extraNotes.length > 5) {
  console.error('Usage: node export-obsidian.mjs path-to-export.json [vault-relative-note.md ...]');
  process.exit(1);
}

const { vault } = folders();
const links = extraNotes.map(note => `[[${note.replaceAll('\\', '/')}]]`).join(' ');
const contexts = await Promise.all(['sales', 'program-coaching'].map(profile => readContext(vault, profile, links, 'Prepare Obsidian context')));
const unique = new Map();
for (const list of contexts) {
  for (const { name, heading, body, kind } of list) {
    unique.set(JSON.stringify([name, heading, body]), { name, heading: heading.slice(0, 300), body, kind });
  }
}
const sources = [...unique.values()];
if (!sources.length || sources.length > 1500) throw new Error('The selected notes are empty or produce too many excerpts.');
const output = JSON.stringify({ version: 1, sources });
if (Buffer.byteLength(output, 'utf8') > 2_000_000) throw new Error('The selected notes exceed the context export size limit.');
await writeFile(destination, output, { encoding: 'utf8', flag: 'wx' });
console.log(`Exported ${new Set(sources.map(source => source.name)).size} source notes for private Meeting Assistant use.`);
