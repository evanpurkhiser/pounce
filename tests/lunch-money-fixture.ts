export const issuer = 'https://api-alpha.lunchmoney.dev';

const configuredClientId = process.env.POUNCE_TEST_URL
  ? process.env.VITE_LUNCH_MONEY_ALPHA_CLIENT_ID?.trim()
  : 'pounce-test-client';

if (!configuredClientId) {
  throw new Error(
    'Set VITE_LUNCH_MONEY_ALPHA_CLIENT_ID to the client ID used by the external test build.',
  );
}

export const clientId = configuredClientId;
export const connectionKey = `pounce.lunchMoneyOAuthConnection.${clientId}`;

export const discoveryDocument = {
  issuer,
  authorization_endpoint: `${issuer}/oauth/authorize`,
  token_endpoint: `${issuer}/oauth/token`,
  revocation_endpoint: `${issuer}/oauth/revoke`,
  code_challenge_methods_supported: ['S256'],
  authorization_response_iss_parameter_supported: true,
};
