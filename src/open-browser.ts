/**
 * Open a URL in the user's default browser.
 *
 * Best effort: callers print the URL first, so a machine with no opener
 * (a container, an SSH session) still shows the user where to go. A failed
 * launch is reported to exec's callback and ignored there.
 */

import { exec } from 'node:child_process';

export function openBrowser(url: string): void {
  // `start` takes its first quoted argument as the window title, so Windows
  // needs an empty one ahead of the URL.
  const command = process.platform === 'darwin' ? `open "${url}"`
    : process.platform === 'win32' ? `start "" "${url}"`
    : `xdg-open "${url}"`;
  exec(command, () => { /* best effort: the URL is already on screen */ });
}
