# Credentials

This page covers where forge-sim stores credentials, how to add and remove them, and when `forge-sim dev`, the MCP server, the CLI daemon and the test library use them. The credentials are an Atlassian account with its API token, tokens and client secrets for third-party OAuth providers, and an Anthropic API key for `@forge/llm`.

## Managing accounts

```bash
forge-sim auth                     # Add an account or switch the default
forge-sim auth --list              # List configured accounts and LLM key status
forge-sim auth --remove ID         # Remove one account (IDs come from --list)
forge-sim auth --clear             # Empty ~/.forge-sim/credentials.json
forge-sim auth --clear-all         # Same, and empty ~/.forge-sim/config.json (the Anthropic key)
forge-sim auth --local             # Use ./.forge-sim/credentials.json instead of the global store
forge-sim auth --llm               # Configure the Anthropic API key (for @forge/llm)
forge-sim auth --llm --clear       # Remove the stored Anthropic key
forge-sim auth --provider KEY      # Authorize one manifest provider (OAuth)
forge-sim auth --providers         # Authorize every manifest provider in turn
forge-sim auth --providers --list  # Show which providers have a client secret and a token
```

`forge-sim auth` asks for your Atlassian site, such as `mysite.atlassian.net`, your email address and an API token. Create the token at [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens). forge-sim checks the token by calling `/rest/api/3/myself` on your site, looks up the site's Cloud ID and saves the account as the default. When accounts are already stored, the command lists them first. Pick one to make it the default, or choose "Add new account (API token)..." to add another.

`--local` reads and writes `.forge-sim/credentials.json` in the current directory, so run it from the app directory. Combine it with `--list` or `--remove` to act on that per-app file. Without `--local`, those commands act on the global store only, even inside an app that uses a per-app file.

`--remove` deletes the account and the provider tokens saved under it. `--clear` and `--clear-all` always empty the global file. Add `--local` to empty the app's per-app file as well. Otherwise that file stays, and a connecting channel still uses the account it holds. Neither command removes the provider client secrets in `<app>/.forge-sim/providers.json`.

### Third-party providers

The provider commands authorize the providers declared under `providers.auth` in `./manifest.yml`, so run them from the app directory. If a provider has no client secret yet, the command asks for one and saves it to `<app>/.forge-sim/providers.json`. To change a stored secret, edit that file. The command then opens the provider's authorization page in your browser and saves the token it gets back in `<app>/.forge-sim/credentials.json`.

forge-sim saves a provider token under the store's default Atlassian account, and loads the tokens of whichever account is the default. Add an account with `forge-sim auth` before you authorize a provider. With no Atlassian account stored, the command saves the client secret and stops before it opens the browser. To use a provider without an account, set `FORGE_SIM_PROVIDER_<KEY>_TOKEN`, described under [Environment variables](#environment-variables).

While `forge-sim dev` is running, the command also saves the secret and stops, because the authorization callback needs port 5173 and dev holds it. Authorize from the Providers tab of the Tools UI instead, which saves the token to the same file. A secret saved while dev runs loads when dev restarts. [Talking to third-party APIs](./third-party-apis.md) covers the callback URL to register with the provider, token refresh and how the token is sent.

## Storage

| File | Contents |
|------|----------|
| `~/.forge-sim/credentials.json` | Atlassian accounts and their API tokens (`0600`) |
| `~/.forge-sim/config.json` | Anthropic API key from `forge-sim auth --llm` (`0600`) |
| `<app>/.forge-sim/credentials.json` | Per-app store: Atlassian accounts and third-party provider tokens (`0600`) |
| `<app>/.forge-sim/providers.json` | Provider client secrets (`0600`) |

`forge-sim auth --local` creates the per-app `credentials.json`. So does a provider authorization, from `forge-sim auth --provider` or the Connect button in the Tools UI, when an Atlassian account is stored. The first save copies the whole global store into it, API tokens included. From then on the app uses its per-app file in place of the global store, with no merge. Accounts you add to the global store, or a default you switch there, do not apply to that app. If the per-app file holds no account, no stored account connects for that app, even when the global store has one.

