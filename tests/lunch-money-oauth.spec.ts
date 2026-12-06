import {expect, test, type BrowserContext, type Page} from '@playwright/test';

import {createHash} from 'node:crypto';

import {currentMonth, monthRange} from '../src/data/api';
import {demoSource} from '../src/data/demo';

import {clientId, connectionKey, discoveryDocument, issuer} from './lunch-money-fixture';

const accessToken = 'mock-oauth-access-token';
const refreshToken = 'mock-oauth-refresh-token';
const rotatedAccessToken = 'rotated-oauth-access-token';
const rotatedRefreshToken = 'rotated-oauth-refresh-token';

async function authorize(page: Page) {
  await page.route(`${issuer}/.well-known/oauth-authorization-server`, route =>
    route.fulfill({json: discoveryDocument}),
  );
  await page.route(`${issuer}/oauth/authorize?*`, route =>
    route.fulfill({contentType: 'text/plain', body: 'Lunch Money authorization'}),
  );

  await page.goto('/');
  const home = page.url();
  await page.getByRole('button', {name: 'Connect Lunch Money'}).click();
  await page.getByRole('button', {name: 'Authorize with Lunch Money'}).click();
  await page.waitForURL(`${issuer}/oauth/authorize?*`);

  const authorization = new URL(page.url()).searchParams;
  expect(authorization.get('client_id')).toBe(clientId);
  expect(authorization.get('redirect_uri')).toBe(home);
  expect(authorization.get('response_type')).toBe('code');
  expect(authorization.get('code_challenge_method')).toBe('S256');
  expect(authorization.has('scope')).toBe(false);
  const state = authorization.get('state');
  expect(state).toBeTruthy();

  const callback = new URL(home);
  callback.search = new URLSearchParams({
    code: 'mock-code',
    state: state!,
    iss: issuer,
  }).toString();
  return {callback, home, authorization};
}

