# Pounce

_Pounce takes its name from “déjeuner sur le pouce,” French for grabbing a quick
lunch._

[![Tests](https://github.com/evanpurkhiser/pounce/actions/workflows/main.yml/badge.svg)](https://github.com/evanpurkhiser/pounce/actions/workflows/main.yml)
[![Lint](https://github.com/evanpurkhiser/pounce/actions/workflows/lint.yml/badge.svg)](https://github.com/evanpurkhiser/pounce/actions/workflows/lint.yml)

Pounce is a keyboard-first transaction inbox for Lunch Money.
Fly through a month of transactions, categorize them in batches,
and keep your budget in view as you review.

- Navigate with **J/K**, select rows with **X**,
  and change categories with **C**.
- Open **⌘K** or **Ctrl+K** for commands that work on the focused row
  or the whole selection.
  Press **?** for shortcuts.
- Undo and redo edits within your current session, including bulk changes.

## Try it

```sh
mise install
npm ci
VITE_LUNCH_MONEY_ALPHA_CLIENT_ID=your-client-id npm run dev
```

Pounce opens with sample data.
To work with your own budget, choose **Connect Lunch Money**,
then **Authorize with Lunch Money** to sign in and select a budget.
Pounce saves live edits directly to Lunch Money.
The browser remembers the connection across reloads and renews it
while Lunch Money accepts its refresh token.

Set `VITE_LUNCH_MONEY_ALPHA_CLIENT_ID` to your registered Lunch Money OAuth
client ID before starting the development server or building the app.
Register the app's exact root URL, including the trailing slash,
as a redirect URI.
The OAuth client registration must include `offline_access`.
Live connections require browser storage
and Web Locks support in a secure context.

## Error monitoring

Set `VITE_SENTRY_DSN` to the public client key for the
[Pounce Sentry project](https://evan-purkhiser.sentry.io/settings/projects/pounce/keys/)
when building a monitored deployment.
Configure `SENTRY_AUTH_TOKEN` in the build environment to upload source maps
and associate events with the build's release.
The Vite plugin keeps the maps out of the deployable assets.

## Develop

Run `npx playwright install chromium` once,
then `npm test` to run the acceptance suite against sample data
and a mocked API.
When testing an existing build with `POUNCE_TEST_URL`,
set `VITE_LUNCH_MONEY_ALPHA_CLIENT_ID` to the client ID used to build it.

See the [transaction workflow spec](docs/command-palette.md)
for keyboard behavior and API details.
