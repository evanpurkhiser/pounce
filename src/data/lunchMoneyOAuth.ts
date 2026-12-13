import {LunchMoneyClient} from '@lunch-money/lunch-money-js-v2';
import {logger} from '@sentry/react';
import * as oauth from 'oauth4webapi';
import * as z from 'zod/mini';

const issuer = new URL('https://api-alpha.lunchmoney.dev');

/**
 * Base URL for Lunch Money API requests made with an alpha OAuth token.
 */
export const alphaApi = new URL('/v2', issuer).href;

const client: oauth.Client = {
  client_id: import.meta.env.VITE_LUNCH_MONEY_ALPHA_CLIENT_ID,
};

const clientAuth = oauth.None();
const expiryBuffer = 30_000;
const requestTimeout = 15_000;
const attemptKey = 'pounce.lunchMoneyOAuthAttempt';
const connectionKey = `pounce.lunchMoneyOAuthConnection.${client.client_id}`;
const redirectUri = () => new URL('/', location.origin).href;

const authorizationAttempt = z.tuple([z.string(), z.string()]);

const budgetIdentity = z.object({
  id: z.int(),
  account_id: z.int(),
  budget_name: z.string().check(z.trim(), z.minLength(1)),
});

const userIdentity = z.pick(budgetIdentity, {id: true});

const storedConnection = z.object({
  id: z.string().check(z.minLength(1)),
  accessToken: z.string().check(z.minLength(1)),
  refreshToken: z.string().check(z.minLength(1)),
  refreshAt: z.number(),
  userId: z.optional(z.int()),
  budgetName: z.string().check(z.minLength(1)),
});

const interruptedRefresh = z.object({refreshing: z.literal(true), id: z.string()});
const connectionRecord = z.union([storedConnection, interruptedRefresh]);

export type OAuthConnection = z.infer<typeof storedConnection>;

export class OAuthConnectionError extends Error {}

export class OAuthReconnectError extends OAuthConnectionError {
  constructor() {
    super('The Lunch Money connection ended. Connect again to continue.');
  }
}

function readConnection() {
  try {
    return z.safeParse(
      connectionRecord,
      JSON.parse(localStorage.getItem(connectionKey) ?? 'null'),
    ).data;
  } catch {
    // Treat unavailable storage and malformed records as missing connections.
  }
}

function refreshLocks() {
  if (!navigator.locks) {
    throw new OAuthConnectionError(
      'Connecting to Lunch Money requires a secure browser context with Web Locks support.',
    );
  }

  return navigator.locks;
}

function withConnectionLock<T>(operation: () => Promise<T> | T) {
  return refreshLocks().request(connectionKey, operation);
}

export function restoreOAuthConnection() {
  if (!navigator.locks) {
    return;
  }

  return withConnectionLock(() => {
    const connection = readConnection();
    if (connection && 'refreshing' in connection) {
      localStorage.removeItem(connectionKey);
      throw new OAuthReconnectError();
    }

    return connection;
  });
}

/**
 * A rotation keeps the connection ID. A disconnect or new authorization retires it.
 */
export function watchOAuthConnection(
  connection: OAuthConnection,
  onDisconnect: () => void,
) {
  function check() {
    if (readConnection()?.id !== connection.id) {
      onDisconnect();
    }
  }

  function storageChanged(event: StorageEvent) {
    if (event.key === connectionKey || event.key === null) {
      check();
    }
  }

  window.addEventListener('storage', storageChanged);
  check();
  return () => window.removeEventListener('storage', storageChanged);
}

function accessTokenFor(connection: OAuthConnection, rejectedToken?: string) {
  return withConnectionLock(() => {
    const stored = readConnection();
    if (stored?.id !== connection.id) {
      throw new OAuthReconnectError();
    }

    if ('refreshing' in stored) {
      localStorage.removeItem(connectionKey);
      throw new OAuthReconnectError();
    }

    if (stored.accessToken !== rejectedToken && stored.refreshAt > Date.now()) {
      return stored.accessToken;
    }

    return refreshConnection(stored);
  });
}

async function refreshConnection(connection: OAuthConnection) {
  const server = await discover();
  // Persist the marker before sending the token. A lost response can leave it consumed.
  localStorage.setItem(
    connectionKey,
    JSON.stringify({refreshing: true, id: connection.id}),
  );
  try {
    const response = await oauth.refreshTokenGrantRequest(
      server,
      client,
      clientAuth,
      connection.refreshToken,
      {
        signal: AbortSignal.timeout(requestTimeout),
      },
    );
    const tokens = await oauth.processRefreshTokenResponse(server, client, response);
    const refreshed = readTokenSet(tokens);
    if (refreshed.refreshToken === connection.refreshToken) {
      throw new OAuthReconnectError();
    }

    localStorage.setItem(connectionKey, JSON.stringify({...connection, ...refreshed}));
    return refreshed.accessToken;
  } catch (error) {
    if (
      error instanceof oauth.ResponseBodyError &&
      error.error === 'temporarily_unavailable'
    ) {
      localStorage.setItem(connectionKey, JSON.stringify(connection));
      throw error;
    }

    localStorage.removeItem(connectionKey);
    throw new OAuthReconnectError();
  }
}

/**
 * Authenticate each SDK request and retry a rejected access token once.
 */
