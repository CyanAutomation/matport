const PAGE_CLOSE_REASON = 'Passkey fixture page teardown';

export function createBrowserRouteLifecycle(context, localProxyFailures) {
  let closing = false;
  let closePromise;
  return {
    async handle(route, handler) {
      try {
        await handler(route);
      } catch (error) {
        // A genuine proxy failure is still a test failure during teardown.
        // Ignore only Playwright's target-closed error or our explicit close reason.
        const expectedPageClose = closing && (
          error?.name === 'TargetClosedError' ||
          error?.message?.includes(PAGE_CLOSE_REASON)
        );
        if (!expectedPageClose) {
          const request = route.request();
          const path = new URL(request.url()).pathname.replace(/(\/api\/auth\/reset-password\/)[^/]+/, '$1[redacted]');
          const failure = error?.message === 'Cannot preserve same-origin fetch metadata'
            ? 'metadata-origin-check-failed'
            : error?.name === 'TargetClosedError'
              ? 'target-closed'
              : 'unexpected-proxy-error';
          localProxyFailures.push(`${request.method()} ${path} (${failure})`);
        }
        await route.abort('failed').catch(() => {});
      }
    },
    close() {
      if (!closePromise) {
        closing = true;
        closePromise = (async () => {
          try {
            // Keep the origin guard installed until no pages can issue requests.
            // The context and its request client stay alive until handlers settle.
            await Promise.all(context.pages().map(page => page.close({ reason: PAGE_CLOSE_REASON })));
            await context.unrouteAll({ behavior: 'wait' });
          } finally {
            await context.close();
          }
        })();
      }
      return closePromise;
    },
  };
}
