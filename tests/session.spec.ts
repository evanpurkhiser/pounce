import {expect, test} from '@playwright/test';

import {currentMonth, monthRange} from '../src/data/api';
import {demoSource} from '../src/data/demo';
import {draftChange} from '../src/data/editChanges';
import {createEditQueue, projectedHistory, projectRows} from '../src/data/editQueue';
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
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'Pending note'})!],
  });
  const {phase, queued} = session.edits.getState();
  expect(session.rows.get(row.id)?.notes).toBe(row.notes);
  expect(projectRows(phase, queued, [row])[0].notes).toBe('Pending note');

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
  const edit = {label: 'Changed note', changes: [draftChange(row, {notes: 'Pending'})!]};

  session.edits.save(edit);
  expect(session.edits.replay('undo')).toEqual(edit);
  const reversed = session.edits.getState();
  expect(projectRows(reversed.phase, reversed.queued, [row])[0].notes ?? '').toBe(
    row.notes ?? '',
  );

  expect(session.edits.replay('redo')).toEqual(edit);
  const restored = session.edits.getState();
  expect(projectRows(restored.phase, restored.queued, [row])[0].notes).toBe('Pending');

  resume.resolve();
  await settled(session);
  expect(session.rows.get(row.id)?.notes).toBe('Pending');
});

test('queued redo tracks the part of an undo that the writer applied', async () => {
  const gate = Promise.withResolvers<void>();
  const first = {id: 1, before: {notes: ''}, after: {notes: 'Changed'}};
  const second = {...first, id: 2};
  const edit = {label: 'Changed notes', changes: [first, second]};
  const queue = createEditQueue({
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

  session.edits.save({label: 'Set tags', changes: [change]});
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
    label: 'Changed note',
    changes: [draftChange(row, {notes: 'First edit'})!],
  });
  await settled(session);
  session.edits.save({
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
  session.edits.save({label: 'Changed transaction', changes: [change]});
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
