import {
  existingGroupId,
  existingGroupRef,
  type DataSource,
  type GroupRef,
  type Row,
} from './api';
import type {EditKind, WriteIssue} from './editChanges';
import {
  canGroupTransaction,
  describe,
  hasGroupMembers,
  membersOf,
  parentIdsByMember,
  planMembership,
  resolveGroupTargets,
  sameGroup,
  sameGroups,
  type GroupChange,
  type GroupEdit,
  type GroupIntent,
  type GroupSnapshot,
  type GroupState,
} from './groupMembership';

interface GroupPlan {
  initial: GroupState;
  before: GroupSnapshot[];
  target: GroupSnapshot[];
}
interface GroupWrites {
  removing: Row[];
  creating: GroupSnapshot[];
}
interface GroupWriteResult {
  parents: Row[];
  issues: WriteIssue[];
}
interface GroupWriteOutcome {
  history: Row[];
  visible: GroupState;
  issues: WriteIssue[];
}

async function readRows(source: DataSource, ids: number[]) {
  const batchSize = 16;
  const rows: Row[] = [];
  for (let index = 0; index < ids.length; index += batchSize) {
    const batch = ids.slice(index, index + batchSize);
    const pendingReads = batch.map(async id => {
      const row = await source.get(id);
      if (row.id !== id) {
        throw new Error(`Lunch Money did not return transaction #${id}.`);
      }

      return row;
    });
    rows.push(...(await Promise.all(pendingReads)));
  }
  return rows;
}

async function readState(source: DataSource, ids: number[]): Promise<GroupState> {
  const members = await readRows(source, ids);
  const parentIds = new Set(members.flatMap(row => row.group_parent_id ?? []));
  const parents = await readRows(source, [...parentIds]);
  return {members, parents};
}

function readMembers(parents: Row[]) {
  const parentByMember = parentIdsByMember(parents);
  const members = parents.flatMap(parent => parent.children ?? []);
  if (members.some(row => row.group_parent_id !== parentByMember.get(row.id))) {
    throw new Error('The transaction groups changed in Lunch Money.');
  }

  return members;
}

async function planIntent(
  source: DataSource,
  intent: GroupIntent,
  bindings: ReadonlyMap<number, GroupRef>,
): Promise<GroupPlan> {
  const selected = await readRows(source, intent.ids);
  const parents = selected.filter(row => row.is_group_parent);
  const grouped = readMembers(parents);
  const planned = planMembership(intent, selected, {parents, members: grouped});
  if (!planned) {
    throw new Error(
      'The selected transactions or their group membership changed in Lunch Money.',
    );
  }

  const before = describe(
    parents,
    row => bindings.get(row.id) ?? existingGroupRef(row.id),
  );
  return {
    initial: {members: planned.members, parents},
    before,
    target: planned.target,
  };
}

async function planReplay(
  source: DataSource,
  edit: GroupChange,
  kind: EditKind,
): Promise<GroupPlan> {
  const [expected, target] =
    kind === 'undo' ? [edit.after, edit.before] : [edit.before, edit.after];
  const ids = [...new Set([...expected, ...target].flatMap(group => group.ids))];
  const initial = await readState(source, ids);
  const before = describe(
    initial.parents,
    row => expected.find(group => hasGroupMembers(row, group.ids))?.ref,
  );
  if (!sameGroups(before, expected)) {
    throw new Error('The transaction groups changed in Lunch Money.');
  }

  return {initial, before, target};
}

function planWrites({initial, before, target}: GroupPlan): GroupWrites {
  const removing = initial.parents.filter(
    (_, index) => !target.some(group => sameGroup(group, before[index])),
  );
  const creating = target.filter(group => !before.some(other => sameGroup(group, other)));
  const groupingIds = new Set(creating.flatMap(group => group.ids));

  // A group can carry attachments that cannot be restored by the group endpoint.
  if (removing.some(row => row.files?.length)) {
    throw new Error(
      'Remove the attachments from the transaction groups before changing their membership.',
    );
  }

  if (removing.some(row => typeof row.recurring_id === 'number')) {
    throw new Error(
      'Unlink recurring items before changing the membership of their transaction groups.',
    );
  }

  if (
    creating.some(group => group.ids.length < 2) ||
    initial.members.some(
      row =>
        groupingIds.has(row.id) && !canGroupTransaction({...row, group_parent_id: null}),
    )
  ) {
    throw new Error('Grouping requires at least two eligible transactions.');
  }

  return {removing, creating};
}

async function createGroup(source: DataSource, {ref: _ref, ...group}: GroupSnapshot) {
  const parent = await source.group(group);
  const confirmed = membersOf(parent);
  if (
    confirmed.length !== group.ids.length ||
    !confirmed.every(id => group.ids.includes(id))
  ) {
    throw new Error('Lunch Money returned different group members.');
  }

  return parent;
}

