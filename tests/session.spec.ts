import {expect, test} from '@playwright/test';

import {currentMonth, monthRange, shiftMonth} from '../src/data/api';
import {demoSource} from '../src/data/demo';
import {draftChange} from '../src/data/editChanges';
import {createEditQueue, projectedHistory} from '../src/data/editQueue';
import {groupIntent} from '../src/data/groupMembership';
import {createSession, type Session} from '../src/data/session';

async function loadSession() {
  const source = demoSource();
  const session = createSession(source);
  const range = monthRange(currentMonth());
  const signal = new AbortController().signal;
  const page = await session.loadPage(range, 0, signal);
  expect(session.applyPages(range, [page])).toBe(true);
  return {source, session, range, signal, page};
}

test('rejects an older snapshot when it overlaps a newer applied range', async () => {
  const {source, session, range, signal, page} = await loadSession();
  const rowRange = {start: page.rows[0].date, end: page.rows[0].date};
  const id = page.rows[0].id;
  await source.update([{id, patch: {notes: 'External change'}}]);
  const newer = await session.loadPage(rowRange, 0, signal);
  expect(session.applyPages(rowRange, [newer])).toBe(true);

  expect(session.applyPages(range, [page])).toBe(false);
  expect(session.rows.get(id)?.notes).toBe('External change');

  const refreshed = await session.loadPage(range, 0, signal);
  expect(session.applyPages(range, [refreshed])).toBe(true);
  expect(session.rows.get(id)?.notes).toBe('External change');
});

test('a pending page read reloads after a write and rejects pages from before it', async () => {
  const {source, session, range, signal, page} = await loadSession();
  const [row] = page.rows;
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const transactionsPage = source.transactionsPage;
  const offsets: number[] = [];
  source.transactionsPage = async (range, offset, signal) => {
    const {rows} = await transactionsPage(range, offset, signal);
    offsets.push(offset);
    if (offset === 0) {
      return {rows: rows.slice(0, 1), nextOffset: 1};
    }

    if (offsets.length === 2) {
      started.resolve();
      await resume.promise;
    }
    return {rows: rows.slice(1)};
  };

  const earlierPage = await session.loadPage(range, 0, signal);
  const reading = session.loadPage(range, earlierPage.nextOffset!, signal);
  await started.promise;
  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Saved during pagination'})!],
  });
  await settled(session);
  resume.resolve();

  const laterPage = await reading;
  expect(offsets).toEqual([0, 1, 1]);
  expect(session.applyPages(range, [earlierPage, laterPage])).toBe(false);
  expect(session.rows.get(row.id)?.notes).toBe('Saved during pagination');

  const refreshed = await session.loadPage(range, 0, signal);
  expect(session.applyPages(range, [refreshed, laterPage])).toBe(true);
  expect(session.rows.get(row.id)?.notes).toBe('Saved during pagination');
});

async function settled({edits}: Session) {
  await expect.poll(() => edits.getState().phase.kind).toBe('idle');
  return edits.getState();
}

test('pending edits appear only in the queue projection until confirmed', async () => {
  const {source, session, page} = await loadSession();
  const row = page.rows[0];
  const gate = Promise.withResolvers<void>();
  const update = source.update;
  source.update = async changes => {
    await gate.promise;
    return update(changes);
  };

  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Pending note'})!],
  });
  expect(session.rows.get(row.id)?.notes).toBe(row.notes);
  expect(session.edits.project([row])[0].notes).toBe('Pending note');

  gate.resolve();
  await settled(session);
  expect(session.rows.get(row.id)?.notes).toBe('Pending note');
});

test('replay returns the projected edit and updates rows while a save is pending', async () => {
  const {source, session, page} = await loadSession();
  const [row] = page.rows;
  const resume = Promise.withResolvers<void>();
  const update = source.update;
  source.update = async items => {
    await resume.promise;
    return update(items);
  };
  const edit = {
    kind: 'fields' as const,
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Pending'})!],
  };

  session.edits.save(edit);
  expect(session.edits.replay('undo')).toEqual(edit);
  expect(session.edits.project([row])[0].notes ?? '').toBe(row.notes ?? '');

  expect(session.edits.replay('redo')).toEqual(edit);
  expect(session.edits.project([row])[0].notes).toBe('Pending');

  resume.resolve();
  await settled(session);
  expect(session.rows.get(row.id)?.notes).toBe('Pending');
});

