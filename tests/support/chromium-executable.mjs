import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Resolves a runnable Chromium binary for Playwright tests without altering
 * package lockfiles:
 * 1. Explicit CHROMIUM_PATH environment override.
 * 2. Playwright's own expected executablePath when installed (standard CI path).
 * 3. Preinstalled Chromium binaries in /opt/ms-playwright or standard Linux paths.
 */
export function resolveChromiumExecutablePath(chromium) {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && existsSync(defaultPath)) return undefined;
  } catch {
    // Fall through to preinstalled fallback discovery.
  }

  const playwrightRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/opt/ms-playwright',
  ].filter(Boolean);

  for (const root of playwrightRoots) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      if (!dir.startsWith('chromium')) continue;
      for (const rel of [
        'chrome-linux64/chrome',
        'chrome-linux/chrome',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/headless_shell',
      ]) {
        const candidate = join(root, dir, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }

  for (const systemPath of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(systemPath)) return systemPath;
  }
  return undefined;
}
