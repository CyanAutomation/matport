import { createWorker, type AuthEnvironment } from '../src/index';

const testEmail = 'passkey-rehearsal@example.test';
const emailEndpoints = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
  '/api/auth/request-password-reset',
  '/api/auth/send-verification-email',
]);

export default {
  async fetch(request: Request, workerEnv: AuthEnvironment) {
    if (request.method === 'POST' && emailEndpoints.has(new URL(request.url).pathname)) {
      try {
        const body = await request.clone().json() as { email?: unknown };
        if (body.email !== testEmail) return new Response(null, { status: 403 });
      } catch {
        return new Response(null, { status: 400 });
      }
    }
    const worker = createWorker(workerEnv, {
      async send({ to }) {
        if (to !== testEmail) throw new Error('Rehearsal email is restricted to the synthetic address');
        // This test-only adapter accepts but never sends or records email.
      },
    });
    return worker.fetch(request);
  },
};
