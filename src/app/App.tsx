import {useState} from 'react';

import {QueryClientProvider} from '@tanstack/react-query';
import {Toaster, toast} from 'sonner';

import {liveSource} from '../data/api';
import {demoSource} from '../data/demo';
import {createSession} from '../data/session';

import {Workspace} from './Workspace';

const tokenStorageKey = 'pounce.lunchMoneyToken';

function readToken() {
  try {
    return localStorage.getItem(tokenStorageKey) ?? undefined;
  } catch {
    return;
  }
}

function createConnection(id: number, token?: string) {
  return {
    session: createSession(token ? liveSource(token) : demoSource()),
    live: Boolean(token),
    id,
  };
}

export function App() {
  const [connection, setConnection] = useState(() => createConnection(0, readToken()));

  function connect(token?: string) {
    try {
      if (token) {
        localStorage.setItem(tokenStorageKey, token);
      } else {
        localStorage.removeItem(tokenStorageKey);
      }
    } catch {
      if (token) {
        toast.warning(
          'The browser could not save the key. This connection lasts until reload.',
        );
      } else {
        toast.warning('The browser could not clear the saved key.');
      }
    }

    setConnection(previous => createConnection(previous.id + 1, token));
  }

  return (
    <QueryClientProvider client={connection.session.query}>
      <Workspace key={connection.id} {...connection} connect={connect} />
      <Toaster theme="system" richColors position="bottom-right" />
    </QueryClientProvider>
  );
}
