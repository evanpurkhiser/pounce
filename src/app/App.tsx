import {QueryClientProvider} from '@tanstack/react-query';
import {Toaster} from 'sonner';

import type {OAuthConnection} from '../data/lunchMoneyOAuth';

import {useLunchMoneyConnection} from './useLunchMoneyConnection';
import {Workspace} from './Workspace';

export function App({initialOAuth}: {initialOAuth?: OAuthConnection}) {
  const {id, session, budgetName, disconnect} = useLunchMoneyConnection(initialOAuth);

  return (
    <QueryClientProvider client={session.query}>
      <Workspace
        key={id}
        session={session}
        budgetName={budgetName}
        disconnect={disconnect}
      />
      <Toaster theme="system" richColors position="bottom-right" />
    </QueryClientProvider>
  );
}
