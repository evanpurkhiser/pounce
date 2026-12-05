import {expect, test} from '@playwright/test';

import {existingGroupRef, transactionRef, type Row} from '../src/data/api';
import {demoSource} from '../src/data/demo';
import {
  canChangeGroupMembership,
  groupIntent,
  planMembership,
} from '../src/data/groupMembership';
import {projectGroupRows} from '../src/data/groupProjection';

test('group projection uses the same membership and details as the write plan', async () => {
  const demo = demoSource();
  const members = await Promise.all([demo.get(1), demo.get(2)]);
  const intent = groupIntent('group', members);
  const plan = planMembership(intent, members, {parents: [], members: []});
  const [preview] = projectGroupRows(members, intent, 'save');

  expect(preview).toMatchObject({id: -1, is_group_parent: true, amount: '14.6700'});
  expect(preview.children?.map(row => row.id)).toEqual(plan?.target[0].ids);
  expect(preview.payee).toBe(plan?.target[0].payee);
  expect(preview.groupRef).toBe(plan?.target[0].ref);
});

test('membership planning rejects a stale selection and preserves an existing group reference', async () => {
  const demo = demoSource();
  const [first, second, third] = await Promise.all([
    demo.get(1),
    demo.get(2),
    demo.get(3),
  ]);
  const original: Row = {
    ...first,
    id: 1000,
    is_group_parent: true,
    children: [first, second],
  };
  const intent = groupIntent('ungroup', [original]);
  const updated = {...original, children: [first, third]};
  const current = {parents: [updated], members: updated.children};

  expect(planMembership(intent, [updated], current)).toBeUndefined();
  expect(projectGroupRows([updated], intent, 'save')).toEqual([updated]);
  const ref = existingGroupRef(original.id);
  expect(transactionRef(original)).toBe(ref);
  expect(transactionRef({...original, id: 1001, groupRef: ref})).toBe(ref);
});

test('undo previews only when the source or target membership matches', async () => {
  const demo = demoSource();
  const [first, second] = await Promise.all([demo.get(1), demo.get(2)]);
  const intent = groupIntent('group', [first, second]);
  const plan = planMembership(intent, [first, second], {
    parents: [],
    members: [],
  })!;
  const [group] = projectGroupRows([first, second], intent, 'save');
  const edit = {kind: 'membership' as const, before: [], after: plan.target};
  const changed = {...group, payee: 'Changed elsewhere'};

  expect(projectGroupRows([changed], edit, 'undo')).toEqual([changed]);
  expect(projectGroupRows([group], edit, 'undo').map(row => row.id)).toEqual([
    first.id,
    second.id,
  ]);
  expect(projectGroupRows([first, second], edit, 'undo')).toEqual([first, second]);
});

test('a recurring group is ineligible for a membership change', async () => {
  const demo = demoSource();
  const [first, second] = await Promise.all([demo.get(1), demo.get(2)]);
  const group: Row = {
    ...first,
    id: 1000,
    is_group_parent: true,
    children: [first, second],
  };
  expect(canChangeGroupMembership(group)).toBe(true);
  expect(canChangeGroupMembership({...group, recurring_id: 7})).toBe(false);
});
