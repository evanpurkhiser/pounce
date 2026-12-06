import {Group, Ungroup} from 'lucide-react';

import type {Row} from '../data/api';
import {
  canChangeGroupMembership,
  canGroupSelection,
  groupIntent,
  type GroupEdit,
} from '../data/groupMembership';
import type {CommandItem} from '../ui/commandSearch';
import {shortcuts} from '../ui/shortcuts';

export function groupCommands(
  rows: Row[],
  save: (edit: GroupEdit) => void,
): Array<CommandItem & {shortcut: typeof shortcuts.group | typeof shortcuts.ungroup}> {
  const actions = [
    {
      kind: 'group',
      label: 'Group transactions',
      completion: 'Grouped transactions',
      icon: Group,
      targets:
        canGroupSelection(rows) &&
        rows.every(row => !row.is_group_parent || canChangeGroupMembership(row))
          ? rows
          : [],
    },
    {
      kind: 'ungroup',
      label: 'Ungroup transactions',
      completion: 'Ungrouped transactions',
      icon: Ungroup,
      targets: rows.filter(canChangeGroupMembership),
    },
  ] as const;

  return actions
    .filter(({targets}) => targets.length > 0)
    .map(({kind, label, completion, icon, targets}) => ({
      id: kind,
      group: 'Transactions',
      shortcut: shortcuts[kind],
      label,
      icon,
      invoke: () =>
        save({kind: 'membership', label: completion, group: groupIntent(kind, targets)}),
    }));
}
