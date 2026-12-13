import './instrument';
import './ui/styles.css';

import {StrictMode} from 'react';

import {isInitialized, reactErrorHandler, startSpan} from '@sentry/react';
import {NuqsAdapter} from 'nuqs/adapters/react';
import {createRoot} from 'react-dom/client';

import {App} from './app/App';
import styles from './app/App.module.css';
import {initializeLunchMoneyConnection} from './app/initializeLunchMoneyConnection';

const reportReactError = isInitialized() ? reactErrorHandler() : undefined;

const root = createRoot(document.getElementById('root')!, {
  onUncaughtError: reportReactError,
  onCaughtError: reportReactError,
  onRecoverableError: reportReactError,
});

const connection = startSpan(
  {name: 'Initialize Lunch Money connection', op: 'app.start'},
  () =>
    initializeLunchMoneyConnection(() => {
      root.render(
        <p className={styles.connectionStatus} role="status">
          Connecting to Lunch Money…
        </p>,
      );
    }),
);

void connection.then(initialOAuth => {
  root.render(
    <StrictMode>
      <NuqsAdapter>
        <App initialOAuth={initialOAuth} />
      </NuqsAdapter>
    </StrictMode>,
  );
});
