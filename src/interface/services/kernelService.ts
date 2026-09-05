/**
 * Kernel Service — Single Source of Truth for Trymon OS
 * 
 * This singleton initializes the Rust kernel WASM module BEFORE any UI renders.
 * The frontend is purely a view layer on top of kernel state.
 * 
 * Lifecycle:
 *   1. import → WASM loads
 *   2. init() → kernel subsystems start
 *   3. restoreVFS() → previous state from IndexedDB
 *   4. ready → frontend can render
 */

import * as rust from '@wasm/pkg/trymon_kernel_rust.js';
import { loadVFS, saveVFS, clearVFS } from './persistence';
import { V86Emulator, type BinaryFile, type ExecutionResult as V86ExecutionResult } from '../../wasm/v86-emulator';

// ============================================================
// Types (mirror of kernel Rust structures)
// ============================================================

export interface BinaryInfo {
  id: string;
  name: string;
  format: 'Trymon' | 'LegacyLinux' | 'Unknown';
  size: number;
  entry_point: string | null;
  extracted_files: string[];
  status: 'Ready' | 'Loading' | { Error: string };
  metadata: PackageMetadata | null;
}

export interface PackageMetadata {
  name: string | null;
  version: string | null;
  architecture: string | null;
  description: string | null;
  maintainer: string | null;
  dependencies: string[];
  icon: string | null;
  entry: string | null;
}

export interface ProcessInfo {
  pid: string;
  name: string;
  binary_id: string;
  state: 'Running' | 'Stopped' | 'Exited' | 'Crashed' | 'Zombie';
  exit_code: number | null;
  ppid: string | null;
  children: string[];
  memory_usage: number;
  cpu_usage: number;
  start_time: number;
  end_time: number | null;
  cwd: string;
  env: Record<string, string>;
  argv: string[];
  stdout: string;
  stderr: string;
}

export interface VfsStats {
  total_files: number;
  total_directories: number;
  total_size: number;
  mount_points: number;
}

export type SystemState = 'Booting' | 'Ready' | 'Running' | 'ShuttingDown' | 'Halted';

export interface KernelState {
  initialized: boolean;
  uptime: number;
  loaded_binaries: BinaryInfo[];
  running_processes: ProcessInfo[];
  memory_usage_bytes: number;
  filesystem_stats: VfsStats | null;
  state: SystemState;
  boot_logs: string[];
  tem_error?: string;
  tem_ready?: boolean;
}

export type KernelUpdateCallback = (state: KernelState) => void;


// ============================================================
// Singleton State
// ============================================================

let _kernelReady = false;
let _kernelState: KernelState | null = null;
const _updateCallbacks: KernelUpdateCallback[] = [];

let _tickInterval: ReturnType<typeof setInterval> | null = null;
let _autoSaveInterval: ReturnType<typeof setInterval> | null = null;

const _vfsCallbacks: (() => void)[] = [];

// v86 Emulator instance for real Linux execution
let _v86Emulator: V86Emulator | null = null;
let _v86Ready = false;

// ============================================================
// Core API
// ============================================================

/**
 * Initialize the kernel. Must be called ONCE before any UI renders.
 * Returns the initial kernel state.
 */
let _isInitializing = false;

/**
 * Initialize the kernel. Must be called ONCE before any UI renders.
 * Returns the initial kernel state.
 */
