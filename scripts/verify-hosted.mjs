import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unstable_dev } from 'wrangler';
const origin = 'http://meetings.example.com';
const email = 'owner@example.org';
const audience = 'local-meeting-assistant';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256' };
const jwks = createServer((_, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk] })));
await new Promise(resolve => jwks.listen(0, '127.0.0.1', resolve));
const issuer = 'http://127.0.0.1:' + jwks.address().port;
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
const token = overrides => {
  const data = { iss: issuer, aud: [audience], exp: Math.floor(Date.now() / 1000) + 300, email, type: 'app', ...overrides };
  const prefix = encode({ alg: 'RS256', kid: 'test-key' }) + '.' + encode(data);
  return prefix + '.' + sign('RSA-SHA256', Buffer.from(prefix), privateKey).toString('base64url');
};
const firstCommit = 'a'.repeat(40);
const secondCommit = 'b'.repeat(40);
const vaultToken = overrides => token({
  aud: 'meeting-assistant-obsidian-sync', repository: 'your-account/your-vault', repository_visibility: 'private', repository_id: '1001', repository_owner_id: '2002',
  ref: 'refs/heads/main',
  workflow_ref: 'your-account/your-vault/.github/workflows/sync-notes.yml@refs/heads/main',
  event_name: 'push', sha: firstCommit, run_number: '12', run_attempt: '1',
  nbf: Math.floor(Date.now() / 1000) - 1, iat: Math.floor(Date.now() / 1000) - 1, ...overrides,
});
const syncPayload = (source, commit = firstCommit) => {
  const sources = [source];
  return { version: 1, sources, commit, digest: createHash('sha256').update(JSON.stringify(sources)).digest('hex') };
};
const testRoot = await mkdtemp(path.join(tmpdir(), 'meeting-worker-test-'));
const settings = {
  config: './wrangler.jsonc', var: ['APP_ORIGIN:' + origin, 'ACCESS_ISSUER:' + issuer, 'ACCESS_AUDIENCE:' + audience,
    'ACCESS_EMAIL:' + email, 'VAULT_SYNC_ORIGIN:' + origin, 'VAULT_SYNC_ISSUER:' + issuer, 'VAULT_REPOSITORY_ID:1001', 'VAULT_REPOSITORY_OWNER_ID:2002'],
  port: 0, persistTo: testRoot,
  logLevel: 'error', experimental: { disableExperimentalWarning: true },
};
let worker;
const owner = randomUUID();
const call = async (route, { data, auth = token(), status = 200, sourceOrigin = origin, vaultAuth } = {}) => {
  const res = await worker.fetch(origin + route, {
    method: data === undefined ? 'GET' : 'POST',
    body: data === undefined ? undefined : JSON.stringify(data),
    headers: { Origin: sourceOrigin, 'X-Assistant-Browser': owner, 'Cf-Access-Jwt-Assertion': auth, 'Content-Type': 'application/json',
      ...(vaultAuth ? { Authorization: 'Bearer ' + vaultAuth } : {}) },
  });
  const content = await res.text();
  assert.equal(res.status, status, route + ' ' + content.slice(0, 350));
  return content;
};
try {
  worker = await unstable_dev('worker.mjs', settings);
  await call('/', { status: 403, auth: '' });
  await call('/api/status', { status: 403, auth: token().split('.').slice(0, 2).concat('AAAA').join('.') });
  await call('/api/status', { status: 403, auth: token({ email: 'other@example.org' }) });
  await call('/api/status', { status: 403, auth: token({ aud: ['wrong'] }) });
  assert.match(await call('/'), /Turn on coaching/);
  assert.equal(JSON.parse(await call('/api/status')).hosted, true);
  const context = { version: 1, sources: [{ name: 'canon/brand.md', heading: 'What we do', body: 'Synthetic private context for a release check.', kind: 'canon' }] };
  await call('/api/obsidian', { data: context, status: 403, sourceOrigin: 'https://unrelated.example' });
  assert.equal(JSON.parse(await call('/api/obsidian', { data: context })).notes, 1);
  const syncRoute = '/api/obsidian-sync';
  const firstPayload = syncPayload(context.sources[0]);
  await call(syncRoute, { data: firstPayload, status: 401 });
  await call(syncRoute, { data: firstPayload, vaultAuth: vaultToken({ repository_id: '77' }), status: 401 });
  await call(syncRoute, { data: firstPayload, vaultAuth: vaultToken({ ref: 'refs/heads/draft' }), status: 401 });
  await call(syncRoute, { data: { ...firstPayload, commit: secondCommit }, vaultAuth: vaultToken(), status: 400 });
  await call(syncRoute, { data: { ...firstPayload, digest: '0'.repeat(64) }, vaultAuth: vaultToken(), status: 400 });
  const initialSync = JSON.parse(await call(syncRoute, { data: firstPayload, vaultAuth: vaultToken() })).receipt;
  assert.deepEqual(JSON.parse(await call(syncRoute, { data: firstPayload, vaultAuth: vaultToken() })).receipt, initialSync);
  const updated = syncPayload({ ...context.sources[0], body: 'This synthetic excerpt changed in the next vault revision.' }, secondCommit);
  const newerToken = vaultToken({ sha: secondCommit, run_number: '13' });
  const updatedSync = JSON.parse(await call(syncRoute, { data: updated, vaultAuth: newerToken })).receipt;
  assert.equal(updatedSync.digest, updated.digest);
  assert.equal(updatedSync.commitSha, secondCommit);
  await call(syncRoute, { data: firstPayload, vaultAuth: vaultToken(), status: 409 });
  const { id } = JSON.parse(await call('/api/session', { data: { profile: 'general', retain: true, demo: true } }));
  const route = '/api/session/' + id;
  await call(route + '/entry', { data: { kind: 'speech', text: 'Saved before a runtime restart.' } });
  assert.deepEqual(JSON.parse(await call(route + '/ask', { data: { automatic: true } })), {});
  await call(route + '/coaching', { data: { enabled: true } });
  assert.match(await call(route + '/ask', { data: { automatic: true } }), /Demo cue/);
  await worker.stop();
  worker = await unstable_dev('worker.mjs', settings);
  assert.equal(JSON.parse(await call('/api/status')).contextReady, true);
  assert.deepEqual(JSON.parse(await call(syncRoute, { vaultAuth: newerToken })).receipt, updatedSync);
  assert.match(await call('/api/saved/' + id + '/export'), /Saved before a runtime restart/);
  await call(route + '/coaching', { data: { enabled: false } });
  await call(route + '/stop', { data: {} });
  assert.match(await call(route + '/export'), /Saved before a runtime restart/);
  console.log('Hosted auth, signed Obsidian sync and ordering, coaching, transcript export, and restart recovery passed.');
} finally {
  await worker?.stop();
  await new Promise(resolve => jwks.close(resolve));
  if (path.dirname(path.resolve(testRoot)) === path.resolve(tmpdir()) && path.basename(testRoot).startsWith('meeting-worker-test-')) {
    await rm(testRoot, { recursive: true, force: true });
  }
}