test('queued redo tracks the part of an undo that the writer applied', async () => {
  const gate = Promise.withResolvers<void>();
  const first = {id: 1, before: {notes: ''}, after: {notes: 'Changed'}};
  const second = {...first, id: 2};
  const edit = {label: 'Changed notes', changes: [first, second]};
  const queue = createEditQueue<typeof edit>({
    async persist(edit, kind) {
      if (kind === 'undo') {
        await gate.promise;
        return {
          applied: {...edit, changes: [first]},
          remaining: {...edit, changes: [second]},
          issues: [],
        };
      }
      return {applied: edit, issues: []};
    },
    recover: () => Promise.resolve([]),
  });

  queue.save(edit);
  await expect.poll(() => queue.getState().phase.kind).toBe('idle');
  queue.replay('undo');
  queue.replay('redo');
  gate.resolve();
  await expect.poll(() => queue.getState().phase.kind).toBe('idle');

  const {undo, redo} = projectedHistory(queue.getState());
  expect(undo.map(({edit}) => edit.changes)).toEqual([[second], [first]]);
  expect(redo).toEqual([]);
});

test('an undo conflict reconciles the row with Lunch Money', async () => {
  const {source, session, page} = await loadSession();
  const row = page.rows[0];
  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Local write'})!],
  });
  await settled(session);
  await source.update([{id: row.id, patch: {notes: 'External change'}}]);

  session.edits.replay('undo');
  const state = await settled(session);
  expect(state.issues).toEqual([{kind: 'conflict', id: row.id, fields: ['notes']}]);
  expect(session.rows.get(row.id)?.notes).toBe('External change');
});

test('a queued tag change preserves a tag added remotely while waiting', async () => {
  const {source, session, page} = await loadSession();
  const row = page.rows[0];
  const change = draftChange(row, {tag_ids: [1, 2]})!;
  await source.update([{id: row.id, patch: {tag_ids: [1, 3]}}]);

  session.edits.save({kind: 'fields', label: 'Set tags', changes: [change]});
  await settled(session);
  expect(session.rows.get(row.id)?.tag_ids).toEqual([1, 3, 2]);
  session.edits.replay('undo');
  await settled(session);
  expect(session.rows.get(row.id)?.tag_ids).toEqual([1, 3]);
});

test('an already-satisfied undo advances history with one read and no write', async () => {
  const {source, session, page} = await loadSession();
  const row = page.rows[0];
  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'First edit'})!],
  });
  await settled(session);
  session.edits.save({
    kind: 'fields',
    label: 'Set tags',
    changes: [draftChange(row, {tag_ids: [1, 2]})!],
  });
  await settled(session);
  await source.update([{id: row.id, patch: {tag_ids: row.tag_ids}}]);
  const calls: string[] = [];
  const {get, update} = source;
  source.get = id => {
    calls.push('read');
    return get(id);
  };
  source.update = changes => {
    calls.push('write');
    return update(changes);
  };

  session.edits.replay('undo');
  const history = projectedHistory(await settled(session));
  expect(calls).toEqual(['read']);
  expect(history.undo.map(({edit}) => edit.label)).toEqual(['Changed note']);
  const redoLabels = history.redo.map(entry => {
    const change = entry.kind === 'save' ? entry.entry : entry;
    return change.edit.label;
  });
  expect(redoLabels).toEqual(['Set tags']);

  session.edits.replay('undo');
  await settled(session);
  expect(session.rows.get(row.id)?.notes ?? '').toBe('');
  expect(calls).toEqual(['read', 'read', 'write']);
});

test('a partially confirmed undo moves only the confirmed fields to redo', async () => {
  const {source, session, page} = await loadSession();
  const row = page.rows[0];
  const change = draftChange(row, {notes: 'New note', payee: 'New payee'})!;
  session.edits.save({kind: 'fields', label: 'Changed transaction', changes: [change]});
  await settled(session);

  const update = source.update;
  source.update = changes =>
    update(changes.map(({id, patch}) => ({id, patch: {notes: patch.notes}})));
  session.edits.replay('undo');
  const state = await settled(session);
  expect(state.issues).toContainEqual({
    kind: 'differentValue',
    id: row.id,
    fields: ['payee'],
  });
  expect(session.rows.get(row.id)).toMatchObject({notes: '', payee: 'New payee'});
  expect(state.history.undo[0].edit.changes[0].after).toEqual({payee: 'New payee'});
  expect(state.history.redo[0]).toMatchObject({
    edit: {changes: [{after: {notes: 'New note'}}]},
  });

  source.update = update;
  session.edits.replay('redo');
  await settled(session);
  expect(session.rows.get(row.id)).toMatchObject({notes: 'New note', payee: 'New payee'});
});

