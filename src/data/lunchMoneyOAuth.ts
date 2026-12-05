import {LunchMoneyClient} from '@lunch-money/lunch-money-js-v2';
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

const storedConnection = z.object({
  id: z.optional(z.string()),
  accessToken: z.string().check(z.minLength(1)),
  refreshToken: z.optional(z.string().check(z.minLength(1))),
  expiresAt: z.number(),
  refreshAt: z.optional(z.number()),
  budgetName: z.string().check(z.minLength(1)),
});
const interruptedRefresh = z.object({refreshing: z.literal(true), id: z.string()});
const connectionRecord = z.union([storedConnection, interruptedRefresh]);

/**
 * An authorized budget, its bearer token, and the token's expiry in Unix milliseconds.
 */
export type OAuthConnection = z.infer<typeof storedConnection> & {temporary?: true};

export class OAuthReconnectError extends Error {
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

function connectionId(connection: OAuthConnection) {
  return connection.id ?? connection.accessToken;
}

function withConnectionLock<T>(operation: () => Promise<T> | T) {
  return (
    navigator.locks?.request(connectionKey, operation) ??
    Promise.resolve().then(operation)
  );
}

export function restoreOAuthConnection() {
  return withConnectionLock(() => {
    const connection = readConnection();
    if (!connection) {
      return;
    }

    if ('refreshing' in connection) {
      localStorage.removeItem(connectionKey);
      throw new OAuthReconnectError();
    }

    if (connection.refreshToken || connection.expiresAt > Date.now()) {
      return connection;
    }

    localStorage.removeItem(connectionKey);
  });
}

/**
 * A rotation keeps the connection ID. A disconnect or new authorization retires it.
 */
export function watchOAuthConnection(
  connection: OAuthConnection,
  onDisconnect: () => void,
) {
  if (connection.temporary) {
    return;
  }

  const id = connectionId(connection);
  function check() {
    const stored = readConnection();
    const currentId =
      stored && ('refreshing' in stored ? stored.id : connectionId(stored));
    if (currentId !== id) {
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
  if (connection.temporary) {
    if (connection.expiresAt > Date.now() && connection.accessToken !== rejectedToken) {
      return connection.accessToken;
    }

    throw new OAuthReconnectError();
  }

  return withConnectionLock(() => {
    const stored = readConnection();
    if (!stored) {
      throw new OAuthReconnectError();
    }

    if ('refreshing' in stored) {
      if (stored.id === connectionId(connection)) {
        localStorage.removeItem(connectionKey);
      }
      throw new OAuthReconnectError();
    }

    if (connectionId(stored) !== connectionId(connection)) {
      throw new OAuthReconnectError();
    }

    const canRefresh = stored.refreshToken && navigator.locks;
    const refreshAt = canRefresh
      ? (stored.refreshAt ?? stored.expiresAt)
      : stored.expiresAt;
    if (stored.accessToken !== rejectedToken && refreshAt > Date.now()) {
      return stored.accessToken;
    }

    if (!stored.refreshToken || !navigator.locks) {
      localStorage.removeItem(connectionKey);
      throw new OAuthReconnectError();
    }

    return refreshConnection(stored, stored.refreshToken);
  });
}

async function refreshConnection(connection: OAuthConnection, refreshToken: string) {
  const server = await discover();
  // Persist the marker before sending the token. A lost response can leave it consumed.
  localStorage.setItem(
    connectionKey,
    JSON.stringify({refreshing: true, id: connectionId(connection)}),
  );
  try {
    const response = await oauth.refreshTokenGrantRequest(
      server,
      client,
      clientAuth,
      refreshToken,
      {
        signal: AbortSignal.timeout(requestTimeout),
      },
    );
    const tokens = await oauth.processRefreshTokenResponse(server, client, response);
    const refreshed = readTokenSet(tokens);
    if (!refreshed.refreshToken || refreshed.refreshToken === refreshToken) {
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

function sendWithToken(request: Request, accessToken: string) {
  const headers = new Headers(request.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  return fetch(new Request(request, {headers}));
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
    const {budget_name: budgetName} = z.parse(budgetIdentity, await api.user.getMe());
    const connection = {...tokens, budgetName, id: crypto.randomUUID()};
    try {
      localStorage.setItem(connectionKey, JSON.stringify(connection));
      return connection;
    } catch (error) {
      if (connection.refreshToken) {
        throw error;
      }

      return {...connection, temporary: true};
    }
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

  const lifetime = expiresIn * 1000;
  const expiresAt = Date.now() + lifetime;
  const refreshAt = expiresAt - Math.min(expiryBuffer, lifetime / 10);
  return {accessToken, refreshToken, expiresAt, refreshAt};
}

/**
 * Disconnect the current grant, using its latest token if another tab rotated it.
 */
export function disconnectOAuth(connection: OAuthConnection) {
  if (connection.temporary) {
    return revokeOAuth(connection.accessToken, false);
  }

  return withConnectionLock(async () => {
    const stored = readConnection();
    if (!stored) {
      return;
    }

    if ('refreshing' in stored) {
      if (stored.id === connectionId(connection)) {
        localStorage.removeItem(connectionKey);
        throw new OAuthReconnectError();
      }
      return;
    }

    if (connectionId(stored) !== connectionId(connection)) {
      return;
    }

    localStorage.removeItem(connectionKey);
    await revokeOAuth(
      stored.refreshToken ?? stored.accessToken,
      Boolean(stored.refreshToken),
    );
  });
}

async function revokeOAuth(token: string, hasRefreshToken: boolean) {
  const server = await discover();
  const response = await oauth.revocationRequest(server, client, clientAuth, token, {
    additionalParameters: {
      token_type_hint: hasRefreshToken ? 'refresh_token' : 'access_token',
    },
    signal: AbortSignal.timeout(requestTimeout),
  });
  await oauth.processRevocationResponse(response);
}