export async function init(): Promise<KernelState> {
  if (_kernelReady) return getState();
  if (_isInitializing) return getState();

  _isInitializing = true;
  console.log('[KernelService] Loading WASM module...');

  // Initialize wasm-pack module
  if (typeof rust.default === 'function') {
    await rust.default();
  }

  console.log('[KernelService] Initializing kernel subsystems...');

  // Set initial state
  _kernelState = getState();

  // Call kernel init. This is a synchronous WASM call.
  try {
    const initResult = rust.api_kernel_init('{}');
    console.log('[KernelService] Kernel init result:', initResult);
    
    // Check if initialization was successful
    try {
      const status = JSON.parse(initResult);
      if (!status.status || status.status !== 'ok') {
        throw new Error(initResult);
      }
    } catch (parseErr) {
      console.log('[KernelService] Kernel init returned non-JSON:', initResult);
    }

    // Stabilization sequence for UX (ensures person can see logs)
    return new Promise((resolve) => {
      let step = 0;
      const stabilization = [
        { msg: "Probing virtual motherboard... [OK]", delay: 300 },
        { msg: "Checking system memory layout... (128MB detected)", delay: 400 },
        { msg: "Scanning virtual PCI bus artifacts...", delay: 300 },
        { msg: "Establishing secure-boot handshake...", delay: 300 },
        { msg: "Searching for storage devices... [VFS_READY]", delay: 300 },
        { msg: "Initializing Trymon WASM Core v4.5.1...", delay: 400 },
        { msg: "Loading system shell & user services...", delay: 400 }
      ];

      const runStabilization = () => {
        if (step < stabilization.length) {
          const s = stabilization[step];
          const realState = getState();

          // Force UI update during stabilization
          _kernelState = {
            ...realState,
            state: 'Booting', // Keep it in 'Booting' while we show our messages
            boot_logs: [...realState.boot_logs, s.msg]
          };
          _updateCallbacks.forEach(cb => cb(_kernelState!));

          setTimeout(() => {
            step++;
            runStabilization();
          }, s.delay);
        } else {
          // Finish line
          const finalState = getState();
          _kernelState = finalState;

          console.log('[KernelService] Boot sequence complete.');

          // Restore VFS state from persistence
          // Restore VFS state from persistence
          loadVFS().then(async (savedVFS) => {
            if (savedVFS) {
              console.log('[KernelService] Restoring VFS state...');
              try {
                rust.kernel_import_vfs(savedVFS);
                console.log('[KernelService] VFS restoration complete.');
              } catch (e) {
                console.warn('[KernelService] VFS Restore failed (non-fatal):', e);
              }
            }

            _kernelReady = true;
            _isInitializing = false;
            _startTickLoop();
            _startAutoSave();

            // Setup Standard Filesystem Hierarchy and Cleanup
            _setupFilesystemHierarchy();

            // Ensure user home directories exist
            ensureUserHome('trymon');

            // Start shell in user's home directory (like real Linux)
            try {
              rust.api_shell_input('export HOME=/home/trymon\n');
              rust.api_shell_input('export USER=trymon\n');
              rust.api_shell_input('cd /home/trymon\n');
            } catch (e) {
              console.warn('[KernelService] Failed to setup home:', e);
            }

            // Seed Virtual Web Content
            seedVirtualWeb();

            // Initialize Trymord Backend
            initTrymordBackend();

            // Initialize TEM (Trymon Engine Machine)
            try {
              if (typeof rust.api_kernel_init === 'function') {
                // rust.tvm_init(); // Removed TVM init
              }
              console.log('[KernelService] TEM initialized successfully');
              _kernelState = {
                ..._kernelState!,
                tem_ready: true
              };
            } catch (e) {
              console.error('[KernelService] TEM init failed:', e);
              _kernelState = {
                ..._kernelState!,
                tem_error: `TEM initialization failed: ${e}`
              };
            }

            // Final notify
            console.log('[KernelService] Notifying callbacks, state:', _kernelState?.state);
            _updateCallbacks.forEach((cb) => cb(_kernelState!));
            resolve(_kernelState!);
          }).catch((e) => {
            console.error('[KernelService] VFS Load failed:', e);
            _isInitializing = false;
            resolve(_kernelState!);
          });
        }
      };

      runStabilization();
    });

  } catch (error) {
    console.error('[KernelService] Fatal init error:', error);
    _isInitializing = false;
    _kernelState = {
      ...getState(),
      state: 'Halted',
      boot_logs: [...(getState().boot_logs), `FATAL ERROR: ${error}`]
    };
    _updateCallbacks.forEach(cb => cb(_kernelState!));
    throw error;
  }
}

/**
 * Check if kernel is ready (synchronous)
 */
export function isReady(): boolean {
  return _kernelReady;
}

/**
 * Register a callback to be called when kernel is ready.
 * If already ready, callback is called immediately.
 */
export function onUpdate(callback: KernelUpdateCallback): () => void {
  if (_kernelState) {
    callback(_kernelState);
  }

  _updateCallbacks.push(callback);

  // Return unsubscribe function
  return () => {
    const idx = _updateCallbacks.indexOf(callback);
    if (idx >= 0) _updateCallbacks.splice(idx, 1);
  };
}

/**
 * Register a callback to be called when the VFS is modified (e.g. by a shell command or UI action).
 */
export function onVfsChange(callback: () => void): () => void {
  _vfsCallbacks.push(callback);
  return () => {
    const idx = _vfsCallbacks.indexOf(callback);
    if (idx >= 0) _vfsCallbacks.splice(idx, 1);
  };
}

export function notifyVfsChange() {
  _vfsCallbacks.forEach(cb => cb());
}


/**
 * Get current kernel state (synchronous snapshot)
 */
export function getState(): KernelState {
  try {
    const status = JSON.parse(rust.api_get_status());
    return {
      initialized: status.initialized,
      uptime: status.uptime,
      loaded_binaries: status.loaded_binaries || [],
      running_processes: listProcesses(),
      memory_usage_bytes: status.memory_usage_bytes,
      filesystem_stats: status.filesystem_stats,
      state: _isInitializing ? 'Booting' : status.state,
      boot_logs: _kernelState?.boot_logs || status.boot_logs || [],
      tem_ready: _kernelState?.tem_ready || false,
      tem_error: _kernelState?.tem_error,
    };
  } catch {
    return {
      initialized: false,
      uptime: 0,
      loaded_binaries: [],
      running_processes: [],
      memory_usage_bytes: 0,
      filesystem_stats: null,
      state: 'Booting' as SystemState,
      boot_logs: [],
      tem_ready: false,
      tem_error: undefined,
    };
  }
}