async function mockBudget(
  browser: Page | BrowserContext,
  acceptToken: (authorization: string | undefined, path: string) => boolean,
) {
  const data: Record<string, unknown> = {
    '/v2/me': {
      id: 1,
      account_id: 2,
      budget_name: 'Alpha test budget',
      primary_currency: 'usd',
    },
    '/v2/categories': {categories: []},
    '/v2/tags': {tags: []},
    '/v2/manual_accounts': {manual_accounts: []},
    '/v2/plaid_accounts': {plaid_accounts: []},
    '/v2/budgets/settings': {budget_period_granularity: 'month'},
    '/v2/summary': await demoSource().summary(monthRange(currentMonth())),
    '/v2/transactions': {transactions: [], has_more: false},
  };
  await browser.route(`${issuer}/v2/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (!acceptToken(route.request().headers().authorization, path)) {
      return route.fulfill({status: 401, json: {message: 'Invalid access token'}});
    }
    return route.fulfill({json: data[path] ?? {}, status: data[path] ? 200 : 404});
  });
}

async function seedConnection(page: Page, record: object) {
  await page.addInitScript(
    ({key, connection}) => {
      if (!sessionStorage.getItem('oauth-test-seeded')) {
        localStorage.setItem(key, JSON.stringify(connection));
        sessionStorage.setItem('oauth-test-seeded', 'true');
      }
    },
    {key: connectionKey, connection: record},
  );
}

test('centers the connection status during authorization', async ({page}) => {
  const {callback} = await authorize(page);
  const finish = Promise.withResolvers<void>();
  await page.route(`${issuer}/oauth/token`, async route => {
    await finish.promise;
    await route.abort();
  });
  await page.goto(callback.href);

  const status = page.getByRole('status').filter({hasText: 'Connecting to Lunch Money…'});
  try {
    for (const viewport of [
      {width: 375, height: 667},
      {width: 1024, height: 768},
    ]) {
      await page.setViewportSize(viewport);
      const offset = await status.evaluate(element => {
        const text = document.createRange();
        text.selectNodeContents(element);
        const {x, y, width, height} = text.getBoundingClientRect();
        return {
          horizontal: Math.abs(x + width / 2 - innerWidth / 2),
          vertical: Math.abs(y + height / 2 - innerHeight / 2),
        };
      });

      expect(offset.horizontal).toBeLessThan(1);
      expect(offset.vertical).toBeLessThan(1);
    }
  } finally {
    finish.resolve();
  }
});

test('restores the authorized budget after reload and revokes on disconnect', async ({
  page,
}) => {
  const {callback, home, authorization} = await authorize(page);
  await page.route(`${issuer}/oauth/token`, route => {
    const request = route.request();
    const form = new URLSearchParams(request.postData() ?? '');
    expect(request.method()).toBe('POST');
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('mock-code');
    expect(form.get('redirect_uri')).toBe(home);
    expect(form.get('client_id')).toBe(clientId);
    expect(request.headers().authorization).toBeUndefined();
    expect(form.has('client_secret')).toBe(false);
    expect(
      createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
    ).toBe(authorization.get('code_challenge'));
    return route.fulfill({
      json: {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
      },
    });
  });

  let identified = false;
  await mockBudget(page, (authorization, path) => {
    expect(authorization).toBe(`Bearer ${accessToken}`);
    if (path === '/v2/me') {
      identified = true;
    }
    expect(identified).toBe(true);
    return true;
  });

  const transactions = page.waitForResponse(response =>
    response.url().startsWith(`${issuer}/v2/transactions?`),
  );
  await page.goto(callback.href);
  const transactionPage = await transactions;
  expect(transactionPage.ok()).toBe(true);
  await expect(page.getByRole('button', {name: 'Connection', exact: true})).toBeVisible();
  await expect(page).toHaveURL(home);

  const restoredTransactions = page.waitForResponse(response =>
    response.url().startsWith(`${issuer}/v2/transactions?`),
  );
  await page.reload();
  const restoredTransactionPage = await restoredTransactions;
  expect(restoredTransactionPage.ok()).toBe(true);

  await page.route(`${issuer}/oauth/revoke`, route => {
    const form = new URLSearchParams(route.request().postData() ?? '');
    expect(form.get('client_id')).toBe(clientId);
    expect(form.get('token')).toBe(refreshToken);
    expect(form.get('token_type_hint')).toBe('refresh_token');
    return route.fulfill({status: 200, body: ''});
  });
  await page.getByRole('button', {name: 'Connection', exact: true}).click();
  await expect(page.getByText('Connected to Alpha test budget.')).toBeVisible();
  const revoked = page.waitForResponse(`${issuer}/oauth/revoke`);
  await page.getByRole('button', {name: 'Disconnect'}).click();
  const revocation = await revoked;
  expect(revocation.ok()).toBe(true);
  await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), connectionKey)).toBeNull();
});

test('coordinates a rejected access token across tabs and revokes the rotated grant', async ({
  page,
  context,
}) => {
  await seedConnection(page, {
    id: 'shared-connection',
    accessToken,
    refreshToken,
    budgetName: 'Alpha test budget',
    refreshAt: Date.now() + 3_600_000,
  });
  const secondTab = await context.newPage();
  await context.route(`${issuer}/.well-known/oauth-authorization-server`, route =>
    route.fulfill({json: discoveryDocument}),
  );
  await mockBudget(
    context,
    authorization => authorization === `Bearer ${rotatedAccessToken}`,
  );

  let refreshes = 0;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await context.route(`${issuer}/oauth/token`, async route => {
    refreshes++;
    const request = route.request();
    const form = new URLSearchParams(request.postData() ?? '');
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('client_id')).toBe(clientId);
    expect(form.get('refresh_token')).toBe(refreshToken);
    expect(request.headers().authorization).toBeUndefined();
    started.resolve();
    await finish.promise;
    await route.fulfill({
      json: {
        access_token: rotatedAccessToken,
        refresh_token: rotatedRefreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
      },
    });
  });

  const tabs = [page, secondTab];
  const loaded = tabs.map(tab =>
    tab.waitForResponse(
      response =>
        response.url().startsWith(`${issuer}/v2/transactions?`) && response.ok(),
    ),
  );
  await page.goto('/');
  await started.promise;
  await secondTab.goto('/');
  finish.resolve();
  await Promise.all(loaded);

  for (const tab of tabs) {
    await expect(
      tab.getByRole('button', {name: 'Connection', exact: true}),
    ).toBeVisible();
    await expect
      .poll(() =>
        tab.evaluate(
          key => JSON.parse(localStorage.getItem(key) ?? 'null'),
          connectionKey,
        ),
      )
      .toMatchObject({
        accessToken: rotatedAccessToken,
        refreshToken: rotatedRefreshToken,
      });
  }

  expect(refreshes).toBe(1);
  await test.step('Revoke the rotated grant and disconnect both tabs', async () => {
    await context.route(`${issuer}/oauth/revoke`, route => {
      const form = new URLSearchParams(route.request().postData() ?? '');
      expect(form.get('token')).toBe(rotatedRefreshToken);
      expect(form.get('token_type_hint')).toBe('refresh_token');
      return route.fulfill({status: 200, body: ''});
    });
    await secondTab.getByRole('button', {name: 'Connection', exact: true}).click();
    const revoked = secondTab.waitForResponse(`${issuer}/oauth/revoke`);
    await secondTab.getByRole('button', {name: 'Disconnect'}).click();
    const revocation = await revoked;
    expect(revocation.ok()).toBe(true);
    await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  });
});

test('refreshes a saved connection before the first request when its access token expired', async ({
  page,
}) => {
  await seedConnection(page, {
    id: 'expired-connection',
    accessToken,
    refreshToken,
    budgetName: 'Alpha test budget',
    refreshAt: Date.now() - 1,
  });
  await page.route(`${issuer}/.well-known/oauth-authorization-server`, route =>
    route.fulfill({json: discoveryDocument}),
  );
  await page.route(`${issuer}/oauth/token`, route =>
    route.fulfill({
      json: {
        access_token: rotatedAccessToken,
        refresh_token: rotatedRefreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
      },
    }),
  );
  await mockBudget(page, authorization => {
    expect(authorization).toBe(`Bearer ${rotatedAccessToken}`);
    return true;
  });

  const transactions = page.waitForResponse(
    response => response.url().startsWith(`${issuer}/v2/transactions?`) && response.ok(),
  );
  await page.goto('/');
  await transactions;
  await expect(page.getByRole('button', {name: 'Connection', exact: true})).toBeVisible();
});

for (const failure of ['missing refresh token', 'storage unavailable'] as const) {
  test(`stays disconnected when authorization fails with ${failure}`, async ({page}) => {
    const {callback} = await authorize(page);
    await page.route(`${issuer}/oauth/token`, route =>
      route.fulfill({
        json: {
          access_token: accessToken,
          refresh_token: failure === 'storage unavailable' ? refreshToken : undefined,
          token_type: 'Bearer',
          expires_in: 3600,
        },
      }),
    );

    if (failure === 'storage unavailable') {
      await mockBudget(page, authorization => authorization === `Bearer ${accessToken}`);
      await page.addInitScript(key => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) {
            throw new DOMException('Storage is unavailable', 'QuotaExceededError');
          }

          setItem.call(this, name, value);
        };
      }, connectionKey);
    }

    await page.goto(callback.href);
    await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
    const message =
      failure === 'missing refresh token'
        ? 'Lunch Money did not issue a refresh token. Register Pounce with offline_access.'
        : 'The browser could not save the Lunch Money connection.';
    await expect(page.getByText(message)).toBeVisible();
    expect(
      await page.evaluate(key => localStorage.getItem(key), connectionKey),
    ).toBeNull();
  });
}

for (const failure of ['invalid_grant', 'lost response'] as const) {
  test(`requires new authorization after a refresh with ${failure}`, async ({page}) => {
    await seedConnection(page, {
      id: 'expired-connection',
      accessToken,
      refreshToken,
      budgetName: 'Alpha test budget',
      refreshAt: Date.now() - 1,
    });
    await page.route(`${issuer}/.well-known/oauth-authorization-server`, route =>
      route.fulfill({json: discoveryDocument}),
    );
    let refreshes = 0;
    await page.route(`${issuer}/oauth/token`, route => {
      refreshes++;
      return failure === 'lost response'
        ? route.abort('connectionreset')
        : route.fulfill({status: 400, json: {error: failure}});
    });

    await page.goto('/');
    await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
    await expect(
      page.getByText('The Lunch Money connection ended. Connect again to continue.'),
    ).toBeVisible();
    expect(refreshes).toBe(1);
    expect(
      await page.evaluate(key => localStorage.getItem(key), connectionKey),
    ).toBeNull();
  });
}

test('explains the browser requirement when Web Locks are unavailable', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'locks', {value: undefined}),
  );

  await page.goto('/');
  await page.getByRole('button', {name: 'Connect Lunch Money'}).click();
  await page.getByRole('button', {name: 'Authorize with Lunch Money'}).click();
  const message =
    'Connecting to Lunch Money requires a secure browser context with Web Locks support.';
  await expect(page.getByText(message)).toBeVisible();
});

test('requires new authorization after an interrupted rotation', async ({page}) => {
  await seedConnection(page, {refreshing: true, id: 'interrupted-connection'});

  await page.goto('/');
  await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  await expect(
    page.getByText('The Lunch Money connection ended. Connect again to continue.'),
  ).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), connectionKey)).toBeNull();
});

for (const parameter of ['state', 'iss'] as const) {
  test(`rejects a mismatched ${parameter} and consumes the attempt`, async ({page}) => {
    const {callback, home} = await authorize(page);
    let exchanges = 0;
    await page.route(`${issuer}/oauth/token`, route => {
      exchanges++;
      return route.abort();
    });

    const invalid = new URL(callback);
    invalid.searchParams.set(parameter, 'unexpected');
    for (const url of [invalid, callback]) {
      await page.goto(url.href);
      await expect(
        page.getByText('Could not finish the Lunch Money authorization.', {exact: false}),
      ).toBeVisible();
      await expect(page).toHaveURL(home);
    }
    expect(exchanges).toBe(0);
  });
}

test('rejects an OAuth budget response without a valid account identity', async ({
  page,
}) => {
  const {callback, home} = await authorize(page);
  await page.route(`${issuer}/oauth/token`, route =>
    route.fulfill({
      json: {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: 'Bearer',
        expires_in: 3600,
      },
    }),
  );
  await page.route(`${issuer}/v2/me`, route =>
    route.fulfill({json: {id: 1, account_id: '2', budget_name: 'Alpha test budget'}}),
  );

  await page.goto(callback.href);
  await expect(
    page.getByText(/Could not finish the Lunch Money authorization/),
  ).toBeVisible();
  await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  await expect(page).toHaveURL(home);
});
