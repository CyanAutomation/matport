import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
} from 'jose';
import { describe, expect, it } from 'vitest';

const issuer = 'http://localhost:9002';
const testUserId = 'synthetic-contract-user';
const issuedAt = Math.floor(Date.now() / 1000);

function tamperEd25519Signature(token: string): string {
  const parts = token.split('.');
  const signature = Buffer.from(parts[2] ?? '', 'base64url');
  if (parts.length !== 3 || signature.length !== 64) throw new Error('Invalid Ed25519 JWT');
  // Change the scalar while preserving the encoded point and JWT structure.
  signature[32] = signature[32]! ^ 0x01;
  return `${parts[0]}.${parts[1]}.${signature.toString('base64url')}`;
}

async function makeTestKey() {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const jwk = {
    ...(await exportJWK(publicKey)),
    alg: 'EdDSA',
    kid: 'matport-contract-test-key',
    use: 'sig',
  };
  return { privateKey, jwks: { keys: [jwk] }, localJwks: createLocalJWKSet({ keys: [jwk] }) };
}

async function makeToken(
  privateKey: CryptoKey,
  options: {
    audience: string;
    subject?: string;
    appUserId?: string;
    scope?: string;
    issuer?: string;
    issuedAt?: number;
    expiresAt?: number;
  },
) {
  const iat = options.issuedAt ?? issuedAt;
  return new SignJWT({
    appUserId: options.appUserId ?? options.subject ?? testUserId,
    ...(options.scope === undefined ? {} : { scope: options.scope }),
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'matport-contract-test-key' })
    .setSubject(options.subject ?? testUserId)
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience)
    .setIssuedAt(iat)
    .setExpirationTime(options.expiresAt ?? iat + 900)
    .sign(privateKey);
}

async function verifyKeikoContract(
  token: string,
  localJwks: ReturnType<typeof createLocalJWKSet>,
  requiredScope: string,
  expectedUserId: string,
) {
  const { payload } = await jwtVerify(token, localJwks, {
    algorithms: ['EdDSA'],
    issuer,
    audience: 'keiko-dojo-api',
    maxTokenAge: '5m',
    clockTolerance: 5,
  });
  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.appUserId !== 'string' ||
    payload.appUserId !== payload.sub
  ) throw new Error('Keiko token identity mismatch');
  if (payload.sub !== expectedUserId) throw new Error('Keiko expected user mismatch');
  if (
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > 300
  ) throw new Error('Keiko token lifetime mismatch');
  const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
  if (!scopes.includes(requiredScope)) throw new Error('Keiko scope mismatch');
  return payload;
}

describe('existing consumer token contracts', () => {
  it('changes exactly one decoded signature byte in the tamper fixture', () => {
    const original = Buffer.alloc(64, 0xff);
    const token = `header.payload.${original.toString('base64url')}`;
    const [header, payload, encoded] = tamperEd25519Signature(token).split('.');
    const changed = Buffer.from(encoded!, 'base64url');
    const expected = Buffer.from(original);
    expected[32] = expected[32]! ^ 0x01;
    expect([header, payload]).toEqual(['header', 'payload']);
    expect(changed).toEqual(expected);
    expect(changed).not.toEqual(original);
  });

  it('keeps MatMetrics and Keiko audiences separate and pins the identity claims', async () => {
    const { privateKey, localJwks } = await makeTestKey();
    const matmetrics = await makeToken(privateKey, {
      audience: 'matmetrics-api',
      expiresAt: issuedAt + 900,
    });
    const verified = await jwtVerify(matmetrics, localJwks, {
      algorithms: ['EdDSA'], issuer, audience: 'matmetrics-api',
    });
    expect(verified.payload.sub).toBe(testUserId);
    expect(verified.payload.appUserId).toBe(testUserId);
    expect(verified.payload.exp! - verified.payload.iat!).toBe(900);
    await expect(jwtVerify(matmetrics, localJwks, {
      algorithms: ['EdDSA'], issuer, audience: 'keiko-dojo-api',
    })).rejects.toThrow();
  });

  it('rejects invalid signatures, issuer and audience mismatches, and expired tokens', async () => {
    const { privateKey, localJwks } = await makeTestKey();
    const token = await makeToken(privateKey, { audience: 'matmetrics-api' });
    const tampered = tamperEd25519Signature(token);
    const verifyMatMetrics = (value: string) => jwtVerify(value, localJwks, {
      algorithms: ['EdDSA'], issuer, audience: 'matmetrics-api',
    });
    await expect(verifyMatMetrics(tampered)).rejects.toMatchObject({
      code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    });
    await expect(jwtVerify(token, localJwks, {
      algorithms: ['EdDSA'], issuer: 'https://wrong-issuer.example', audience: 'matmetrics-api',
    })).rejects.toThrow();
    await expect(jwtVerify(token, localJwks, {
      algorithms: ['EdDSA'], issuer, audience: 'keiko-dojo-api',
    })).rejects.toThrow();
    const expired = await makeToken(privateKey, {
      audience: 'matmetrics-api',
      issuedAt: issuedAt - 1_000,
      expiresAt: issuedAt - 30,
    });
    await expect(verifyMatMetrics(expired)).rejects.toThrow(/exp/i);
  });

  it('pins Keiko EdDSA identity, requested scope, and a maximum five-minute lifetime', async () => {
    const { privateKey, localJwks } = await makeTestKey();
    const token = await makeToken(privateKey, {
      audience: 'keiko-dojo-api',
      scope: 'sessions:read sessions:write',
      expiresAt: issuedAt + 300,
    });
    const payload = await verifyKeikoContract(token, localJwks, 'sessions:write', testUserId);
    expect(payload.sub).toBe(testUserId);
    expect(payload.appUserId).toBe(testUserId);
    expect(payload.exp! - payload.iat!).toBe(300);
    await expect(verifyKeikoContract(token, localJwks, 'backups:write', testUserId))
      .rejects.toThrow('Keiko scope mismatch');
  });

  it('rejects Keiko subject, appUserId, requested-user, and restore-scope mismatches', async () => {
    const { privateKey, localJwks } = await makeTestKey();
    const mismatchedIdentity = await makeToken(privateKey, {
      audience: 'keiko-dojo-api',
      subject: testUserId,
      appUserId: 'different-user',
      scope: 'sessions:read',
      expiresAt: issuedAt + 300,
    });
    await expect(verifyKeikoContract(mismatchedIdentity, localJwks, 'sessions:read', testUserId))
      .rejects.toThrow('Keiko token identity mismatch');

    const token = await makeToken(privateKey, {
      audience: 'keiko-dojo-api',
      scope: 'backups:restore',
      expiresAt: issuedAt + 300,
    });
    await expect(verifyKeikoContract(token, localJwks, 'backups:write', testUserId))
      .rejects.toThrow('Keiko scope mismatch');
    await expect(verifyKeikoContract(token, localJwks, 'backups:restore', 'another-user'))
      .rejects.toThrow('Keiko expected user mismatch');
  });

  it('rejects an expired Keiko token', async () => {
    const { privateKey, localJwks } = await makeTestKey();
    const expired = await makeToken(privateKey, {
      audience: 'keiko-dojo-api',
      scope: 'sessions:read',
      issuedAt: issuedAt - 1_000,
      expiresAt: issuedAt - 30,
    });
    await expect(verifyKeikoContract(expired, localJwks, 'sessions:read', testUserId))
      .rejects.toThrow();
  });
});