test('a mismatched transaction read stops undo without changing either row', async () => {
  const {source, session, page} = await loadSession();
  const [row, unrelated] = page.rows;
  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Saved note'})!],
  });
  await settled(session);

  await source.update([{id: unrelated.id, patch: {notes: 'Unrelated remote note'}}]);
  const get = source.get;
  source.get = id => get(id === row.id ? unrelated.id : id);
  session.edits.replay('undo');

  const state = await settled(session);
  expect(state.issues[0]).toEqual({kind: 'unavailable', id: row.id});
  expect(await get(row.id)).toMatchObject({notes: 'Saved note'});
  expect(session.rows.get(row.id)?.notes).toBe('Saved note');
  expect(session.rows.get(unrelated.id)?.notes).toBe(unrelated.notes);
  expect(projectedHistory(state).undo).toHaveLength(1);
});

test('a local cache failure keeps the confirmed write in undo history', async () => {
  const {source, session, page} = await loadSession();
  const [row] = page.rows;
  const update = session.rows.update;
  const error = new Error('Fixture interrupted cache update');
  session.rows.update = () => {
    session.rows.update = update;
    throw error;
  };

  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Saved note'})!],
  });
  const state = await settled(session);
  expect(state.issues).toEqual([{kind: 'cacheUpdateFailed', id: row.id, error}]);
  expect(await source.get(row.id)).toMatchObject({notes: 'Saved note'});
  expect(session.rows.get(row.id)?.notes).toBe('Saved note');
  expect(projectedHistory(state).undo).toHaveLength(1);

  session.edits.replay('undo');
  await settled(session);
  expect(session.rows.get(row.id)?.notes).toBe('');
});

function projectedRows(session: Session) {
  return session.edits.project([...session.rows.values()], 'usd');
}

test('grouping previews the group and an in-flight undo restores its members immediately', async () => {
  const {source, session, page} = await loadSession();
  const [first, second] = page.rows;
  const gate = Promise.withResolvers<void>();
  const {group} = source;
  source.group = async input => {
    await gate.promise;
    return group(input);
  };

  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids: [first.id, second.id]},
  });
  const preview = projectedRows(session);
  const pendingGroup = preview.find(row => row.is_group_parent)!;
  expect(draftChange(pendingGroup, {notes: 'Note'})).toBeUndefined();
  expect(pendingGroup).toMatchObject({
    id: -first.id,
    amount: '14.6700',
    children: [{id: first.id}, {id: second.id}],
  });
  expect(preview.some(row => row.id === first.id)).toBe(false);
  expect(session.rows.has(first.id)).toBe(true);

  session.edits.replay('undo');
  expect(projectedRows(session).some(row => row.id === first.id)).toBe(true);
  gate.resolve();
  await expectSaved(session);
  expect([...session.rows.values()].some(row => row.is_group_parent)).toBe(false);

  session.edits.replay('redo');
  expect(projectedRows(session).find(row => row.is_group_parent)?.id).toBe(-first.id);
  await expectSaved(session);
  expect(projectedRows(session).find(row => row.is_group_parent)?.id).toBeGreaterThan(0);
});

test('ungrouping previews members and restores the group if the request fails', async () => {
  const {source, session, page, range, signal} = await loadSession();
  const [first, second] = page.rows;
  const group = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: first.payee,
  });
  const refreshed = await session.loadPage(range, 0, signal);
  expect(session.applyPages(range, [refreshed])).toBe(true);

  const gate = Promise.withResolvers<void>();
  source.ungroup = async () => {
    await gate.promise;
    throw new Error('Could not ungroup');
  };

  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped transactions',
    group: {kind: 'ungroup', ids: [group.id]},
  });
  const preview = projectedRows(session);
  expect(preview.some(row => row.id === group.id)).toBe(false);
  expect(preview.find(row => row.id === first.id)?.group_parent_id).toBeNull();
  expect(preview.find(row => row.id === second.id)?.group_parent_id).toBeNull();
  expect(session.rows.has(group.id)).toBe(true);

  gate.resolve();
  const failed = await settled(session);
  expect(failed.issues).toHaveLength(1);
  const restored = projectedRows(session);
  expect(restored.some(row => row.id === group.id)).toBe(true);
  expect(restored.some(row => row.id === first.id)).toBe(false);
});

