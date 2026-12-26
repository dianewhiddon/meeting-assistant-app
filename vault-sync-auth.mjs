import { verifySignedClaims } from './cloud-access.mjs';

const defaultIssuer = 'https://token.actions.githubusercontent.com';
const positiveInteger = value => /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));

export async function verifyVaultSync(request, issuer = defaultIssuer, env = {}) {
  // Set these for your own private vault repository. The defaults are placeholders.
  const repository = env.VAULT_REPOSITORY || 'your-account/your-vault';
  const workflow = repository + '/.github/workflows/' + (env.VAULT_SYNC_WORKFLOW || 'sync-notes.yml') + '@refs/heads/main';
  const audience = env.VAULT_SYNC_AUDIENCE || 'meeting-assistant-obsidian-sync';
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const now = Math.floor(Date.now() / 1000);
  const claims = await verifySignedClaims(authorization.slice(7), new URL('/.well-known/jwks', issuer), claims =>
    claims.iss === issuer && claims.aud === audience && claims.repository === repository &&
    (!env.VAULT_REPOSITORY_ID || claims.repository_id === env.VAULT_REPOSITORY_ID) &&
    (!env.VAULT_REPOSITORY_OWNER_ID || claims.repository_owner_id === env.VAULT_REPOSITORY_OWNER_ID) &&
    claims.ref === 'refs/heads/main' && claims.workflow_ref === workflow && claims.repository_visibility === 'private' &&
    ['push', 'workflow_dispatch'].includes(claims.event_name) &&
    /^[a-f0-9]{40}$/.test(claims.sha) && positiveInteger(claims.run_number) && positiveInteger(claims.run_attempt) &&
    Number.isFinite(claims.exp) && claims.exp > now &&
    Number.isFinite(claims.nbf) && claims.nbf <= now + 30 &&
    Number.isFinite(claims.iat) && claims.iat <= now + 30);
  return claims && { commit: claims.sha, run: Number(claims.run_number), attempt: Number(claims.run_attempt) };
}
