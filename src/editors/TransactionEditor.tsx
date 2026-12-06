import type {Metadata, Patch, Row} from '../data/api';
import type {Field} from '../transactions/transactionActions';
import ui from '../ui/ui.module.css';

import {CategoryPicker, DateEditor, NoteEditor, PayeeEditor, TagPicker} from './Editors';

export type RowPatch = Patch | ((row: Row) => Patch);

function commonValue(values: string[]) {
  const [first] = values;
  return values.every(value => value === first) ? (first ?? '') : '';
}

interface TransactionEditorProps {
  field: Field;
  rows: Row[];
  metadata?: Metadata;
  payees: string[];
  inline?: boolean;
  save: (label: string, patch: RowPatch, restoreFocus?: boolean) => void;
  close: (restoreFocus?: boolean) => void;
}

function textBindings(
  {inline, save, close}: TransactionEditorProps,
  label: string,
  key: 'payee' | 'notes',
) {
  const apply = (value: string, restoreFocus = true) =>
    save(label, {[key]: value}, restoreFocus);

  return {
    apply,
    cancel: close,
    onLeave: inline
      ? (value?: string) => {
          if (value === undefined) {
            close(false);
          } else {
            apply(value, false);
          }
        }
      : undefined,
  };
}

export function TransactionEditor(props: TransactionEditorProps) {
  const {field, rows, metadata, payees, inline, save} = props;
  if (!rows.length) {
    return <p className={ui.editor}>The target rows are unavailable for editing.</p>;
  }

  switch (field) {
    case 'category':
      return (
        <CategoryPicker
          rows={rows}
          choices={metadata?.categories.assignableChoices ?? []}
          apply={category_id => save('Changed category', {category_id})}
        />
      );
    case 'tags':
      return (
        <TagPicker
          rows={rows}
          choices={metadata?.tags ?? []}
          apply={staged =>
            save('Changed tags', row => {
              const tagIds = new Set(row.tag_ids);
              for (const [id, add] of staged) {
                if (add) {
                  tagIds.add(id);
                } else {
                  tagIds.delete(id);
                }
              }
              return {tag_ids: [...tagIds]};
            })
          }
        />
      );
    case 'date':
      return (
        <DateEditor
          value={commonValue(rows.map(row => row.date))}
          apply={date => save('Changed date', {date})}
        />
      );
    case 'payee':
      return (
        <PayeeEditor
          value={commonValue(rows.map(row => row.payee))}
          payees={payees}
          {...textBindings(props, 'Changed payee', 'payee')}
        />
      );
    case 'note': {
      const notes = rows.map(row => row.notes ?? '');
      const label = rows.length === 1 ? 'Changed note' : 'Changed notes';
      return (
        <NoteEditor
          inline={inline}
          value={commonValue(notes)}
          mixed={new Set(notes).size > 1}
          {...textBindings(props, label, 'notes')}
        />
      );
    }
  }
}
