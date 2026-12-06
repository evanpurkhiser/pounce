import {
  existingGroupRef,
  isGroupPreview,
  newGroupRef,
  type Group,
  type GroupRef,
  type Row,
} from './api';
import {equalField} from './editChanges';

interface ExpectedParent {
  id: number;
  ref?: GroupRef;
  members: number[];
}

export type GroupIntent = {expectedParents?: ExpectedParent[]} & (
  | {kind: 'group'; ids: number[]; output?: {ref: GroupRef; members: number[]}}
  | {kind: 'ungroup'; ids: number[]}
);

export type GroupSnapshot = Group & {ref?: GroupRef};

export interface GroupChange {
  kind: 'membership';
  before: GroupSnapshot[];
  after: GroupSnapshot[];
}

export interface GroupEdit {
  kind: 'membership';
  label: string;
  group: GroupIntent | GroupChange;
  selection?: string[];
}

export interface GroupState {
  members: Row[];
  parents: Row[];
}

export function canGroupTransaction(row: Row) {
  return (
    !row.is_split_parent &&
    !row.is_group_parent &&
    typeof row.group_parent_id !== 'number' &&
    typeof row.recurring_id !== 'number' &&
    !row.is_pending &&
    row.status !== 'delete_pending'
  );
}

export function canChangeGroupMembership(row: Row) {
  return (
    row.is_group_parent &&
    !isGroupPreview(row) &&
    !row.is_pending &&
    row.status !== 'delete_pending' &&
    typeof row.recurring_id !== 'number' &&
    !row.files?.length &&
    (row.children?.length ?? 0) >= 2
  );
}

export function canGroupSelection(rows: Row[]) {
  return (
    rows.length >= 2 &&
    rows.every(
      row => !isGroupPreview(row) && (row.is_group_parent || canGroupTransaction(row)),
    )
  );
}

function groupDetails(row: Row, ids: number[]): Group {
  const {date, payee, category_id, notes, status, tag_ids} = row;
  if (status === 'delete_pending') {
    throw new Error(`Transaction #${row.id} has a pending deletion.`);
  }

  return {ids, date, payee, category_id, notes, status, tag_ids};
}

export function membersOf(parent: Row) {
  const ids = parent.children?.map(({id}) => id);
  if (!parent.is_group_parent || !ids || ids.length < 2) {
    throw new Error(
      `Lunch Money did not return the members of transaction group #${parent.id}.`,
    );
  }

  return ids;
}

export function parentIdsByMember(parents: Row[]) {
  return new Map(
    parents.flatMap(parent => membersOf(parent).map(id => [id, parent.id] as const)),
  );
}

export function sameGroup(a: Group, b: Group) {
  return (
    a.ids.length === b.ids.length &&
    a.ids.every(id => b.ids.includes(id)) &&
    a.date === b.date &&
    a.payee === b.payee &&
    a.status === b.status &&
    (a.category_id ?? null) === (b.category_id ?? null) &&
    equalField('notes', a, b) &&
    equalField('tag_ids', a, b)
  );
}

export function sameGroups(a: Group[], b: Group[]) {
  return (
    a.length === b.length && a.every(group => b.some(other => sameGroup(group, other)))
  );
}

export function hasGroupMembers(row: Row, ids: number[]) {
  return (
    row.is_group_parent &&
    row.children?.length === ids.length &&
    row.children.every(child => ids.includes(child.id))
  );
}

export function describe(
  parents: Row[],
  refFor?: (row: Row) => GroupRef | undefined,
): GroupSnapshot[] {
  return parents.map(row => ({...groupDetails(row, membersOf(row)), ref: refFor?.(row)}));
}

function planGroup(members: Row[]): Group {
  const latest = members.reduce((a, b) => (b.date > a.date ? b : a));
  return {
    ids: members.map(row => row.id),
    date: latest.date,
    payee: latest.payee,
    category_id: members.every(row => row.category_id === latest.category_id)
      ? latest.category_id
      : null,
    notes: null,
    tag_ids: [],
    status: members.every(row => row.status === 'reviewed') ? 'reviewed' : 'unreviewed',
  };
}

function groupTarget(members: Row[], parent?: Row): Group {
  return parent
    ? groupDetails(
        parent,
        members.map(row => row.id),
      )
    : planGroup(members);
}

export function groupIntent(kind: GroupIntent['kind'], rows: Row[]): GroupIntent {
  const ids = rows.map(row => row.id);
  const expectedParents = rows
    .filter(row => row.is_group_parent)
    .map(row => ({
      id: row.id,
      ref: row.groupRef ?? existingGroupRef(row.id),
      members: row.children?.map(child => child.id) ?? [],
    }));
  if (kind === 'ungroup') {
    return {kind, ids, expectedParents};
  }

  const members = rows.flatMap(row =>
    row.is_group_parent ? (row.children?.map(child => child.id) ?? []) : [row.id],
  );
  return {kind, ids, expectedParents, output: {ref: newGroupRef(), members}};
}

export function resolveGroupTargets(
  intent: GroupIntent,
  resolve: (ref: GroupRef) => number | undefined,
): GroupIntent {
  if (!intent.expectedParents?.length) {
    return intent;
  }

  const expectedParents = intent.expectedParents.map(parent => ({
    ...parent,
    id: parent.ref === undefined ? parent.id : (resolve(parent.ref) ?? parent.id),
  }));
  const ids = new Map(
    intent.expectedParents.map(({id}, index) => [id, expectedParents[index].id]),
  );
  return {...intent, ids: intent.ids.map(id => ids.get(id) ?? id), expectedParents};
}

export function planMembership(
  intent: GroupIntent,
  selected: Row[],
  {parents, members: grouped}: GroupState,
) {
  if (
    selected.length !== intent.ids.length ||
    parents.some(
      row => !row.children || row.children.length < 2 || row.status === 'delete_pending',
    ) ||
    (intent.kind === 'group' ? !canGroupSelection(selected) : !parents.length)
  ) {
    return undefined;
  }

  const expected = intent.expectedParents;
  if (
    expected &&
    (parents.length !== expected.length ||
      expected.some(
        ({id, members}) =>
          !parents.some(row => row.id === id && hasGroupMembers(row, members)),
      ))
  ) {
    return undefined;
  }

  if (intent.kind === 'ungroup') {
    return {parents, members: grouped, target: []};
  }

  const members = [...grouped, ...selected.filter(row => !row.is_group_parent)];
  return {
    parents,
    members,
    target: [{...groupTarget(members, parents[0]), ref: intent.output?.ref}],
  };
}