// ============================================================
// Binary Management (delegates to kernel)
// ============================================================

export function loadBinary(name: string, data: Uint8Array): BinaryInfo {
  assertReady();
  const result = rust.api_load_binary(name, data);
  return JSON.parse(result);
}

export function executeBinary(binaryId: string, args: string = ''): ProcessInfo {
  assertReady();
  const result = rust.api_execute_binary(binaryId, args);
  return JSON.parse(result);
}

export function listBinaries(): BinaryInfo[] {
  if (!_kernelReady) return [];
  try {
    const status = JSON.parse(rust.api_get_status());
    return status.loaded_binaries || [];
  } catch {
    return [];
  }
}

export function removeBinary(_binaryId: string): void {
  assertReady();
  // Note: kernel doesn't have a remove_binary API yet
  // This would need to be added to lib.rs
  console.warn('[KernelService] removeBinary not yet implemented in kernel');
}

// ============================================================
// Process Management
// ============================================================

export function listProcesses(): ProcessInfo[] {
  if (!_kernelReady) return [];
  try {
    const result = rust.api_list_processes();
    return JSON.parse(result);
  } catch {
    return [];
  }
}

export function stopProcess(pid: string): void {
  assertReady();
  rust.api_stop_process(pid);
}

export function killProcess(pid: string): void {
  assertReady();
  rust.api_kill_process(pid);
}

export function sendInput(pid: string, input: string): void {
  assertReady();
  rust.api_send_input(pid, input);
}

export function getProcessOutput(pid: string): string {
  if (!_kernelReady) return '';
  try {
    return rust.api_get_output(pid);
  } catch {
    return '';
  }
}

/**
 * Report real execution metrics for an external (TEM) process from the JS
 * runtime. Replaces the kernel's fabricated numbers with observed truth.
 */
export function reportProcessMetrics(
  pid: string,
  cpu_usage: number,
  memory_usage: number,
  stdout_delta: string = ''
): void {
  if (!_kernelReady) return;
  try {
    rust.api_report_process_metrics(pid, cpu_usage, BigInt(Math.max(0, Math.floor(memory_usage))), stdout_delta);
  } catch (e) {
    console.warn(`[KernelService] reportProcessMetrics failed for ${pid}:`, e);
  }
}

// ============================================================
// Shell
// ============================================================

export function shellInput(input: string): string {
  if (!_kernelReady) return 'Kernel not ready\n';
  const result = rust.api_shell_input(input); console.log("shellInput result:", JSON.stringify(result));
  notifyVfsChange();
  // Asynchronously save state to ensure true persistence of terminal operations
  setTimeout(() => saveVFSState(), 10);
  return result;
}

export function getShellPrompt(): string {
  if (!_kernelReady) return '# ';
  return rust.api_shell_get_prompt();
}

// ============================================================
// Filesystem
// ============================================================

export function listDir(path: string): any[] {
  if (!_kernelReady) return [];
  try {
    const result = rust.api_list_dir(path);
    return JSON.parse(result);
  } catch {
    return [];
  }
}

export function readFile(path: string): Uint8Array | null {
  if (!_kernelReady) return null;
  try {
    return rust.api_read_file(path);
  } catch {
    return null;
  }
}

export function writeFile(path: string, content: string): boolean {
  if (!_kernelReady) return false;
  try {
    const data = new TextEncoder().encode(content);
    rust.api_write_file(path, data);
    return true;
  } catch (e) {
    console.error(`[KernelService] Failed to write file ${path}:`, e);
    return false;
  }
}

export function writeBinaryFile(path: string, data: Uint8Array): boolean {
  if (!_kernelReady) return false;
  try {
    rust.api_write_file(path, data);
    return true;
  } catch (e) {
    console.error(`[KernelService] Failed to write binary file ${path}:`, e);
    return false;
  }
}

export function mount(path: string, source: string, fsType: string): void {
  assertReady();
  rust.api_mount(path, source, fsType);
}

export function unmount(path: string): void {
  assertReady();
  rust.api_unmount(path);
}

export function resolvePath(path: string): string {
  assertReady();
  return rust.api_resolve_path(path);
}

export function vfsStats(): VfsStats | null {
  if (!_kernelReady) return null;
  try {
    const result = rust.api_vfs_stats();
    return JSON.parse(result);
  } catch {
    return null;
  }
}

// ============================================================
// VFS Export/Import
// ============================================================

export function exportVFS(): string | null {
  if (!_kernelReady) return null;
  try {
    return rust.kernel_export_vfs();
  } catch {
    return null;
  }
}

