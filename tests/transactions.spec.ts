import {expect, test, type Page} from '@playwright/test';

import {currentMonth, shiftMonth} from '../src/data/api';

const row = (page: Page, id: number) => page.locator(`[data-row-id="${id}"]`);
const selection = (page: Page) => page.locator('[data-row-id][aria-selected=true]');
const dialog = (page: Page) => page.getByRole('dialog');

async function ready(page: Page) {
  await page.goto('/');
  await expect(row(page, 1)).toBeVisible();
}

async function pickCategory(page: Page, query: string) {
  await dialog(page).getByRole('combobox').fill(query);
  await page.keyboard.press('Enter');
}

test('copy uses the selected or focused transactions and preserves editor copying', async ({
  context,
  page,
}) => {
  await context.grantPermissions(['clipboard-read']);
  await ready(page);
  const month = currentMonth();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const greenmarket = `${month}-23 $10.52 Union Square Greenmarket\nGroceries\nProduce and bread\ntagged as [Work]\ntxn:2`;
  const omny = `${month}-22 $16.89 OMNY\nTransportation\ntagged as [Travel] [Shared]\ntxn:3`;

  for (const [id, details] of [
    [2, greenmarket],
    [3, omny],
    [12, `${month}-13 $74.22 McNally Jackson\nShopping\ntxn:12`],
  ] as const) {
    await row(page, id).locator('[data-editor-cell=category] button').focus();
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(clipboard).toBe(details);
  }

  await row(page, 3).getByRole('checkbox').check();
  await row(page, 2).getByRole('checkbox').check();
  await row(page, 12).focus();
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(clipboard).toBe(`${greenmarket}\n\n${omny}`);

  await test.step('Keep native copy inside an open editor', async () => {
    await page.keyboard.press('Escape');
    await row(page, 2).focus();
    await page.keyboard.press('N');
    await expect(row(page, 2).getByRole('textbox', {name: 'Note'})).toBeFocused();
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(clipboard).toBe('Produce and bread');
  });
});

test('keyboard range shrinks to its anchor, reverses, and honors filtered select all', async ({
  page,
}) => {
  await ready(page);
  await row(page, 5).focus();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(selection(page)).toHaveCount(2);
  await expect(row(page, 5)).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, 6)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+K');
  await expect(selection(page)).toHaveCount(0);
  await page.keyboard.press('Shift+K');
  await expect(row(page, 4)).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, 5)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+a');
  await expect(selection(page)).toHaveCount(11);

  await page.getByRole('button', {name: 'Commands'}).click();
  await dialog(page).getByRole('combobox').fill('filter dinng out');
  const diningOutMarker = dialog(page)
    .getByRole('option', {name: 'Filter › Category › Food › Dining out'})
    .locator('svg.lucide-square');

  await expect(diningOutMarker).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(selection(page)).toHaveCount(2);
  await page.getByRole('button', {name: 'Remove filter Dining out'}).click();
  await expect(selection(page)).toHaveCount(2);
});

