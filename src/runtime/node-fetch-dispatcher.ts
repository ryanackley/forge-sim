/**
 * Keep Node's built-in `fetch` on Node's own HTTP dispatcher.
 *
 * Node's fetch and the npm `undici` package share one process-wide slot,
 * `globalThis[Symbol.for('undici.globalDispatcher.1')]`, and whichever loads
 * first fills it (node_modules/undici/lib/global.js). `@forge/manifest` loads
 * `cheerio`, which loads npm `undici`, so a deploy would otherwise hand every
 * later built-in `fetch` to an Agent from a different undici release than the
 * one Node's fetch was built with. The two disagree on request shapes: undici
 * 7.30 rejects the `Content-Length` header Node 25's fetch passes it
 * ("invalid content-length header", lib/core/request.js), which fails
 * `@forge/bridge`'s `objectStore.upload()` (out/object-store/upload.js).
 *
 * Reading a fetch global makes Node load its bundled undici and claim the
 * slot. Import this module before anything that imports `@forge/manifest`.
 */
void globalThis.Headers;