export function createOAuthFetch(
  connection: OAuthConnection,
  onReconnect: (error: OAuthReconnectError) => void,
) {
  let userId = connection.userId;

  async function token(rejectedToken?: string) {
    try {
      return await accessTokenFor(connection, rejectedToken);
    } catch (error) {
      if (error instanceof OAuthReconnectError) {
        onReconnect(error);
      }
      throw error;
    }
  }

  async function sendWithToken(request: Request, accessToken: string) {
    const headers = new Headers(request.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);

    const response = await fetch(new Request(request, {headers}));
    if (!response.ok && response.status !== 403) {
      return response;
    }

    const path = new URL(request.url).pathname;
    if (userId === undefined && response.ok && path === '/v2/me') {
      const identity: unknown = await response
        .clone()
        .json()
        .catch(() => null);
      userId = z.safeParse(userIdentity, identity).data?.id;
    }

    const attributes = {
      'http.request.method': request.method,
      'http.response.status_code': response.status,
      'url.path': path.replaceAll(/\/\d+(?=\/|$)/g, '/:id'),
      'user.id': userId?.toString(),
    };

    if (response.ok) {
      logger.info('Lunch Money API request succeeded', attributes);
    } else {
      logger.warn('Lunch Money API request forbidden', attributes);
    }

    return response;
  }

  return async (request: Request) => {
    request.signal.throwIfAborted();
    const accessToken = await token();
    const response = await sendWithToken(request.clone(), accessToken);
    if (response.status !== 401) {
      return response;
    }

    request.signal.throwIfAborted();
    await response.body?.cancel();
    return sendWithToken(request, await token(accessToken));
  };
}

async function discover() {
  const response = await oauth.discoveryRequest(issuer, {
    algorithm: 'oauth2',
    signal: AbortSignal.timeout(requestTimeout),
  });
  const server = await oauth.processDiscoveryResponse(issuer, response);

  if (
    !server.authorization_endpoint ||
    !server.code_challenge_methods_supported?.includes('S256')
  ) {
    throw new Error('Lunch Money did not advertise authorization with S256 PKCE.');
  }

  return {...server, authorization_endpoint: server.authorization_endpoint};
}

/**
 * Redirects to Lunch Money, keeping the state and PKCE verifier in this tab.
 */
export async function startOAuth() {
  refreshLocks();
  const server = await discover();
  const verifier = oauth.generateRandomCodeVerifier();
  const state = oauth.generateRandomState();
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  const authorization = new URL(server.authorization_endpoint);
  authorization.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirectUri(),
    response_type: 'code',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();

  sessionStorage.setItem(attemptKey, JSON.stringify([state, verifier]));
  location.assign(authorization);
}

/**
 * Returns an exchange promise for OAuth callbacks and scrubs their URL parameters.
 */
export function finishOAuth() {
  const callback = new URL(location.href);
  if (
    callback.pathname !== '/' ||
    (!callback.searchParams.has('code') && !callback.searchParams.has('error'))
  ) {
    return;
  }

  const cleanUrl = new URL(callback);
  for (const parameter of [
    'code',
    'state',
    'iss',
    'error',
    'error_description',
    'error_uri',
  ]) {
    cleanUrl.searchParams.delete(parameter);
  }
  history.replaceState(history.state, '', cleanUrl);

  return exchange(callback);
}

async function exchange(callback: URL): Promise<OAuthConnection> {
  const stored = sessionStorage.getItem(attemptKey);
  sessionStorage.removeItem(attemptKey);
  if (!callback.searchParams.has('iss')) {
    throw new Error('The Lunch Money callback is missing its issuer.');
  }

  const [state, verifier] = z.parse(authorizationAttempt, JSON.parse(stored ?? 'null'));
  const server = await discover();
  const parameters = oauth.validateAuthResponse(server, client, callback, state);
  return withConnectionLock(async () => {
    const response = await oauth.authorizationCodeGrantRequest(
      server,
      client,
      clientAuth,
      parameters,
      redirectUri(),
      verifier,
      {signal: AbortSignal.timeout(requestTimeout)},
    );
    const tokens = readTokenSet(
      await oauth.processAuthorizationCodeResponse(server, client, response),
    );
    const api = new LunchMoneyClient({
      apiKey: tokens.accessToken,
      baseUrl: alphaApi,
      signal: AbortSignal.timeout(requestTimeout),
    });
    const {id: userId, budget_name: budgetName} = z.parse(
      budgetIdentity,
      await api.user.getMe(),
    );
    const connection = {...tokens, budgetName, userId, id: crypto.randomUUID()};
    try {
      localStorage.setItem(connectionKey, JSON.stringify(connection));
    } catch (error) {
      throw new OAuthConnectionError(
        'The browser could not save the Lunch Money connection.',
        {
          cause: error,
        },
      );
    }

    return connection;
  });
}

function readTokenSet({
  access_token: accessToken,
  refresh_token: refreshToken,
  expires_in: expiresIn,
}: oauth.TokenEndpointResponse) {
  if (!expiresIn) {
    throw new Error('Lunch Money did not return a valid access token lifetime.');
  }

  if (!refreshToken) {
    throw new OAuthConnectionError(
      'Lunch Money did not issue a refresh token. Register Pounce with offline_access.',
    );
  }

  const lifetime = expiresIn * 1000;
  const refreshAt = Date.now() + lifetime - Math.min(expiryBuffer, lifetime / 10);
  return {accessToken, refreshToken, refreshAt};
}

/**
 * Disconnect the current grant, using its latest token if another tab rotated it.
 */
export function disconnectOAuth(connection: OAuthConnection) {
  return withConnectionLock(async () => {
    const stored = readConnection();
    if (stored?.id !== connection.id) {
      return;
    }

    localStorage.removeItem(connectionKey);
    if ('refreshing' in stored) {
      throw new OAuthReconnectError();
    }

    const server = await discover();
    const response = await oauth.revocationRequest(
      server,
      client,
      clientAuth,
      stored.refreshToken,
      {
        additionalParameters: {token_type_hint: 'refresh_token'},
        signal: AbortSignal.timeout(requestTimeout),
      },
    );
    await oauth.processRevocationResponse(response);
  });
}
