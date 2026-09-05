import React, { useEffect, useState } from 'react';
import { TrymonPackager } from '../../interface/services/trymonEngine/packager';
import { TrymonRuntime, RuntimeContext, ExecutionStats } from '../../interface/services/trymonEngine/runtime';
import * as kernel from '../../interface/services/kernelService';

interface TrymonAppRunnerProps {
  filePath: string;
  /** Kernel process PID (run_token) if this app was launched via tem_run_app. */
  processPid?: string;
  onTitleChange?: (title: string) => void;
  onCloseWindow?: () => void;
}

export const TrymonAppRunner: React.FC<TrymonAppRunnerProps> = ({ 
  filePath,
  processPid,
  onTitleChange 
}) => {
  // pkg state removed since it's only used inside useEffect
  const [runtimeCtx, setRuntimeCtx] = useState<RuntimeContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<ExecutionStats | null>(null);
  const [showStats, setShowStats] = useState(false);

  useEffect(() => {
    try {
      const fileBuffer = kernel.readFile(filePath);
      if (!fileBuffer) {
        throw new Error(`File not found: ${filePath}`);
      }

      // 1. Unpack
      const unzippedPkg = TrymonPackager.unpack(fileBuffer.buffer as ArrayBuffer);

      if (onTitleChange) {
        onTitleChange(unzippedPkg.manifest.name || (filePath.split('/').pop() || 'Unknown'));
      }

      // 2. Setup Runtime (JS Sandbox)
      const runtime = new TrymonRuntime(unzippedPkg.mainScript, (ctx) => {
        setRuntimeCtx({ ...ctx });
        if (onTitleChange && ctx.appName) {
          onTitleChange(ctx.appName);
        }
      });

      // 3. Execute — returns real execution stats from the sandbox
      const stats = runtime.run();
      setStats(stats);

      // 4. Report real metrics back to the kernel process (hybrid loop).
      //    Fabricated numbers in the kernel `tick` are skipped for external
      //    processes; the JS runtime supplies the observed truth.
      if (processPid && stats) {
        const memBytes = (stats.allocations * 1024) + (unzippedPkg.mainScript.length * 2);
        kernel.reportProcessMetrics(
          processPid,
          Math.min(100, stats.cycles / 1000),
          memBytes,
          `TEM run finished (${stats.function_calls} calls, ${stats.syscall_count} syscalls)\n`
        );
      }

    } catch (err: any) {
      setError(err.message || 'Failed to execute .trymon file');
    }
  }, [filePath, processPid, onTitleChange]);

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-4 text-center bg-gray-900 text-white">
        <div className="text-red-500 text-4xl mb-4">⚠️</div>
        <h2 className="text-xl font-bold text-red-400 mb-2">Trymon Engine Error</h2>
        <p className="text-gray-300 font-mono text-sm p-4 bg-black rounded-lg">{error}</p>
      </div>
    );
  }

  if (!runtimeCtx) {
    return (
      <div className="flex items-center justify-center h-full bg-gray-900 text-white">
        <div className="animate-pulse">Loading Trymon App...</div>
      </div>
    );
  }

  return (
    <div 
      className="relative w-full h-full overflow-auto text-white flex flex-col p-4"
      style={{ backgroundColor: '#1e1e2e' }}
    >
      <div className="flex flex-col space-y-4">
        {runtimeCtx.elements.map(el => {
          if (el.type === 'TEXT') {
            return (
              <p key={el.id} className="text-lg font-sans">
                {el.content}
              </p>
            );
          }
          if (el.type === 'BUTTON') {
            return (
              <button 
                key={el.id}
                onClick={el.onClick}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded text-white shadow transition-colors w-fit"
              >
                {el.content}
              </button>
            );
          }
          if (el.type === 'INPUT') {
            return (
              <input
                key={el.id}
                value={el.value || ''}
                onChange={(e) => el.onChange?.(e.target.value)}
                className="px-3 py-2 bg-gray-800 border border-gray-600 rounded text-white w-fit"
              />
            );
          }
          return null;
        })}
      </div>

      {showStats && stats && (
        <div className="mt-4 p-3 bg-black/40 border border-gray-700 rounded text-xs font-mono text-gray-300">
          <div className="mb-1 text-gray-500 font-sans">TEM Execution Stats</div>
          <div>instructions: {stats.instructions_executed.toLocaleString()}</div>
          <div>function calls: {stats.function_calls.toLocaleString()}</div>
          <div>syscalls: {stats.syscall_count.toLocaleString()}</div>
          <div>allocations: {stats.allocations.toLocaleString()}</div>
          <div>cycles: {stats.cycles.toLocaleString()}</div>
        </div>
      )}

      <button
        onClick={() => setShowStats(v => !v)}
        className="absolute bottom-2 right-2 px-2 py-1 bg-gray-700/60 hover:bg-gray-600/60 rounded text-[10px] text-gray-300 font-mono"
        title="Toggle TEM execution stats"
      >
        TEM stats{stats ? '' : ' (—)'}
      </button>
    </div>
  );
};
