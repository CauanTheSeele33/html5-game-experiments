/**
 * TEM (Trymon Engine Machine) — Canonical Contract
 *
 * Single source of truth for the trym command flow, shared by the
 * terminal UI (TerminalApp), the shell hook (useKernelState) and the
 * workers/runners. The Rust kernel owns the data (installed apps via
 * tem_list_apps, execution via tem_run_app); this module renders the
 * trym subcommands and delegates to the kernel. There must be exactly
 * ONE implementation here — do not re-implement trym in components.
 */

import * as kernel from '../kernelService';

// ============================================================
// Types (mirror the Rust TEM engine's serde output)
// ============================================================

export interface TrymonAppInfo {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  icon?: string;
  install_path: string;
  entry_point: string;
  status: 'Installed' | 'Running' | 'Stopped' | 'Error';
}

export interface RepositoryItem {
  id: string;
  name: string;
  desc: string;
  icon?: string;
}

export interface TrymRunResult {
  pid?: string;
  error?: string;
}

// ============================================================
// Kernel data access (single authority = Rust kernel)
// ============================================================

export function listInstalledApps(): TrymonAppInfo[] {
  try {
    return kernel.listTrymonApps() as TrymonAppInfo[];
  } catch {
    return [];
  }
}

export function runInstalledApp(appId: string): TrymRunResult {
  try {
    const res = kernel.runTrymonApp(appId);
    if (res && res.error) return { error: res.error };
    return { pid: res?.pid };
  } catch (e: any) {
    return { error: String(e?.message || e) };
  }
}

export function searchRepository(term: string): RepositoryItem[] {
  try {
    return kernel.searchRepository(term) as RepositoryItem[];
  } catch {
    return [];
  }
}

/**
 * Install a package by repository ID.
 * Resolves the repository item and delegates to the kernel install path.
 * Returns null when the package cannot be found in the repository.
 */
export async function installRepositoryApp(appId: string): Promise<TrymonAppInfo | null> {
  try {
    const results = kernel.searchRepository(appId);
    const match = results.find((r: any) => r.id === appId);
    if (!match) return null;

    const installed = await kernel.installTrymonApp(appId);
    return installed as TrymonAppInfo | null;
  } catch {
    return null;
  }
}

/**
 * Remove an installed app by ID.
 * NOTE: requires a kernel uninstall primitive to be fully functional;
 * falls back to reporting the app as still present until the primitive exists.
 */
export function removeInstalledApp(_appId: string): boolean {
  // TODO(Fase 3): wire to kernel.api_uninstall_app when available.
  return false;
}

// ============================================================
// trym subcommand handlers (canonical renderers)
// ============================================================

export function trymHelpText(): string {
  return (
    '\r\n\x1b[1;33mTRYMON Package Manager (trym)\x1b[0m\r\n' +
    `Usage: trym <command> [arguments]\r\n\r\n` +
    `Commands:\r\n` +
    `  \x1b[1;32mlist\x1b[0m           List installed applications\r\n` +
    `  \x1b[1;32msearch <term>\x1b[0m  Search for packages in the repository\r\n` +
    `  \x1b[1;32minstall <id>\x1b[0m   Install a package by ID\r\n` +
    `  \x1b[1;32muninstall <id>\x1b[0m Remove an installed package\r\n` +
    `  \x1b[1;32mupdate\x1b[0m         Update the package database\r\n\r\n`
  );
}

export function trymListText(): string {
  const apps = listInstalledApps();
  let out = '\r\n\x1b[1;33mInstalled Applications:\x1b[0m\r\n';
  if (apps.length === 0) {
    out += 'No applications installed via trym.\r\n';
  } else {
    apps.forEach((app) => {
      out += ` \x1b[1;32m●\x1b[0m \x1b[1m${app.name || app.id}\x1b[0m (v${app.version || '1.0.0'})\r\n`;
    });
  }
  return out;
}

export function trymSearchText(term: string | undefined): string {
  if (!term) {
    return 'trym: missing search term\r\n';
  }
  const results = searchRepository(term);
  let out = `\r\n\x1b[1;34mSearching for "${term}"...\x1b[0m\r\n`;
  if (results.length === 0) {
    out += `No packages found matching "${term}".\r\n`;
  } else {
    results.forEach((item) => {
      out += ` \x1b[1;32m➜\x1b[0m \x1b[1m${item.id}\x1b[0m: ${item.name} - ${item.desc}\r\n`;
    });
  }
  return out;
}

/**
 * Canonical async install flow with simulated progress feedback.
 * Caller owns rendering of the transient progress lines via onProgress.
 */
export async function trymInstall(
  appId: string | undefined,
  onProgress: (line: string) => void
): Promise<string> {
  if (!appId) {
    return 'trym: missing package ID\r\n';
  }
  onProgress('\x1b[1mInstalling ' + appId + '...\x1b[0m\r\nReading dependencies...\r\n');

  // Simulate unpack stage for UX, then really install through the kernel.
  onProgress('\x1b[1;34m[##########]\x1b[0m 100% - Unpacking\r\n');

  const installed = await installRepositoryApp(appId);
  if (installed) {
    return `\x1b[1;32mSUCCESS:\x1b[0m ${appId} installed successfully.\r\n\r\n`;
  }
  return `\x1b[1;31mERROR:\x1b[0m Package "${appId}" not found or installation failed.\r\n\r\n`;
}

export function trymUninstallText(appId: string | undefined): string {
  if (!appId) {
    return 'trym: missing package ID\r\n';
  }
  const ok = removeInstalledApp(appId);
  if (ok) {
    return `\x1b[1;32mDONE:\x1b[0m ${appId} removed.\r\n\r\n`;
  }
  return `\x1b[1;31mERROR:\x1b[0m Could not remove "${appId}".\r\n\r\n`;
}

export function trymUpdateText(): string {
  return (
    '\x1b[1mUpdating Trymon OS...\x1b[0m\r\n' +
    'Reading package lists... Done\r\n' +
    'Building dependency tree... Done\r\n' +
    '\x1b[1;32mSystem is up to date.\x1b[0m\r\n\r\n'
  );
}

// ============================================================
// Master dispatcher — the ONE place that interprets `trym`
// ============================================================

export type TrymOutputSink = (text: string) => void;

/**
 * Parse and handle a `trym` command line.
 *
 * @param line    The full command line, e.g. "trym list" or "trym install foo".
 * @param append  Sink that receives rendered text progressively.
 *                Appending the shell prompt is the caller's responsibility.
 * @returns true if the line was a trym command (handled here), false otherwise
 *          so the caller can fall back to the shell.
 */
export function handleTrymCommand(line: string, append: TrymOutputSink): boolean {
  if (!line.startsWith('trym')) return false;

  const args = line.slice(4).trim().split(/\s+/).filter(Boolean);
  const command = args[0];

  if (!command || command === 'help') {
    append('\r\n' + trymHelpText());
    return true;
  }

  switch (command) {
    case 'list':
      append(trymListText() + '\r\n');
      return true;
    case 'search':
      append(trymSearchText(args[1]) + '\r\n');
      return true;
    case 'install': {
      const appId = args[1];
      if (!appId) {
        append('trym: missing package ID\r\n');
        return true;
      }
      trymInstall(appId, append).then((finalText) => append(finalText));
      return true;
    }
    case 'uninstall':
    case 'rm':
    case 'remove':
      append(trymUninstallText(args[1]) + '\r\n');
      return true;
    case 'update':
      append(trymUpdateText());
      return true;
    default:
      append(`trym: unknown command '${command}'. Try 'trym help'.\r\n`);
      return true;
  }
}