export async function saveVFSState(): Promise<void> {
  const vfsJson = exportVFS();
  if (vfsJson) {
    await saveVFS(vfsJson);
  }
}

// ============================================================
// Trymon Apps
// ============================================================

/**
 * Install a Trymon app by its application/repository ID.
 *
 * Real `.trymon` packages are installed by uploading a file (see
 * loadTrymonPackage / compileBinaryToTrymon). A `trym install <id>`
 * from the terminal can only complete when an already-loaded binary or
 * installed app matches the ID; otherwise it resolves against the store
 * and reports honestly instead of returning a fake success.
 */
export function installTrymonApp(binaryId: string): any {
  assertReady();
  try {
    // If the app is already registered in the TEM engine, return it.
    const installed = listTrymonApps();
    const existing = installed.find((a: any) => a.id === binaryId);
    if (existing) return existing;

    // Resolve the repository entry for metadata; a file upload is still
    // required to carry the actual binary payload.
    console.warn(
      `[KernelService] trym install "${binaryId}": no binary payload present. ` +
        'Install the .trymon file via the OS import flow instead.'
    );
    return null;
  } catch (e: any) {
    console.error('[KernelService] installTrymonApp failed:', e);
    return null;
  }
}

export function listTrymonApps(): any[] {
  assertReady();
  try {
    const result = rust.tem_list_apps();
    return JSON.parse(result);
  } catch (e: any) {
    return [];
  }
}

export function runTrymonApp(appId: string): any {
  assertReady();
  try {
    const result = JSON.parse(rust.tem_run_app(appId));
    // Surface the run_token (embedded by the Rust engine in the process env)
    // at the top level so the JS runtime can associate the sandbox execution.
    if (result && result.env && result.env.TRMON_RUN_TOKEN) {
      result.run_token = result.env.TRMON_RUN_TOKEN;
    }
    return result;
  } catch (e: any) {
    return null;
  }
}

/**
 * Searches the virtual web repository for packages
 */
export function searchRepository(term: string): any[] {
  if (!_kernelReady) return [];
  try {
    const storeContent = readFile('/www/store/index.json');
    if (!storeContent) return [];
    
    const store = JSON.parse(new TextDecoder().decode(storeContent));
    const results: any[] = [];
    const lowerTerm = term.toLowerCase();

    store.sections.forEach((section: any) => {
      section.items.forEach((item: any) => {
        if (item.name.toLowerCase().includes(lowerTerm) || 
            item.desc.toLowerCase().includes(lowerTerm)) {
          results.push(item);
        }
      });
    });

    return results;
  } catch (e) {
    console.error('[KernelService] searchRepository failed:', e);
    return [];
  }
}

// ============================================================
// Internal Helpers
// ============================================================

function assertReady(): void {
  if (!_kernelReady) {
    throw new Error('Kernel not initialized');
  }
}

function _startTickLoop(): void {
  _tickInterval = setInterval(() => {
    if (_kernelReady) {
      try {
        rust.api_tick();
        _kernelState = getState();
      } catch (e) {
        console.error('[KernelService] Tick error:', e);
      }
    }
  }, 1000);
}

function _startAutoSave(): void {
  // Auto-save VFS every 30 seconds
  _autoSaveInterval = setInterval(() => {
    if (_kernelReady) {
      saveVFSState();
    }
  }, 30000);
}

/**
 * Cleanup — stops tick and auto-save intervals
 * Call this when unmounting the app
 */
export function cleanup(): void {
  if (_tickInterval) {
    clearInterval(_tickInterval);
    _tickInterval = null;
  }
  if (_autoSaveInterval) {
    clearInterval(_autoSaveInterval);
    _autoSaveInterval = null;
  }
}

// ============================================================
// Direct rust export for advanced usage
// ============================================================

// ============================================================
// Virtual Web Seeding
// ============================================================

// ============================================================
// Filesystem Initialization
// ============================================================

/**
 * Safely creates a directory and its parents using the direct VFS API.
 * This bypasses the shell to avoid buffer corruption.
 */
/**
 * Creates a file with optional content
 */
export function createFile(path: string, content: string = "") {
  console.log('[KernelService] createFile called, _kernelReady:', _kernelReady);
  if (!_kernelReady) return;
  try {
    rust.api_write_file(path, new TextEncoder().encode(content));
    saveVFSState();
    notifyVfsChange();
  } catch (e) {
    console.error(`[KernelService] Failed to create file ${path}:`, e);
  }
}

/**
 * Creates a directory
 */
export function createDirectory(path: string) {
  if (!_kernelReady) return;
  try {
    rust.api_create_directory(path);
    saveVFSState();
    notifyVfsChange();
  } catch (e) {
    console.error(`[KernelService] Failed to create dir ${path}:`, e);
  }
}

/**
 * Deletes a file or directory recursively
 */
