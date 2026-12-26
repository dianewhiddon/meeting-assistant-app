const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
const json = value => JSON.parse(new TextDecoder().decode(decode(value)));

export async function verifySignedClaims(token, keyUrl, acceptsClaims, fetchKeys = fetch) {
  if (!token || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[\w-]+$/.test(part))) return null;
  try {
    const [header, payload, signature] = parts;
    const { alg, kid } = json(header);
    const claims = json(payload);
    if (alg !== 'RS256' || typeof kid !== 'string' || !acceptsClaims(claims)) return null;
    const response = await fetchKeys(keyUrl,
      { redirect: 'manual', cf: { cacheEverything: true, cacheTtl: 300 } });
    if (!response.ok) return null;
    const { keys } = await response.json();
    const jwk = keys.find(key => key.kid === kid && key.kty === 'RSA');
    if (!jwk) return null;
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
    const verified = await crypto.subtle.verify(algorithm, key, decode(signature),
      new TextEncoder().encode(`${header}.${payload}`));
    return verified ? claims : null;
  } catch {
    return null;
  }
}

// Access enforces the login prompt at the edge. The Worker independently verifies the assertion.
export async function verifyAccess(request, { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience, ACCESS_EMAIL: email },
  fetchKeys = fetch) {
  if (!issuer || !audience || !email) return null;
  const now = Math.floor(Date.now() / 1000);
  const claims = await verifySignedClaims(request.headers.get('Cf-Access-Jwt-Assertion'),
    new URL('/cdn-cgi/access/certs', issuer), claims => claims.iss === issuer &&
      Array.isArray(claims.aud) && claims.aud.includes(audience) && claims.type === 'app' &&
      claims.email?.toLowerCase() === email.toLowerCase() &&
      Number.isFinite(claims.exp) && claims.exp > now &&
      (claims.nbf === undefined || Number.isFinite(claims.nbf) && claims.nbf <= now), fetchKeys);
  return claims ? claims.email.toLowerCase() : null;
}