Add `.forge-sim/` to your `.gitignore`. [The `.forge-sim/` directory](./README.md#the-forge-sim-directory) lists everything forge-sim keeps there.

## When stored credentials are used

Storing an account does not connect anything by itself. Each channel decides whether to load credentials, and only `forge-sim dev` loads them without being asked.

| Channel | Default | Connect | Stay offline |
|---------|---------|---------|--------------|
| `forge-sim dev` | connects | default | `--offline` or `FORGE_SIM_CONNECT=0` |
| MCP server (`forge-sim-mcp`) | offline | `--connect` or `FORGE_SIM_CONNECT=1` in the server's environment | default |
| CLI daemon (`forge-sim deploy`) | offline, decided per deploy | `forge-sim deploy --connect`, or `FORGE_SIM_CONNECT=1` set for that `forge-sim deploy` command | default |
| Test library (`createSimulator()`) | offline | `sim.loadAuthFromEnv()` after `sim.deploy()` | default |

`FORGE_SIM_CONNECT` turns connecting on with `1`, `true`, `yes` or `on`, and off with `0`, `false`, `no` or `off`, in any letter case. An empty value counts as unset, and any other value is an error. A `--connect` or `--offline` flag takes precedence over the variable. `forge-sim dev --connect` connects even with `FORGE_SIM_CONNECT=0` set, and `--offline` keeps the MCP server or a deploy offline even with `FORGE_SIM_CONNECT=1` set. Passing both flags is an error. The variable applies to the three command-line channels, and the test library ignores it.

Connecting loads all of these in one step:

- the default Atlassian account, or the account the `FORGE_SIM_SITE`, `FORGE_SIM_EMAIL` and `FORGE_SIM_PAT` variables describe, which wins over the store when all three are set
- the third-party provider tokens saved under the store's default account, and any `FORGE_SIM_PROVIDER_<KEY>_TOKEN`
- the provider client secrets in `<app>/.forge-sim/providers.json`
- the Anthropic key from `forge-sim auth --llm`

Once a channel has connected, product API calls that no mock answers go to your site, authenticated with your API token. On a channel that stays offline, they fail. `withProvider()` calls use the loaded provider tokens, and `@forge/llm` calls can use the stored Anthropic key. The app's context reports your account's `accountId`, `cloudId` and `siteUrl` in place of the simulator's defaults. A registered mock answers ahead of your site on every channel. [Mocks and the connected site](./atlassian-apis.md#mocks-and-the-connected-site) says what answers each call, connected or offline.

An `ANTHROPIC_API_KEY` in the environment is separate from connecting. forge-sim reads it on every `@forge/llm` call, on every channel.

Some calls leave your machine whether or not a channel connects, such as an unmocked call to a Forge Remote. [What leaves your machine](../ai/README.md#what-leaves-your-machine) lists them.

`forge-sim dev`, the MCP server and the CLI daemon load credentials after a deploy finishes. Scheduled triggers that fire during the deploy run without them, so their unmocked product API calls fail as they would offline. Fire a trigger again once the deploy is done to run it connected.

### `forge-sim dev`

`forge-sim dev` loads credentials at startup, after the first backend deploy. The console prints `🔐 Real Atlassian APIs ACTIVE: <site> (<email>)` and a line for each provider token, provider secret and Anthropic key it loaded. With no Atlassian account in the store or the environment, it prints `📡 No Atlassian accounts — using mock APIs`, and product API calls that no mock answers fail as they would offline. With `--offline` or `FORGE_SIM_CONNECT=0`, it prints a `🔒 Offline` line and loads none of them.

To answer the product API calls of the scheduled triggers that fire at startup, mock the routes in [`.forge-sim/mocks.json`](./README.md#file-based-mocks-forge-simmocksjson), which dev applies before the first deploy.

The redeploy that runs when you save a file keeps the connection. A deploy or reset through the [Tools UI's HTTP API](./dev-tools.md#http-api) unloads credentials and loads them again from the store, after it re-applies `mocks.json`. Credentials you change with `forge-sim auth` while dev runs apply after one of those, or when you restart dev.

### MCP server

Store credentials with `forge-sim auth` in a terminal, as under [Managing accounts](#managing-accounts). The MCP server has no tool that stores them.

The server decides whether to connect once, at startup. To connect it, add `--connect` to the server's `args` in `.mcp.json`, or set `FORGE_SIM_CONNECT=1` in its `env` block. When the server is launched through `npx`, as in the Claude Code plugin's config, put the flag after the binary: `"args": ["-y", "-p", "forge-sim", "forge-sim-mcp", "--connect"]`. [Talking to real Atlassian APIs and providers](../ai/mcp.md#talking-to-real-atlassian-apis-and-providers) shows the whole configuration. The server prints its connect policy to stderr at startup, and `forge_sim_info` reports it as `connectPolicy`.

A connected server loads credentials on every `forge_deploy`, after the deploy, whether or not the deploy succeeds. Each deploy first unloads what the previous one loaded, so credentials you add or remove with `forge-sim auth` during a session apply on the next deploy, without a restart. When a deploy loads an Atlassian account or a provider token, its response includes an `auth` block saying what connected. `forge_auth_status` reports the connect `policy`, the current account, provider tokens and the manifest's providers at any time.

`forge_deploy` resets the simulator by default, and the reset clears registered mocks. On a connected server, register mocks after each deploy, or deploy with `reset: false`, so the routes you mocked keep answering in place of your site.

An offline server tells you when `--connect` would find an Atlassian account to load, in the environment variables or as the store's default account. `forge_deploy` returns `auth.atlassian.credentialsFound` with a `hint`. `forge_auth_status` returns `atlassian.available`, with the `site`, `email` and `source`, and a `hint`. Neither reports the stored provider tokens, provider secrets or `auth --llm` key that `--connect` would also load.

The server reads the [environment variables](#environment-variables) from the environment its MCP client starts it with. Put them in the server's `env` block in `.mcp.json`, because a client may start the server without the variables exported in your shell profile.

### CLI daemon

Each `forge-sim deploy` decides for itself. The CLI reads `--connect`, `--offline` and `FORGE_SIM_CONNECT` when you run `forge-sim deploy` and sends the decision with the deploy. `forge-sim serve --connect` and a `FORGE_SIM_CONNECT` in the daemon's own environment have no effect.

Every deploy first unloads the Atlassian account, provider tokens, provider secrets and `auth --llm` key that an earlier `--connect` loaded. Provider tokens refreshed since then are unloaded too. A deploy without `--connect` then stays offline, even with `--no-reset`. A deploy with `--connect` loads credentials from the store after deploying, so a credential removed with `forge-sim auth` since the last deploy is gone. `forge-sim reset` unloads them too.

When a deploy connects, the CLI prints what it loaded, starting with `🔐 Real Atlassian APIs ACTIVE: <site>`, or a `⚠️` line when it finds no credentials at all. When a deploy or `forge-sim reset` unloads credentials, the CLI prints `🔒 Offline: unloaded …`, even when the deploy fails.

A deploy without `--no-reset` clears the mocks registered with `forge-sim mock`, so with `--connect` a route you mocked before the deploy goes to your site. Register mocks after each deploy. The daemon ignores `<app>/.forge-sim/mocks.json`, which only `forge-sim dev` applies.

The daemon reads environment variables from its own environment, which it inherits from the first `forge-sim` command that started it. This covers the Atlassian variables, `FORGE_SIM_PROVIDER_<KEY>_TOKEN` and `ANTHROPIC_API_KEY`. Values you export later do not reach a running daemon, even with `forge-sim deploy --connect`. Run `forge-sim stop`, and the next command starts a daemon with your current environment. [Daemon lifecycle](../reference/cli.md#daemon-lifecycle) says when the daemon starts and exits.

### Test library

`createSimulator()` and `sim.deploy()` never load credentials. A test connects by calling `sim.loadAuthFromEnv()` after `sim.deploy()`. Called before a deploy, it throws, because it reads files in the app directory. `sim.unloadAuth()` unloads what it loaded. [`sim.reset()`](../reference/api.md#simreset) drops the Atlassian connection but keeps provider tokens and the Anthropic key, so call `loadAuthFromEnv()` again after a reset if the test needs the site. The [programmatic API](../reference/api.md) lists what each call returns.

## Environment variables

Use these in CI and anywhere else `forge-sim auth` cannot prompt. A channel reads the Atlassian and provider variables only when it connects.

```bash
export FORGE_SIM_SITE=mysite.atlassian.net
export FORGE_SIM_EMAIL=user@example.com
export FORGE_SIM_PAT=ATATT3x...
export FORGE_SIM_PROVIDER_GOOGLE_APIS_TOKEN=ya29.your-test-token
export ANTHROPIC_API_KEY=sk-ant-...
```

| Variable | What it sets |
|----------|--------------|
| `FORGE_SIM_SITE` | Your Atlassian site as a host, such as `mysite.atlassian.net`. Leave out `https://`. |
| `FORGE_SIM_EMAIL` | The email address of your Atlassian account |
| `FORGE_SIM_PAT` | The API token for that account |
| `FORGE_SIM_ACCOUNT_ID` | The `accountId` the app's context reports for that account. Defaults to `env-user`. |
| `FORGE_SIM_CLOUD_ID` | The `cloudId` the app's context reports for that account. Defaults to `env-cloud-id`. |
| `FORGE_SIM_PROVIDER_<KEY>_TOKEN` | The token for one third-party provider |
| `ANTHROPIC_API_KEY` | The Anthropic key for `@forge/llm` |
| `FORGE_SIM_CONNECT` | Whether `forge-sim dev`, the MCP server and the CLI daemon connect. See [When stored credentials are used](#when-stored-credentials-are-used). |

forge-sim uses the site, email and API token only when all three are set, and they then replace the store's default account. If any of the three is missing, forge-sim uses the stored default account. `FORGE_SIM_ACCOUNT_ID` and `FORGE_SIM_CLOUD_ID` apply only to the account built from these variables. If the app sends `context.accountId` or `context.cloudId` to the site, set them to your account's IDs.

Write `<KEY>` as the provider key in capitals, with each hyphen as an underscore. forge-sim reads the name back by lowercasing it and turning each underscore into a hyphen, so `GOOGLE_APIS` sets the token for `google-apis`. Only provider keys made of lowercase letters, digits and hyphens can be set this way. A provider variable replaces the stored token for that provider, and it loads even when no Atlassian account is stored.

`ANTHROPIC_API_KEY` is read on every `@forge/llm` call on every channel, connected or not, the test library included. It takes precedence over the key from `forge-sim auth --llm`, and a blank value counts as unset. Queued LLM mock responses still answer first.

Each process reads these variables from its own environment. Set them in the shell that starts `forge-sim dev` or your test runner, or in the MCP server's `env` block. The CLI daemon keeps the environment of the command that started it, so run `forge-sim stop` after you change them. `FORGE_SIM_CONNECT` is the exception. Each `forge-sim deploy` reads it from the shell you run it in, so a change applies to the next deploy.