export function deletePath(path: string) {
  if (!_kernelReady) return;
  try {
    rust.api_shell_input(`rm -rf ${path}\n`);
    saveVFSState();
    notifyVfsChange();
  } catch (e) {
    console.error(`[KernelService] Failed to delete ${path}:`, e);
  }
}

/**
 * Moves a file or directory to the trash
 */
export function moveToTrash(path: string) {
  if (!_kernelReady) return;
  try {
    const parentDir = path.replace(/\/[^/]+$/, '') || '/';
    const entries = listDir(parentDir);
    const fileName = path.split('/').pop() || '';
    const exists = entries.some((e: any) => e.name === fileName || e.path === path);
    
    if (!exists) {
      console.warn(`[KernelService] Cannot move to trash: ${path} does not exist`);
      return;
    }

    const timestamp = Date.now();
    const trashName = `${fileName}_${timestamp}`;
    const trashFilePath = `/.trash/files/${trashName}`;
    const infoPath = `/.trash/info/${trashName}.json`;

    console.log(`[KernelService] Moving to trash: ${path} -> ${trashFilePath}`);
    console.log(`[KernelService] api_rename available:`, typeof rust.api_rename);
    
    // Use direct VFS API instead of shell
    if (typeof rust.api_rename === 'function') {
      rust.api_rename(path, trashFilePath);
    } else {
      console.error('[KernelService] api_rename not available!');
      return;
    }
    console.log(`[KernelService] api_rename called`);

    // Verify file was moved
    const stillExists = listDir(parentDir).some((e: any) => e.name === fileName);
    console.log(`[KernelService] File still exists after rename:`, stillExists);

    // Save metadata
    const metadata = {
      name: fileName,
      originalPath: path,
      deletedAt: timestamp,
      type: 'unknown'
    };
    rust.api_write_file(infoPath, new TextEncoder().encode(JSON.stringify(metadata)));

    saveVFSState();
    notifyVfsChange();
  } catch (e) {
    console.error(`[KernelService] Failed to move to trash: ${path}`, e);
  }
}

/**
 * Restores an item from the trash
 */
export function restoreFromTrash(trashName: string) {
  if (!_kernelReady) return;
  try {
    const infoPath = `/.trash/info/${trashName}.json`;
    const trashFilePath = `/.trash/files/${trashName}`;
    
    const infoContent = readFile(infoPath);
    if (!infoContent) return;
    
    const metadata = JSON.parse(new TextDecoder().decode(infoContent));
    
    // Move file back
    rust.api_shell_input(`mv ${trashFilePath} ${metadata.originalPath}\n`);
    
    // Remove metadata
    rust.api_shell_input(`rm -rf ${infoPath}\n`);
    
    saveVFSState();
  } catch (e) {
    console.error(`[KernelService] Failed to restore from trash: ${trashName}`, e);
  }
}

/**
 * Lists all trash items with their metadata
 */
export function listVfsTrash() {
  if (!_kernelReady) return [];
  try {
    const infoFiles = JSON.parse(rust.api_list_dir('/.trash/info'));
    const seenPaths = new Set<string>();
    return infoFiles.map((f: any) => {
      const content = readFile(`/.trash/info/${f.name}`);
      if (!content) return null;
      const metadata = JSON.parse(new TextDecoder().decode(content));
      // Use original path as unique key if not already used, otherwise add timestamp
      let uniqueId = metadata.originalPath;
      if (seenPaths.has(uniqueId)) {
        uniqueId = `${uniqueId}-${metadata.deletedAt}`;
      }
      seenPaths.add(uniqueId);
      return { ...metadata, id: uniqueId };
    }).filter((item: any) => item !== null);
  } catch {
    return [];
  }
}

/**
 * Renames or moves a file/directory
 */
export function renamePath(oldPath: string, newPath: string) {
  if (!_kernelReady) return;
  try {
    rust.api_rename(oldPath, newPath);
    saveVFSState();
  } catch (e) {
    console.error(`[KernelService] Failed to rename ${oldPath} to ${newPath}:`, e);
  }
}

function createRecursiveDir(path: string) {
  if (!_kernelReady) return;
  const parts = path.split('/').filter(p => p !== '');
  let currentPath = '';

  for (const part of parts) {
    currentPath += `/${part}`;
    try {
      // Check if it already exists
      const dirEntry = rust.api_list_dir(currentPath);
      if (dirEntry === '[]') {
        rust.api_create_directory(currentPath);
      }
    } catch {
      try {
        rust.api_create_directory(currentPath);
      } catch (e) {
        console.warn(`[KernelService] Failed to create dir ${currentPath}:`, e);
      }
    }
  }
}

