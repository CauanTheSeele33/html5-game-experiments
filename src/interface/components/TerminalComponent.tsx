import { useEffect, useRef, useState, useCallback } from 'react';
import { parseAnsi } from './AnsiParser';
import { useKernelState } from '../hooks/useKernelState';
import { ContextMenu, ContextMenuItem } from './ContextMenu';

interface TerminalProps {
  onInput: (data: string) => void;
  output?: string;
  isRunning: boolean;
  className?: string;
  userName?: string;
}

export function TerminalComponent({ onInput, output = '', isRunning, className, userName = 'trymon' }: TerminalProps) {
  const [inputValue, setInputValue] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-focus the input when the terminal mounts (small delay for window render)
  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  // Get full kernel state for better overlay messages
  const { state: kernelState } = useKernelState();

  // Auto-scroll to bottom
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [output, isRunning]);

  // Focus input on mouse up (only if no text is being selected)
  // We use mouse up and a small delay to ensure the browser has fully registered any text selection
  const handleContainerMouseUp = (e: React.MouseEvent) => {
    // If they clicked the input directly, do nothing
    if (e.target === inputRef.current) return;
    
    setTimeout(() => {
      const selection = window.getSelection();
      // If there is no selection, or the selection is empty (collapsed), we can focus the input
      if (!selection || selection.isCollapsed || selection.toString().trim() === '') {
        inputRef.current?.focus();
      }
    }, 50);
  };

  // Handle paste event on the container (catches right-click paste, Shift+Insert, etc.)
  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    if (text) {
      inputRef.current?.focus();
      setInputValue(prev => prev + text);
    }
  };

  // Right-click context menu
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const getContextMenuItems = useCallback((): ContextMenuItem[] => {
    const selection = window.getSelection()?.toString() || '';
    const hasSelection = selection.length > 0;

    return [
      {
        label: 'Copiar',
        icon: <span style={{ fontSize: '13px' }}>&#128203;</span>,
        disabled: !hasSelection,
        onClick: () => {
          if (hasSelection) {
            navigator.clipboard.writeText(selection);
          }
        }
      },
      {
        label: 'Colar',
        icon: <span style={{ fontSize: '13px' }}>&#128206;</span>,
        onClick: () => {
          navigator.clipboard.readText().then(text => {
            if (text) {
              inputRef.current?.focus();
              setInputValue(prev => prev + text);
            }
          }).catch(() => {});
        }
      },
      { separator: true },
      {
        label: 'Selecionar Tudo',
        icon: <span style={{ fontSize: '13px' }}>&#9744;</span>,
        onClick: () => {
          const containerEl = scrollRef.current;
          if (containerEl) {
            const range = document.createRange();
            range.selectNodeContents(containerEl);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        }
      }
    ];
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Ctrl+C / Cmd+C: copy selected text, or send SIGINT if nothing selected
    if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
      const selection = window.getSelection()?.toString();
      if (selection && selection.length > 0) {
        navigator.clipboard.writeText(selection);
        return;
      }
      // No text selected — send interrupt character
      e.preventDefault();
      onInput('\x03');
      setInputValue('');
      return;
    }

    // Ctrl+V / Cmd+V: paste from clipboard
    if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
      e.preventDefault();
      navigator.clipboard.readText().then(text => {
        if (text) {
          setInputValue(prev => prev + text);
        }
      }).catch(() => {
        // Clipboard access denied — do nothing
      });
      return;
    }

    // Ctrl+X / Cmd+X: cut selected text
    if ((e.ctrlKey || e.metaKey) && e.key === 'x') {
      const selection = window.getSelection()?.toString();
      if (selection && selection.length > 0) {
        e.preventDefault();
        navigator.clipboard.writeText(selection);
        return;
      }
    }

    // Ctrl+A / Cmd+A: select all output text
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        // If already all selected, let native behavior happen
        const containerEl = scrollRef.current;
        if (containerEl) {
          const range = document.createRange();
          range.selectNodeContents(containerEl);
          selection.removeAllRanges();
          selection.addRange(range);
          return;
        }
      }
    }

    if (e.key === 'Enter') {
      const cmd = inputValue;
      // Send full command string: the Rust shell processes char-by-char,
      // so we must include the command chars before the '\n' so the
      // line_buffer is populated when Enter is processed.
      onInput(cmd + '\n');
      
      if (cmd.trim()) {
        setHistory(prev => [cmd, ...prev.slice(0, 49)]);
      }
      setInputValue('');
      setHistoryIndex(-1);
      // Re-focus after command to ensure next input is captured
      setTimeout(() => inputRef.current?.focus(), 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (historyIndex < history.length - 1) {
        const nextIndex = historyIndex + 1;
        setHistoryIndex(nextIndex);
        setInputValue(history[nextIndex]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex > 0) {
        const nextIndex = historyIndex - 1;
        setHistoryIndex(nextIndex);
        setInputValue(history[nextIndex]);
      } else {
        setHistoryIndex(-1);
        setInputValue('');
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
  };

  // Logic to separate prompt from output
  const allLines = output.split('\n');
  // Strip trailing empty lines (from trailing \n) before detecting prompt
  const nonEmptyLines = allLines.filter((line, idx) => idx < allLines.length - 1 || line.length > 0);
  const lastLine = nonEmptyLines[nonEmptyLines.length - 1] || '';
  
  // Strip ANSI escape codes before checking prompt pattern
  const cleanLastLine = lastLine.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
  
  // Detect if the last line is a prompt: "root@trymon :/#" or similar
  const isPromptLine = cleanLastLine.includes('@trymon') && (cleanLastLine.endsWith('# ') || cleanLastLine.endsWith('$ '));
  
  const displayLines = isPromptLine ? nonEmptyLines.slice(0, -1) : nonEmptyLines;
  const currentPrompt = isPromptLine ? cleanLastLine.replace('root', userName) : '';

  // Determine the correct message for the overlay
  const getOverlayMessage = () => {
    if (kernelState.state === 'Booting') return 'INITIALIZING NATIVE KERNEL...';
    if (kernelState.state === 'Halted') return 'KERNEL HALTED';
    return 'SYSTEM OFFLINE';
  };

  // If the user starts typing while the container is focused (e.g. they just selected text)
  const handleContainerKeyDown = (e: React.KeyboardEvent) => {
    // If it's a printable character and no modifiers are pressed (except Shift)
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
    } else if (e.key === 'Backspace' || e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
    }
  };

  return (
    <div 
      className={`native-terminal-container ${className || ''}`}
      onMouseUp={handleContainerMouseUp}
      onPaste={handlePaste}
      onContextMenu={handleContextMenu}
      onKeyDown={handleContainerKeyDown}
      tabIndex={0}
      style={{
        width: '100%',
        height: '100%',
        background: '#0d1117',
        color: '#c9d1d9',
        fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
        fontSize: '14px',
        padding: '12px',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        cursor: 'text',
        position: 'relative'
      }}
      ref={scrollRef}
    >
      <style>
        {`
          .native-terminal-container *::selection {
            background-color: rgba(0, 242, 255, 0.3) !important;
            color: #ffffff !important;
            text-shadow: 0 0 5px rgba(0, 242, 255, 0.8) !important;
          }
          .native-terminal-container *::-moz-selection {
            background-color: rgba(0, 242, 255, 0.3) !important;
            color: #ffffff !important;
            text-shadow: 0 0 5px rgba(0, 242, 255, 0.8) !important;
          }
        `}
      </style>

      <div className="terminal-scrollback">
        {displayLines.map((line, idx) => (
          <div key={idx} className="terminal-line" style={{ minHeight: '1.2em', lineHeight: '1.4' }}>
            {parseAnsi(line)}
          </div>
        ))}
      </div>
      
      <div className="terminal-input-line" style={{ 
        display: 'flex', 
        gap: '4px', 
        marginTop: '2px',
        alignItems: 'center',
        flexWrap: 'wrap'
      }}>
        {isPromptLine && (
          <span className="terminal-prompt" style={{ 
            color: 'var(--accent-cyan, #00f2ff)',
            fontWeight: 'bold',
            whiteSpace: 'pre'
          }}>
            {currentPrompt}
          </span>
        )}
        <input 
          ref={inputRef}
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
          style={{
            flex: 1,
            minWidth: '50px',
            background: 'transparent',
            border: 'none',
            outline: 'none',
            color: 'inherit',
            fontFamily: 'inherit',
            fontSize: 'inherit',
            padding: 0,
            margin: 0,
            caretColor: 'var(--accent-cyan, #00f2ff)'
          }}
          spellCheck={false}
          autoComplete="off"
        />
      </div>
      
      {!isRunning && (
        <div className="terminal-overlay" style={{
          position: 'absolute',
          inset: 0,
          background: 'rgba(13, 17, 23, 0.8)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backdropFilter: 'blur(4px)',
          zIndex: 10,
          transition: 'all 0.3s ease'
        }}>
          <div style={{ 
            color: kernelState.state === 'Booting' ? 'var(--accent-cyan, #00f2ff)' : 'var(--accent-red, #ff5f5f)', 
            fontWeight: 'bold',
            letterSpacing: '2px',
            fontSize: '16px',
            textTransform: 'uppercase'
          }}>
            {getOverlayMessage()}
          </div>
        </div>
      )}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={getContextMenuItems()}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}