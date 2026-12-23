# Talking to third-party APIs

Forge apps call external APIs, such as Google, GitHub or Slack, with OAuth 2.0 through `asUser().withProvider()`.

In forge-sim, these calls go from your machine to the provider, or to a mock if one is registered. Either way, forge-sim needs a token for the provider. You get one by running the OAuth flow against the provider or by seeding one.

## Configuration

You need the client secret and the callback URL below only for the OAuth flow. forge-sim also uses the secret to refresh an expiring token. Seeding a token, described under [Without the OAuth flow](#without-the-oauth-flow), needs neither.

1. Add the forge-sim OAuth callback URL in the provider's developer console:

   ```
   http://localhost:5173/__tools/oauth/callback
   ```

2. Add an Atlassian account with `forge-sim auth` if you have none stored. forge-sim saves a provider token under your default Atlassian account. Once an account is stored, `forge-sim dev` connects to that site unless you start it with `--offline`. See [Connect your site](./atlassian-apis.md#connect-your-site-api-token).

3. Give forge-sim the provider's client secret. Run this from the app's root directory, the folder that holds `manifest.yml`:

   ```bash
   # Asks for a missing client secret (saved to <app>/.forge-sim/providers.json), then authorizes
   forge-sim auth --provider google --secret
   ```

   The authorization needs port 5173, so stop `forge-sim dev` first if it is running. If you leave dev running, the command saves the secret and then stops. Restart dev to load the secret, then authorize from the Tools UI.

The authorization that follows is described under [Authorization Flow](#authorization-flow). Without `--secret`, the command does the same, with a differently worded prompt. To change a stored secret, edit or delete `providers.json`.

Client secrets and saved tokens load only when forge-sim connects. [When stored credentials are used](./credentials.md#when-stored-credentials-are-used) says when each channel connects. Under `forge-sim dev --offline`, the Providers tab warns that there is no client secret and keeps its Connect button disabled.

## What the sim loads

forge-sim reads the manifest's `providers.auth` entries on every deploy, on every channel, and on `sim.loadManifest()`. A `withProvider()` call naming a provider the manifest does not declare throws "Bad provider or missing config", as on Forge. When you remove a provider from the manifest, the next deploy removes it from forge-sim. Stored tokens for the providers still declared survive the redeploy.

## Request URL and bearer method

A `withProvider(provider, remote).fetch(path)` call goes to the remote's `baseUrl`. A path that starts with `/` replaces the base URL's path, and any other path is appended to it.

The provider's `bearerMethod` decides how the token is sent:

- `authorization-header`, the default, puts `Bearer <token>` in the `Authorization` header.
- The advanced object form sets its own `prefix` and `parameter`.
- `form-encoded` puts `access_token` in a form-encoded request body.
- `uri-query` adds `access_token` as a query parameter.

`hasCredentials()` returns true when the stored token has not expired, or has expired but can be refreshed. Refreshing needs a refresh token, the provider's client secret and a refresh endpoint. An expired token that cannot be refreshed counts as no credentials, and `fetch()` then throws "no credentials previously requested" without contacting the provider.

`fetch()` treats a token as expired 5 minutes before its `expiresAt`. In those 5 minutes, a token that cannot be refreshed still makes `hasCredentials()` return true, but `fetch()` rejects with `NeedsAuthenticationError`.

## Authorization Flow

In app code, `withProvider().requestCredentials()` rejects with `NeedsAuthenticationError`, as on Forge. On Forge, the product then shows the user a consent button. forge-sim shows no consent button. The resolver invocation rejects with that error, and the sim log names the provider and says how to authorize it.

You authorize a provider from outside the app, in one of the ways below. The Tools UI and the CLI save the token under your default Atlassian account. Without an account, the CLI stops before it opens the browser and tells you to add one. A Tools UI connection made without an account lasts only until dev restarts or resets.

### From the Tools UI

1. Open `http://localhost:5173/__tools/` and click the **Providers** tab
2. Click **Connect** on a provider. A popup opens the provider's authorization page
3. After the user grants access, the popup returns to `/__tools/oauth/callback` and closes, and the panel shows ✓ Connected
4. The token is saved to `<app>/.forge-sim/credentials.json`

### From the CLI

Stop `forge-sim dev` first, because the CLI flow needs port 5173.

```bash
# Ask for a missing client secret (saved to <app>/.forge-sim/providers.json), then authorize
forge-sim auth --provider google --secret

# Authorize: listens for the callback on port 5173, prints the authorization URL and opens it in the browser
forge-sim auth --provider google

# Authorize all manifest providers
forge-sim auth --providers

# Check status
forge-sim auth --providers --list
```

Run these from the app's root directory. They save tokens to the same file as the Tools UI.

### Without the OAuth flow

In a test, `sim.externalAuth.setToken('google', { provider: 'google', accessToken: '...' })` seeds a token. When forge-sim connects, `FORGE_SIM_PROVIDER_<KEY>_TOKEN` does the same, with the provider key uppercased and each `-` written as `_`. Neither needs a client secret or a callback URL.

A mock on the provider's remote, such as `sim.mockProductRoutes('<remote key>', { ... })` in a test, answers `withProvider().fetch()` without contacting the provider. A call reaches the provider only while nothing is mocked for that remote key. Once any route is mocked for the key, the mocks answer every call to it, and a path with no matching route gets a `404` whose message is `No mock route matched: <METHOD> <path>`. This holds on every channel, as [Mocks and the connected site](./atlassian-apis.md#mocks-and-the-connected-site) describes. Set a token first, because without one `fetch()` throws "no credentials previously requested".

## Unified callback URL

Every provider uses the callback URL shown under [Configuration](#configuration), so each provider's console gets the same entry. That URL always uses port 5173, whatever port dev serves on. The Tools UI flow completes only when `forge-sim dev` is serving on port 5173, and the CLI flow needs port 5173 free. Several flows can run at once, such as two browser tabs or two providers, and each completes on its own.

## Token refresh

Before each request, forge-sim refreshes a token that has expired or expires within 5 minutes, if the token has a `refreshToken` and the provider's client secret is loaded. The refresh uses the provider's `actions.refreshToken`, or `actions.exchange` when the manifest has no `refreshToken` action. A token that cannot be refreshed fails as described under [Request URL and bearer method](#request-url-and-bearer-method). If the provider refuses the refresh, `fetch()` rejects with a `Token refresh failed` error. The refreshed token is kept in memory and is not saved to disk, so a restart starts again from the stored token. A token without `expiresAt` is used as is.

## Where things are stored

| File                                | Contents                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `<app>/.forge-sim/providers.json`   | Provider client secrets (per app, `0600`)                                                                 |
| `<app>/.forge-sim/credentials.json` | Third-party tokens (in the `thirdParty` field, keyed by the default Atlassian account's local id, `0600`) |

Client secrets are stored per app because each app's manifest sets its own `clientId`.

If the app has no `credentials.json` yet, the first token save creates it with a copy of `~/.forge-sim/credentials.json`, Atlassian accounts and API tokens included. From then on forge-sim reads the app's file for this app in place of the global one, and the two are not merged. [Storage](./credentials.md#storage) has the rest.
