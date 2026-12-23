# Talking to Atlassian APIs

Connect your Atlassian site, and your app's `requestJira()`, `requestConfluence()`, `requestGraph()` and `requestAtlassian()` calls return live data from it. Any route you mock keeps answering locally.

## Connect your site (API token)

> [!WARNING]
> Once you store an account with `forge-sim auth`, every `forge-sim dev` run connects to its site, in any app directory that has no per-app credentials file. An app with its own `.forge-sim/credentials.json` uses the default account in that file instead, as [Storage](./credentials.md#storage) explains. Each Atlassian API call your app makes that no mock answers then goes to that site, writes as well as reads. That covers calls from resolvers, triggers, consumers and the browser preview. They all authenticate as you with your API token, whether the app used `asApp()` or `asUser()`. To stay local, start with `forge-sim dev --offline` or set `FORGE_SIM_CONNECT=0`. To keep particular routes local while connected, mock them in [`.forge-sim/mocks.json`](./README.md#file-based-mocks-forge-simmocksjson).

```bash
forge-sim auth
```

If you already have accounts stored, it lists them first. Pick one to make it the default, or choose "Add new account (API token)..." to add another.

For a new account, it asks for:

1. your Atlassian site, such as `mysite.atlassian.net`
2. the email address of your Atlassian account
3. an API token, which you create at [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens)

forge-sim checks the token by calling `/rest/api/3/myself` on your site and looks up your site's Cloud ID. It stores the account in `~/.forge-sim/credentials.json`, with file mode `0600`, and makes it the default. In CI, set the `FORGE_SIM_SITE`, `FORGE_SIM_EMAIL` and `FORGE_SIM_PAT` environment variables instead, with the API token in `FORGE_SIM_PAT`. [Credentials](./credentials.md) covers storage, multiple accounts and the environment variables.

The next `forge-sim dev` run connects to the site and prints:

```
📡 Connected to real APIs as Jane Doe @ mysite.atlassian.net
🔐 Real Atlassian APIs ACTIVE: mysite.atlassian.net (you@example.com)
   Unmocked product API requests from resolvers hit this site for real.
   Mock routes take priority; run 'forge-sim auth' to manage accounts.
   Pass --offline to start without loading credentials.
```

The message mentions resolvers, but unmocked calls from the browser preview, triggers and consumers go to the site too.

`forge-sim dev` is the only channel that connects without being asked. [When stored credentials are used](./credentials.md#when-stored-credentials-are-used) says when each channel loads credentials, and how to connect the MCP server, the CLI daemon and the test library.

## Mocks and the connected site

A mock you register answers ahead of your site. It answers whether you registered it before or after connecting, and whatever status it returns. A route mocked to return `404` for a missing issue gives the app that `404`, and your site is never asked.

A call that no mock answers goes to your connected site. That includes a call to a product you have mocked other routes for, so you can mock the routes you want to keep local and let the rest reach the site.

With no site connected, a call that no mock answers fails. If you have mocked nothing for that product, it gets a `501` whose message names the route and says how to mock it or connect a site. If you have mocked other routes for that product, it gets a `404` whose message is `No mock route matched: <METHOD> <path>`.

A route key is a method and a path, such as `GET /rest/api/3/issue/PROJ-1`. A key with no method means `GET`. A key matches every path that starts with it, and the longest matching key answers. You register mocks a different way on each channel:

| Channel | Product routes | GraphQL operations |
|---|---|---|
| `forge-sim dev` | [`.forge-sim/mocks.json`](./README.md#file-based-mocks-forge-simmocksjson), or `POST /__tools/api/mock/routes` | the `graphql` key in `mocks.json`, or `POST /__tools/api/mock/graphql` |
| MCP server | `forge_mock_routes` | `forge_mock_graphql` |
| CLI daemon | `forge-sim mock routes` | `forge-sim mock graphql` |
| Test library | `sim.mockProductRoutes()`, or `sim.mockProductApi()` for a handler that answers every call to the product | `sim.mockGraphQL()` |

A reset clears registered mocks. The MCP server's `forge_deploy` and the CLI daemon's `forge-sim deploy` reset by default. On a connected channel the deploy then connects again, so a call whose mock the deploy removed goes to your site. On those channels, register your mocks after each deploy. In `forge-sim dev`, a reset or deploy through the [Tools UI's HTTP API](./dev-tools.md#http-api) applies `.forge-sim/mocks.json` again before dev reconnects. [`sim.reset()`](../reference/api.md#simreset) lists everything a reset clears.

A call to a Forge Remote, or a `withProvider()` call to a provider's remote, does not depend on a connected site. On every channel, it reaches its backend only while nothing is mocked for that remote key. Once any route is mocked for the key, the mocks answer every call to it, and a path with no matching route gets a `404` `No mock route matched`. [What forge-sim sends](./remotes.md#what-forge-sim-sends) covers remotes, and [Talking to third-party APIs](./third-party-apis.md) covers providers.

### Where an unmocked call goes

| App call | Mock it under | Sent to, when connected |
|---|---|---|
| `requestJira()` | `jira` | `https://<site><path>` |
| `requestConfluence()` | `confluence` | `https://<site><path>` |
| `requestGraph()`, `requestTeamworkGraph()`, `requestAtlassian()`, `requestConnectedData()` | `stargate` | `https://<site>/gateway/api<path>` |
| `requestBitbucket()` | `bitbucket` | `https://<site><path>` |

`stargate` is the Atlassian gateway. A `stargate` route's path is the gateway path the call sends: `/graphql` for `requestGraph()`, `/graphql/twg` for `requestTeamworkGraph()`, `/connected-data/<path>` for `requestConnectedData(path)`, and the path you pass for `requestAtlassian()`. For `requestGraph()` and `requestTeamworkGraph()`, a GraphQL operation mock answers first, then a `stargate` route mock such as `POST /graphql`, then your site. [Product API Mocking](../reference/api.md#product-api-mocking) has the details.

forge-sim does not connect to Bitbucket. An unmocked `requestBitbucket()` call goes to your Atlassian site, which does not serve the Bitbucket API, so mock the Bitbucket routes your app uses.

Every request to your site carries this header, for the account you connected with:

```
Authorization: Basic base64(email:token)
```

The header is the same whether the app calls `asApp()`, `asUser()` or `asUser(accountId)`, so live responses reflect that account's permissions. If the site cannot be reached, the call gets a `502` with the connection error.

Forge refuses an `asUser()` call from a function that runs as the app, such as a trigger. forge-sim refuses it before it reaches a mock or your site, and the app gets the `NeedsAuthenticationError` that Forge throws. [Who a function runs as](../reference/api.md#who-a-function-runs-as) lists which functions run as a user.

### Routes forge-sim answers itself

- Jira issue properties come from forge-sim's own property store, even while connected, so your site's issue properties never show up. A mock of these routes is ignored. This covers `/rest/api/3/issue/{id}/properties`, `/rest/api/3/issue/{id}/properties/{key}`, the bulk `POST /rest/api/3/issue/properties`, and the same paths under `/rest/api/2`. Tests read and seed the store through [`sim.properties`](../reference/api.md#simproperties--entity-properties).
- Confluence content and space properties come from the same store, on `/rest/api/content/{id}/property/{key}` and `/rest/api/space/{key}/property/{key}`. forge-sim answers only these paths without `/wiki`. A call with the `/wiki` prefix is routed like any other.
- In `forge-sim dev`, the current-user routes return the user picked under [Acting as](./README.md#acting-user) in the gear menu. These are `GET /rest/api/3/myself`, `GET /rest/api/2/myself` and Confluence's `GET /wiki/rest/api/user/current`, with or without `/wiki`. Offline, a seeded user is picked from the start. Connected, your site answers until you pick someone. Your own mock of these routes still wins.
- With no site connected, a permission check that no mock answers succeeds and grants whatever the app asked for, so `authorize()` from `@forge/api` passes. These are Jira's `POST /rest/api/3/permissions/check` and Confluence's `POST /rest/api/content/{id}/permission/check`.
