import {AuthorizationResponseError} from 'oauth4webapi';
import {toast} from 'sonner';

import {
  finishOAuth,
  restoreOAuthConnection,
  OAuthReconnectError,
} from '../data/lunchMoneyOAuth';

export async function initializeLunchMoneyConnection(onAuthorizing: () => void) {
  const callback = finishOAuth();
  if (!callback) {
    return restoreConnection();
  }

  onAuthorizing();
  const connected = await callback.catch((error: unknown) => {
    if (error instanceof AuthorizationResponseError && error.error === 'access_denied') {
      toast.info('Lunch Money authorization was canceled.');
    } else {
      toast.error(
        'Could not finish the Lunch Money authorization. Start again from Connect Lunch Money.',
      );
    }
  });

  if (!connected) {
    return restoreConnection();
  }

  if (connected.temporary) {
    toast.warning('The browser could not save the Lunch Money connection.');
  }

  return connected;
}

async function restoreConnection() {
  try {
    return await restoreOAuthConnection();
  } catch (error) {
    toast.warning(
      error instanceof OAuthReconnectError
        ? error.message
        : 'The browser could not restore the Lunch Money connection.',
    );
  }
}
