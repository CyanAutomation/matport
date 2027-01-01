import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { startCandidate } from './support/candidate.mjs';
import { createBrowserRouteLifecycle } from './support/browser-route-lifecycle.mjs';
import {
  APP_ORIGIN,
  RP_ID,
  WRONG_RP_ID,
  startAuthPasskeyFixture,
  syntheticEmail,
  syntheticPassword,
} from './auth-passkey-fixture.mjs';

let fixture;
let browser;
let candidate;
let useCandidate = false;
const closeSessions = new Set();
const MATMETRICS_AUTH_CONTROL_PATHS = new Set([
  '/api/auth/__handoff',
  '/api/auth/__handoff/restore',
]);

function isAuthWorkerRequest(pathname) {
  return pathname.startsWith('/api/auth/') && !MATMETRICS_AUTH_CONTROL_PATHS.has(pathname);
}

before(async () => {
  const source = process.env.MATMETRICS_CHECKOUT;
  assert.ok(source, 'MATMETRICS_CHECKOUT is required');
  const git = args => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim();
  assert.equal(git(['rev-parse', 'HEAD']), '45f6df019b3441a4bfb0a237a0fe4e868ccca73d', 'MatMetrics source revision must match the reviewed pin');
  assert.equal(git(['status', '--porcelain', '--untracked-files=normal']), '', 'MatMetrics checkout must be clean');
  fixture = await startAuthPasskeyFixture();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      ...(executablePath ? ['--no-sandbox'] : []),
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-networking',
      '--disable-component-update',
    ],
  });
});

after(async () => {
  try {
    await Promise.all([...closeSessions].map(close => close()));
    assert.deepEqual(fixture?.metrics.localProxyFailures ?? [], [], 'live browser requests reached the local fixture');
  } finally {
    try { await browser?.close(); }
    finally { try { await candidate?.stop(); } finally { await fixture?.stop(); } }
  }
});

