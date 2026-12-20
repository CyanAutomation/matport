// Test-only wrapper around the real MatPort handler. Never included in a deployment.
import { env } from 'cloudflare:workers';
import { createWorker, type AuthEnvironment } from '../src/index';

const outboundFetch = globalThis.fetch.bind(globalThis);
let rejectedOutbound = 0;
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  if (url !== env.TEST_INBOX_URL || method.toUpperCase() !== 'POST') {
    rejectedOutbound++;
    return Promise.reject(new Error('Unexpected outbound request blocked'));
  }
  return outboundFetch(input, init);
};

const worker = createWorker(env as unknown as AuthEnvironment, {
  async send(message) {
    const authLink = new URL(message.url);
    const configuredAuthOrigin = new URL(env.AUTH_PUBLIC_URL as string);
    const frontendOrigin = new URL(env.AUTH_FRONTEND_ORIGIN as string);
    if (authLink.origin !== configuredAuthOrigin.origin) {
      throw new Error('The local fake inbox received an unexpected auth link origin');
    }
    const browserLink = new URL(frontendOrigin.origin);
    browserLink.pathname = authLink.pathname;
    browserLink.search = authLink.search;
    browserLink.hash = authLink.hash;
    const response = await fetch(env.TEST_INBOX_URL as string, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: message.to, subject: 'Set or reset your password', text: browserLink.href }),
    });
    if (!response.ok) throw new Error('Local fake inbox failed');
  },
});

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === '/__test/outbound' && request.method === 'GET') {
      return Response.json({ rejectedOutbound });
    }
    if (url.pathname === '/__test/seed' && request.method === 'POST') {
      if (
        typeof env.TEST_SEED_TOKEN !== 'string' ||
        request.headers.get('Authorization') !== `Bearer ${env.TEST_SEED_TOKEN}`
      ) {
        return new Response(null, { status: 401 });
      }
      const body = await request.json() as { user: Record<string, unknown>; passkey: Record<string, unknown> };
      const u = body.user;
      const p = body.passkey;
      if (typeof u.email !== 'string' || !u.email.endsWith('@example.test') || u.emailVerified !== 1 || p.userId !== u.id) {
        return new Response(null, { status: 400 });
      }
      await env.DB.batch([
        env.DB.prepare('INSERT INTO user (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)')
          .bind(u.id, u.name, u.email, u.emailVerified, u.image, u.createdAt, u.updatedAt),
        env.DB.prepare('INSERT INTO passkey (id,name,publicKey,userId,credentialID,counter,deviceType,backedUp,transports,createdAt,aaguid) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .bind(p.id, p.name, p.publicKey, p.userId, p.credentialID, p.counter, p.deviceType, p.backedUp, p.transports, p.createdAt, p.aaguid),
      ]);
      return new Response(null, { status: 204 });
    }
    return worker.fetch(request);
  },
};
