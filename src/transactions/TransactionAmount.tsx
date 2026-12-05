import {Group, Repeat2, Split} from 'lucide-react';

import {money, type Row} from '../data/api';
import ui from '../ui/ui.module.css';

import styles from './Grid.module.css';

export function TransactionAmount({transaction}: {transaction: Row}) {
  const amount = Number(transaction.amount);
  // Lunch Money uses negative amounts for credits.
  const isCredit = amount < 0;

  return (
    <span className={styles.amountContent}>
      <span className={styles.amountIndicators}>
        {transaction.is_group_parent && (
          <span role="img" aria-label="Transaction group" title="Transaction group">
            <Group className={ui.actionIcon} aria-hidden />
          </span>
        )}
        {(transaction.is_split_parent ||
          typeof transaction.split_parent_id === 'number') && (
          <span role="img" aria-label="Split transaction" title="Split transaction">
            <Split className={ui.actionIcon} aria-hidden />
          </span>
        )}
        {typeof transaction.recurring_id === 'number' && (
          <span
            role="img"
            aria-label="Recurring transaction"
            title="Recurring transaction"
          >
            <Repeat2 className={ui.actionIcon} aria-hidden />
          </span>
        )}
      </span>
      <span className={isCredit ? styles.creditAmount : undefined}>
        {isCredit ? '+' : ''}
        {money(Math.abs(amount), transaction.currency)}
      </span>
    </span>
  );
}
