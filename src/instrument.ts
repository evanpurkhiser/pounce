import {httpClientIntegration, init} from '@sentry/react';

const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();

if (dsn) {
  init({
    dsn,
    environment: import.meta.env.MODE,
    integrations: [httpClientIntegration()],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    tracesSampleRate: 1,
    tracePropagationTargets: [],
  });
}