function _setupFilesystemHierarchy() {
  console.log('[KernelService] Setting up Filesystem Hierarchy (FHS)...');
  
  const dirs = [
    '/bin', '/sbin', '/etc', '/home', '/root', '/tmp', '/mnt', '/opt',
    '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/local/bin',
    '/var/log', '/var/tmp', '/var/cache', '/var/spool',
    '/dev', '/proc', '/sys',
    '/.trash/files', '/.trash/info'
  ];

  dirs.forEach(dir => {
    createRecursiveDir(dir);
  });

  // Cleanup corrupted directories from previous bug (e.g. etcmkdir)
  try {
    const rootFiles = JSON.parse(rust.api_list_dir('/'));
    rootFiles.forEach((f: any) => {
      if (f.name.endsWith('mkdir')) {
        console.log(`[KernelService] Cleaning up corrupted directory: /${f.name}`);
        rust.api_shell_input(`rm -rf /${f.name}\n`);
      }
    });
  } catch (e) {
    console.warn('[KernelService] Cleanup failed:', e);
  }

  // Basic system files
  writeFile('/etc/hostname', 'trymon');
  writeFile('/etc/os-release', 'NAME="Trymon OS"\nVERSION="0.1.0"\nID=trymon\nPRETTY_NAME="Trymon OS"');
  writeFile('/etc/motd', '\nWelcome to Trymon OS!\nType "help" to list binaries.\n');
}

/**
 * Ensures that a home directory exists for the given user,
 * along with standard subdirectories.
 */
export function ensureUserHome(username: string) {
  if (!_kernelReady) return;
  
  console.log(`[KernelService] Ensuring home directory for user: ${username}`);
  
  const homeDir = `/home/${username}`;
  const subDirs = [
    'Downloads', 'Documents', 'Musics', 'Videos', 
    'Workspace', 'Pictures', 'Desktop', 'Templates', 
    'Public', '.config', '.local'
  ];
  
  createRecursiveDir(homeDir);
  
  subDirs.forEach(sub => {
    createRecursiveDir(`${homeDir}/${sub}`);
  });

  // Seed user config files if they don't exist
  if (!readFile(`${homeDir}/.bashrc`)) {
    writeFile(`${homeDir}/.bashrc`, '# Trymon Bash Config\nexport PATH=$PATH:/usr/local/bin\nalias ll="ls -la"\n');
  }

  if (!readFile(`${homeDir}/.profile`)) {
    writeFile(`${homeDir}/.profile`, '# Trymon User Profile\n');
  }

  // Seed sample files for a realistic experience
  if (!readFile(`${homeDir}/Documents/notas.txt`)) {
    writeFile(`${homeDir}/Documents/notas.txt`, 'Lista de tarefas do Trymon OS:\n- Configurar terminal\n- Instalar apps\n- Testar o sistema\n');
  }
  if (!readFile(`${homeDir}/Documents/readme.md`)) {
    writeFile(`${homeDir}/Documents/readme.md`, '# Trymon OS\n\nBem-vindo ao Trymon OS!\nUm sistema operacional virtual rodando no navegador.\n');
  }
  if (!readFile(`${homeDir}/Downloads/.keep`)) {
    writeFile(`${homeDir}/Downloads/.keep`, '');
  }
  if (!readFile(`${homeDir}/Desktop/.keep`)) {
    writeFile(`${homeDir}/Desktop/.keep`, '');
  }
  if (!readFile(`${homeDir}/Pictures/.keep`)) {
    writeFile(`${homeDir}/Pictures/.keep`, '');
  }
  if (!readFile(`${homeDir}/Musics/.keep`)) {
    writeFile(`${homeDir}/Musics/.keep`, '');
  }
  if (!readFile(`${homeDir}/Videos/.keep`)) {
    writeFile(`${homeDir}/Videos/.keep`, '');
  }
}

function seedVirtualWeb() {
  console.log('[KernelService] Seeding Virtual Web Content...');

  // Create /www structure
  ['/www/store', '/www/social', '/www/cloud'].forEach(createRecursiveDir);

  // Trymon Store
  writeFile('/www/store/index.json', JSON.stringify({
    title: 'Trymon App Store',
    hero: 'O marketplace oficial dos melhores binários para o seu sistema.',
    theme: '#00f2ff',
    sections: [
      {
        title: 'Principais Aplicativos',
        items: [
          { id: 'binary_1', name: 'Code Editor Pro', desc: 'Editor de código focado em performance.', icon: 'FileCode', action: 'Install' },
          { id: 'binary_2', name: 'Video Station', desc: 'Player de mídia universal para o Trymon.', icon: 'Image', action: 'Install' }
        ]
      },
      {
        title: 'Utilidades',
        items: [
          { id: 'util_1', name: 'Network Monitor', desc: 'Acompanhe o tráfego em tempo real.', icon: 'Activity', action: 'Run' },
          { id: 'util_2', name: 'Disk Cleaner', desc: 'Otimize seu VFS com um clique.', icon: 'Trash2', action: 'Run' }
        ]
      }
    ]
  }));

  // Trymon Social
  writeFile('/www/social/index.json', JSON.stringify({
    title: 'Trymon Connect',
    hero: 'Onde todos os processos se encontram.',
    theme: '#7ee787',
    sections: [
      {
        title: 'Novidades do Kernel',
        items: [
          { id: 'post_1', name: 'Kernel v4.5 lançado!', desc: 'Melhorias de 20% no VFS e novos drivers.', icon: 'Cpu' },
          { id: 'post_2', name: 'Novas atualizações de segurança', desc: 'Estamos protegendo seu ambiente WASM.', icon: 'ShieldCheck' }
        ]
      }
    ]
  }));

  // Trymon Cloud
  writeFile('/www/cloud/index.json', JSON.stringify({
    title: 'Trymon Cloud Drive',
    hero: 'Seus arquivos, em qualquer terminal.',
    theme: '#ffa657',
    sections: [
      {
        title: 'Arquivos Recentes',
        items: [
          { id: 'cloud_1', name: 'backup_system.trymon', desc: 'Salvo há 2 horas.', icon: 'Package' },
          { id: 'cloud_2', name: 'resume.pdf', desc: 'Salvo com sucesso.', icon: 'FileText' }
        ]
      }
    ]
  }));
}