test('selection and mixed selection marks are centered in their checkboxes', async ({
  page,
}) => {
  await ready(page);
  const selected = row(page, 1).getByRole('checkbox');
  await expect(selected.locator('..').locator('svg.lucide-square')).toBeVisible();
  await selected.check();

  const selectAll = page.getByRole('checkbox', {name: 'Select all visible transactions'});
  await expect(selectAll).toHaveJSProperty('indeterminate', true);
  for (const [checkbox, iconClass] of [
    [selected, 'lucide-square-check-big'],
    [selectAll, 'lucide-square-minus'],
  ] as const) {
    const label = checkbox.locator('..');
    const mark = label.locator(`svg.${iconClass}`);
    await expect(mark).toBeVisible();
    const box = (await label.boundingBox())!;
    const icon = (await mark.boundingBox())!;
    expect(icon.x + icon.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
    expect(icon.y + icon.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
  }
});

test('one selected row opens a searchable category dropdown at its cell', async ({
  page,
}) => {
  await ready(page);
  const selected = row(page, 1);
  const category = selected.locator('[data-editor-cell=category]');
  await selected.focus();
  await page.keyboard.press('X');
  await page.keyboard.press('J');
  await page.keyboard.press('C');

  const picker = page.getByRole('dialog', {name: 'Change category'});
  const search = picker.getByRole('combobox', {name: 'Search categories'});
  await test.step('Anchor the keyboard-opened picker and restore row focus', async () => {
    await expect(search).toBeFocused();
    await expect(category.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    await expect(picker).toBeVisible();
    const anchor = (await category.boundingBox())!;
    const popup = (await picker.boundingBox())!;
    expect(Math.abs(popup.x - anchor.x)).toBeLessThan(2);
    expect(Math.abs(popup.y - (anchor.y + anchor.height))).toBeLessThan(8);

    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute('aria-selected', 'true');
  });

  await test.step('Search and save through the cell button', async () => {
    await category.getByRole('button').click();
    await expect(search).toBeFocused();
    for (const prefix of ['di', 'din']) {
      await search.fill(prefix);
      await expect(picker.getByRole('option')).toHaveText(['Dining out']);
    }
    await search.fill('dinng out');
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    await expect(category).toHaveText('Dining out');
    await expect(selected).toBeFocused();
    await expect(row(page, 2).locator('[data-editor-cell=category]')).toHaveText(
      'Groceries',
    );
  });
});

test('date and tags open at their cells for a single row', async ({page}) => {
  await ready(page);
  const target = row(page, 1);
  await target.focus();

  for (const [key, field, title] of [
    ['D', 'date', 'Set transaction date'],
    ['T', 'tags', 'Set tags'],
  ]) {
    await page.keyboard.press(key);
    const picker = page.getByRole('dialog', {name: title, exact: true});
    const cell = target.locator(`[data-editor-cell="${field}"]`);
    await expect(cell.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    await expect(picker).toBeVisible();
    await expect(picker.locator(':focus')).toHaveCount(1);

    const anchor = (await cell.boundingBox())!;
    const popup = (await picker.boundingBox())!;
    expect(Math.abs(popup.x - anchor.x)).toBeLessThan(2);
    expect(Math.abs(popup.y - (anchor.y + anchor.height))).toBeLessThan(8);

    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(target).toBeFocused();
  }
});

test('dismissing cell editors restores focus to their trigger rows', async ({page}) => {
  await ready(page);
  const first = row(page, 1);
  const second = row(page, 2);
  const category = first.locator('[data-editor-cell=category]').getByRole('button');
  const tags = second.locator('[data-editor-cell=tags]').getByRole('button');

  await category.click();
  await expect(category).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(category).toHaveAttribute('aria-expanded', 'false');
  await expect(first).toBeFocused();

  await tags.click();
  const tagPicker = page.getByRole('dialog', {name: 'Set tags', exact: true});
  await expect(tagPicker.getByRole('combobox', {name: 'Search tags'})).toBeFocused();
  await expect(tags).toHaveAttribute('aria-expanded', 'true');

  await page.keyboard.press('Escape');
  await expect(tagPicker).toBeHidden();
  await expect(second).toBeFocused();
});

test('editable cells and selection respond to clicks in the cell padding', async ({
  page,
}) => {
  await ready(page);
  const target = row(page, 1);

  await test.step('Open editors by clicking cell padding', async () => {
    for (const [field, label] of [
      ['date', 'Set transaction date'],
      ['category', 'Change category'],
      ['tags', 'Set tags'],
    ]) {
      const transaction = field === 'tags' ? row(page, 12) : target;
      const cell = transaction.locator(`[data-editor-cell="${field}"]`);
      await cell.click({position: {x: 2, y: 2}});
      await expect(dialog(page)).toHaveAccessibleName(label);
      await page.keyboard.press('Escape');
    }

    for (const [field, role, name] of [
      ['payee', 'combobox', 'Payee'],
      ['note', 'textbox', 'Note'],
    ] as const) {
      const cell = target.locator(`[data-editor-cell="${field}"]`);
      const bounds = (await cell.boundingBox())!;
      await cell.click({position: {x: bounds.width - 3, y: bounds.height - 3}});
      const editor = cell.getByRole(role, {name});
      await expect(editor).toBeFocused();
      const editorBounds = (await editor.boundingBox())!;
      const editingCell = (await cell.boundingBox())!;
      expect(Math.abs(editorBounds.x - editingCell.x)).toBeLessThan(1);
      expect(Math.abs(editorBounds.width - editingCell.width)).toBeLessThan(1);
      await page.keyboard.press('Escape');
    }
  });

  const selector = target.locator('[data-editor-cell=selection]');
  await selector.click({position: {x: 2, y: 2}});
  await expect(target).toHaveAttribute('aria-selected', 'true');
});

test('transaction cells suspend pointer interaction while an editor is open', async ({
  page,
}) => {
  await ready(page);
  const target = row(page, 1);
  const payee = target.locator('[data-editor-cell=payee] button');
  const payeeEditor = page.getByRole('combobox', {name: 'Payee', exact: true});

  for (const [key, editor] of [
    ['N', target.getByRole('textbox', {name: 'Note'})],
    ['C', dialog(page).getByRole('combobox', {name: 'Search categories'})],
  ] as const) {
    await target.focus();
    await page.keyboard.press(key);
    await expect(editor).toBeFocused();
    await editor.click();

    const bounds = (await payee.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await expect(payee).toHaveCSS('text-decoration-line', 'none');

    await page.mouse.click(x, y);
    await expect(editor).toBeHidden();
    await expect(payeeEditor).toBeHidden();

    await payee.hover();
    await expect(payee).toHaveCSS('text-decoration-line', 'underline');
  }

  await payee.click();
  await expect(payeeEditor).toBeFocused();
});

test('the inline note editor grows over the grid without moving rows', async ({page}) => {
  await ready(page);
  const target = row(page, 2);
  const checkbox = target.getByRole('checkbox').locator('..');
  const idle = (await target.boundingBox())!;
  const next = await row(page, 3).boundingBox();

  await target.focus();
  await page.keyboard.press('N');
  const editor = target.getByRole('textbox', {name: 'Note'});
  await expect(editor).toBeFocused();
  expect(
    await editor.evaluate(field => {
      const note = field as HTMLTextAreaElement;
      return note.value.slice(note.selectionStart, note.selectionEnd);
    }),
  ).toBe('Produce and bread');
  await expect(editor).toHaveCSS('resize', 'none');
  await test.step('Grow the editor without changing row layout', async () => {
    const singleLine = (await editor.boundingBox())!;
    await editor.fill(
      'A long note that wraps over multiple lines as it grows. '.repeat(6),
    );
    const expanded = (await editor.boundingBox())!;
    const editing = (await target.boundingBox())!;
    const mark = (await checkbox.boundingBox())!;

    expect(expanded.y).toBe(singleLine.y);
    expect(expanded.height).toBeGreaterThan(singleLine.height);
    expect(editing).toEqual(idle);
    expect(await row(page, 3).boundingBox()).toEqual(next);
    expect(
      Math.abs(mark.y + mark.height / 2 - (editing.y + editing.height / 2)),
    ).toBeLessThan(1);
  });
});

test('long transaction text stays on one line in shared column tracks', async ({
  page,
}) => {
  await page.setViewportSize({width: 1050, height: 800});
  await ready(page);
  const grid = page.getByRole('grid', {name: 'Transactions'});
  const target = row(page, 1);
  const width = (await grid.boundingBox())!.width;
  const height = (await target.boundingBox())!.height;
  const longText = 'A long field value '.repeat(16).trim();

  await test.step('Save long payee and note values with clipping', async () => {
    for (const [key, field, role, label] of [
      ['P', 'payee', 'combobox', 'Payee'],
      ['N', 'note', 'textbox', 'Note'],
    ] as const) {
      await target.focus();
      await page.keyboard.press(key);
      await target.getByRole(role, {name: label}).fill(longText);
      await page.getByRole('button', {name: /^Commands/}).focus();

      const text = target.locator(`[data-editor-cell=${field}] button > span`);
      await expect(text).toHaveText(longText);
      await expect(text).toHaveCSS('white-space', 'nowrap');
      await expect(text).toHaveCSS('text-overflow', 'ellipsis');
      expect(
        await text.evaluate(element => element.scrollWidth > element.clientWidth),
      ).toBe(true);
    }
  });

  expect((await grid.boundingBox())!.width).toBe(width);
  expect((await target.boundingBox())!.height).toBe(height);
  const columns = await grid.evaluate(table => {
    const positions = (row: HTMLTableRowElement) =>
      Array.from(row.cells, cell => {
        const {left, width} = cell.getBoundingClientRect();
        return [left, width];
      });
    const element = table as HTMLTableElement;
    return {
      header: positions(element.tHead!.rows[0]),
      data: positions(element.tBodies[0].rows[0]),
    };
  });
  expect(columns.data).toEqual(columns.header);
});

test('resizable header handles change the shared column width without sorting', async ({
  page,
}) => {
  await page.setViewportSize({width: 1440, height: 800});
  await ready(page);
  const grid = page.getByRole('grid', {name: 'Transactions'});
  const headers = grid.getByRole('columnheader');
  await expect(headers.locator('[title^="Resize "]')).toHaveCount(4);
  for (const name of ['Category', 'Payee', 'Note', 'Tags']) {
    await expect(headers.getByTitle(`Resize ${name}`, {exact: true})).toBeVisible();
  }

  const payee = headers.filter({
    has: page.getByRole('button', {name: 'Payee', exact: true}),
  });
  const handle = payee.getByTitle('Resize Payee');
  const cell = row(page, 1).locator('[data-editor-cell=payee]');
  await test.step('Resize with the pointer and keep the current sort', async () => {
    const {x: left, width: initial} = (await payee.boundingBox())!;
    const {x, y, width, height} = (await handle.boundingBox())!;
    const center = x + width / 2;
    expect(center).toBeCloseTo(left + initial, 0);
    const start = center + 2;
    await page.mouse.move(start, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(start + 56, y + height / 2, {steps: 5});
    await page.mouse.up();

    expect((await payee.boundingBox())!.width).toBeCloseTo(initial + 56, 0);
    expect(await cell.boundingBox()).toMatchObject({
      width: (await payee.boundingBox())!.width,
    });
    await expect(
      headers.getByRole('button', {name: 'Date', exact: true}).locator('..'),
    ).toHaveAttribute('aria-sort', 'descending');
  });

  await test.step('Resize with the keyboard and keep header focus', async () => {
    const resized = (await payee.boundingBox())!.width;
    const button = payee.getByRole('button', {name: 'Payee', exact: true});
    await button.focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(button).toBeFocused();
    expect((await payee.boundingBox())!.width).toBeCloseTo(resized - 16, 0);
  });
});

test('double-clicking a resize handle fits the widest cell and header', async ({
  page,
}) => {
  await page.setViewportSize({width: 1440, height: 800});
  await ready(page);

  const target = row(page, 1);
  await target.focus();
  await page.keyboard.press('N');
  const note = 'A wider note that should fit in the transaction column without clipping';
  await target.getByRole('textbox', {name: 'Note'}).fill(note);
  await page.getByRole('button', {name: /^Commands/}).focus();

  const grid = page.getByRole('grid', {name: 'Transactions'});
  const header = grid.getByRole('columnheader', {name: 'Note'});
  const handle = header.getByTitle('Resize Note', {exact: true});
  const text = target.getByText(note, {exact: true});
  await expect(text).toHaveText(note);
  expect(await text.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(
    true,
  );

  await test.step('Fit to content and restore that exact width after resizing', async () => {
    await handle.dblclick();
    expect(await text.evaluate(element => element.scrollWidth)).toBe(
      await text.evaluate(element => element.clientWidth),
    );
    const fitted = (await header.boundingBox())!.width;

    const button = header.getByRole('button');
    await button.focus();
    await page.keyboard.press('Shift+ArrowRight');
    expect((await header.boundingBox())!.width).toBeGreaterThan(fitted);
    await handle.dblclick();
    expect((await header.boundingBox())!.width).toBe(fitted);
    await expect(grid.getByRole('columnheader', {name: 'Date'})).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });
});

test('bulk category replaces mixed values with one choice and supports undo and redo', async ({
  page,
}) => {
  await ready(page);
  await row(page, 1).focus();
  await page.keyboard.press('X');
  await page.keyboard.press('J');
  await page.keyboard.press('X');
  await page.keyboard.press('C');
  await expect(
    dialog(page).getByRole('option', {name: /Uncategorized.*1 of 2/}),
  ).toBeVisible();
  await expect(
    dialog(page).getByRole('option', {name: /Groceries.*1 of 2/}),
  ).toBeVisible();
  await pickCategory(page, 'dinng out');
  await expect(row(page, 1)).toContainText('Dining out');
  await expect(row(page, 2)).toContainText('Dining out');
  await expect(row(page, 2)).toBeFocused();
  await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect(row(page, 1)).toContainText('Uncategorized');
  await expect(row(page, 2)).toContainText('Groceries');
  await expect(page.getByRole('button', {name: 'Redo', exact: true})).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(row(page, 1)).toContainText('Dining out');
});

test('bulk tag picker keeps mixed memberships until Apply and preserves other tags', async ({
  page,
}) => {
  await ready(page);
  await row(page, 1).focus();
  await page.keyboard.press('X');
  await page.keyboard.press('J');
  await page.keyboard.press('X');
  await page.keyboard.press('T');
  const keyboardShortcut = dialog(page)
    .locator('kbd')
    .filter({hasText: /(?:Alt|Option)\+Enter/});

  await expect(keyboardShortcut).toBeVisible();
  const travel = dialog(page).getByRole('option', {name: /Travel/});
  await expect(travel).toHaveText(/Travel.*1 of 2/);
  await expect(travel.locator('svg.lucide-square-minus')).toBeVisible();
  await dialog(page).getByRole('combobox').fill('travel');
  await page.keyboard.press('Enter');
  await expect(travel.locator('svg.lucide-square-check-big')).toBeVisible();
  await expect(dialog(page).getByRole('button', {name: 'Apply tags'})).toBeEnabled();
  await expect(row(page, 2)).not.toContainText('Travel');
  await dialog(page).getByRole('button', {name: 'Apply tags'}).click();
  await expect(row(page, 2).locator('[data-editor-cell=tags] [title]')).toHaveText([
    'Work',
    'Travel',
  ]);
  await expect(row(page, 1)).toContainText('Travel');
});

test('payee and note drafts save on blur and Escape discards a note draft', async ({
  page,
}) => {
  await ready(page);
  await test.step('Save a changed payee on blur', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('P');
    const payee = page.getByRole('combobox', {name: 'Payee'});
    await expect(payee).toBeFocused();
    const selectionEnd = await payee.evaluate(element => {
      const input = element as HTMLInputElement;
      return input.selectionEnd;
    });
    expect(selectionEnd).toBe('MUD Coffee'.length);
    await page.keyboard.insertText('New merchant');
    await page.keyboard.press('Tab');
    await expect(row(page, 1)).toContainText('New merchant');
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
  });

  await row(page, 1).focus();
  await page.keyboard.press('N');
  const note = row(page, 1)
    .locator('[data-editor-cell=note]')
    .getByRole('textbox', {name: 'Note'});
  await test.step('Discard a note on Escape and save or clear it on blur', async () => {
    await expect(note).toBeFocused();
    await note.fill('discard this');
    await page.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
    await expect(row(page, 1)).toBeFocused();

    await page.keyboard.press('N');
    await expect(note).toHaveValue('');
    await note.fill('Saved in the grid');
    const commands = page.getByRole('button', {name: /^Commands/});
    await commands.focus();
    await expect(row(page, 1).locator('[data-editor-cell=note]')).toHaveText(
      'Saved in the grid',
    );
    await expect(commands).toBeFocused();

    await row(page, 1).focus();
    await page.keyboard.press('N');
    await expect(note).toHaveValue('Saved in the grid');
    await note.clear();
    await page.keyboard.press('Tab');
    await expect(row(page, 1).locator('[data-editor-cell=note]')).toBeEmpty();
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
  });

  await test.step('Open bulk editors for selected rows', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('X');
    await page.keyboard.press('J');
    await page.keyboard.press('X');
    await page.keyboard.press('P');
    await expect(dialog(page)).toHaveAccessibleName('Set payee · 2 transactions');
    await page.keyboard.press('Escape');
    await page.keyboard.press('N');
    await expect(dialog(page)).toHaveAccessibleName('Replace notes · 2 transactions');
    await page.keyboard.press('Escape');
    await page.keyboard.press('D');
    await expect(dialog(page)).toHaveAccessibleName(
      'Set transaction date · 2 transactions',
    );
  });
});

test('review filter offers the available changes to the current review status', async ({
  page,
}) => {
  await ready(page);
  const filter = page.getByRole('button', {name: 'Filter', exact: true});
  const reviewed = dialog(page).getByRole('option', {name: 'Reviewed', exact: true});
  const unreviewed = dialog(page).getByRole('option', {name: 'Unreviewed', exact: true});
  const anyStatus = dialog(page).getByRole('option', {
    name: 'Any review status',
    exact: true,
  });

  await test.step('Choose a status and check the available actions', async () => {
    await filter.click();
    await expect(unreviewed.or(reviewed)).toHaveText(['Unreviewed', 'Reviewed']);
    await expect(anyStatus).toHaveCount(0);
    await unreviewed.click();

    await filter.click();
    await expect(unreviewed).toHaveCount(0);
    await expect(anyStatus).toBeVisible();
    await reviewed.click();
  });

  await filter.click();
  await expect(reviewed).toHaveCount(0);
  await expect(unreviewed).toBeVisible();
  await anyStatus.click();

  await filter.click();
  await expect(anyStatus).toHaveCount(0);
  await expect(reviewed).toBeVisible();
  await expect(unreviewed).toBeVisible();
});

test('month shortcuts and review advance work with row focus', async ({page}) => {
  await ready(page);
  await test.step('Advance to the next unreviewed transaction', async () => {
    await page.getByRole('button', {name: 'Filter', exact: true}).click();
    await dialog(page).getByRole('option', {name: 'Unreviewed', exact: true}).click();
    await row(page, 1).focus();
    await page.keyboard.press('R');
    await expect(row(page, 1)).toHaveCount(0);
    await expect(row(page, 2)).toBeFocused();
  });
  const budget = page.getByRole('button', {name: 'Budget', exact: true});
  await expect(budget).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Shift+[');
  await expect(row(page, 101)).toBeVisible();
  await page.keyboard.press('Shift+]');
  await expect(row(page, 2)).toBeVisible();
  await expect(budget).toHaveAttribute('aria-expanded', 'true');
  await test.step('Return through the month picker and undo the status change', async () => {
    await page.keyboard.press('Shift+[');
    await expect(row(page, 101)).toBeVisible();
    await page.keyboard.press('G');
    await page.keyboard.press('M');
    await expect(dialog(page)).toHaveAccessibleName('Go to month');
    await dialog(page).getByRole('combobox').fill(currentMonth());
    await page.keyboard.press('Enter');
    await expect(row(page, 2)).toBeVisible();
    await expect(row(page, 1)).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(row(page, 1)).toBeVisible();
  });
});

test('bulk date change moves across months and can be undone from another month', async ({
  page,
}) => {
  await test.step('Move two transactions into the previous month', async () => {
    await ready(page);
    await row(page, 1).focus();
    await page.keyboard.press('X');
    await page.keyboard.press('J');
    await page.keyboard.press('X');
    await page.keyboard.press('D');
    const next = shiftMonth(currentMonth(), -1);
    const [year, month] = next.split('-');
    await dialog(page).getByRole('spinbutton', {name: /month/i}).press(month[0]);
    await page.keyboard.press(month[1]);
    await dialog(page).getByRole('spinbutton', {name: /day/i}).press('1');
    const yearInput = dialog(page).getByRole('spinbutton', {name: /year/i});
    await yearInput.focus();
    for (const digit of year) {
      await page.keyboard.press(digit);
    }
    await dialog(page).getByRole('button', {name: 'Apply date'}).click();
    await expect(row(page, 1)).toHaveCount(0);
    await expect(row(page, 2)).toHaveCount(0);
  });
  await test.step('Undo and redo while viewing that month', async () => {
    await page.getByRole('button', {name: 'Previous month'}).click();
    await expect(row(page, 1)).toBeVisible();
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
    await page.keyboard.press('Control+z');
    await expect(row(page, 1)).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Redo', exact: true})).toBeEnabled();
    await page.keyboard.press('Control+Shift+z');
    await expect(row(page, 1)).toBeVisible();
  });
});

for (const {
  platform,
  userAgent,
  modifier,
  command,
  redo,
  group,
  ungroup,
  clear,
  toggle,
  reset,
} of [
  {
    platform: 'MacIntel',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    modifier: 'Meta',
    command: '⌘ K',
    redo: '⇧ ⌘ Z',
    group: '⌘ G',
    ungroup: '⇧ ⌘ G',
    clear: '⌃ F',
    toggle: '⌘ Enter',
    reset: '⌥ Enter',
  },
  {
    platform: 'Win32',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    modifier: 'Control',
    command: 'Ctrl+K',
    redo: 'Ctrl+Shift+Z',
    group: 'Ctrl+G',
    ungroup: 'Ctrl+Shift+G',
    clear: 'Ctrl+F',
    toggle: 'Ctrl+Enter',
    reset: 'Alt+Enter',
  },
]) {
  test.describe(platform, () => {
    test.use({userAgent});

    test('shortcut hints and command activation use the platform modifier', async ({
      page,
    }) => {
      await page.addInitScript(value => {
        Object.defineProperty(navigator, 'platform', {get: () => value});
      }, platform);
      await ready(page);

      const commands = page.getByRole('button', {name: /^Commands/});
      await expect(commands.locator('kbd [aria-hidden="true"]')).toHaveText(command);
      await page.keyboard.press(`${modifier}+k`);
      await expect(dialog(page)).toHaveAccessibleName('Commands');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+/');
      const help = dialog(page);
      await expect(help).toHaveAccessibleName('Keyboard shortcuts');
      for (const [action, label] of [
        ['Open command palette', command],
        ['Redo', redo],
        ['Group transactions', group],
        ['Ungroup transactions', ungroup],
        ['Clear filters', clear],
        ['Toggle highlighted filter value', toggle],
        ['Reset highlighted tag change', reset],
      ]) {
        const displayed = help
          .getByText(action, {exact: true})
          .locator('..')
          .locator('kbd [aria-hidden="true"]');
        await expect(displayed).toHaveText(label);
      }
    });
  });
}

test('shortcut overlay restores focus and filter modifier adds a second category', async ({
  page,
}) => {
  await ready(page);
  await test.step('Open shortcut help and restore row focus', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('Shift+/');
    await expect(dialog(page)).toHaveAccessibleName('Keyboard shortcuts');
    await expect(
      dialog(page).getByRole('button', {name: 'Close'}).locator('kbd'),
    ).toBeVisible();
    const displayed = dialog(page).locator('kbd [aria-hidden="true"]');
    for (const label of ['←', '→', 'G G']) {
      await expect(displayed.filter({hasText: new RegExp(`^${label}$`)})).toBeVisible();
    }
    for (const label of ['Shift+Up Arrow', 'Shift+Down Arrow', 'G, then G']) {
      await expect(dialog(page).locator('kbd').filter({hasText: label})).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(row(page, 1)).toBeFocused();
  });

  await test.step('Add a second filter value with the modifier key', async () => {
    await page.getByRole('button', {name: 'Filter', exact: true}).click();
    await dialog(page).getByRole('option', {name: 'Category', exact: true}).click();
    const search = dialog(page).getByRole('combobox');
    await search.fill('groceries');
    const groceries = dialog(page).getByRole('option', {name: 'Groceries', exact: true});
    await expect(groceries.locator('svg.lucide-square')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(groceries.locator('svg.lucide-square-check-big')).toBeVisible();
    await expect(
      page.getByRole('button', {name: 'Remove filter Groceries', includeHidden: true}),
    ).toBeAttached();
    await search.fill('transportation');
    await page.keyboard.press('Control+Enter');
    await dialog(page).getByRole('button', {name: 'Done'}).click();
    await expect(row(page, 2)).toBeVisible();
    await expect(row(page, 3)).toBeVisible();
    await expect(row(page, 1)).toHaveCount(0);
  });
});

test('column headers and the sort submenu share order and preserve selection', async ({
  page,
}) => {
  await ready(page);
  const headers = page.getByRole('columnheader');
  const date = page.getByRole('columnheader', {name: 'Date', exact: true});
  const amount = page.getByRole('columnheader', {name: 'Amount', exact: true});
  const review = page.getByRole('columnheader', {name: 'Review', exact: true});
  const displayed = page.locator('tbody tr[data-row-id]');
  await test.step('Show the sortable headers and initial review state', async () => {
    await expect(headers).toHaveCount(8);
    await expect(
      headers.first().getByRole('checkbox', {name: 'Select all visible transactions'}),
    ).toBeVisible();
    await expect(headers.filter({has: page.getByRole('button')})).toHaveText([
      'Date↓',
      'Category↕',
      'Payee↕',
      'Amount↕',
      'Note↕',
      'Tags↕',
      'Review',
    ]);
    await expect(date).toHaveAttribute('aria-sort', 'descending');
    await expect(review.locator('svg.lucide-check')).toBeVisible();
    await expect(
      row(page, 1).getByRole('img', {name: 'Unreviewed'}).locator('svg.lucide-circle'),
    ).toBeVisible();
  });

  await test.step('Sort the selected row by amount', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('X');
    await amount.click();
    await expect(amount).toHaveAttribute('aria-sort', 'ascending');
    await expect(displayed.first()).toHaveAttribute('data-row-id', '1');
    await amount.click();
    await expect(amount).toHaveAttribute('aria-sort', 'descending');
    await expect(displayed.first()).toHaveAttribute('data-row-id', '12');
  });

  await test.step('Sort through the submenu and keep the selection', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('S');
    await expect(dialog(page)).toHaveAccessibleName('Sort by');
    await dialog(page).getByRole('combobox').fill('date');
    await dialog(page).getByRole('option', {name: 'Date Newest first'}).click();
    await expect(date).toHaveAttribute('aria-sort', 'descending');
    await expect(displayed.first()).toHaveAttribute('data-row-id', '1');
    await expect(row(page, 1)).toBeFocused();
    await expect(row(page, 1)).toHaveAttribute('aria-selected', 'true');
  });

  await test.step('Switch between date and review sorting', async () => {
    await amount.click();
    await expect(amount).toHaveAttribute('aria-sort', 'ascending');
    await date.click();
    await expect(date).toHaveAttribute('aria-sort', 'descending');
    await page.keyboard.press('Control+k');
    await dialog(page)
      .getByRole('option', {name: /^Sort by/})
      .click();
    await dialog(page).getByRole('option', {name: 'Date Oldest first'}).click();
    await expect(date).toHaveAttribute('aria-sort', 'ascending');
    await expect(displayed.first()).toHaveAttribute('data-row-id', '12');
    await expect(
      row(page, 9).getByRole('img', {name: 'Reviewed', exact: true}),
    ).toHaveAttribute('data-reviewed', 'true');
    await review.click();
    await expect(review).toHaveAttribute('aria-sort', 'ascending');
    await review.click();
    await expect(review).toHaveAttribute('aria-sort', 'descending');
  });
});

test('clicking away saves the payee and leaves focus at its destination', async ({
  page,
}) => {
  await ready(page);
  const payee = page.getByRole('combobox', {name: 'Payee'});
  const commands = page.getByRole('button', {name: /^Commands/});
  await test.step('Save the payee when opening commands', async () => {
    await row(page, 1).focus();
    await page.keyboard.press('P');
    await payee.fill('New payee on click');
    await commands.click();
    await expect(dialog(page)).toHaveAccessibleName('Commands');
    await page.keyboard.press('Escape');
    await expect(commands).toBeFocused();
    await expect(payee).toHaveCount(0);
    await expect(row(page, 1)).toContainText('New payee on click');
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();
  });

  await row(page, 1).focus();
  await page.keyboard.press('P');
  await payee.fill('Discard this payee');
  await page.keyboard.press('Escape');
  await expect(payee).toHaveCount(0);
  await expect(row(page, 1)).toContainText('New payee on click');
  await page.keyboard.press('J');
  await expect(row(page, 2)).toBeFocused();
});

test('bulk payee and note edits save when leaving the field', async ({page}) => {
  await ready(page);
  await row(page, 1).focus();
  await page.keyboard.press('Shift+J');
  await page.keyboard.press('P');
  const payee = dialog(page).getByRole('combobox', {name: 'Payee'});
  await payee.fill('Joint payee');
  await page.keyboard.press('Tab');
  await expect(dialog(page)).toHaveCount(0);
  for (const id of [1, 2]) {
    await expect(row(page, id)).toContainText('Joint payee');
  }
  await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();

  await row(page, 2).focus();
  await page.keyboard.press('N');
  const note = dialog(page).getByRole('textbox', {name: 'Note'});
  await expect(note).toHaveAttribute('placeholder', 'Mixed notes');
  await note.fill('Joint note');
  await page.keyboard.press('Tab');
  await expect(dialog(page)).toHaveCount(0);
  for (const id of [1, 2]) {
    await expect(row(page, id)).toContainText('Joint note');
  }
});

test('Enter saves notes and pasted line breaks become spaces', async ({page}) => {
  await ready(page);
  const first = row(page, 1);
  const noteCell = (id: number) => row(page, id).locator('[data-editor-cell="note"]');

  await first.focus();
  await page.keyboard.press('N');
  const inline = noteCell(1).getByRole('textbox', {name: 'Note'});
  await inline.fill('Produce\nand bread');
  await expect(inline).toHaveValue('Produce and bread');
  await page.keyboard.press('Enter');
  await expect(noteCell(1)).toHaveText('Produce and bread');
  await expect(first).toBeFocused();

  await page.keyboard.press('Shift+J');
  await page.keyboard.press('N');
  const bulk = dialog(page).getByRole('textbox', {name: 'Note'});
  await bulk.fill('Joint\nnote');
  await page.keyboard.press('Shift+Enter');
  await expect(dialog(page)).toHaveCount(0);
  await expect(noteCell(1)).toHaveText('Joint note');
  await expect(noteCell(2)).toHaveText('Joint note');
});

test('vertical navigation enters the grid at the first or last visible row', async ({
  page,
}) => {
  await ready(page);
  const grid = page.getByRole('grid', {name: 'Transactions'});
  await expect(row(page, 8)).toHaveCount(0);

  for (const [key, id] of [
    ['J', 1],
    ['K', 12],
    ['ArrowDown', 1],
    ['ArrowUp', 12],
    ['Control+d', 1],
    ['Control+u', 12],
  ] as const) {
    await expect(grid.locator(':focus')).toHaveCount(0);
    await page.keyboard.press(key);
    await expect(row(page, id)).toBeFocused();
    await page.keyboard.press('Escape');
  }
});

test('grid has one tab stop and preserves row and cell focus through keyboard navigation', async ({
  page,
}) => {
  await ready(page);
  const grid = page.getByRole('grid', {name: 'Transactions'});
  await test.step('Navigate from the toolbar into grid cells', async () => {
    await page.getByRole('button', {name: 'Search', exact: true}).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', {name: 'Budget', exact: true})).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row(page, 1)).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(row(page, 1).getByRole('checkbox')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 1).getByRole('button', {name: /Change date/})).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 2).getByRole('button', {name: /Change date/})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 2)).toBeFocused();
  });

  const second = row(page, 2);
  const checkbox = second.getByRole('checkbox');
  const date = second.getByRole('button', {name: /Change date/});
  const review = second.locator('[data-editor-cell="review"]');

  await test.step('Tab through controls and leave the grid', async () => {
    await page.keyboard.press('Tab');
    await expect(checkbox).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(date).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(checkbox).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('button', {name: 'Budget', exact: true})).toBeFocused();
  });

  await test.step('Restore cell focus with one grid tab stop', async () => {
    await page.keyboard.press('Tab');
    await expect(checkbox).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(second).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(review).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(grid.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(review).toBeFocused();
    await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);
  });

  await test.step('Extend selection by shift-clicking checkboxes', async () => {
    await row(page, 2).getByRole('checkbox').click();
    await row(page, 4)
      .getByRole('checkbox')
      .click({modifiers: ['Shift']});
    await expect(selection(page)).toHaveCount(3);
    await expect(row(page, 3)).toHaveAttribute('aria-selected', 'true');
  });
});

test('J and K preserve cell focus and Escape clears selection before focus', async ({
  page,
}) => {
  await ready(page);
  await row(page, 2).focus();
  await page.keyboard.press('X');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  const date = (id: number) => row(page, id).getByRole('button', {name: /Change date/});
  await expect(date(2)).toBeFocused();
  await page.keyboard.press('J');
  await expect(date(3)).toBeFocused();
  await page.keyboard.press('K');
  await expect(date(2)).toBeFocused();
  await page.keyboard.press('Shift+J');
  await expect(date(3)).toBeFocused();
  await expect(selection(page)).toHaveCount(2);

  await test.step('Clear selection, then cell focus, then grid focus', async () => {
    await page.keyboard.press('Escape');
    await expect(selection(page)).toHaveCount(0);
    await expect(date(3)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(row(page, 3)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('grid', {name: 'Transactions'}).locator(':focus'),
    ).toHaveCount(0);
  });
});

test('G G and Shift+G jump to the first and last row while preserving column focus and selection', async ({
  page,
}) => {
  await ready(page);
  await page.keyboard.press('Shift+G');
  await expect(row(page, 12)).toBeFocused();
  await page.keyboard.press('X');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');

  const date = (id: number) => row(page, id).getByRole('button', {name: /Change date/});
  await expect(date(12)).toBeFocused();
  await page.keyboard.press('g');
  await expect(date(12)).toBeFocused();
  await page.keyboard.press('g');
  await expect(date(1)).toBeFocused();

  await page.keyboard.press('Shift+G');
  await expect(date(12)).toBeFocused();
  await expect(selection(page)).toHaveCount(1);
  await expect(row(page, 12)).toHaveAttribute('aria-selected', 'true');
});

test('Ctrl+U and Ctrl+D jump half a viewport while preserving column and selection', async ({
  page,
}) => {
  await page.setViewportSize({width: 1200, height: 360});
  await ready(page);
  const date = (id: number) => row(page, id).getByRole('button', {name: /Change date/});

  await date(1).focus();
  await page.keyboard.press('X');
  await page.keyboard.press('Control+d');
  await expect(date(5)).toBeFocused();
  await page.keyboard.press('Control+u');
  await expect(date(1)).toBeFocused();

  await page.setViewportSize({width: 1200, height: 220});
  await page.keyboard.press('Control+d');
  await expect(date(3)).toBeFocused();
  await page.keyboard.press('Control+u');
  await page.keyboard.press('Control+u');
  await expect(date(1)).toBeFocused();
  await expect(selection(page)).toHaveCount(1);
  await expect(row(page, 1)).toHaveAttribute('aria-selected', 'true');
});

test('keyboard focus uses scroll padding and stays put at the end of the grid', async ({
  page,
}) => {
  await page.setViewportSize({width: 1200, height: 360});
  await ready(page);
  await page.keyboard.press('J');
  for (let index = 1; index < 11; index++) {
    await page.keyboard.press('J');
  }
  const last = row(page, 12);
  await expect(last).toBeFocused();
  const bottom = await last.evaluate(element => element.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(330);
  const scroll = await page.evaluate(() => window.scrollY);
  expect(scroll).toBeGreaterThan(0);
  await page.keyboard.press('J');
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
});

test('the header sticks to the viewport and stays aligned as the page scrolls', async ({
  page,
}) => {
  await page.setViewportSize({width: 740, height: 380});
  await ready(page);
  const grid = page.getByRole('grid', {name: 'Transactions'});
  const header = grid.locator('thead');
  const date = grid.getByRole('columnheader', {name: 'Date', exact: true});
  const dateCell = row(page, 1).locator('[data-editor-cell=date]');
  const initial = (await header.boundingBox())!;
  const initialRow = (await row(page, 1).boundingBox())!;

  await page.evaluate(y => window.scrollTo(56, y + 90), initial.y);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(initial.y);
  const scrolled = (await header.boundingBox())!;
  expect(scrolled.y).toBeCloseTo(0, 0);
  expect(scrolled.x).toBeLessThan(initial.x);
  expect((await row(page, 1).boundingBox())!.y).toBeLessThan(initialRow.y);
  expect((await date.boundingBox())!.x).toBe((await dateCell.boundingBox())!.x);
});

test('focused cells offer contextual commands and picker dismissal restores shortcuts', async ({
  page,
}) => {
  await ready(page);
  const target = row(page, 1);
  await target.locator('[data-editor-cell=amount]').click();
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(target).toBeFocused();
  await page.keyboard.press('Home');
  await expect(row(page, 1).getByRole('checkbox')).toBeFocused();
  await test.step('Offer contextual commands and restore the focused control', async () => {
    await page.keyboard.press('Control+k');
    for (const name of [
      /Change category/,
      /Edit payee/,
      /Set transaction date/,
      /Set note/,
      /Set tags/,
      /Mark reviewed/,
    ]) {
      await expect(dialog(page).getByRole('option', {name})).toBeVisible();
    }
    await dialog(page)
      .getByRole('option', {name: /Set note/})
      .click();
    await expect(dialog(page).getByRole('textbox', {name: 'Note'})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(target.getByRole('checkbox')).toBeFocused();
  });

  await test.step('Keep editing shortcuts available after dismissal', async () => {
    for (const [key, title] of [
      ['C', 'Change category'],
      ['T', 'Set tags'],
      ['C', 'Change category'],
    ]) {
      await page.keyboard.press(key);
      await expect(dialog(page)).toHaveAccessibleName(title);
      await page.keyboard.press('Escape');
    }
    await expect(row(page, 1)).toBeFocused();
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toHaveCount(0);
  });
});

test('filter and sort changes are shareable and follow browser history', async ({
  page,
}) => {
  await ready(page);
  const amount = page.getByRole('columnheader', {name: 'Amount', exact: true});
  const reviewedChip = page.getByRole('button', {name: 'Remove filter Reviewed'});
  await amount.click();
  await expect(page).toHaveURL(
    url => url.searchParams.get('sort') === 'amount:ascending',
  );
  await page.getByRole('button', {name: 'Filter', exact: true}).click();
  await dialog(page).getByRole('option', {name: 'Reviewed', exact: true}).click();
  await expect(page).toHaveURL(url => url.searchParams.get('review') === 'reviewed');
  await expect(reviewedChip).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);

  await test.step('Restore filters and sorting through history and reload', async () => {
    await page.goBack();
    await expect(page).toHaveURL(url => !url.searchParams.has('review'));
    await expect(row(page, 1)).toBeVisible();
    await expect(amount).toHaveAttribute('aria-sort', 'ascending');
    await page.goForward();
    await expect(reviewedChip).toBeVisible();
    await page.reload();
    await expect(reviewedChip).toBeVisible();
    await expect(amount).toHaveAttribute('aria-sort', 'ascending');
    await expect(row(page, 9)).toBeVisible();
    await expect(row(page, 1)).toHaveCount(0);
  });
});

test('history navigation clears an editor when its transaction leaves the view', async ({
  page,
}) => {
  await page.goto('/?category=1');
  const target = row(page, 2);
  await page.getByRole('button', {name: 'Remove filter Dining out'}).click();
  await expect(target).toBeVisible();
  await expect(page).toHaveURL(url => !url.searchParams.has('category'));
  await target.focus();
  await page.keyboard.press('N');
  await target
    .getByRole('textbox', {name: 'Note'})
    .fill('Draft that should be discarded');

  await page.goBack();
  await expect(target).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(dialog(page)).toHaveAccessibleName('Commands');
  await page.keyboard.press('Escape');
  await page.goForward();
  await expect(
    target.getByRole('button', {name: /Note for.*Produce and bread/}),
  ).toBeVisible();
});

test('the URL restores multiple filter values and search text', async ({page}) => {
  await page.goto(
    '/?category=2&category=1&tag=2&account=manual%3A1&review=unreviewed&q=Union&sort=payee:ascending&source=shared',
  );
  await expect(row(page, 2)).toBeVisible();
  await expect(page.locator('[data-row-id]')).toHaveCount(1);
  for (const label of ['Groceries', 'Dining out', 'Work', 'Checking', 'Unreviewed']) {
    await expect(
      page.getByRole('button', {name: `Remove filter ${label}`}),
    ).toBeVisible();
  }
  await expect(page.getByRole('button', {name: 'Clear search'})).toHaveText(
    'Search: Union ×',
  );
  const payee = page.getByRole('columnheader', {name: 'Payee', exact: true});
  await expect(payee).toHaveAttribute('aria-sort', 'ascending');

  await page.keyboard.press('Control+F');
  await expect(page).toHaveURL(
    url => [...url.searchParams.keys()].sort().join(',') === 'sort,source',
  );
  await expect(page.locator('[data-row-id]')).toHaveCount(11);
  await expect(payee).toHaveAttribute('aria-sort', 'ascending');
});

test('F opens filters, Ctrl+F clears facets and search, and G T returns to this month', async ({
  page,
}) => {
  await ready(page);
  await test.step('Open the tag filter and apply it', async () => {
    await page.keyboard.press('F');
    await expect(dialog(page)).toHaveAccessibleName('Filter');
    await dialog(page).getByRole('option', {name: 'Tag', exact: true}).click();
    await expect(dialog(page).getByRole('option')).toHaveText([
      'Shared',
      'Travel',
      'Work',
    ]);
    const travel = dialog(page).getByRole('option', {name: 'Travel'});
    await expect(travel.getByTitle('Travel')).toBeVisible();
    await travel.click();
    await expect(page.getByRole('button', {name: 'Remove filter Travel'})).toBeVisible();
  });

  const search = page.getByRole('button', {name: 'Search', exact: true});
  await test.step('Clear facets and search with the shortcut', async () => {
    await search.click();
    await expect(dialog(page)).toHaveAccessibleName('Search');
    await dialog(page).getByRole('textbox').fill('MUD Coffee');
    await dialog(page).getByRole('button', {name: 'Show results'}).click();
    await expect(page.getByRole('button', {name: 'Clear search'})).toBeVisible();
    await page.keyboard.press('Control+F');
    await expect(page.getByRole('button', {name: 'Clear search'})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Remove filter Travel'})).toHaveCount(0);
    await expect(page.locator('[data-row-id]')).toHaveCount(11);
  });

  await test.step('Clear a search with the command picker', async () => {
    await search.click();
    await dialog(page).getByRole('textbox').fill('MUD Coffee');
    await dialog(page).getByRole('button', {name: 'Show results'}).click();
    await page.keyboard.press('Control+k');
    const clearFilters = dialog(page).getByRole('option', {name: /Clear filters/});
    await expect(clearFilters).toHaveAccessibleName('Clear filters Control+F');
    await expect(clearFilters.locator('kbd [aria-hidden="true"]')).toHaveText(
      /^(Ctrl\+|⌃ )F$/,
    );
    await clearFilters.click();
    await expect(page.getByRole('button', {name: 'Clear search'})).toHaveCount(0);
  });

  await test.step('Jump back to the current month', async () => {
    await page.getByRole('button', {name: 'Previous month'}).click();
    await expect(row(page, 101)).toBeVisible();
    await row(page, 101).focus();
    await page.keyboard.press('G');
    await page.keyboard.press('T');
    await expect(row(page, 1)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
  });
});

test('Control shortcuts navigate commands and nested picker results', async ({page}) => {
  await ready(page);
  await page.keyboard.press('Control+k');
  const input = dialog(page).getByRole('combobox');
  async function verifyNavigation() {
    if (!(await input.getAttribute('aria-activedescendant'))) {
      await input.press('ArrowDown');
    }
    await expect(input).toHaveAttribute('aria-activedescendant', /.+/);
    const previous = (await input.getAttribute('aria-activedescendant'))!;

    await input.press('ArrowDown');
    const next = (await input.getAttribute('aria-activedescendant'))!;
    expect(next).not.toBe(previous);
    await input.press('ArrowUp');
    await expect(input).toHaveAttribute('aria-activedescendant', previous);

    await input.press('Control+n');
    await expect(input).toHaveAttribute('aria-activedescendant', next);
    await input.press('Control+p');
    await expect(input).toHaveAttribute('aria-activedescendant', previous);

    await input.press('Control+j');
    await expect(input).toHaveAttribute('aria-activedescendant', next);
    await input.press('Control+k');
    await expect(input).toHaveAttribute('aria-activedescendant', previous);
    await expect(input).toBeFocused();
  }

  await verifyNavigation();
  await input.press('Escape');
  await page.keyboard.press('F');
  await dialog(page).getByRole('option', {name: 'Category', exact: true}).click();
  await verifyNavigation();
});

test('command search shows category values only within the filter scope', async ({
  page,
}) => {
  await ready(page);
  await page.keyboard.press('Control+k');
  const search = dialog(page).getByRole('combobox');
  await test.step('Offer category values in category scope and apply a group', async () => {
    await search.fill('Groceries');
    await expect(dialog(page).getByRole('option', {name: /Groceries/})).toHaveCount(0);
    await search.fill('Category');
    const category = dialog(page).getByRole('option', {
      name: 'Filter › Category',
      exact: true,
    });
    await expect(category.locator('svg')).toBeVisible();
    await category.click();
    await expect(dialog(page)).toHaveAccessibleName('Filter by category');
    const food = dialog(page).getByRole('group', {name: 'Food', exact: true});
    await expect(
      food.getByRole('option', {name: 'Groceries', exact: true}),
    ).toBeVisible();
    const wholeFoodGroup = food.getByRole('option').first();
    await expect(wholeFoodGroup).toHaveAccessibleName('Food All in group');
    await expect(
      dialog(page).getByRole('option', {name: 'Transportation', exact: true}),
    ).toBeVisible();
    await wholeFoodGroup.click();
    await expect(row(page, 2)).toBeVisible();
    await expect(row(page, 5)).toBeVisible();
    await expect(row(page, 3)).toHaveCount(0);
    await page.getByRole('button', {name: 'Remove filter Food', exact: true}).click();
  });

  await test.step('Render comparable category and review icons', async () => {
    await page.keyboard.press('F');
    await expect(dialog(page)).toHaveAccessibleName('Filter');
    const filterCategory = dialog(page).getByRole('option', {
      name: 'Category',
      exact: true,
    });
    const reviewed = dialog(page).getByRole('option', {name: 'Reviewed', exact: true});
    const unreviewed = dialog(page).getByRole('option', {
      name: 'Unreviewed',
      exact: true,
    });
    const reviewedIcon = reviewed.locator('svg.lucide-circle-check');
    const unreviewedIcon = unreviewed.locator('svg.lucide-circle');
    await expect(reviewedIcon).toBeVisible();
    await expect(unreviewedIcon).toBeVisible();
    const iconMeasurements = [
      filterCategory.locator('svg'),
      reviewedIcon,
      unreviewedIcon,
    ].map(icon => icon.boundingBox());

    const [categoryIconBounds, reviewedIconBounds, unreviewedIconBounds] =
      await Promise.all(iconMeasurements);
    expect(reviewedIconBounds?.width).toBe(categoryIconBounds?.width);
    expect(unreviewedIconBounds?.width).toBe(categoryIconBounds?.width);
  });
  await test.step('Toggle a category with the modifier and replace it with Enter', async () => {
    await search.fill('Groceries');
    const groceries = dialog(page).getByRole('option', {
      name: 'Category › Food › Groceries',
      exact: true,
    });
    await expect(groceries).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(groceries).toHaveAccessibleDescription('Filter active');
    await expect(
      page.getByRole('button', {name: 'Remove filter Groceries', includeHidden: true}),
    ).toBeAttached();

    await search.fill('Dining out');
    const diningOutOption = dialog(page).getByRole('option', {
      name: 'Category › Food › Dining out',
      exact: true,
    });

    await expect(diningOutOption).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('button', {name: 'Remove filter Dining out'}),
    ).toBeVisible();
    await expect(page.getByRole('button', {name: 'Remove filter Groceries'})).toHaveCount(
      0,
    );
  });
});

test('command search offers one sort action per column and reverses the active sort', async ({
  page,
}) => {
  await ready(page);
  const search = dialog(page).getByRole('combobox');
  const payeeSort = dialog(page).getByRole('option', {name: /^Sort by › Payee /});
  const payeeHeader = page.getByRole('columnheader', {name: 'Payee'});

  await test.step('Offer one ascending Payee action with its icon and label', async () => {
    await page.keyboard.press('Control+k');
    await expect(payeeSort).toHaveCount(0);
    await search.fill('payee');
    await expect(payeeSort).toHaveCount(1);
    await expect(payeeSort).toHaveAccessibleName('Sort by › Payee A to Z');
    await expect(payeeSort.locator('svg')).toBeVisible();
    const label = payeeSort.getByText('Sort by › Payee', {exact: true});
    const direction = payeeSort.getByText('A to Z', {exact: true});
    await expect(label).toHaveText('Sort by › Payee');
    await expect(direction).toHaveText('A to Z');
    expect((await direction.boundingBox())!.x).toBeGreaterThan(
      (await label.boundingBox())!.x,
    );
    await payeeSort.click();
    await expect(payeeHeader).toHaveAttribute('aria-sort', 'ascending');
  });

  await test.step('Reverse the sort and show the next direction in the submenu', async () => {
    await page.keyboard.press('Control+k');
    await search.fill('sort by payee z to a');
    await expect(payeeSort).toHaveCount(1);
    await expect(payeeSort).toHaveAccessibleName('Sort by › Payee Z to A');
    await payeeSort.click();
    await expect(payeeHeader).toHaveAttribute('aria-sort', 'descending');

    await page.keyboard.press('S');
    const submenuPayeeSort = dialog(page).getByRole('option', {name: /^Payee /});
    await expect(submenuPayeeSort).toHaveCount(1);
    await expect(submenuPayeeSort).toHaveAccessibleName('Payee A to Z');
    await expect(dialog(page).locator('[cmdk-item] svg')).toHaveCount(7);
  });
});

test('category pickers show groups and pin selected entries at opening', async ({
  page,
}) => {
  const triggerErrors: string[] = [];
  page.on('console', entry => {
    if (entry.type() === 'error' && entry.text().includes('triggerIdProp')) {
      triggerErrors.push(entry.text());
    }
  });

  await ready(page);
  const target = row(page, 2);
  await target.focus();
  await page.keyboard.press('C');
  await expect(dialog(page).getByRole('option').first()).toHaveAccessibleName(
    'Groceries',
  );
  const food = dialog(page).getByRole('group', {name: 'Food', exact: true});
  await expect(food.getByRole('option', {name: 'Groceries', exact: true})).toBeVisible();
  await expect(
    dialog(page).getByRole('option', {name: 'Transportation', exact: true}),
  ).toBeVisible();
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+k');
  await dialog(page)
    .getByRole('option', {name: /Change category/})
    .click();
  await expect(dialog(page).getByRole('option').first()).toHaveAccessibleName(
    'Groceries',
  );
  await dialog(page).getByRole('combobox').fill('Food');
  await expect(food.getByRole('option')).toHaveText(['Groceries', 'Dining out']);
  await expect(triggerErrors).toEqual([]);
});

test('tag picker pins current tags and keeps the same order while toggling', async ({
  page,
}) => {
  await ready(page);
  await row(page, 2).focus();
  await page.keyboard.press('T');
  const options = dialog(page).getByRole('option');
  await expect(options.first()).toHaveAccessibleName('Work');
  const order = await options.evaluateAll(items =>
    items.map(
      item => item.querySelector(':scope > span:not([aria-hidden])')?.textContent,
    ),
  );
  await options.first().click();
  await expect(options.first()).toContainText('Remove from all');
  expect(
    await options.evaluateAll(items =>
      items.map(
        item => item.querySelector(':scope > span:not([aria-hidden])')?.textContent,
      ),
    ),
  ).toEqual(order);
  await dialog(page).getByRole('button', {name: 'Apply tags'}).click();
  await expect(row(page, 2).locator('[data-editor-cell=tags]')).toBeEmpty();
  await expect(row(page, 1).locator('[data-editor-cell=note]')).toBeEmpty();
});

test('Enter saves typed payees in inline and bulk editors', async ({page}) => {
  await ready(page);
  const first = row(page, 1);
  const inline = first.getByRole('combobox', {name: 'Payee'});

  await first.focus();
  await page.keyboard.press('P');
  await inline.fill('Superior');
  await expect(page.getByRole('option', {name: 'Superiority Burger'})).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(
    first.getByRole('button', {name: 'Edit payee for Superior'}),
  ).toBeVisible();
  await expect(first).toBeFocused();

  await page.keyboard.press('P');
  await expect(inline).toHaveValue('Superior');
  await page.keyboard.press('Enter');
  await expect(first).toBeFocused();

  await test.step('Save a typed payee across the selected rows', async () => {
    await page.keyboard.press('Shift+J');
    await page.keyboard.press('P');
    const bulk = dialog(page).getByRole('combobox', {name: 'Payee'});
    await bulk.fill('Another merchant');
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeHidden();
    for (const id of [1, 2]) {
      await expect(
        row(page, id).getByRole('button', {name: 'Edit payee for Another merchant'}),
      ).toBeVisible();
    }
  });
});

test('payee suggestions float below the input and can save a known payee', async ({
  page,
}) => {
  await ready(page);
  await row(page, 1).focus();
  await page.keyboard.press('P');
  const input = row(page, 1).getByRole('combobox', {name: 'Payee'});
  await input.fill('Superior');
  await test.step('Place suggestions below the payee input', async () => {
    const suggestion = page.getByRole('option', {name: 'Superiority Burger'});
    await expect(suggestion).toBeVisible();
    await expect(row(page, 1).getByRole('option')).toHaveCount(0);
    const inputBounds = (await input.boundingBox())!;
    const listBounds = (await page.getByRole('listbox').locator('..').boundingBox())!;
    expect(Math.abs(listBounds.x - inputBounds.x)).toBeLessThan(2);
    expect(listBounds.y).toBeGreaterThan(inputBounds.y + inputBounds.height);
  });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(row(page, 1)).toContainText('Superiority Burger');
  await expect(row(page, 1)).toBeFocused();
  await test.step('Save a suggested payee with a pointer click', async () => {
    await expect(page.getByRole('button', {name: 'Undo', exact: true})).toBeEnabled();

    await page.keyboard.press('P');
    await input.fill('Union');
    await page.getByRole('option', {name: 'Union Square Greenmarket'}).click();
    await expect(input).toHaveCount(0);
    await expect(row(page, 1)).toContainText('Union Square Greenmarket');
    await expect(row(page, 1)).toBeFocused();
  });
});

test('bulk commands align counts and R reviews the selection with confirmation', async ({
  page,
}) => {
  await ready(page);
  await page.keyboard.press('J');
  await page.keyboard.press('Shift+J');
  const toolbar = page.getByRole('button', {name: 'Search', exact: true}).locator('..');
  await expect(toolbar.getByRole('status')).toHaveText('2 transactions selected');
  await page.keyboard.press('Control+k');
  const category = dialog(page)
    .getByRole('option', {name: /Change category/})
    .getByText('2 transactions');
  const payee = dialog(page)
    .getByRole('option', {name: /Set payee/})
    .getByText('2 transactions');
  await expect(category).toBeVisible();
  const [categoryBounds, payeeBounds] = await Promise.all([
    category.boundingBox(),
    payee.boundingBox(),
  ]);
  expect(categoryBounds?.x).toBe(payeeBounds?.x);
  const reviewedShortcut = dialog(page)
    .getByRole('option', {name: /Mark 2 reviewed/})
    .locator('kbd [aria-hidden="true"]');

  await expect(reviewedShortcut).toHaveText('R');
  await page.keyboard.press('Escape');
  await page.keyboard.press('R');
  await expect(
    row(page, 1).getByRole('img', {name: 'Reviewed', exact: true}),
  ).toBeVisible();
  await expect(
    row(page, 2).getByRole('img', {name: 'Reviewed', exact: true}),
  ).toBeVisible();
  await expect(page.getByText('Marked reviewed', {exact: true})).toBeVisible();
});

test('monthly budget stays pinned, scrolls independently, and toggles with ]', async ({
  page,
}) => {
  await page.setViewportSize({width: 1280, height: 260});
  await ready(page);
  const budget = page.getByRole('complementary', {name: 'Monthly budget'});
  const toggle = page.getByRole('button', {name: 'Budget', exact: true});
  const grid = page.getByRole('grid', {name: 'Transactions'});
  const {heading, initial, headingInset} =
    await test.step('Align the budget with the viewport and banner', async () => {
      await expect(budget.getByRole('meter', {name: 'Food budget used'})).toBeVisible();
      const bar = (await page.getByRole('banner').boundingBox())!;
      const initial = (await budget.boundingBox())!;
      const heading = budget.getByRole('heading', {name: 'Monthly budget'});
      const headingInset = (await heading.boundingBox())!.y - initial.y;
      expect(headingInset).toBeGreaterThan(0);
      const width = await page.evaluate(() => document.documentElement.clientWidth);
      expect(initial.y).toBeCloseTo(bar.y + bar.height, 0);
      expect(initial.x + initial.width).toBeCloseTo(width, 0);
      expect(initial.height).toBeCloseTo(260, 0);
      return {heading, initial, headingInset};
    });

  const pinned = await test.step('Pin the budget during page scrolling', async () => {
    await page.mouse.move(400, 200);
    for (const delta of [16, 16, 16, 82, 60]) {
      const scroll = await page.evaluate(() => window.scrollY);
      await page.mouse.wheel(0, delta);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scroll + delta);
      const top = Math.max(0, initial.y - scroll - delta);
      await expect
        .poll(async () => Math.abs((await budget.boundingBox())!.y - top))
        .toBeLessThan(1);
      const bounds = (await budget.boundingBox())!;
      expect(bounds.height).toBeCloseTo(initial.height, 0);
      expect((await heading.boundingBox())!.y - bounds.y).toBeCloseTo(headingInset, 0);
    }
    await page.mouse.wheel(0, 5000);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollHeight - innerHeight - scrollY,
        ),
      )
      .toBeLessThan(1);
    const pinned = (await budget.boundingBox())!;
    expect(pinned.y).toBeCloseTo(0, 0);
    expect(pinned.y + pinned.height).toBeCloseTo(260, 0);
    return pinned;
  });

  await test.step('Scroll budget content independently', async () => {
    const content = budget.getByRole('list').first().locator('..');
    const headingTop = (await heading.boundingBox())!.y;
    const scroll = await page.evaluate(() => window.scrollY);
    expect(await content.evaluate(element => element.scrollTop)).toBe(0);

    await page.mouse.move(pinned.x + pinned.width / 2, pinned.y + pinned.height / 2);
    await page.mouse.wheel(0, 80);
    await expect
      .poll(() => content.evaluate(element => element.scrollTop))
      .toBeGreaterThan(0);
    expect((await heading.boundingBox())!.y).toBe(headingTop);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  });

  await test.step('Toggle the budget and keep it beside the grid at narrow widths', async () => {
    const expandedGrid = (await grid.boundingBox())!.width;
    await page.keyboard.press(']');
    await expect(budget).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect((await grid.boundingBox())!.width).toBeGreaterThan(expandedGrid);

    await page.keyboard.press(']');
    await expect(budget).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.setViewportSize({width: 960, height: 260});
    const narrowBudget = (await budget.boundingBox())!;
    const narrowGrid = (await grid.boundingBox())!;
    expect(narrowBudget.x).toBeGreaterThanOrEqual(narrowGrid.x + narrowGrid.width);
    await toggle.click();
    await expect(budget).toBeHidden();
  });
});

test('budget category groups expand and collapse independently', async ({page}) => {
  await ready(page);
  const budget = page.getByRole('complementary', {name: 'Monthly budget'});
  const food = budget.locator('details').filter({hasText: 'Food'});
  await expect(food.getByRole('meter', {name: 'Food budget used'})).toHaveAttribute(
    'max',
    '500',
  );
  await expect(food.getByRole('meter', {name: 'Groceries budget used'})).toBeVisible();
  const summary = food.locator('summary');
  const chevron = summary.locator('svg');
  await expect(chevron).toHaveCSS('rotate', '90deg');
  await summary.press('Enter');
  await expect(chevron).toHaveCSS('rotate', 'none');
  await expect(food.getByRole('meter', {name: 'Groceries budget used'})).toBeHidden();
  await expect(budget.getByRole('meter', {name: 'Shopping budget used'})).toBeVisible();
  await expect(budget.getByRole('img', {name: 'Fees has no budget target'})).toHaveCSS(
    'background-image',
    /repeating-linear-gradient/,
  );
});

async function invokeTransactionCommand(page: Page, label: string) {
  await page.getByRole('button', {name: 'Commands'}).click();
  await dialog(page).getByRole('combobox').fill(label);
  await dialog(page)
    .getByRole('option')
    .filter({has: page.getByText(label, {exact: true})})
    .click();
}

test('groups selected transactions from the palette and restores them with undo', async ({
  page,
}) => {
  await ready(page);
  await row(page, 1).getByRole('checkbox').check();
  await row(page, 2).getByRole('checkbox').check();
  await invokeTransactionCommand(page, 'Group transactions');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(row(page, 2)).toHaveCount(0);
  await expect(page.getByRole('grid').getByText('$14.67', {exact: true})).toBeVisible();

  const group = page.locator('[data-row-id]').filter({
    has: page.getByText('$14.67', {exact: true}),
  });
  await expect(group).toBeFocused();

  await page.keyboard.press('ControlOrMeta+z');
  await expect(row(page, 1).getByRole('checkbox')).toBeChecked();
  await expect(row(page, 2).getByRole('checkbox')).toBeChecked();

  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(row(page, 2)).toHaveCount(0);
  await expect(page.getByRole('grid').getByText('$14.67', {exact: true})).toBeVisible();
});

test('grouping restores focus when the result falls outside the active filter', async ({
  page,
}) => {
  await page.goto('/?tag=1');
  await row(page, 1).getByRole('checkbox').check();
  await row(page, 3).getByRole('checkbox').check();
  await row(page, 1).focus();

  await invokeTransactionCommand(page, 'Group transactions');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(page.getByText('Grouped transactions', {exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: /^Commands/})).toBeFocused();
});

test('the group shortcut handles eligible selections with grid focus', async ({page}) => {
  await ready(page);
  const browserFindAvailable = () =>
    page.evaluate(() => {
      const mac = navigator.platform.startsWith('Mac');
      return document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'g',
          code: 'KeyG',
          metaKey: mac,
          ctrlKey: !mac,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  await row(page, 1).getByRole('checkbox').check();
  await row(page, 1).focus();
  expect(await browserFindAvailable()).toBe(true);

  await row(page, 2).getByRole('checkbox').check();
  await page.getByRole('button', {name: /^Commands/}).focus();
  expect(await browserFindAvailable()).toBe(true);

  await row(page, 1).focus();
  await page.keyboard.press('ControlOrMeta+g');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(row(page, 2)).toHaveCount(0);
  await expect(page.getByRole('grid').getByText('$14.67', {exact: true})).toBeVisible();
});

for (const openWith of ['shortcut', 'button'] as const) {
  test(`ungroups a focused group from the palette opened by ${openWith}`, async ({
    page,
  }) => {
    await ready(page);
    await row(page, 1).getByRole('checkbox').check();
    await row(page, 2).getByRole('checkbox').check();
    await invokeTransactionCommand(page, 'Group transactions');

    const group = page.getByRole('row').filter({
      has: page.getByText('$14.67', {exact: true}),
    });
    await expect(page.getByText('10 transactions', {exact: true})).toBeVisible();
    await group.focus();
    await expect(selection(page)).toHaveCount(0);

    if (openWith === 'shortcut') {
      await page.keyboard.press('ControlOrMeta+k');
    } else {
      await page.getByRole('button', {name: 'Commands'}).click();
    }

    await dialog(page).getByRole('combobox').fill('Ungroup transactions');
    await dialog(page)
      .getByRole('option', {name: /^Ungroup transactions\b/})
      .click();
    await expect(group).toHaveCount(0);
    await expect(row(page, 1)).toBeVisible();
    await expect(row(page, 2)).toBeVisible();

    await page.keyboard.press('ControlOrMeta+z');
    await expect(group).toBeVisible();
  });
}

test('ungroups selected groups and keeps individual transactions selected', async ({
  page,
}) => {
  await ready(page);
  await test.step('Keep Ungroup unavailable for ordinary transactions', async () => {
    await row(page, 5).getByRole('checkbox').check();
    await page.getByRole('button', {name: 'Commands'}).click();
    await dialog(page).getByRole('combobox').fill('Ungroup transactions');
    await expect(
      dialog(page).getByRole('option', {name: /^Ungroup transactions\b/}),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await row(page, 5).getByRole('checkbox').uncheck();
  });

  for (const [first, second] of [
    [1, 2],
    [3, 4],
  ]) {
    await row(page, first).getByRole('checkbox').check();
    await row(page, second).getByRole('checkbox').check();
    await invokeTransactionCommand(page, 'Group transactions');
    await expect(row(page, first)).toHaveCount(0);
  }

  const groups = ['$14.67', '$40.15'].map(amount =>
    page.getByRole('row').filter({has: page.getByText(amount, {exact: true})}),
  );
  for (const group of groups) {
    await group.getByRole('checkbox').check();
  }
  await row(page, 5).getByRole('checkbox').check();
  await row(page, 5).focus();
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await expect(selection(page)).toHaveCount(1);
  await expect(row(page, 5)).toHaveAttribute('aria-selected', 'true');
  for (const id of [1, 2, 3, 4]) {
    await expect(row(page, id)).toBeVisible();
  }

  await page.keyboard.press('ControlOrMeta+z');
  for (const group of groups) {
    await expect(group).toBeVisible();
  }

  await page.keyboard.press('ControlOrMeta+Shift+z');
  for (const group of groups) {
    await expect(group).toHaveCount(0);
  }
});

test('merges selected groups and individual transactions as one undoable edit', async ({
  page,
}) => {
  await ready(page);
  for (const [first, second] of [
    [1, 2],
    [3, 4],
  ]) {
    await row(page, first).getByRole('checkbox').check();
    await row(page, second).getByRole('checkbox').check();
    await invokeTransactionCommand(page, 'Group transactions');
    await expect(row(page, first)).toHaveCount(0);
  }

  const groupWithAmount = (amount: string) =>
    page.getByRole('row').filter({has: page.getByText(amount, {exact: true})});
  const originals = ['$14.67', '$40.15'].map(groupWithAmount);
  for (const group of originals) {
    await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
    await group.getByRole('checkbox').check();
  }
  await row(page, 5).getByRole('checkbox').check();
  await row(page, 5).focus();
  await page.keyboard.press('ControlOrMeta+g');

  const merged = groupWithAmount('$84.45');
  await expect(merged).toHaveAttribute('data-row-id', /^[0-9]+$/);
  await expect(merged).toContainText('MUD Coffee');
  await expect(merged).toBeFocused();
  await expect(row(page, 5)).toHaveCount(0);
  for (const group of originals) {
    await expect(group).toHaveCount(0);
  }

  await test.step('Replay the group merge', async () => {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(merged).toHaveCount(0);
    await expect(row(page, 5)).toBeVisible();
    await expect(row(page, 5)).toHaveAttribute('aria-selected', 'true');
    for (const group of originals) {
      await expect(group).toHaveAttribute('aria-selected', 'true');
      await expect(group).toHaveAttribute('data-row-id', /^[0-9]+$/);
    }

    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(merged).toHaveAttribute('data-row-id', /^[0-9]+$/);
    await expect(row(page, 5)).toHaveCount(0);
  });
});
