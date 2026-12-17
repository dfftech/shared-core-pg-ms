// request-timeout.ts
// Long requests (a migration run, the first clone of the repo) need more than Bun's default 10 second idle timeout.
// Call keepRequestOpen(context) first in the handler of such a route.

/** What keepRequestOpen needs from the Elysia handler context. */
export type ServerRequest = {
  request: Request;
  server: { timeout(request: Request, seconds: number): void } | null;
};

/** Bun's longest idle timeout, in seconds. */
export const LONG_REQUEST_TIMEOUT_SEC = 255;

/** Lets this request stay idle up to 255 seconds instead of Bun's default 10. */
export function keepRequestOpen(context: ServerRequest): void {
  const server = context.server;
  if (server === null) {
    return;
  }
  server.timeout(context.request, LONG_REQUEST_TIMEOUT_SEC);
}
