/**
 * useKernelState Hook
 * 
 * Subscribes React components to kernel state updates.
 * The kernel is the single source of truth — this hook provides
 * reactive access to binaries, processes, and VFS state.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import * as kernel from '../services/kernelService';
import type { KernelState, BinaryInfo } from '../services/kernelService';
import { handleTrymCommand } from '../services/trymonEngine/contract';

// ============================================================
// Main hook — full kernel state subscription
// ============================================================

export function useKernelState() {
  const [state, setState] = useState<KernelState>(() => kernel.getState());

  useEffect(() => {
    // Subscribe to all kernel updates
    const unsubscribe = kernel.onUpdate((s) => {
      setState(s);
    });

    // Use poller for state updates when the kernel ticker runs
    const pollInterval = setInterval(() => {
      // Always get latest state if kernel is ready to be queried
      // This prevents UI state from lagging behind WASM state
      const currentState = kernel.getState();
      setState(currentState);
    }, 1000);

    return () => {
      unsubscribe();
      clearInterval(pollInterval);
    };
  }, []);

  // Derived readiness
  const ready = useMemo(() => {
    return state.state === 'Running' || state.state === 'Ready';
  }, [state.state]);

  return useMemo(() => ({
    ready,
    state,
    initialized: state.initialized,
    uptime: state.uptime,
    binaries: state.loaded_binaries,
    processes: state.running_processes,
    memoryUsage: state.memory_usage_bytes,
    vfsStats: state.filesystem_stats,
    tem_error: state.tem_error,
    tem_ready: state.tem_ready,
  }), [ready, state]);
}

// ============================================================
// Binary-specific hooks
// ============================================================

export function useKernelBinaries() {
  const { ready, binaries } = useKernelState();

  const loadBinary = useCallback(async (file: File): Promise<BinaryInfo> => {
    const data = new Uint8Array(await file.arrayBuffer());
    return kernel.loadBinary(file.name, data);
  }, []);

  const removeBinary = useCallback((binaryId: string) => {
    kernel.removeBinary(binaryId);
  }, []);

  const executeBinary = useCallback((binaryId: string, args: string = '') => {
    return kernel.executeBinary(binaryId, args);
  }, []);

  return useMemo(() => ({
    ready,
    binaries,
    loadBinary,
    removeBinary,
    executeBinary,
  }), [ready, binaries, loadBinary, removeBinary, executeBinary]);
}

export function useBinaryById(binaryId: string | undefined) {
  const { binaries } = useKernelState();
  return binaries.find(b => b.id === binaryId) || null;
}

// ============================================================
// Process hooks
// ============================================================

export function useKernelProcesses() {
  const { ready, processes } = useKernelState();

  const stopProcess = useCallback((pid: string) => {
    kernel.stopProcess(pid);
  }, []);

  const killProcess = useCallback((pid: string) => {
    kernel.killProcess(pid);
  }, []);

  const sendInput = useCallback((pid: string, input: string) => {
    kernel.sendInput(pid, input);
  }, []);

  const getOutput = useCallback((pid: string) => {
    return kernel.getProcessOutput(pid);
  }, []);

  return useMemo(() => ({
    ready,
    processes,
    stopProcess,
    killProcess,
    sendInput,
    getOutput,
  }), [ready, processes, stopProcess, killProcess, sendInput, getOutput]);
}

export function useProcessById(pid: string | undefined) {
  const { processes } = useKernelState();
  const process = processes.find(p => p.pid === pid) || null;

  const output = process ? kernel.getProcessOutput(pid!) : '';
  const stop = useCallback(() => { pid && kernel.stopProcess(pid); }, [pid]);
  const kill = useCallback(() => { pid && kernel.killProcess(pid); }, [pid]);
  const sendInput = useCallback((input: string) => { pid && kernel.sendInput(pid!, input); }, [pid]);

  return useMemo(() => ({
    process,
    output,
    stop,
    kill,
    sendInput,
  }), [process, output, stop, kill, sendInput]);
}

// ============================================================
// Shell hooks
// ============================================================

export function useKernelShell() {
  const { ready } = useKernelState();
  const [output, setOutput] = useState('');
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (ready && !initialized) {
      const initialPrompt = kernel.getShellPrompt();
      setOutput(initialPrompt);
      setInitialized(true);
    }
  }, [ready, initialized]);

  const clear = useCallback(() => {
    setOutput(kernel.getShellPrompt());
  }, []);

  const sendInput = useCallback((input: string) => {
    const trimmedInput = input.trim();
    
    // Command Interceptor for Native OS Actions
    if (trimmedInput === 'clear') {
      clear();
      return;
    }
    
    if (trimmedInput === 'exit') {
      // Logic for exit usually involves closing the terminal window.
      // This is often handled by the UI layer, but we can emit a signal here.
      setOutput(prev => prev + '\nExiting terminal...\n');
      return;
    }

    if (trimmedInput.startsWith('trym')) {
      // Single canonical trym implementation — see trymonEngine/contract.ts
      const handled = handleTrymCommand(trimmedInput, (text) => {
        setOutput(prev => {
          const next = prev + text;
          return next.endsWith('\r\n\r\n') ? next + kernel.getShellPrompt() : next;
        });
      });
      if (handled) return;
    }

    const result = kernel.shellInput(input);
    if (result) {
      // Strip the echoed command prefix (Rust shell echoes each typed char)
      const echoPrefix = input.endsWith('\n') ? input.slice(0, -1) : '';
      const cleanResult = echoPrefix && result.startsWith(echoPrefix)
        ? result.slice(echoPrefix.length)
        : result;
      setOutput(prev => prev + cleanResult);
    }
  }, [clear]);

  const prompt = useMemo(() => kernel.getShellPrompt(), []);

  return useMemo(() => ({
    ready,
    output,
    prompt,
    sendInput,
    clear,
  }), [ready, output, prompt, sendInput, clear]);
}

// ============================================================
// Trymon Apps hooks
// ============================================================

export function useTrymonApps() {
  const { ready } = useKernelState();

  const apps = useMemo(() => (ready ? kernel.listTrymonApps() : []), [ready]);

  const installApp = useCallback((binaryId: string) => {
    return kernel.installTrymonApp(binaryId);
  }, []);

  const runApp = useCallback((appId: string) => {
    return kernel.runTrymonApp(appId);
  }, []);

  return useMemo(() => ({
    ready,
    apps,
    installApp,
    runApp,
  }), [ready, apps, installApp, runApp]);
}

// ============================================================
// VFS hooks
// ============================================================

export function useVFS() {
  const { vfsStats } = useKernelState();

  const saveState = useCallback(() => {
    return kernel.saveVFSState();
  }, []);

  return useMemo(() => ({
    stats: vfsStats,
    saveState,
  }), [vfsStats, saveState]);
}

// ============================================================
// TEM hooks
// ============================================================

export function tvmSandboxStatus() {
  return kernel.tvmSandboxStatus();
}
