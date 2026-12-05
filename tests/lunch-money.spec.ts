import {expect, test, type Page, type Route} from '@playwright/test';

import {monthRange, currentMonth, type Group, type Patch} from '../src/data/api';
import {demoSource} from '../src/data/demo';

import {connectionKey, discoveryDocument, issuer} from './lunch-money-fixture';

const accessToken = 'test-only-token';

test.use({
  storageState: async ({baseURL}, setStorageState) => {
    await setStorageState({
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL!).origin,
          localStorage: [
            {
              name: connectionKey,
              value: JSON.stringify({
                id: 'test-connection',
                accessToken,
                refreshToken: 'test-only-refresh-token',
                budgetName: 'Test budget',
                refreshAt: Date.now() + 3_600_000,
              }),
            },
          ],
        },
      ],
    });
  },
});

function jsonReply(route: Route) {
  return (body: unknown, status = 200) =>
    route.fulfill({status, json: body, headers: {'access-control-allow-origin': '*'}});
}

async function installConnectedBudgetFixture(page: Page) {
  const range = monthRange(currentMonth());
  const fixture = demoSource();
  const {rows: sample} = await fixture.transactionsPage(range, 0);
  sample[0] = {...sample[0], split_parent_id: 100};
  sample[1] = {...sample[1], split_parent_id: 100};
  sample[2] = {...sample[2], recurring_id: 200, amount: '-1000.0000', to_base: -1000};
  sample[11] = {...sample[11], is_group_parent: true};
  const offsets: string[] = [];
  const selectionWrites: Array<{path: string; body: unknown}> = [];

  function applyPatch({id, ...patch}: {id: number} & Patch) {
    const index = sample.findIndex(row => row.id === id);
    expect(index).toBeGreaterThanOrEqual(0);
    sample[index] = {...sample[index], ...patch};
    return sample[index];
  }

  let attempts = 0;
  function writeTransaction(route: Route, path: string) {
    const json = jsonReply(route);
    const request = route.request();
    const body = request.postDataJSON();
    if (path === '/transactions/1') {
      attempts++;
      expect(body).toEqual({category_id: 1});
      if (attempts === 1) {
        return json(
          {
            message: 'Fixture rejected the write',
            errors: [{errMsg: 'Category unavailable'}],
          },
          400,
        );
      }
      return json({...sample[0], category_id: 1});
    }

    selectionWrites.push({path, body});
    if (path === '/transactions/2') {
      return json(applyPatch({id: 2, ...body}));
    }
    if (path === '/transactions') {
      return json({transactions: body.transactions.map(applyPatch)});
    }
    return route.abort();
  }

  function readTransactionPage(route: Route, params: URLSearchParams) {
    const json = jsonReply(route);
    const offset = params.get('offset')!;
    expect(params.get('include_pending')).toBe('false');
    offsets.push(offset);
    if (offset === '1000' && offsets.length === 2) {
      return json({message: 'Fixture interrupted page two'}, 503);
    }
    expect(params.get('start_date')).toBe(range.start);
    expect(params.get('end_date')).toBe(range.end);
    return offset === '0'
      ? json({transactions: sample.slice(0, 1), has_more: true})
      : json({transactions: sample.slice(1), has_more: false});
  }

  await page.route(`${issuer}/v2/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
    const path = url.pathname.replace('/v2', '');
    const json = jsonReply(route);

    if (request.method() === 'PUT') {
      return writeTransaction(route, path);
    }

    const transactionId = Number(path.split('/')[2]);
    if (path.startsWith('/transactions/') && transactionId >= 1 && transactionId <= 4) {
      return json(sample.find(row => row.id === transactionId));
    }

    if (path === '/transactions') {
      return readTransactionPage(route, url.searchParams);
    }

    switch (path) {
      case '/me':
        return json({primary_currency: 'usd'});
      case '/categories':
        return json({
          categories: [
            {
              id: 10,
              name: 'Food',
              is_group: true,
              children: [
                {id: 1, name: 'Dining out'},
                {id: 2, name: 'Groceries'},
              ],
            },
          ],
        });
      case '/tags':
        return json({
          tags: [
            {id: 1, name: 'Travel', text_color: '15734E', background_color: 'CFF4F3'},
            {id: 2, name: 'Work', text_color: '333333', background_color: 'EEE'},
            {id: 3, name: 'Shared', text_color: '333', background_color: '#D7F5CC'},
          ],
        });
      case '/manual_accounts':
        return json({manual_accounts: [{id: 1, name: 'Checking'}]});
      case '/plaid_accounts':
        return json({plaid_accounts: [{id: 2, name: 'Credit card'}]});
      case '/budgets/settings':
        return json({budget_period_granularity: 'month'});
      case '/summary': {
        const summary = await fixture.summary(range);
        return json({
          ...summary,
          categories: [
            ...summary.categories,
            {
              category_id: 10,
              totals: {
                budgeted: 600,
                other_activity: 50,
                recurring_activity: 0,
                recurring_remaining: 0,
                recurring_expected: 0,
              },
            },
          ],
        });
      }
      default:
        return route.abort();
    }
  });
  return {offsets, selectionWrites, attempts: () => attempts};
}

test('loads a connected budget, handles API errors, and restores the connection after reload', async ({
  page,
}) => {
  const fixture = await installConnectedBudgetFixture(page);
  const {offsets, selectionWrites} = fixture;
  await test.step('Recover a connected budget from a failed page load', async () => {
    await page.goto('/');
    await expect(page.getByText('Lunch Money', {exact: true})).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Fixture interrupted page two');
    await page.getByRole('button', {name: 'Retry transactions'}).click();
    await expect(page.locator('[data-row-id="12"]')).toBeVisible();
    expect(offsets).toEqual(['0', '1000', '1000']);
  });

  const travelColor =
    await test.step('Keep amounts and tags legible in both color schemes', async () => {
      await page.emulateMedia({colorScheme: 'light'});
      const credit = page.getByText('+$1,000.00', {exact: true});
      await expect(credit).toBeVisible();
      await expect(credit).toHaveCSS('color', 'rgb(33, 128, 68)');
      await expect(page.getByText('$10.52', {exact: true})).toBeVisible();

      const travelTag = page
        .locator('[data-row-id="1"] [data-editor-cell=tags]')
        .getByTitle('Travel');
      await expect(travelTag).toHaveCSS('color', /^oklch\(0\.49 /);
      const travelColor = await travelTag.evaluate(tag => getComputedStyle(tag).color);
      await expect(travelTag).toHaveCSS('border-top-color', travelColor);
      await expect(travelTag).toHaveCSS(
        'background-color',
        /^color\(srgb 0\.9\d+ 0\.9\d+ 0\.9\d+\)$/,
      );
      const workTag = page
        .locator('[data-row-id="2"] [data-editor-cell=tags]')
        .getByTitle('Work');
      await expect(workTag).toHaveCSS('color', 'rgb(105, 105, 105)');
      await expect(workTag).toHaveCSS('border-top-color', 'rgb(105, 105, 105)');
      await test.step('Use dark-mode amount and tag colors', async () => {
        await page.emulateMedia({colorScheme: 'dark'});
        await expect(credit).toHaveCSS('color', 'rgb(131, 216, 160)');
        await expect(travelTag).toHaveCSS('color', 'rgb(207, 244, 243)');
        await expect(travelTag).toHaveCSS('border-top-color', 'rgb(207, 244, 243)');
        await expect(travelTag).toHaveCSS(
          'background-color',
          /^color\(srgb 0\.2\d+ 0\.2\d+ 0\.2\d+\)$/,
        );
        await expect(
          page.locator('[data-row-id="3"] [data-editor-cell=tags]').getByTitle('Shared'),
        ).toHaveCSS('color', 'rgb(215, 245, 204)');
        await expect(workTag).toHaveCSS('color', 'rgb(184, 184, 184)');
        await expect(workTag).toHaveCSS('border-top-color', 'rgb(184, 184, 184)');
        await page.emulateMedia({colorScheme: null});
      });
      return travelColor;
    });

  await test.step('Show transaction types and the grouped budget', async () => {
    for (const [id, label, formattedAmount] of [
      [2, 'Split transaction', '$10.52'],
      [3, 'Recurring transaction', '+$1,000.00'],
      [12, 'Transaction group', '$74.22'],
    ] as const) {
      const amount = page.locator(`[data-row-id="${id}"] [data-editor-cell=amount]`);
      const icon = amount.getByRole('img', {name: label});
      await expect(icon).toBeVisible();
      const value = amount.getByText(formattedAmount, {exact: true});
      expect((await icon.boundingBox())!.x).toBeLessThan((await value.boundingBox())!.x);
    }

    const food = page
      .getByRole('complementary')
      .locator('details')
      .filter({hasText: 'Food'});
    await expect(food.getByRole('meter', {name: 'Food budget used'})).toHaveAttribute(
      'max',
      '600',
    );
    await expect(food.getByRole('meter', {name: 'Groceries budget used'})).toBeVisible();
  });
  const first = page.locator('[data-row-id="1"]');
  await test.step('Show tag colors in the editor and command picker', async () => {
    await first.focus();
    for (const [key, title] of [
      ['C', 'Change category'],
      ['T', 'Set tags'],
    ]) {
      await page.keyboard.press(key);
      await expect(page.getByRole('dialog')).toHaveAccessibleName(title);
      if (key === 'T') {
        const travel = page.getByRole('option', {name: 'Travel', exact: true});
        await expect(travel.getByTitle('Travel')).toHaveCSS('color', travelColor);
      }
      await page.keyboard.press('Escape');
      await expect(first).toBeFocused();
    }
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').fill('Filter Tag Travel');
    const travelCommand = page.getByRole('option', {
      name: 'Filter › Tag › Travel',
      exact: true,
    });
    await expect(travelCommand.getByTitle('Travel')).toHaveCSS('color', travelColor);
    await page.keyboard.press('Escape');
    expect(fixture.attempts()).toBe(0);
  });

  await test.step('Report a rejected write and accept a retry', async () => {
    await page.keyboard.press('C');
    await page.getByRole('option', {name: 'Dining out', exact: true}).click();
    await expect(page.getByRole('alert')).toContainText('Fixture rejected the write');
    await expect(page.getByRole('alert')).toContainText('Category unavailable');
    await expect(first).toContainText('Uncategorized');
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toHaveCount(0);
    await first.focus();
    await page.keyboard.press('C');
    await page.getByRole('option', {name: 'Dining out', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeVisible();
    await expect(first).toContainText('Dining out');
    expect(fixture.attempts()).toBe(2);
  });

  const selection =
    await test.step('Update and undo a selection containing a split transaction', async () => {
      const selection = [2, 3, 4].map(id => page.locator(`[data-row-id="${id}"]`));
      const categoryCells = selection.map(row =>
        row.locator('[data-editor-cell=category]'),
      );
      const originalCategories = await Promise.all(
        categoryCells.map(cell => cell.textContent()),
      );
      await selection[0].focus();
      await page.keyboard.press('X');
      await page.keyboard.press('Shift+J');
      await page.keyboard.press('Shift+J');
      await page.keyboard.press('Control+k');
      const changeCategory = page.getByRole('option', {name: /Change category/});
      await expect(changeCategory).toContainText('3 transactions');
      await changeCategory.click();
      await page.getByRole('option', {name: 'Dining out', exact: true}).click();
      await expect(page.getByText('3 transactions saved', {exact: true})).toBeVisible();
      for (const cell of categoryCells) {
        await expect(cell).toHaveText('Dining out');
      }
      expect(selectionWrites).toEqual([
        {path: '/transactions/2', body: {category_id: 1}},
        {
          path: '/transactions',
          body: {
            transactions: [
              {id: 3, category_id: 1},
              {id: 4, category_id: 1},
            ],
          },
        },
      ]);

      await test.step('Undo both writes in the selection', async () => {
        await page.getByRole('button', {name: 'Undo', exact: true}).press('Enter');
        await expect(page.getByText('Undo complete', {exact: true})).toBeVisible();
        expect(await Promise.all(categoryCells.map(cell => cell.textContent()))).toEqual(
          originalCategories,
        );
        expect(selectionWrites.slice(2).map(write => write.path)).toEqual([
          '/transactions/2',
          '/transactions',
        ]);
      });
      return selection;
    });

  await test.step('Use single writes for split transaction review changes', async () => {
    await page.getByRole('button', {name: 'Clear selection', exact: true}).click();
    const [split] = selection;
    await expect(page.locator('[data-row-id="8"]')).toHaveCount(0);
    await split.focus();
    await page.keyboard.press('R');
    await expect(page.getByText('Marked reviewed', {exact: true})).toBeVisible();
    await expect(split.getByRole('img', {name: 'Reviewed', exact: true})).toBeVisible();
    expect(selectionWrites.slice(4)).toEqual([
      {path: '/transactions/2', body: {status: 'reviewed'}},
    ]);

    await split.focus();
    await page.keyboard.press('Control+k');
    await page.getByRole('option', {name: /Mark unreviewed/}).click();
    await expect(page.getByText('Marked unreviewed', {exact: true})).toBeVisible();
    await expect(split.getByRole('img', {name: 'Unreviewed', exact: true})).toBeVisible();
    expect(selectionWrites.at(-1)).toEqual({
      path: '/transactions/2',
      body: {status: 'unreviewed'},
    });
  });

  await test.step('Restore the saved connection and clear it on disconnect', async () => {
    await page.reload();
    await expect(page.getByText('Lunch Money', {exact: true})).toBeVisible();
    await expect(page.locator('[data-row-id="12"]')).toBeVisible();
    expect(offsets.slice(-2)).toEqual(['0', '1000']);

    await page.route(`${issuer}/.well-known/oauth-authorization-server`, route =>
      route.fulfill({json: discoveryDocument}),
    );
    await page.route(discoveryDocument.revocation_endpoint, route =>
      route.fulfill({status: 200, body: ''}),
    );
    await page.getByRole('button', {name: 'Connection', exact: true}).click();
    await page.getByRole('button', {name: 'Disconnect', exact: true}).click();
    await expect(page.getByText('Sample data', {exact: true})).toBeVisible();
    await page.reload();
    await expect(page.getByText('Sample data', {exact: true})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Connect Lunch Money'})).toBeVisible();
  });
});

async function openWithPausedWrites(
  page: Page,
  failAt?: number,
  source = demoSource(),
  pauseUngroup = false,
) {
  const requests: string[] = [];
  const responses: Array<(value: void) => void> = [];
  const updates: Array<{id: number; patch: Patch}> = [];
  async function respondToPausedUpdate(route: Route, id: number) {
    const json = jsonReply(route);
    const request = route.request();
    const patch: Patch = request.postDataJSON();
    updates.push({id, patch});
    const index = requests.push(patch.notes ?? patch.payee ?? '') - 1;
    await new Promise<void>(resolve => responses.push(resolve));
    if (index === failAt) {
      return json({message: 'Fixture rejected the queued edit'}, 400);
    }
    const [row] = await source.update([{id, patch}]);
    return json(row);
  }

  async function respondToPausedGroup(route: Route) {
    const group: Group = route.request().postDataJSON();
    const index = requests.push('group') - 1;
    await new Promise<void>(resolve => responses.push(resolve));
    if (index === failAt) {
      return jsonReply(route)({message: 'Fixture rejected the group'}, 400);
    }
    return jsonReply(route)(await source.group(group), 201);
  }

  async function respondToUngroup(route: Route, path: string) {
    if (pauseUngroup) {
      requests.push('ungroup');
      await new Promise<void>(resolve => responses.push(resolve));
    }
    await source.ungroup(Number(path.split('/').at(-1)));
    return route.fulfill({status: 204, headers: {'access-control-allow-origin': '*'}});
  }

  await page.route(`${issuer}/v2/**`, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/v2', '');
    const json = jsonReply(route);
    const range = monthRange(currentMonth());
    const id = Number(path.split('/')[2]);
    if (path === '/transactions/group' && request.method() === 'POST') {
      return respondToPausedGroup(route);
    }

    if (path.startsWith('/transactions/group/') && request.method() === 'DELETE') {
      return respondToUngroup(route, path);
    }

    if (request.method() === 'PUT') {
      return respondToPausedUpdate(route, id);
    }

    const metadata = new Map<string, object>(
      Object.entries({
        '/me': {primary_currency: 'usd'},
        '/categories': {categories: []},
        '/tags': {tags: []},
        '/manual_accounts': {manual_accounts: []},
        '/plaid_accounts': {plaid_accounts: []},
        '/budgets/settings': {budget_period_granularity: 'month'},
      }),
    );
    if (path === '/transactions') {
      const {rows} = await source.transactionsPage(range, 0);
      return json({transactions: rows, has_more: false});
    }
    if (id && path.startsWith('/transactions/')) {
      return json(await source.get(id));
    }
    if (path === '/summary') {
      return json(await source.summary(range));
    }
    const body = metadata.get(path);
    return body ? json(body) : route.abort();
  });
  await page.goto('/');
  const first = page.locator('[data-row-id="1"]');
  await expect(first).toBeVisible();
  const note = first.locator('[data-editor-cell=note]');
  return {
    requests,
    updates,
    note,
    async changeNote(value: string) {
      await first.focus();
      await page.keyboard.press('N');
      await note.getByRole('textbox').fill(value);
      await note.getByRole('textbox').blur();
      await expect(note).toHaveText(value);
    },
    async finishWrite(index: number) {
      await expect.poll(() => responses.length).toBeGreaterThan(index);
      responses[index]();
    },
  };
}

test('the command palette can clear a note while its first save is pending', async ({
  page,
}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page);
  await changeNote('Pending note');
  await expect.poll(() => requests).toEqual(['Pending note']);

  await page.locator('[data-row-id="1"]').focus();
  await page.keyboard.press('Control+k');
  await page.getByRole('option', {name: /Set note/i}).click();
  const input = page.getByRole('dialog').getByRole('textbox');
  await expect(input).toHaveValue('Pending note');
  await input.fill('');
  await input.press('Enter');
  await expect(note).toBeEmpty();

  await finishWrite(0);
  await expect.poll(() => requests).toEqual(['Pending note', '']);
  await finishWrite(1);
  await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
  await expect(note).toBeEmpty();
});

for (const keepFocus of [true, false]) {
  test(
    keepFocus
      ? 'group confirmation keeps the group focused and selected'
      : 'group confirmation preserves focus moved to another row',
    async ({page}) => {
      const {finishWrite} = await openWithPausedWrites(page);
      for (const id of [1, 2]) {
        await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
      }
      await page.locator('[data-row-id="1"]').focus();
      await page.keyboard.press('ControlOrMeta+g');
      const preview = page.locator('[data-row-id="-1"]');
      await expect(preview).toBeFocused();
      const other = page.locator('[data-row-id="3"]');
      await page.keyboard.press('x');
      await expect(preview.getByRole('checkbox')).toBeChecked();
      if (!keepFocus) {
        await other.focus();
      }

      await finishWrite(0);
      await expect(preview).toHaveCount(0);
      const group = page.locator('[data-row-id]').filter({
        has: page.getByText('$14.67', {exact: true}),
      });
      await expect(group).toBeVisible();
      await expect(keepFocus ? group : other).toBeFocused();
      await expect(group.getByRole('checkbox')).toBeChecked();
    },
  );
}

test('copying a pending group includes its details and a confirmed group includes its ID', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read']);
  const {finishWrite} = await openWithPausedWrites(page);
  for (const id of [1, 2]) {
    await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
  }
  await page.locator('[data-row-id="1"]').focus();
  await page.keyboard.press('ControlOrMeta+g');
  const group = page
    .getByRole('row')
    .filter({has: page.getByText('$14.67', {exact: true})});
  await expect(group).toBeFocused();

  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(clipboard).toMatch(/^[^\n]+\nUncategorized$/);

  await finishWrite(0);
  await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
  const id = await group.getAttribute('data-row-id');
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(clipboard).toContain(`txn:${id}`);
});

test('a projected group follows the table sort and keeps its position on confirmation', async ({
  page,
}) => {
  const source = demoSource();
  const {date} = await source.get(1);
  await source.update([{id: 3, patch: {date}}]);
  const {finishWrite} = await openWithPausedWrites(page, undefined, source);
  const displayed = page.locator('tbody tr[data-row-id]');
  const group = displayed.filter({has: page.getByText('$14.67', {exact: true})});
  const dateText = group
    .locator('[data-editor-cell=date]')
    .getByText(date, {exact: true});
  for (const id of [1, 2]) {
    await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
  }
  await page.locator('[data-row-id="1"]').focus();
  await page.keyboard.press('ControlOrMeta+g');

  await expect(group).toHaveAttribute('data-row-id', '-1');
  await expect(displayed.first()).toHaveAttribute('data-row-id', '3');
  await expect(displayed.nth(1)).toContainText('$14.67');

  await test.step('Keep the preview in the selected sort order', async () => {
    const amount = page.getByRole('columnheader', {name: 'Amount', exact: true});
    await amount.click();
    await expect(amount).toHaveAttribute('aria-sort', 'ascending');
    await expect(displayed.first()).toContainText('$14.67');

    const dateColumn = page.getByRole('columnheader', {name: 'Date', exact: true});
    await dateColumn.click();
    await expect(dateColumn).toHaveAttribute('aria-sort', 'descending');
    await expect(displayed.first()).toHaveAttribute('data-row-id', '3');
    await expect(displayed.nth(1)).toContainText('$14.67');
  });

  const projectedDate = await dateText.boundingBox();
  expect(projectedDate).not.toBeNull();

  await finishWrite(0);
  await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
  const confirmedDate = await dateText.boundingBox();
  expect(confirmedDate?.x).toBe(projectedDate?.x);
  await expect(displayed.first()).toHaveAttribute('data-row-id', '3');
  await expect(displayed.nth(1)).toContainText('$14.67');
});

test('undo restores group selection while the group is still saving', async ({page}) => {
  const {finishWrite, requests} = await openWithPausedWrites(page);
  const first = page.locator('[data-row-id="1"]');
  const second = page.locator('[data-row-id="2"]');
  await first.getByRole('checkbox').check();
  await second.getByRole('checkbox').check();
  await first.focus();
  await page.keyboard.press('ControlOrMeta+g');
  await expect(page.locator('[data-row-id="-1"]')).toBeFocused();
  await expect.poll(() => requests).toEqual(['group']);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(first.getByRole('checkbox')).toBeChecked();
  await expect(second.getByRole('checkbox')).toBeChecked();
  await expect(page.getByText('Saving…', {exact: true})).toBeVisible();

  await finishWrite(0);
  await expect(page.getByText('Undo complete', {exact: true})).toBeVisible();
  await expect(first.getByRole('checkbox')).toBeChecked();
  await expect(second.getByRole('checkbox')).toBeChecked();
});

test('ungrouping previews its members and can be undone while saving', async ({page}) => {
  const source = demoSource();
  const {date} = await source.get(2);
  const original = await source.group({ids: [2, 3], date, payee: 'Shared purchases'});
  const {finishWrite, requests} = await openWithPausedWrites(
    page,
    undefined,
    source,
    true,
  );
  const group = page.getByRole('row').filter({hasText: 'Shared purchases'});
  const first = page.locator('[data-row-id="2"]');
  const second = page.locator('[data-row-id="3"]');
  await group.focus();
  await page.keyboard.press('ControlOrMeta+Shift+g');

  await expect.poll(() => requests).toEqual(['ungroup']);
  await expect(group).toHaveCount(0);
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(group).toBeVisible();
  await expect(first).toHaveCount(0);

  await finishWrite(0);
  await expect.poll(() => requests).toEqual(['ungroup', 'group']);
  await finishWrite(1);
  await expect(page.getByText('Undo complete', {exact: true})).toBeVisible();
  await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
  const restoredId = Number(await group.getAttribute('data-row-id'));
  expect(restoredId).toBeGreaterThan(original.id);
});

test('a partial merge reports an interruption and keeps confirmed changes undoable', async ({
  page,
}) => {
  const source = demoSource();
  const {date} = await source.get(2);
  await source.group({ids: [2, 3], date, payee: 'Shared purchases'});
  const {finishWrite} = await openWithPausedWrites(page, 0, source);
  const group = page.getByRole('row').filter({hasText: 'Shared purchases'});
  const first = page.locator('[data-row-id="1"]');
  await group.getByRole('checkbox').check();
  await first.getByRole('checkbox').check();
  await first.focus();
  await page.keyboard.press('ControlOrMeta+g');

  await finishWrite(0);
  await expect(page.getByText('Group update interrupted', {exact: true})).toBeVisible();
  await expect(group).toHaveCount(0);
  await expect(page.locator('[data-row-id="2"]')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
});

test('queued group edits survive confirmation, undo, and recreation', async ({page}) => {
  const {finishWrite, requests, updates} = await openWithPausedWrites(page);
  const first = page.locator('[data-row-id="1"]');
  const group = page.getByRole('row').filter({
    has: page.getByText('$14.67', {exact: true}),
  });
  const payee = group.locator('[data-editor-cell=payee]');
  for (const id of [1, 2]) {
    await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
  }
  await first.focus();
  await page.keyboard.press('ControlOrMeta+g');
  await expect(group).toHaveAttribute('data-row-id', '-1');
  await expect(group).toBeFocused();
  await page.keyboard.press('P');
  await payee.getByRole('combobox', {name: 'Payee'}).fill('Group merchant');
  await page.keyboard.press('Enter');
  await expect(payee).toHaveText('Group merchant');
  await expect.poll(() => requests).toEqual(['group']);

  await test.step('Undo and redo the pending field edit', async () => {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(payee).toHaveText('MUD Coffee');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(payee).toHaveText('Group merchant');
  });

  await finishWrite(0);
  await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
  const originalId = Number(await group.getAttribute('data-row-id'));
  await expect
    .poll(() => updates)
    .toEqual([{id: originalId, patch: {payee: 'Group merchant'}}]);
  await finishWrite(1);
  await expect(page.getByText('10 transactions', {exact: true})).toBeVisible();

  await test.step('Undo the field edit and the group creation', async () => {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(payee).toHaveText('MUD Coffee');
    await finishWrite(2);
    await expect(page.getByText('10 transactions', {exact: true})).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(first).toBeVisible();
    await expect(page.getByText('11 transactions', {exact: true})).toBeVisible();
  });

  await test.step('Redo both edits against the recreated group', async () => {
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(group).toHaveAttribute('data-row-id', '-1');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(payee).toHaveText('Group merchant');
    await finishWrite(3);
    await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
    const recreatedId = Number(await group.getAttribute('data-row-id'));
    expect(recreatedId).not.toBe(originalId);
    await expect
      .poll(() => updates.at(-1))
      .toEqual({id: recreatedId, patch: {payee: 'Group merchant'}});
    await finishWrite(4);
    await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
    await expect(page.getByText('10 transactions', {exact: true})).toBeVisible();
    await expect(payee).toHaveText('Group merchant');
  });
});

test('a group payee draft stays open through confirmation', async ({page}) => {
  const {finishWrite, updates} = await openWithPausedWrites(page);
  const first = page.locator('[data-row-id="1"]');
  for (const id of [1, 2]) {
    await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
  }
  await first.focus();
  await page.keyboard.press('ControlOrMeta+g');
  const group = page.getByRole('row').filter({
    has: page.getByText('$14.67', {exact: true}),
  });
  await expect(group).toBeFocused();
  await page.keyboard.press('P');
  const input = group.getByRole('combobox', {name: 'Payee'});
  await input.fill('Draft merchant');

  await finishWrite(0);
  await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
  await expect(input).toHaveValue('Draft merchant');
  await expect(input).toBeFocused();

  await page.keyboard.press('Enter');
  const id = Number(await group.getAttribute('data-row-id'));
  await expect.poll(() => updates).toEqual([{id, patch: {payee: 'Draft merchant'}}]);
  await finishWrite(1);
  await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
  await expect(
    group.getByRole('button', {name: 'Edit payee for Draft merchant'}),
  ).toBeVisible();
});

test('a rejected group rolls back its queued payee edit', async ({page}) => {
  const {finishWrite, requests} = await openWithPausedWrites(page, 0);
  const first = page.locator('[data-row-id="1"]');
  for (const id of [1, 2]) {
    await page.locator(`[data-row-id="${id}"]`).getByRole('checkbox').check();
  }
  await first.focus();
  await page.keyboard.press('ControlOrMeta+g');
  const preview = page.locator('[data-row-id="-1"]');
  await expect(preview).toBeFocused();
  await page.keyboard.press('P');
  await preview.getByRole('combobox', {name: 'Payee'}).fill('Group merchant');
  await page.keyboard.press('Enter');
  await expect(preview.locator('[data-editor-cell=payee]')).toHaveText('Group merchant');

  await finishWrite(0);
  await expect(first.locator('[data-editor-cell=payee]')).toHaveText('MUD Coffee');
  await expect(
    page.getByText('1 queued edit was discarded.', {exact: true}),
  ).toBeVisible();
  expect(requests).toEqual(['group']);
});

test('undo and redo edit the queue before making another request', async ({page}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page);
  await changeNote('First note');
  await expect.poll(() => requests).toEqual(['First note']);
  await changeNote('Second note');
  await changeNote('Third note');

  await test.step('Undo and redo pending drafts without sending another request', async () => {
    await page.keyboard.press('Control+z');
    await expect(note).toHaveText('Second note');
    await page.keyboard.press('Control+z');
    await expect(note).toHaveText('First note');
    await page.keyboard.press('Control+Shift+z');
    await expect(note).toHaveText('Second note');
    expect(requests).toEqual(['First note']);
  });

  await finishWrite(0);
  await expect.poll(() => requests).toEqual(['First note', 'Second note']);
  await expect(note).toHaveText('Second note');
  await finishWrite(1);

  const undo = page.getByRole('button', {name: 'Undo', exact: true});
  await undo.click();
  await expect.poll(() => requests).toEqual(['First note', 'Second note', 'First note']);
  await finishWrite(2);
  await expect(note).toHaveText('First note');
});

test('a rejected save discards the queue and keeps confirmed edits undoable', async ({
  page,
}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page, 1);
  await changeNote('Confirmed note');
  await changeNote('Rejected note');
  await changeNote('Discarded note');
  await finishWrite(0);
  await expect.poll(() => requests).toEqual(['Confirmed note', 'Rejected note']);
  await expect(note).toHaveText('Discarded note');

  await finishWrite(1);
  await expect(page.getByRole('alert')).toContainText('Fixture rejected the queued edit');
  await expect(page.getByRole('alert')).toContainText('1 queued edit was discarded');
  await expect(note).toHaveText('Confirmed note');

  await page.getByRole('button', {name: 'Undo', exact: true}).click();
  await expect.poll(() => requests).toEqual(['Confirmed note', 'Rejected note', '']);
  await finishWrite(2);
  await expect(note).toBeEmpty();
  await expect(page.getByRole('button', {name: 'Undo', exact: true})).toHaveCount(0);
});

test('rapid undo and redo queue reverse writes in order', async ({page}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page);
  const values = ['First note', 'Second note', 'Third note'];
  for (const [index, value] of values.entries()) {
    await changeNote(value);
    await finishWrite(index);
    await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
  }

  await test.step('Undo writes in reverse order', async () => {
    for (const value of ['Second note', 'First note', '']) {
      await page.keyboard.press('Control+z');
      await expect(note).toHaveText(value);
    }
    await expect.poll(() => requests).toEqual([...values, 'Second note']);
    for (const index of [3, 4, 5]) {
      await finishWrite(index);
    }
    await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
    expect(requests).toEqual([...values, 'Second note', 'First note', '']);
  });

  await test.step('Redo the writes in their original order', async () => {
    for (const value of values) {
      await page.keyboard.press('Control+Shift+z');
      await expect(note).toHaveText(value);
    }
    await expect
      .poll(() => requests)
      .toEqual([...values, 'Second note', 'First note', '', 'First note']);
    for (const index of [6, 7, 8]) {
      await finishWrite(index);
    }
    await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
    expect(requests).toEqual([...values, 'Second note', 'First note', '', ...values]);
  });
});

test('undo queues behind a save already in flight after canceling newer drafts', async ({
  page,
}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page);
  await changeNote('In flight');
  await expect.poll(() => requests).toEqual(['In flight']);
  await changeNote('First draft');
  await changeNote('Second draft');

  await test.step('Queue undo behind the active write', async () => {
    for (const value of ['First draft', 'In flight', '']) {
      await page.keyboard.press('Control+z');
      await expect(note).toHaveText(value);
    }
    expect(requests).toEqual(['In flight']);

    await finishWrite(0);
    await expect.poll(() => requests).toEqual(['In flight', '']);
  });
  await page.keyboard.press('Control+Shift+z');
  await expect(note).toHaveText('In flight');
  expect(requests).toEqual(['In flight', '']);

  await finishWrite(1);
  await expect.poll(() => requests).toEqual(['In flight', '', 'In flight']);
  await finishWrite(2);
  await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
  await expect(note).toHaveText('In flight');

  await test.step('Redo the first canceled draft', async () => {
    await page.keyboard.press('Control+Shift+z');
    await expect(note).toHaveText('First draft');
    await finishWrite(3);
    await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
    expect(requests).toEqual(['In flight', '', 'In flight', 'First draft']);
  });
});

test('undo of an in-flight save is discarded if the original write fails', async ({
  page,
}) => {
  const {requests, note, changeNote, finishWrite} = await openWithPausedWrites(page, 0);
  await changeNote('In flight');
  await expect.poll(() => requests).toEqual(['In flight']);
  await page.keyboard.press('Control+z');
  await expect(note).toBeEmpty();

  await finishWrite(0);
  await expect(page.getByRole('alert')).toContainText('1 queued edit was discarded');
  await expect(page.getByText('Saving…', {exact: true})).toBeHidden();
  await expect(note).toBeEmpty();
  await expect(page.getByRole('button', {name: 'Redo', exact: true})).toHaveCount(0);
  expect(requests).toEqual(['In flight']);
});
