import {expect, test} from '@playwright/test';

import {categoryFromKey, categoryKey, createCategories} from '../src/data/categories';

test('empty category groups remain filter choices and category zero stays uncategorized', () => {
  const categories = createCategories([{id: 10, name: 'Food', children: []}]);

  expect(categories.filterChoices.map(choice => choice.id)).toEqual(['0', '10']);
  expect(categories.assignableChoices.map(choice => choice.id)).toEqual(['0']);

  const matches = categories.matcher([categoryKey(null)]);
  expect(categoryFromKey(categoryKey(null))).toBeNull();
  expect(matches(null)).toBe(true);
  expect(matches(0)).toBe(true);
  expect(matches(10)).toBe(false);
});