async function expectSaved(session: Session) {
  const state = await settled(session);
  expect(state.issues).toEqual([]);
}

test('grouping waits for one batch of transaction reads before starting the next', async () => {
  const {source, session, page} = await loadSession();
  const previous = await source.transactionsPage(
    monthRange(shiftMonth(currentMonth(), -1)),
    0,
  );
  const ids = [...page.rows, ...previous.rows]
    .filter(row => !row.is_pending)
    .slice(0, 17)
    .map(row => row.id);
  const gate = Promise.withResolvers<void>();
  const reads: number[] = [];
  const {get} = source;
  source.get = async id => {
    reads.push(id);
    if (id === ids[0]) {
      await gate.promise;
    }

    return get(id);
  };

  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids},
  });
  await expect.poll(() => reads).toEqual(ids.slice(0, 16));
  gate.resolve();
  await expectSaved(session);
  expect(reads).toEqual(ids);
  const group = [...session.rows.values()].find(row => row.is_group_parent);
  expect(group?.children?.map(row => row.id)).toEqual(ids);
});

test('grouping a split child keeps its split relationship through undo and redo', async () => {
  const {source, session, page} = await loadSession();
  const [child, ordinary] = page.rows;
  const splitParentId = 1000;
  const {get} = source;
  source.get = async id => {
    const row = await get(id);
    return id === child.id ? {...row, split_parent_id: splitParentId} : row;
  };

  const ids = [child.id, ordinary.id];
  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids},
  });
  await expectSaved(session);
  expect(session.rows.has(child.id)).toBe(false);

  session.edits.replay('undo');
  await expectSaved(session);
  expect(session.rows.get(child.id)).toMatchObject({
    split_parent_id: splitParentId,
    group_parent_id: null,
  });

  session.edits.replay('redo');
  await expectSaved(session);
  expect(session.rows.has(child.id)).toBe(false);
});

test('grouping shares history with field edits and redo can recreate a new parent', async () => {
  const {source, session, page} = await loadSession();
  const [first, second] = page.rows;
  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(first, {notes: 'Keep on the original transaction'})!],
  });
  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids: [first.id, second.id]},
  });
  await expectSaved(session);

  const original = [...session.rows.values()].find(row => row.is_group_parent)!;
  expect(original).toMatchObject({
    date: first.date,
    payee: first.payee,
    amount: '14.6700',
    children: [{id: first.id}, {id: second.id}],
  });
  expect([first, second].filter(row => session.rows.has(row.id))).toEqual([]);

  session.edits.replay('undo');
  await expectSaved(session);
  expect(session.rows.has(original.id)).toBe(false);
  expect(session.rows.get(first.id)?.notes).toBe('Keep on the original transaction');

  session.edits.replay('undo');
  await settled(session);
  expect(session.rows.get(first.id)?.notes).toBe(first.notes ?? '');

  session.edits.replay('redo');
  session.edits.replay('redo');
  await expectSaved(session);
  const recreated = [...session.rows.values()].find(row => row.is_group_parent)!;
  expect(recreated.id).not.toBe(original.id);
  const member = await source.get(first.id);
  expect(member).toMatchObject({
    group_parent_id: recreated.id,
    notes: 'Keep on the original transaction',
  });

  session.edits.replay('undo');
  await expectSaved(session);
  expect(session.rows.get(first.id)?.group_parent_id).toBeNull();
});

test('a group write that loses its response remains undoable after confirmation', async () => {
  const {source, session, page} = await loadSession();
  const ids = page.rows.slice(0, 2).map(row => row.id);
  const group = source.group;
  source.group = async input => {
    await group(input);
    throw new Error('Connection interrupted');
  };
  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids},
  });
  const state = await settled(session);
  expect(state.issues).toContainEqual(expect.objectContaining({kind: 'requestFailed'}));
  expect(state.history.undo).toHaveLength(1);
  expect([...session.rows.values()].filter(row => row.is_group_parent)).toHaveLength(1);

  session.edits.replay('undo');
  await expectSaved(session);
  expect(ids.every(id => session.rows.get(id)?.group_parent_id === null)).toBe(true);
});