async function createBrowserSession() {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const routes = createBrowserRouteLifecycle(context, fixture.metrics.localProxyFailures);
  const close = async () => {
    try { await routes.close(); }
    finally { closeSessions.delete(close); }
  };
  closeSessions.add(close);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  const handleRoute = async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin !== APP_ORIGIN) {
      fixture.metrics.unexpectedBrowserOrigins.push(requestUrl.origin);
      await route.abort('blockedbyclient');
      return;
    }

    const target = useCandidate && isAuthWorkerRequest(requestUrl.pathname) ? candidate.localUrl : fixture.frontendUrl;
    const localUrl = `${target}${requestUrl.pathname}${requestUrl.search}`;
    const headers = await route.request().allHeaders();
    // Chromium attaches Fetch Metadata after Playwright's interception point.
    // Reconstruct it only for a request whose initiating frame and Origin are
    // both the exact fixture origin. The Worker still checks the header.
    const candidateSameOriginAuthRequest = useCandidate && target === candidate.localUrl &&
      (route.request().method() === 'POST' || requestUrl.pathname === '/api/auth/passkey/list-user-passkeys');
    if (candidateSameOriginAuthRequest && !headers['sec-fetch-site']) {
      const frameOrigin = new URL(route.request().frame().url()).origin;
      if (
        frameOrigin !== APP_ORIGIN ||
        (headers.origin !== undefined && headers.origin !== APP_ORIGIN) ||
        (route.request().method() === 'POST' && headers.origin !== APP_ORIGIN)
      ) {
        throw new Error('Cannot preserve same-origin fetch metadata');
      }
      headers['sec-fetch-site'] = 'same-origin';
      fixture.metrics.adaptedFetchMetadata = (fixture.metrics.adaptedFetchMetadata ?? 0) + 1;
    }
    const response = await route.fetch({
      url: localUrl,
      maxRedirects: 0,
      timeout: 10_000,
      headers: { ...headers, 'accept-encoding': 'identity' },
    });

    if (useCandidate && requestUrl.pathname === '/api/auth/passkey/verify-authentication' && response.status() !== 200) {
      const headers = await route.request().allHeaders();
      const body = await response.json().catch(() => ({}));
      const code = typeof body.code === 'string' && /^[A-Z_]+$/.test(body.code) ? body.code : 'unknown';
      fixture.metrics.candidateDiagnostic = `origin=${headers.origin === APP_ORIGIN}, fetch-site=${headers['sec-fetch-site'] ?? 'missing'}, code=${code}`;
    }

    if (requestUrl.pathname.startsWith('/api/auth/')) {
      const key = `${route.request().method()} ${requestUrl.pathname}`;
      fixture.metrics.authStatuses.set(
        key,
        [...(fixture.metrics.authStatuses.get(key) ?? []), response.status()]
      );
    }
    if (route.request().resourceType() === 'document') {
      fixture.metrics.browserResponses.push(`${route.request().method()} ${requestUrl.pathname} ${response.status()}`);
    }
    const location = response.headers()['location'];
    if (location && response.status() >= 300 && response.status() < 400) {
      const target = new URL(location, requestUrl);
      fixture.metrics.redirectTargets.push(`${target.origin}${target.pathname}`);
      if (route.request().resourceType() === 'document') {
        if (target.origin !== APP_ORIGIN) {
          fixture.metrics.wrongOriginRedirects.push(`${target.origin}${target.pathname}`);
          await route.abort('blockedbyclient');
          return;
        }
        const responseHeaders = response.headers();
        delete responseHeaders.location;
        delete responseHeaders['content-length'];
        delete responseHeaders['content-encoding'];
        delete responseHeaders['transfer-encoding'];
        responseHeaders['content-type'] = 'text/html; charset=utf-8';
        fixture.metrics.adaptedRedirectCount += 1;
        const redirectTarget = `${target.pathname}${target.search}${target.hash}`;
        await route.fulfill({
          response,
          status: 200,
          headers: responseHeaders,
          body: `<!doctype html><meta http-equiv="refresh" content="0;url=${redirectTarget.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`,
        });
        return;
      }
    }
    if (requestUrl.pathname.startsWith('/_next/')) {
      fixture.metrics.staticAssetStatuses.push(response.status());
      fixture.metrics.staticAssetTypes.push(
        `${route.request().resourceType()}:${response.headers()['content-type'] ?? 'none'}`
      );
    }
    if (
      requestUrl.pathname === '/api/auth/passkey/generate-register-options' &&
      response.ok()
    ) {
      try {
        const body = await response.json();
        const rpId = body?.rp?.id ?? body?.options?.rp?.id ?? body?.publicKey?.rp?.id;
        if (typeof rpId === 'string') fixture.metrics.registrationRpIds.push(rpId);
      } catch {
        // The browser assertion below still exercises the real ceremony.
      }
    }
    if (requestUrl.pathname.startsWith('/api/auth/') && route.request().method() === 'POST') {
      const headers = await response.headersArray();
      for (const header of headers) {
        if (
          header.name.toLowerCase() === 'set-cookie' &&
          header.value.includes('matport.session_token=')
        ) {
          fixture.metrics.sessionCookie = {
            hostOnly: !/;\s*domain=/i.test(header.value),
            secure: /;\s*secure(?:;|$)/i.test(header.value),
            httpOnly: /;\s*httponly(?:;|$)/i.test(header.value),
            sameSiteLax: /;\s*samesite=lax(?:;|$)/i.test(header.value),
          };
        }
      }
    }

    await route.fulfill({ response });
  };
  await context.route('**/*', (route) => routes.handle(route, handleRoute));

  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    if (url.hostname !== new URL(APP_ORIGIN).hostname || url.port) {
      fixture.metrics.unexpectedBrowserOrigins.push(url.origin);
    }
  });
  page.on('pageerror', (error) => fixture.metrics.clientErrorNames.push(error.name));
  page.on('requestfailed', (request) => {
    fixture.metrics.failedBrowserRequestCount += 1;
    const failedUrl = new URL(request.url());
    fixture.metrics.failedNavigations.push(`${request.resourceType()} ${failedUrl.origin}${safePath(failedUrl.pathname)}`);
  });

  return { context, page, cdp, authenticatorId, close };
}

function safePath(pathname) {
  return pathname.replace(/(\/api\/auth\/reset-password\/)[^/]+/, '$1[redacted]');
}

