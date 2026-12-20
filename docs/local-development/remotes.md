# Talking to your remote backend (Forge Remotes)

If your app calls its own backend with `invokeRemote()` or `requestRemote()`, forge-sim sends the request to your remote's `baseUrl`, as production Forge does. The request carries a **FIT** (Forge Invocation Token), a JWT that forge-sim signs, as a Bearer token.

This page covers what is different when your app runs in forge-sim. For remotes concepts, manifest configuration and the `@forge/api` and `@forge/bridge` call APIs, see the [official Forge Remote docs](https://developer.atlassian.com/platform/forge/remote/).

---

## Where your backend fetches the JWKS

In production, your backend validates the FIT against Atlassian's public JWKS. Locally, forge-sim signs with its own key, and `forge-sim dev` serves the matching JWKS at:

```
http://localhost:5173/__forge/jwks.json
```

To accept forge-sim's requests, point your backend's JWT validation at that URL and accept the issuer `forge-sim`.

The dev server's default port is 5173. If you pass `--port`, or 5173 is busy, the dev server uses another port and prints it at startup. The dev server listens on 127.0.0.1 only, so use `127.0.0.1` instead of `localhost` if your backend's HTTP client does not fall back from IPv6.

Only `forge-sim dev` serves this URL. The MCP server, the CLI daemon and `sim.deploy()` in a test sign requests the same way but serve no JWKS. Your backend can read the public key from `<app>/.forge-sim/fit-keys/jwks.json`, and a test can call `sim.fit.getJWKS()`.

### Backend running locally

Point your JWKS fetcher at localhost and accept `iss: 'forge-sim'`:

```typescript
import { createRemoteJWKSet, jwtVerify } from 'jose';

// Point at forge-sim's JWKS endpoint during development
const JWKS = createRemoteJWKSet(
  new URL('http://localhost:5173/__forge/jwks.json')
);

async function validateFIT(request: { headers: { authorization?: string } }) {
  const token = request.headers.authorization?.replace('Bearer ', '') ?? '';
  const { payload } = await jwtVerify(token, JWKS, {
    audience: 'ari:cloud:ecosystem::app/your-app-id',
    issuer: 'forge-sim',  // In production, issuer is 'forge'
  });
  return payload; // { app, context, principal, ... }
}
```

Read the JWKS URL and issuer from environment variables so the same code validates against Atlassian in production.

### Backend deployed remotely (ngrok)

If your backend is deployed somewhere public, such as Azure Functions, Lambda or a VPS, forge-sim can reach its `baseUrl`, but the backend can't fetch a JWKS from your `localhost`. Tunnel the dev server's port:

```bash
ngrok http 5173
```

Then set your backend's JWKS URL to the tunnel:

```
https://<your-tunnel>.ngrok.app/__forge/jwks.json
```

Any tunnel works, for example cloudflared or Tailscale Funnel.

A tunnel to the port exposes the whole dev server to anyone who has the tunnel URL. That includes the Tools UI and its HTTP API under `/__tools/`, which run SQL, write KVS data and invoke your app's functions with no authentication. Your backend only needs `/__forge/jwks.json`. Restrict the tunnel to that path, for example with your tunnel's path or traffic policy, or serve `<app>/.forge-sim/fit-keys/jwks.json` from a separate static server and tunnel that instead.

---

## What forge-sim sends

forge-sim sends a request to a remote's `baseUrl` only while nothing is mocked for its remote key. Once any route is mocked for the key, the mocks answer every call to that remote. A path with no matching route gets a 404 `No mock route matched`. This holds on every channel, whether or not a site is connected. You mock a remote under its remote key, with `sim.mockProductRoutes('<remoteKey>', …)` in a test, `forge_mock_routes` over MCP, `forge-sim mock routes <remoteKey>` on the CLI daemon, or `.forge-sim/mocks.json` under `forge-sim dev`.

Each request that reaches your backend carries the `authorization: Bearer <FIT>`, `x-b3-traceid` and `x-b3-spanid` headers from the [Forge Remote Invocation Contract](https://developer.atlassian.com/platform/forge/forge-remote-invocation-contract/). forge-sim adds `x-forge-oauth-system` or `x-forge-oauth-user` only when the call is a `@forge/bridge` `invokeRemote()` and the resolved endpoint's own `auth` block enables that token. forge-sim ignores an `auth` block set on the remote itself. `requestRemote()` and `@forge/api` `invokeRemote()` never send these two headers.

Differences from production:

| | Production Forge | forge-sim |
|---|---|---|
| `iss` claim | `forge` | `forge-sim` |
| Signing key / `kid` | Atlassian-managed | local RSA key, `kid: forge-sim-1` |
| JWKS location | Atlassian's public JWKS | `http://localhost:5173/__forge/jwks.json` |
| `x-forge-oauth-*` values | real OAuth tokens | placeholders, sent only in the case described above |

The other FIT claims hold simulated values:

- `aud` and `app.id` are the manifest's `app.id`.
- `app.version` is `1.0.0`, `app.installationId` is `<app.id>/install/<cloudId>`, and `app.environment.type` is `DEVELOPMENT`.
- `context.cloudId` and `context.siteUrl` come from the [connected Atlassian site](./credentials.md#when-stored-credentials-are-used). With no site connected they are `sim-cloud-001` and `https://sim.atlassian.net`.
- `principal` is the account ID of the connected Atlassian account, or `sim-user-001` with no account connected. It stays the same whichever user the invocation runs as.
- On a `@forge/bridge` `invokeRemote()` call, `context.localId` is the endpoint key, and `app.module` and `context.moduleKey` describe the calling module. FITs from `requestRemote()` and `@forge/api` `invokeRemote()` carry none of these three.
- `exp` is five minutes after the token is signed.

### Key persistence

When you deploy an app whose manifest declares remotes, forge-sim loads the RSA keypair from `private.pem` and `jwks.json` in `<app>/.forge-sim/fit-keys/`. The first deploy generates the pair. The keys survive restarts, so your backend's JWKS cache stays valid. If the files are corrupt, forge-sim generates a new pair.

A test that calls `sim.loadManifest()` instead of `sim.deploy()` has no key until it calls `sim.fit.initInMemory()` or `sim.fit.init(appDir)`. Until then, requests go out without an `authorization` header.

---

## Endpoint resolution

This section applies to `invokeRemote()` from `@forge/bridge`. It calls the remote that the calling module's `resolver.endpoint` points to, and puts the endpoint's route path in front of the request path. `requestRemote()` from `@forge/bridge` and `invokeRemote(remoteKey, …)` from `@forge/api` name the remote directly and skip endpoint resolution.

forge-sim picks the endpoint this way:

1. When the call comes from a UI module whose manifest entry has `resolver.endpoint: <key>`, forge-sim uses that endpoint. If the calling module has no `resolver.endpoint`, the call throws `Module "<key>" has no endpoint configured`, even when the manifest declares only one endpoint.
2. With no active module, forge-sim uses the endpoint of the only module that declares `resolver.endpoint`. Failing that, if the manifest declares exactly one endpoint, it uses that one and logs a notice. Only a headless test can have no active module. That happens when it calls `invokeRemote()` without rendering a module or setting [`sim.currentModuleKey`](../reference/api.md#simcurrentmodulekey-and-simcurrentextension). Setting that property names the module a direct call comes from, and step 1 then applies to that module. Forge has no such case, because every frame there belongs to a module.
3. If neither fallback in step 2 finds an endpoint, the call throws with a message that lists every endpoint declared in the manifest:

   ```
   invokeRemote requires an endpoint key. The calling module must have
   resolver.endpoint configured in the manifest.
   Available endpoints: my-endpoint, analytics-endpoint
   ```

If a module's `resolver.endpoint` names an endpoint the manifest doesn't declare, manifest validation reports `<module type> references undefined endpoint module with key '<key>'`. `sim.loadManifest()` rejects the manifest, and `sim.deploy()` throws a `DeployError` unless you pass `{ throwOnError: false }`. `forge-sim dev`, the MCP server and the CLI daemon report the error and deploy anyway. A call from that module then fails with:

```
Unknown endpoint "typo-endpoint". Available endpoints: my-endpoint, analytics-endpoint
```

---

## Dev server output

When the manifest declares remotes, the dev server's startup banner includes a `JWKS:` line. In regular mode that line prints the URL with a doubled slash before `__forge`, which does not resolve. Point your backend at `http://localhost:<port>/__forge/jwks.json`, with a single slash. `--proxy` mode prints the URL correctly.

The JWKS endpoint is available in both regular and `--proxy` mode.

---

## Error handling

| Scenario | Result |
|----------|--------|
| Unknown remote key in `requestRemote()` | 404 response whose body says "Unknown remote" and lists the available remotes |
| Unknown remote key in `@forge/api` `invokeRemote()` | Throws `InvalidRemoteError` ("Invalid remote key provided") |
| Module has no endpoint configured | Error: "has no endpoint configured" |
| No active module and no endpoint key | Error: "requires an endpoint key" listing available endpoints |
| Remote backend unreachable | 502 with connection error details |
| Remote returns a non-2xx status | Error logged, response forwarded to caller |
| FIT not initialized | Error logged, `authorization` header omitted |
