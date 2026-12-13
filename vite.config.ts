import compression from '@polka/compression';
import {sentryVitePlugin} from '@sentry/bundler-plugins/vite';
import react from '@vitejs/plugin-react';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({command, isPreview, mode}) => {
  if (isPreview) {
    return {};
  }

  const {VITE_LUNCH_MONEY_ALPHA_CLIENT_ID: configuredClientId} = loadEnv(mode, '.');
  const clientId = configuredClientId?.trim();
  if (!clientId) {
    throw new Error(
      'Set VITE_LUNCH_MONEY_ALPHA_CLIENT_ID to your Lunch Money OAuth client ID.',
    );
  }

  const {SENTRY_AUTH_TOKEN: sentryAuthToken} = loadEnv(mode, '.', 'SENTRY_');
  const remote = command === 'serve' && mode === 'remote';

  return {
    define: {
      'import.meta.env.VITE_LUNCH_MONEY_ALPHA_CLIENT_ID': JSON.stringify(clientId),
    },
    experimental: {bundledDev: remote},
    plugins: [
      react(),
      remote && {
        name: 'pounce:compress-remote-dev',
        configureServer(server) {
          server.middlewares.use(compression());
        },
      },
      command === 'build' &&
        Boolean(sentryAuthToken) &&
        sentryVitePlugin({
          org: 'evan-purkhiser',
          project: 'pounce',
          authToken: sentryAuthToken,
          telemetry: false,
          sourcemaps: {delete: true},
        }),
    ],
  };
});