async function goToApp(page) {
  let response;
  try {
    response = await page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  } catch {
    throw new Error('Could not open the isolated MatMetrics origin');
  }
  const state = await page.evaluate(() => ({ origin: location.origin, secure: isSecureContext }));
  assert.equal(state.origin, APP_ORIGIN, 'browser uses the configured MatMetrics origin');
  assert.equal(state.secure, true, 'configured MatMetrics origin is a secure WebAuthn context');
  await page.locator('button[aria-label="Open account menu"]')
    .waitFor({ state: 'visible', timeout: 15_000 })
    .catch(() => {});
  const ui = await page.evaluate(() => ({
    loading: document.body.innerText.includes('Loading your workspace...'),
    hasMain: Boolean(document.querySelector('main')),
    accountMenuCount: document.querySelectorAll('button[aria-label="Open account menu"]').length,
    readyState: document.readyState,
    scriptCount: document.scripts.length,
    scriptSourceCount: document.querySelectorAll('script[src]').length,
    nextFlight: Array.isArray(window.__next_f),
  }));
  if (ui.accountMenuCount !== 1) {
    const sessionStatuses = (fixture.metrics.authStatuses.get('GET /api/auth/get-session') ?? []).join(',') || 'none';
    const assets = fixture.metrics.staticAssetStatuses.join(',') || 'none';
    const assetTypes = [...new Set(fixture.metrics.staticAssetTypes)].join(',') || 'none';
    const clientErrors = fixture.metrics.clientErrorNames.join(',') || 'none';
    throw new Error(`MatMetrics sign-in UI did not render (HTTP ${response?.status() ?? 'none'}, loading=${ui.loading}, main=${ui.hasMain}, ready=${ui.readyState}, scripts=${ui.scriptCount}/${ui.scriptSourceCount}, flight=${ui.nextFlight}, assets=${assets}, asset-types=${assetTypes}, get-session=${sessionStatuses}, client-errors=${clientErrors}, failed-requests=${fixture.metrics.failedBrowserRequestCount})`);
  }
}

async function openSignIn(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'visible' });
}

async function openSignInMethods(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign-in methods', exact: true }).click();
  await page.getByRole('dialog', { name: 'Sign-in methods' }).waitFor({ state: 'visible' });
}

async function readSession(page) {
  return page.evaluate(async () => {
    try {
      const response = await fetch('/api/auth/get-session', { cache: 'no-store' });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  });
}

async function waitForSession(page, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = await readSession(page);
    if (session?.user?.id && session?.session?.id) return session;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Auth Worker did not return a valid browser session');
}

async function waitForSignedOut(page, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await readSession(page))?.user?.id) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Auth Worker kept a session that should be invalid');
}

async function emailPasswordSignIn(page, email, password) {
  await openSignIn(page);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await waitForSession(page);
}

async function passkeySignIn(page, email) {
  await openSignIn(page);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Use a passkey', exact: true }).click();
  try {
    return await waitForSession(page);
  } catch {
    const statuses = [...fixture.metrics.authStatuses]
      .filter(([key]) => key.includes('passkey') || key.includes('sign-in'))
      .map(([key, values]) => `${key}=${values.join(',')}`)
      .join(';') || 'none';
    throw new Error(`Passkey sign-in did not establish a session (auth=${statuses}, diagnostic=${fixture.metrics.candidateDiagnostic ?? 'none'}, client-errors=${fixture.metrics.clientErrorNames.join(',') || 'none'})`);
  }
}

async function signOutAndAssertInvalidated(page) {
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign Out', exact: true }).click();
  await waitForSignedOut(page);
}

function assertSameAccount(session, accountId, description) {
  assert.ok(session?.user?.id === accountId, description);
}

