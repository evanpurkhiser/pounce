import {transactionRef, type Row} from './api';
import type {EditKind} from './editChanges';
import {
  describe,
  hasGroupMembers,
  planMembership,
  resolveGroupTargets,
  sameGroups,
  type GroupEdit,
} from './groupMembership';

type GroupIntent = Exclude<GroupEdit['group'], {kind: 'membership'}>;
type GroupChange = Extract<GroupEdit['group'], {kind: 'membership'}>;
type GroupSnapshot = GroupChange['after'][number];
interface Layout {
  parents: Row[];
  members: Row[];
  target: GroupSnapshot[];
}

function intentLayout(rows: Row[], intent: GroupIntent): Layout | undefined {
  const byId = new Map(rows.map(row => [row.id, row]));
  const byRef = new Map(
    rows.filter(row => row.is_group_parent).map(row => [transactionRef(row), row.id]),
  );
  const resolved = resolveGroupTargets(intent, ref => byRef.get(ref));
  const selected = resolved.ids.flatMap(id => byId.get(id) ?? []);
  const parents = selected.filter(row => row.is_group_parent);
  const members = parents.flatMap(row => row.children ?? []);
  return planMembership(resolved, selected, {parents, members});
}

function replayLayout(
  rows: Row[],
  {before, after}: GroupChange,
  kind: EditKind,
): Layout | undefined {
  const ids = new Set([...before, ...after].flatMap(group => group.ids));
  const parents = rows.filter(
    row =>
      row.is_group_parent &&
      row.children?.length &&
      row.children.every(child => ids.has(child.id)),
  );
  const members = [
    ...parents.flatMap(row => row.children ?? []),
    ...rows.filter(row => ids.has(row.id)),
  ];
  const available = new Set(members.map(row => row.id));
  if ([...ids].some(id => !available.has(id))) {
    return undefined;
  }

  const [expected, target] = kind === 'undo' ? [after, before] : [before, after];
  if (parents.some(parent => parent.status === 'delete_pending')) {
    return undefined;
  }

  const current = describe(parents);
  if (!sameGroups(current, expected) && !sameGroups(current, target)) {
    return undefined;
  }

  return {parents, members, target};
}

// A member belongs to only one group, so its smallest ID identifies the preview.
function groupPreviewId(ids: number[]) {
  return -ids.reduce((smallest, member) => Math.min(smallest, member));
}

function previewParent(
  group: GroupSnapshot,
  parents: Row[],
  members: Map<number, Row>,
  baseCurrency?: Row['currency'],
): Row | undefined {
  // Keep the real row once Lunch Money has confirmed this membership.
  const existing = parents.find(row => hasGroupMembers(row, group.ids));
  if (
    existing &&
    existing.status !== 'delete_pending' &&
    sameGroups(describe([existing]), [group])
  ) {
    return group.ref ? {...existing, groupRef: group.ref} : existing;
  }

  const children = group.ids.flatMap(id => members.get(id) ?? []);
  const first = children[0];
  if (!first || children.length !== group.ids.length) {
    return undefined;
  }

  const sameCurrency = children.every(row => row.currency === first.currency);
  const currency = sameCurrency ? first.currency : baseCurrency;
  if (!currency) {
    return undefined;
  }

  const id = groupPreviewId(group.ids);
  return {
    id,
    groupRef: group.ref,
    date: group.date,
    payee: group.payee,
    category_id: group.category_id ?? null,
    notes: group.notes ?? null,
    tag_ids: group.tag_ids ?? [],
    status: group.status ?? 'reviewed',
    currency,
    amount: children
      .reduce((sum, row) => sum + (sameCurrency ? Number(row.amount) : row.to_base), 0)
      .toFixed(4),
    to_base: children.reduce((sum, row) => sum + row.to_base, 0),
    created_at: first.created_at,
    updated_at: first.updated_at,
    is_pending: false,
    is_group_parent: true,
    group_parent_id: null,
    split_parent_id: null,
    manual_account_id: null,
    plaid_account_id: null,
    recurring_id: null,
    external_id: null,
    source: null,
    children: children.map(row => ({...row, group_parent_id: id})),
  };
}

export function projectGroupRows(
  rows: Row[],
  edit: GroupEdit['group'],
  kind: EditKind,
  baseCurrency?: Row['currency'],
) {
  const layout =
    edit.kind === 'membership'
      ? replayLayout(rows, edit, kind)
      : intentLayout(rows, edit);
  if (!layout) {
    // The cache can publish the confirmed group before its queue receipt settles.
    const output = edit.kind === 'group' && edit.output;
    return output
      ? rows.map(row =>
          hasGroupMembers(row, output.members) ? {...row, groupRef: output.ref} : row,
        )
      : rows;
  }

  const {parents, members, target} = layout;
  const memberRows = new Map(members.map(row => [row.id, row]));
  const nextParents = target.flatMap(
    group => previewParent(group, parents, memberRows, baseCurrency) ?? [],
  );
  if (nextParents.length !== target.length) {
    return rows;
  }

  const affected = new Set([...parents, ...members].map(row => row.id));
  const grouped = new Set(target.flatMap(group => group.ids));
  return [
    ...rows.filter(row => !affected.has(row.id)),
    ...[...memberRows.values()]
      .filter(row => !grouped.has(row.id))
      .map(row => ({...row, group_parent_id: null})),
    ...nextParents,
  ];
}

export function withGroupOrder(row: Row): Row {
  if (!row.is_group_parent || !row.children?.length) {
    return row;
  }

  // The order stays stable when Lunch Money assigns the group a server ID.
  return {...row, orderId: Math.max(...row.children.map(child => child.id))};
}
