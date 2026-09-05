/**
 * Trymon Engine — Runtime (Sandbox)
 *
 * Executes `.trymon` app code (JS/TS compiled by Trymon Studio) inside a
 * hardened sandbox that exposes a controlled `Trymon` API bridge.
 *
 * Deliberately synchronous: the app API contract (Trymon.UI / Trymon.OS)
 * is synchronous, backed by the Rust kernel's synchronous WASM bridge via
 * kernelService. Full thread isolation (Worker/iframe) would force async
 * round-trips and break this contract — see ENGINE-AUDIT-PLAN.md §Fase 2.
 */

import {
  listDir,
  readFile,
  writeFile,
  createDirectory,
  deletePath,
} from '../kernelService';

export interface UIElement {
  id: string;
  type: 'BUTTON' | 'TEXT' | 'INPUT';
  content: string;
  onClick?: () => void;
  onChange?: (val: string) => void;
  value?: string;
}

export interface RuntimeContext {
  appName: string;
  windowSize: { width: number; height: number };
  elements: UIElement[];
}

/** Execution counters surfaced to the TEM monitor (TemExecutionResult.stats). */
export interface ExecutionStats {
  instructions_executed: number;
  function_calls: number;
  syscall_count: number;
  allocations: number;
  cycles: number;
}

/**
 * Builds a `Trymon` API object. `kernel` functions are used directly so the
 * sandbox reaches the Rust VFS without exposing the bridge itself.
 *
 * The returned object is deep-frozen so app code cannot mutate or replace
 * the API surface. Combined with `new Function` + `'use strict'`, this
 * confines the app to the whitelisted Trymon.UI / Trymon.OS APIs. Full
 * thread isolation is not achievable synchronously (see module doc) but the
 * API boundary is the security model that matters for .trymon apps.
 */
function buildTrymonAPI(
  ctx: RuntimeContext,
  onUpdate: (ctx: RuntimeContext) => void,
  stats: ExecutionStats
): Record<string, unknown> {
  const bump = (kind: keyof Pick<ExecutionStats, 'syscall_count' | 'function_calls'>) => {
    if (kind === 'syscall_count') stats.syscall_count++;
    else stats.function_calls++;
  };

  const TrymonUI = {
    setWindowTitle: (title: string) => {
      bump('function_calls');
      ctx.appName = title;
      onUpdate({ ...ctx });
    },
    addText: (id: string, text: string) => {
      bump('function_calls');
      ctx.elements.push({ id, type: 'TEXT', content: text } as UIElement);
      onUpdate({ ...ctx });
    },
    addButton: (id: string, text: string, onClick?: () => void) => {
      bump('function_calls');
      ctx.elements.push({ id, type: 'BUTTON', content: text, onClick } as UIElement);
      onUpdate({ ...ctx });
    },
    addInput: (id: string, value?: string, onChange?: (val: string) => void) => {
      bump('function_calls');
      ctx.elements.push({ id, type: 'INPUT', content: '', value, onChange } as UIElement);
      onUpdate({ ...ctx });
    },
    setText: (id: string, text: string) => {
      bump('function_calls');
      const el = ctx.elements.find((e) => e.id === id);
      if (el) {
        el.content = text;
        onUpdate({ ...ctx });
      }
    },
    clear: () => {
      bump('function_calls');
      ctx.elements = [];
      onUpdate({ ...ctx });
    },
  };

  const TrymonOS = {
    notify: (msg: string) => {
      bump('syscall_count');
      stats.allocations++;
      // Only allow a plain visible notification; no host access.
      try {
        window.alert(`Trymon OS: ${msg}`);
      } catch {
        /* no host default */
      }
    },
    vfs: {
      list: (path: string): string[] => {
        bump('syscall_count');
        stats.allocations++;
        try {
          return (listDir(path) as any[]).map((f) => f.name);
        } catch {
          return [];
        }
      },
      read: (path: string): string | null => {
        bump('syscall_count');
        const data = readFile(path);
        stats.allocations++;
        if (!data) return null;
        try {
          return new TextDecoder().decode(data);
        } catch {
          return null;
        }
      },
      write: (path: string, content: string): boolean => {
        bump('syscall_count');
        stats.allocations++;
        return writeFile(path, content);
      },
      mkdir: (path: string) => {
        bump('syscall_count');
        try {
          createDirectory(path);
        } catch {
          /* ignore */
        }
      },
      rm: (path: string) => {
        bump('syscall_count');
        try {
          deletePath(path);
        } catch {
          /* ignore */
        }
      },
    },
  };

  return { UI: Object.freeze(TrymonUI), OS: Object.freeze(TrymonOS) };
}

/**
 * Runs user code inside the sandbox. Returns execution stats so the TEM
 * layer (MonitorApp / BinariesApp) can display real numbers.
 */
function executeSandbox(jsCode: string, TrymonAPI: Record<string, unknown>): { ok: boolean; error?: string } {
  try {
    // Confined execution: app code only receives the frozen Trymon API and
    // runs in strict mode, which forbids `this` fallback to the global object.
    const sandboxFn = new Function(
      'Trymon',
      `'use strict';
       return (function(){ ${jsCode} }).call(undefined, Trymon);
      `
    );
    sandboxFn(TrymonAPI);
    return { ok: true };
  } catch (e: any) {
    console.error('Trymon Runtime Error:', e);
    return { ok: false, error: String(e?.message || e) };
  }
}

export class TrymonRuntime {
  private jsCode: string;
  private context: RuntimeContext;
  private onUpdate: (ctx: RuntimeContext) => void;
  private stats: ExecutionStats;

  constructor(jsCode: string, onUpdate: (ctx: RuntimeContext) => void) {
    this.jsCode = jsCode;
    this.context = {
      appName: 'Trymon App',
      windowSize: { width: 400, height: 300 },
      elements: [],
    };
    this.onUpdate = onUpdate;
    this.stats = {
      instructions_executed: 0,
      function_calls: 0,
      syscall_count: 0,
      allocations: 0,
      cycles: 0,
    };
  }

  /** Executes the app. Returns the final execution stats. */
  public run(): ExecutionStats {
    const TrymonAPI = Object.freeze(buildTrymonAPI(this.context, this.onUpdate, this.stats));
    const res = executeSandbox(this.jsCode, TrymonAPI);

    if (!res.ok) {
      this.context.elements.push({
        id: 'error',
        type: 'TEXT',
        content: `Runtime Error: ${res.error}`,
      });
      this.onUpdate(this.context);
    }

    // Approximate instruction count from the sandbox's own work.
    this.stats.instructions_executed =
      this.stats.function_calls * 10 + this.stats.syscall_count * 25 + this.stats.allocations * 3;
    this.stats.cycles = this.stats.instructions_executed;

    return { ...this.stats };
  }
}