async function writeGroups(
  source: DataSource,
  initial: GroupState,
  {removing, creating}: GroupWrites,
): Promise<GroupWriteResult> {
  let parents = initial.parents;
  try {
    for (const {id} of removing) {
      await source.ungroup(id);
      parents = parents.filter(row => row.id !== id);
    }

    for (const group of creating) {
      const parent = await createGroup(source, group);
      parents = [...parents, parent];
    }
  } catch (error) {
    const ids = initial.members.map(row => row.id);
    return {parents, issues: [{kind: 'requestFailed', operation: 'write', ids, error}]};
  }

  return {parents, issues: []};
}

async function reconcileWrite(
  source: DataSource,
  {initial: {members}, before, target}: GroupPlan,
  {parents, issues}: GroupWriteResult,
): Promise<GroupWriteOutcome> {
  const parentByMember = parentIdsByMember(parents);
  const confirmed = {
    parents,
    members: members.map(row => ({
      ...row,
      group_parent_id: parentByMember.get(row.id) ?? null,
    })),
  };
  if (!issues.length) {
    return {history: parents, visible: confirmed, issues};
  }

  const ids = members.map(row => row.id);
  try {
    // Re-read once if the connection also interrupts the first confirmation read.
    const visible = await readState(source, ids).catch(() => readState(source, ids));
    // A lost response can hide a successful write. Only include groups from
    // the starting or requested membership in this edit's history.
    const knownGroups = [...before, ...target];
    const matches = describe(visible.parents).every(group =>
      knownGroups.some(candidate => sameGroup(group, candidate)),
    );
    return {history: matches ? visible.parents : parents, visible, issues};
  } catch (error) {
    const issue: WriteIssue = {kind: 'requestFailed', operation: 'read', ids, error};
    return {history: parents, visible: confirmed, issues: [...issues, issue]};
  }
}

function membershipChange(
  kind: EditKind,
  from: GroupSnapshot[],
  to: GroupSnapshot[],
): GroupChange | undefined {
  if (sameGroups(from, to)) {
    return undefined;
  }

  const [before, after] = kind === 'undo' ? [to, from] : [from, to];
  return {kind: 'membership', before, after};
}

function groupReceipt(
  kind: EditKind,
  {initial, before, target}: GroupPlan,
  writtenParents: Row[],
  {history, visible, issues}: GroupWriteOutcome,
) {
  const snapshots = [...target, ...before];
  const withRefs = (row: Row) =>
    snapshots.find(group => hasGroupMembers(row, group.ids))?.ref;
  const after = describe(history, withRefs);
  const visibleIds = new Set(visible.parents.map(row => row.id));
  const previousIds = new Set([...initial.parents, ...writtenParents].map(row => row.id));
  return {
    applied: membershipChange(kind, before, after),
    remaining: membershipChange(kind, after, target),
    removedParentIds: [...previousIds].filter(id => !visibleIds.has(id)),
    rows: [...visible.members, ...visible.parents],
    bindings: history.flatMap(row => {
      const ref = withRefs(row);
      return ref && visibleIds.has(row.id) ? [[row.id, ref] as const] : [];
    }),
    issues,
  };
}

async function persistGroupEdit(
  source: DataSource,
  edit: GroupEdit['group'],
  kind: EditKind,
  bindings: ReadonlyMap<number, GroupRef>,
) {
  const plan =
    edit.kind === 'membership'
      ? await planReplay(source, edit, kind)
      : await planIntent(source, edit, bindings);
  const written = await writeGroups(source, plan.initial, planWrites(plan));
  const outcome = await reconcileWrite(source, plan, written);
  return groupReceipt(kind, plan, written.parents, outcome);
}

export function createGroupWriter(source: DataSource) {
  const bindings = new Map<number, GroupRef>();

  function resolveId(ref: GroupRef) {
    return [...bindings].find(([, bound]) => bound === ref)?.[0] ?? existingGroupId(ref);
  }

  return {
    resolveId,
    decorate(row: Row) {
      const groupRef = bindings.get(row.id);
      return groupRef ? {...row, groupRef} : row;
    },
    async persist(edit: GroupEdit['group'], kind: EditKind) {
      const target =
        edit.kind === 'membership' ? edit : resolveGroupTargets(edit, resolveId);
      const result = await persistGroupEdit(source, target, kind, bindings);

      for (const id of result.removedParentIds) {
        bindings.delete(id);
      }
      for (const [id, ref] of result.bindings) {
        for (const [previous, bound] of bindings) {
          if (bound === ref) {
            bindings.delete(previous);
          }
        }
        bindings.set(id, ref);
      }

      return result;
    },
  };
}