test('a group write can be confirmed after both the response and first read are lost', async () => {
  const {source, session, page} = await loadSession();
  const ids = page.rows.slice(0, 2).map(row => row.id);
  const {group, get} = source;
  source.group = async input => {
    await group(input);
    source.get = () => {
      source.get = get;
      return Promise.reject(new Error('Read interrupted'));
    };
    throw new Error('Write response interrupted');
  };

  session.edits.save({kind: 'membership', label: 'Grouped', group: {kind: 'group', ids}});
  const state = await settled(session);
  expect(state.history.undo).toHaveLength(1);
  expect(state.issues).toHaveLength(1);

  session.edits.replay('undo');
  await expectSaved(session);
  expect(ids.every(id => session.rows.get(id)?.group_parent_id === null)).toBe(true);
});

test('ungrouping reads the group members from the freshly fetched parent', async () => {
  const {source, session, page} = await loadSession();
  const [first, second] = page.rows;
  const parent = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: 'Group',
  });
  const {get} = source;
  const reads: number[] = [];
  source.get = id => {
    reads.push(id);
    return get(id);
  };

  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped',
    group: {kind: 'ungroup', ids: [parent.id]},
  });
  await expectSaved(session);
  expect(reads).toEqual([parent.id]);
});

test('ungrouping preserves a parent linked to a recurring item', async () => {
  const {source, session, page} = await loadSession();
  const [first, second] = page.rows;
  const parent = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: 'Group',
  });
  const {get} = source;
  source.get = async id => {
    const row = await get(id);
    return id === parent.id ? {...row, recurring_id: 1} : row;
  };

  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped',
    group: {kind: 'ungroup', ids: [parent.id]},
  });
  const state = await settled(session);
  expect(state.issues).toContainEqual({
    kind: 'unexpectedFailure',
    error: expect.objectContaining({
      message: expect.stringContaining('Unlink recurring items'),
    }),
  });
  expect(await get(parent.id)).toEqual(parent);
});

test('undoing an ungroup restores the metadata of an existing group', async () => {
  const {source, session, page} = await loadSession();
  const [first, second, third] = page.rows;
  const existing = await source.group({
    ids: [first.id, second.id],
    date: second.date,
    payee: 'Weekend purchases',
    category_id: 1,
    tag_ids: [2, 3],
    notes: 'Paid together',
    status: 'reviewed',
  });
  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped transactions',
    group: {kind: 'ungroup', ids: [existing.id, third.id]},
  });
  await expectSaved(session);
  expect(await source.get(third.id)).toEqual(third);
  expect(session.rows.get(first.id)?.group_parent_id).toBeNull();

  session.edits.replay('undo');
  await expectSaved(session);
  const restored = [...session.rows.values()].find(row => row.is_group_parent);
  expect(restored).toMatchObject({
    date: second.date,
    payee: 'Weekend purchases',
    category_id: 1,
    tag_ids: [2, 3],
    notes: 'Paid together',
    status: 'reviewed',
  });
});

test('adding a transaction to a group preserves its details and can be replayed', async () => {
  const {source, session, page, range, signal} = await loadSession();
  const [first, second, third] = page.rows;
  const details = {
    date: second.date,
    payee: 'Shared rides',
    category_id: 4,
    tag_ids: [2],
    notes: 'Split with a friend',
    status: 'reviewed' as const,
  };
  const original = await source.group({ids: [first.id, second.id], ...details});
  const refreshed = await session.loadPage(range, 0, signal);
  expect(session.applyPages(range, [refreshed])).toBe(true);
  session.edits.save({
    kind: 'membership',
    label: 'Grouped transactions',
    group: {kind: 'group', ids: [third.id, original.id]},
  });
  await expectSaved(session);

  const group = () => [...session.rows.values()].find(row => row.is_group_parent);
  expect(group()).toMatchObject({
    ...details,
    children: [{id: first.id}, {id: second.id}, {id: third.id}],
  });
  expect(session.rows.has(original.id)).toBe(false);

  session.edits.replay('undo');
  await expectSaved(session);
  expect(group()).toMatchObject({
    ...details,
    children: [{id: first.id}, {id: second.id}],
  });
  expect(session.rows.get(third.id)?.group_parent_id).toBeNull();

  session.edits.replay('redo');
  await expectSaved(session);
  expect(group()?.children).toHaveLength(3);
});

