import type {LetterKey} from '@tanstack/react-hotkeys';
import {
  CalendarDays,
  Circle,
  CircleCheck,
  Folder,
  NotebookPen,
  Tags,
  UserRound,
  type LucideIcon,
} from 'lucide-react';

import {canEditRow, type Row} from '../data/api';

export type Field = 'category' | 'payee' | 'date' | 'note' | 'tags';

interface EditAction {
  field: Field;
  key: LetterKey;
  placement: 'cell' | 'inline';
  icon: LucideIcon;
  label: string;
  bulkLabel?: string;
  cellLabel?: string;
}

const fieldActions = {
  category: {
    field: 'category',
    key: 'C',
    placement: 'cell',
    icon: Folder,
    label: 'Change category',
  },
  payee: {
    field: 'payee',
    key: 'P',
    placement: 'inline',
    icon: UserRound,
    label: 'Edit payee',
    bulkLabel: 'Set payee',
  },
  date: {
    field: 'date',
    key: 'D',
    placement: 'cell',
    icon: CalendarDays,
    label: 'Set transaction date',
    cellLabel: 'Change date',
  },
  note: {
    field: 'note',
    key: 'N',
    placement: 'inline',
    icon: NotebookPen,
    label: 'Set note',
    bulkLabel: 'Replace notes',
  },
  tags: {field: 'tags', key: 'T', placement: 'cell', icon: Tags, label: 'Set tags'},
} satisfies Record<Field, EditAction>;

export const editActions: Record<Field, EditAction> = fieldActions;

export function editTitle(field: Field, multiple: boolean) {
  const {label, bulkLabel} = editActions[field];
  return multiple ? (bulkLabel ?? label) : label;
}

export type ReviewStatus = 'reviewed' | 'unreviewed';

export const reviewIcons = {reviewed: CircleCheck, unreviewed: Circle};
export const reviewShortcut = 'R';
export const reviewStatuses = ['reviewed', 'unreviewed'] as const;

export function reviewTargets(rows: Row[], status: ReviewStatus) {
  return rows.filter(
    row =>
      canEditRow(row) &&
      row.status !== status &&
      !row.is_pending &&
      row.status !== 'delete_pending',
  );
}

export function reviewStatusFor(rows: Row[]): ReviewStatus {
  return reviewTargets(rows, 'reviewed').length ? 'reviewed' : 'unreviewed';
}

export const transactionCountLabel = (count: number) =>
  count + (count === 1 ? ' transaction' : ' transactions');

export type InlineEditorField = Extract<
  (typeof fieldActions)[Field],
  {placement: 'inline'}
>['field'];

export type CellEditorField = Exclude<Field, InlineEditorField>;

export function isCellEditorField(field: Field): field is CellEditorField {
  return editActions[field].placement === 'cell';
}