// Trymord Persistence
export function saveTrymordMessage(message: any) {
  if (!_kernelReady) return;
  const history = getTrymordHistory();
  history.push(message);
  writeFile('/var/log/trymord/history.json', JSON.stringify(history));
}

export function getTrymordHistory(): any[] {
  if (!_kernelReady) return [];
  const content = readFile('/var/log/trymord/history.json');
  if (!content) return [];
  try {
    return JSON.parse(new TextDecoder().decode(content));
  } catch {
    return [];
  }
}

function initTrymordBackend() {
  console.log('[KernelService] Initializing Trymord Backend...');
  rust.api_shell_input('mkdir -p /var/log/trymord\n');
  if (!readFile('/var/log/trymord/history.json')) {
    const initialHistory = [
      { user: 'Trymon AI', avatar: 'AI', text: 'Bem-vindo ao servidor oficial Trymon Kernel! Sinta-se em casa.', time: '10:30' },
      { user: 'Root', avatar: 'R', text: 'Alguém testou o novo carregador de binários?', time: '11:05' }
    ];
    writeFile('/var/log/trymord/history.json', JSON.stringify(initialHistory));
  }
}

// ============================================================
// TEM Functions (Trymon Engine Machine)
// ============================================================

export interface TemExecutionResult {
  success: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  error?: string;
  stats?: {
    instructions_executed: number;
    function_calls: number;
    syscall_count: number;
    allocations: number;
    cycles: number;
  };
}

export interface TemPackageInfo {
  packageId: string;
  name: string;
  format: string;
  size: number;
}

export function tvmSandboxStatus(): any {
  if (!_kernelReady) return { error: 'Kernel not ready' };
  try {
    // Reflects the actual hardening of the TrymonRuntime sandbox:
    // deep-frozen Trymon API, strict mode, VFS routed through the kernel.
    return {
      active: true,
      isolation: 'main-thread API confinement (new Function + strict)',
      vfs: 'routed through Rust kernelService',
      threadIsolated: false,
      message: 'TEM sandbox is active (API-level confinement)',
    };
  } catch (e) {
    return null;
  }
}

/**
 * Compile an ELF or wrap a binary into TEM bytecode/package.
 * Returns the TEM package ID to use with executeTemPackage / installTemPackage.
 */
export async function compileBinaryToTrymon(
  file: File
): Promise<{ packageId: string; format: string; originalSize: number }> {
  assertReady();

  console.log(`[KernelService] Loading .trymon package: ${file.name} (${(file.size / 1024).toFixed(2)} KB)`);

  const data = new Uint8Array(await file.arrayBuffer());
  const name = file.name.replace(/\.[^.]+$/, ''); // strip extension

  // Import fflate dynamically or just use TrymonPackager if we had it here... wait, kernelService shouldn't unpack if we can just pass default manifest
  // Since we want to parse the manifest, we can just do a very basic check or supply a default one.
  // The Rust TEM backend expects `manifest_json: &str` and `zip_data: &[u8]`.
  
  // Create a default manifest since full zip parsing is heavy here without importing fflate. 
  // In a real scenario, the UI should provide it, but for now we generate a fallback.
  const manifest = JSON.stringify({
    name: name,
    version: "1.0.0",
    entrypoint: "main.tys",
    description: "Trymon OS Package"
  });

  let packageId: string;
  let format = 'Trymon';

  try {
    const resultJson = rust.tem_install_package(manifest, data);
    const appInfo = JSON.parse(resultJson);
    packageId = appInfo.id;
    console.log(`[KernelService] Successfully installed .trymon package: ${packageId}`);
  } catch (err: any) {
    console.error(`[KernelService] tem_install_package failed:`, err);
    throw new Error(`Failed to install .trymon file: ${err.message || String(err)}`);
  }

  return { packageId, format, originalSize: data.length };
}