for (const refreshSucceeds of [true, false]) {
  test(`a failed merge keeps confirmed ungrouping undoable ${refreshSucceeds ? 'after refreshing' : 'when refresh fails'}`, async () => {
    const {source, session, page, range, signal} = await loadSession();
    const ids = page.rows.slice(0, 4).map(row => row.id);
    const oldGroups = await Promise.all([
      source.group({ids: ids.slice(0, 2), date: page.rows[0].date, payee: 'First group'}),
      source.group({ids: ids.slice(2), date: page.rows[2].date, payee: 'Second group'}),
    ]);
    const refreshed = await session.loadPage(range, 0, signal);
    expect(session.applyPages(range, [refreshed])).toBe(true);

    const {get, group} = source;
    source.group = async () => {
      if (!refreshSucceeds) {
        source.get = async () => {
          throw new Error('Refresh failed');
        };
      }
      throw new Error('Merge failed');
    };
    session.edits.save({
      kind: 'membership',
      label: 'Grouped transactions',
      group: {kind: 'group', ids: oldGroups.map(row => row.id)},
    });
    const state = await settled(session);
    const operations = refreshSucceeds ? ['write'] : ['write', 'read'];
    const expectedIssues = operations.map(operation =>
      expect.objectContaining({kind: 'requestFailed', operation}),
    );

    expect(state.issues).toEqual(expectedIssues);
    expect(state.history.undo).toHaveLength(1);
    expect(ids.every(id => session.rows.get(id)?.group_parent_id === null)).toBe(true);

    source.get = get;
    source.group = group;
    session.edits.replay('undo');
    await expectSaved(session);
    const restored = [...session.rows.values()].filter(row => row.is_group_parent);
    expect(restored.map(row => row.payee).sort()).toEqual([
      'First group',
      'Second group',
    ]);
    expect(restored.map(row => row.children?.map(child => child.id))).toEqual([
      ids.slice(0, 2),
      ids.slice(2),
    ]);
  });
}

test('a field edit on an existing group can be undone after ungroup and undo', async () => {
  const {source, session, page, range, signal} = await loadSession();
  const [first, second] = page.rows;
  const existing = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: 'Existing group',
    notes: 'Original note',
  });
  expect(session.applyPages(range, [await session.loadPage(range, 0, signal)])).toBe(
    true,
  );
  const cached = session.rows.get(existing.id)!;

  session.edits.save({
    kind: 'fields',
    label: 'Changed note',
    changes: [draftChange(cached, {notes: 'Edited note'})!],
  });
  await expectSaved(session);
  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped transactions',
    group: {kind: 'ungroup', ids: [existing.id]},
  });
  await expectSaved(session);
  session.edits.replay('undo');
  await expectSaved(session);
  const restored = [...session.rows.values()].find(row => row.is_group_parent)!;
  expect(restored.id).not.toBe(existing.id);
  expect(restored.notes).toBe('Edited note');

  session.edits.replay('undo');
  const state = await settled(session);
  expect(state.issues).toEqual([]);
  expect(session.rows.get(restored.id)?.notes).toBe('Original note');
});

test('membership changes are checked before ungrouping a selected group', async () => {
  const {source, session, page} = await loadSession();
  const [first, second, third] = page.rows;
  const group = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: 'Existing group',
  });

  session.edits.save({
    kind: 'membership',
    label: 'Ungrouped transactions',
    group: {
      kind: 'ungroup',
      ids: [group.id],
      expectedParents: [{id: group.id, members: [first.id, third.id]}],
    },
  });
  const state = await settled(session);
  expect(state.issues[0]).toMatchObject({
    kind: 'unexpectedFailure',
    error: {message: expect.stringContaining('group membership changed')},
  });
  expect(await source.get(group.id)).toEqual(group);
  expect(state.history.undo).toHaveLength(0);
});

test('a queued membership command follows a group recreated by an earlier undo', async () => {
  const {source, session, page, range, signal} = await loadSession();
  const [first, second] = page.rows;
  const original = await source.group({
    ids: [first.id, second.id],
    date: first.date,
    payee: 'Group',
  });
  session.applyPages(range, [await session.loadPage(range, 0, signal)]);
  const gate = Promise.withResolvers<void>();
  const ungroup = source.ungroup;
  const calls: number[] = [];
  source.ungroup = async id => {
    calls.push(id);
    await gate.promise;
    return ungroup(id);
  };

  const intent = groupIntent('ungroup', [original]);
  session.edits.save({kind: 'membership', label: 'Ungrouped', group: intent});
  session.edits.replay('undo');
  session.edits.save({kind: 'membership', label: 'Ungrouped again', group: intent});
  gate.resolve();
  await expectSaved(session);

  expect(calls).toHaveLength(2);
  expect(calls[0]).toBe(original.id);
  expect(calls[1]).not.toBe(original.id);
  expect(session.rows.get(first.id)?.group_parent_id).toBeNull();
});
