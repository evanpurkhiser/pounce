import {useState} from 'react';

import {toast} from 'sonner';

import {OAuthConnectionError, startOAuth} from '../data/lunchMoneyOAuth';
import ui from '../ui/ui.module.css';

export function LunchMoneyConnection({
  budgetName,
  disconnect,
}: {
  budgetName?: string;
  disconnect: () => void;
}) {
  const [redirecting, setRedirecting] = useState(false);

  async function authorize() {
    setRedirecting(true);
    try {
      await startOAuth();
    } catch (error) {
      toast.error(
        error instanceof OAuthConnectionError
          ? error.message
          : 'Could not start the Lunch Money authorization. Try again.',
      );
      setRedirecting(false);
    }
  }

  return (
    <div className={ui.editor}>
      {budgetName && <p>Connected to {budgetName}.</p>}
      {budgetName ? (
        <button type="button" onClick={disconnect}>
          Disconnect
        </button>
      ) : (
        <button type="button" disabled={redirecting} onClick={authorize}>
          {redirecting ? 'Opening Lunch Money…' : 'Authorize with Lunch Money'}
        </button>
      )}
    </div>
  );
}