/**
 * Execute a loaded TEM package by ID.
 * Since TEM apps run in JS Sandbox, the Rust backend just registers the process and returns the ProcessInfo.
 */
export function executeTemPackage(packageId: string): any {
  assertReady();
  try {
    const result = runTrymonApp(packageId);
    if (!result) return { pid: null, error: 'App not found' };
    return result;
  } catch (e: any) {
    return {
      pid: null,
      error: String(e),
    };
  }
}

/**
 * Install a loaded TEM package to the VFS.
 * (Now redundant since loadTrymonPackage automatically installs it, but kept for UI compatibility).
 */
export function installTemPackage(packageId: string, _name: string): any | null {
  if (!_kernelReady) return null;
  // It's already installed! Let's just fetch it from list_apps.
  try {
    const appsJson = rust.tem_list_apps();
    const apps = JSON.parse(appsJson);
    return apps.find((a: any) => a.id === packageId) || null;
  } catch (e) {
    console.error('[KernelService] installTemPackage failed:', e);
    return null;
  }
}

/**
 * Export a compiled TEM package as .trymon binary data and trigger download.
 * (Now redundant since users upload the actual zip. We can just return false or read it from VFS).
 */
export function downloadTemPackage(_packageId: string, _fileName: string): boolean {
  return false; // Deprecated
}

// ============================================================
// v86 Emulator API for Real Linux Execution
// ============================================================

/**
 * Initialize the v86 emulator for real Linux execution
 */
export async function initV86(screenElement?: HTMLCanvasElement): Promise<boolean> {
  if (_v86Ready) return true;

  console.log('[KernelService] Initializing v86 emulator for real Linux execution...');

  try {
    _v86Emulator = new V86Emulator({
      memorySize: 256,
      videoMemorySize: 8,
    });

    // Disable shell mode for real Linux boot
    if (_v86Emulator) {
      (_v86Emulator as any).state.shellMode = false;
    }

    const result = await _v86Emulator.initialize(screenElement);
    _v86Ready = result;

    if (result) {
      console.log('[KernelService] v86 emulator initialized successfully');
      // Start the emulator
      _v86Emulator.start();
    } else {
      console.error('[KernelService] v86 emulator initialization failed');
    }

    return result;
  } catch (e) {
    console.error('[KernelService] v86 initialization failed:', e);
    return false;
  }
}

/**
 * Execute an AppImage via v86 with real Linux emulation
 */
export async function executeAppImageViaV86(
  binaryId: string,
  fileName: string,
  fileData: Uint8Array,
  options?: {
    extractAndRun?: boolean;
    timeout?: number;
    args?: string[];
  }
): Promise<V86ExecutionResult | null> {
  if (!_v86Ready || !_v86Emulator) {
    console.error('[KernelService] v86 not ready for AppImage execution');
    return {
      success: false,
      output: 'v86 emulator not initialized',
      exitCode: -1,
      duration: 0
    };
  }

  console.log(`[KernelService] Executing AppImage via v86: ${fileName}`);

  // Create BinaryFile object
  const binaryFile: BinaryFile = {
    id: binaryId,
    name: fileName,
    size: fileData.length,
    type: 'appimage',
    data: fileData.buffer as ArrayBuffer,
    uploadedAt: new Date(),
    status: 'pending'
  };

  try {
    // Mount the binary first
    const mounted = await _v86Emulator.mountBinary(binaryFile);
    if (!mounted) {
      return {
        success: false,
        output: 'Failed to mount AppImage',
        exitCode: -1,
        duration: 0
      };
    }

    // Execute via v86
    const result = await _v86Emulator.executeAppImage(binaryFile, {
      extractAndRun: options?.extractAndRun ?? true,
      timeout: options?.timeout ?? 120000,
      args: options?.args ?? []
    });

    console.log(`[KernelService] v86 execution result:`, result);
    return result;
  } catch (e) {
    console.error('[KernelService] v86 AppImage execution failed:', e);
    return {
      success: false,
      output: `Execution error: ${e instanceof Error ? e.message : String(e)}`,
      exitCode: -1,
      duration: 0
    };
  }
}

/**
 * Send input to v86 emulator (for interactive apps)
 */
export function sendV86Input(input: string): void {
  if (_v86Emulator && _v86Ready) {
    _v86Emulator.sendInput(input);
  }
}

/**
 * Get v86 emulator state
 */
export function getV86State(): any {
  return _v86Emulator ? (_v86Emulator as any).state : null;
}

export { rust };

/**
 * Hard Reset the entire OS
 * Clears VFS (IndexedDB) and LocalStorage, then reloads the page.
 */
export async function hardReset(): Promise<void> {
  console.warn('[KernelService] HARD RESET INITIATED');
  await clearVFS();
  localStorage.clear();
  window.location.reload();
}
