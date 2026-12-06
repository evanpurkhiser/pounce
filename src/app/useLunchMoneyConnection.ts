import {useEffect, useState} from 'react';

import {toast} from 'sonner';

import {liveSource} from '../data/api';
import {demoSource} from '../data/demo';
import {
  alphaApi,
  createOAuthFetch,
  disconnectOAuth,
  watchOAuthConnection,
  type OAuthConnection,
  type OAuthReconnectError,
} from '../data/lunchMoneyOAuth';
import {createSession} from '../data/session';

function createConnection(
  id: number,
  authorization?: OAuthConnection,
  onReconnect: (error: OAuthReconnectError) => void = () => {},
) {
  const source = authorization
    ? liveSource(alphaApi, createOAuthFetch(authorization, onReconnect))
    : demoSource();
  return {id, authorization, session: createSession(source)};
}

export function useLunchMoneyConnection(initialOAuth?: OAuthConnection) {
  const [connection, setConnection] = useState(() =>
    createConnection(0, initialOAuth, error => {
      forgetConnection(0);
      toast.warning(error.message, {
        id: 'lunch-money-reconnect',
      });
    }),
  );

  const {id, authorization} = connection;
  useEffect(() => {
    if (authorization) {
      return watchOAuthConnection(authorization, () => forgetConnection(id));
    }
  }, [id, authorization]);

  function forgetConnection(id: number) {
    setConnection(previous => (previous.id === id ? createConnection(id + 1) : previous));
  }

  function disconnect() {
    if (!authorization) {
      return;
    }

    forgetConnection(id);
    void disconnectOAuth(authorization).catch(() => {
      toast.warning(
        'Lunch Money could not confirm revocation. You can revoke access in Connected Apps.',
      );
    });
  }

  return {
    id,
    session: connection.session,
    budgetName: authorization?.budgetName,
    disconnect,
  };
}
