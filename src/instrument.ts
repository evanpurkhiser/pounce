import {init, type Event} from '@sentry/react';

const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();

function removeRequest<T extends Event>(event: T): T {
  // OAuth callback URLs can contain credentials.
  delete event.request;
  return event;
}

if (dsn) {
  init({
    dsn,
    environment: import.meta.env.MODE,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    tracesSampleRate: 0.1,
    tracePropagationTargets: [],
    beforeSend: removeRequest,
    beforeSendTransaction: removeRequest,
  });
}
