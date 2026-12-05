import {expect, test} from '@playwright/test';

import {liveSource} from '../src/data/api';
import {demoSource} from '../src/data/demo';

test('plans bulk and individual Lunch Money transaction writes', async () => {
  const sample = await demoSource().get(1);
  const regular = Array.from({length: 502}, (_, index) => ({
    original: {...sample, id: index + 1},
  }));
  const individual = [
    {is_split_parent: true},
    {split_parent_id: 600},
    {is_group_parent: true},
    {group_parent_id: 700},
  ].map((flags, index) => ({original: {...sample, ...flags, id: 600 + index}}));

  const batches = liveSource('test-token').planUpdates([...regular, ...individual]);

  expect(batches).toEqual([
    regular.slice(0, 500),
    regular.slice(500),
    ...individual.map(update => [update]),
  ]);
});
