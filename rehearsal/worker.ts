import { env } from 'cloudflare:workers';
import { createWorker, type AuthEnvironment } from '../src/index';

const testEmail = 'passkey-rehearsal@example.test';
const emailEndpoints = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
  '/api/auth/request-password-reset',
  '/api/auth/send-verification-email',
]);

const worker = createWorker(env as unknown as AuthEnvironment, {
  async send({ to }) {
    if (to !== testEmail) throw new Error('Rehearsal email is restricted to the synthetic address');
    // This test-only adapter accepts but never sends or records email.
  },
});

export default {
  async fetch(request: Request) {
    if (request.method === 'POST' && emailEndpoints.has(new URL(request.url).pathname)) {
      try {
        const body = await request.clone().json() as { email?: unknown };
        if (body.email !== testEmail) return new Response(null, { status: 403 });
      } catch {
        return new Response(null, { status: 400 });
      }
    }
    return worker.fetch(request);
  },
};