test('hands a synthetic passkey to real MatPort handlers without exporting the private key', { timeout: 300_000 }, async () => {
  const email = syntheticEmail();
  const password = syntheticPassword();
  const recoveredPassword = syntheticPassword();
  const setup = await createBrowserSession();
  await goToApp(setup.page);
  await openSignIn(setup.page);
  await setup.page.getByRole('button', { name: 'Create account', exact: true }).click();
  await setup.page.getByLabel('Display name').fill('Synthetic Passkey Account');
  await setup.page.getByLabel('Email').fill(email);
  await setup.page.getByLabel('Password').fill(password);
  await setup.page.getByRole('button', { name: 'Create account', exact: true }).click();
  const verificationLink = await fixture.inbox.waitForLink(email, 'verification', 0);
  await setup.page.goto(verificationLink, { waitUntil: 'commit' }).catch(() => { throw new Error('Could not open synthetic verification link'); });
  await goToApp(setup.page);
  await emailPasswordSignIn(setup.page, email, password);
  const accountId = (await waitForSession(setup.page)).user.id;
  await openSignInMethods(setup.page);
  const methods = setup.page.getByRole('dialog', { name: 'Sign-in methods' });
  await methods.getByLabel('Name for the new passkey').fill('Synthetic passkey');
  await methods.getByRole('button', { name: 'Add', exact: true }).click();
  await methods.getByText('Synthetic passkey', { exact: true }).waitFor({ state: 'visible' });
  assert.ok(fixture.metrics.registrationRpIds.every(id => id === RP_ID));
  assert.ok(fixture.metrics.registrationRpIds.length > 0);

  candidate = await startCandidate(fixture);
  await candidate.seed(email, accountId);
  await setup.context.clearCookies();
  useCandidate = true;
  await setup.page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  assert.equal((await readSession(setup.page))?.user?.id ?? null, null, 'MatPort begins without a MatMetrics session');
  fixture.metrics.sessionCookie = null;
  const signedIn = await passkeySignIn(setup.page, email);
  assertSameAccount(signedIn, accountId, 'the original authenticator signs into the same canonical identity');
  assert.deepEqual(fixture.metrics.sessionCookie, { hostOnly: true, secure: true, httpOnly: true, sameSiteLax: true });
  const sessionCookie = (await setup.context.cookies(APP_ORIGIN)).find(item => item.name.endsWith('matport.session_token'));
  assert.ok(sessionCookie, 'MatPort issued a browser session cookie');
  await signOutAndAssertInvalidated(setup.page);
  const oldSession = await fetch(`${candidate.localUrl}/api/auth/get-session`, {
    headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
  });
  assert.ok(!(await oldSession.json())?.user?.id, 'sign-out revokes the prior server session');
  await passkeySignIn(setup.page, email);

  const secondCredential = await createBrowserSession();
  await goToApp(secondCredential.page);
  const ownerCookies = await setup.context.cookies(APP_ORIGIN);
  assert.ok(ownerCookies.some(cookie => cookie.name.endsWith('matport.session_token')));
  await secondCredential.context.addCookies(ownerCookies);
  await secondCredential.page.reload({ waitUntil: 'domcontentloaded' });
  assertSameAccount(
    await waitForSession(secondCredential.page),
    accountId,
    'the authenticated owner session is scoped to the migrated canonical account',
  );

  await openSignInMethods(secondCredential.page);
  const secondMethods = secondCredential.page.getByRole('dialog', { name: 'Sign-in methods' });
  await secondMethods.getByLabel('Name for the new passkey').fill('MatPort spare passkey');
  await secondMethods.getByRole('button', { name: 'Add', exact: true }).click();
  await secondMethods.getByText('MatPort spare passkey', { exact: true }).waitFor({ state: 'visible' });
  assert.ok(fixture.metrics.registrationRpIds.every(id => id === RP_ID));

  await setup.context.clearCookies();
  await secondCredential.context.clearCookies();
  await setup.page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  assertSameAccount(
    await passkeySignIn(setup.page, email),
    accountId,
    'the original credential signs in independently under the canonical identity',
  );
  await signOutAndAssertInvalidated(setup.page);
  await secondCredential.page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  assertSameAccount(
    await passkeySignIn(secondCredential.page, email),
    accountId,
    'the newly enrolled credential signs in independently under the canonical identity',
  );

  const credentialInventory = await secondCredential.page.evaluate(async () => {
    const response = await fetch('/api/auth/passkey/list-user-passkeys', { cache: 'no-store' });
    return { status: response.status, passkeys: await response.json() };
  });
  assert.equal(credentialInventory.status, 200);
  assert.equal(credentialInventory.passkeys.length, 2);
  const spareCredential = credentialInventory.passkeys.find(
    passkey => passkey.name === 'MatPort spare passkey',
  );
  const originalCredential = credentialInventory.passkeys.find(
    passkey => passkey.name === 'Synthetic passkey',
  );
  assert.ok(spareCredential?.id);
  assert.ok(originalCredential?.id);

  const spareDeletion = await secondCredential.page.evaluate(async id => {
    const response = await fetch('/api/auth/passkey/delete-passkey', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    return { status: response.status, body: await response.json() };
  }, spareCredential.id);
  assert.equal(spareDeletion.status, 200);
  assert.deepEqual(spareDeletion.body, { status: true });

  const finalDeletion = await secondCredential.page.evaluate(async id => {
    const response = await fetch('/api/auth/passkey/delete-passkey', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    return { status: response.status, body: await response.json() };
  }, originalCredential.id);
  assert.equal(finalDeletion.status, 409);
  assert.equal(finalDeletion.body.code, 'LAST_PASSKEY_REQUIRED');
  const remainingCredentials = await secondCredential.page.evaluate(async () => {
    const response = await fetch('/api/auth/passkey/list-user-passkeys', { cache: 'no-store' });
    return response.json();
  });
  assert.equal(remainingCredentials.length, 1);
  assert.equal(remainingCredentials[0].id, originalCredential.id);
  await signOutAndAssertInvalidated(secondCredential.page);

  await setup.page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  assertSameAccount(
    await passkeySignIn(setup.page, email),
    accountId,
    'the remaining original credential still signs in after spare-key removal',
  );

  const emailCount = fixture.inbox.messages.length;
  await openSignInMethods(setup.page);
  await setup.page.getByRole('dialog', { name: 'Sign-in methods' }).getByRole('button', { name: 'Email password link', exact: true }).click();
  const resetLink = await fixture.inbox.waitForLink(email, 'password-reset', emailCount);
  const recovery = await createBrowserSession();
  await recovery.page.goto(resetLink, { waitUntil: 'domcontentloaded' }).catch(() => { throw new Error('Could not open synthetic recovery link'); });
  await recovery.page.getByRole('heading', { name: 'Set a new password' }).waitFor({ state: 'visible' });
  await recovery.page.getByLabel('New password').fill(recoveredPassword);
  await recovery.page.getByLabel('Confirm password').fill(recoveredPassword);
  await recovery.page.getByRole('button', { name: 'Update password', exact: true }).click();
  await recovery.page.getByText('Password updated', { exact: true }).waitFor({ state: 'visible' });
  await waitForSignedOut(setup.page);
  await setup.page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
  assertSameAccount(await passkeySignIn(setup.page, email), accountId, 'the original passkey remains usable after recovery');
  await signOutAndAssertInvalidated(setup.page);
  assert.equal((await (await fetch(`${candidate.localUrl}/__test/outbound`)).json()).rejectedOutbound, 0);
  assert.equal((await (await fetch(`${fixture.authWorkerUrl}/__test/outbound`)).json()).rejectedOutbound, 0);
  assert.equal(fixture.metrics.unexpectedBrowserOrigins.length, 0);
  assert.equal(fixture.metrics.wrongOriginRedirects.length, 0);
  assert.equal(fixture.inbox.unexpectedRequests(), 0);
  assert.ok(fixture.metrics.adaptedFetchMetadata > 0, 'the local proxy recorded its Fetch Metadata adaptation');
  await recovery.close();
  await secondCredential.close();
  await setup.close();
});

test('isolated candidate rejects incorrect origins and Chromium rejects an incorrect RP', { timeout: 60_000 }, async () => {
  assert.ok(candidate, 'candidate was started by the handoff');
  for (const headers of [
    { origin: 'https://untrusted.example.test', 'sec-fetch-site': 'same-origin' },
    { origin: APP_ORIGIN, 'sec-fetch-site': 'cross-site' },
    { origin: APP_ORIGIN },
  ]) {
    const response = await fetch(`${candidate.localUrl}/api/auth/passkey/verify-authentication`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 403, 'candidate rejects the mismatched request metadata');
  }
  const session = await createBrowserSession();
  await goToApp(session.page);
  const result = await session.page.evaluate(async (wrongRpId) => {
    try {
      await navigator.credentials.create({ publicKey: {
        challenge: new Uint8Array(32).fill(7),
        rp: { id: wrongRpId, name: 'RP mismatch fixture' },
        user: { id: new Uint8Array([1, 2, 3, 4]), name: 'rp@example.test', displayName: 'RP canary' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }], timeout: 5_000,
      } });
      return 'accepted';
    } catch (error) { return error instanceof DOMException ? error.name : 'unexpected-error'; }
  }, WRONG_RP_ID);
  assert.equal(result, 'SecurityError');
  await session.close();
});
