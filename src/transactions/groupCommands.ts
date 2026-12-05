import {Group} from 'lucide-react';

import type {Row} from '../data/api';
import {canGroupSelection, groupIntent, type GroupEdit} from '../data/groupMembership';
import type {CommandItem} from '../ui/commandSearch';
import {shortcuts} from '../ui/shortcuts';

export function groupCommands(
  rows: Row[],
  save: (edit: GroupEdit) => void,
): Array<CommandItem & {shortcut: typeof shortcuts.group}> {
  if (!canGroupSelection(rows) || rows.some(row => row.is_group_parent)) {
    return [];
  }

  return [
    {
      id: 'group',
      group: 'Transactions',
      shortcut: shortcuts.group,
      label: 'Group transactions',
      icon: Group,
      invoke: () =>
        save({
          kind: 'membership',
          label: 'Grouped transactions',
          group: groupIntent('group', rows),
        }),
    },
  ];
}
