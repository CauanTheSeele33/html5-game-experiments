import { useState, useCallback, useEffect, useRef } from 'react';
import { Terminal as TerminalIcon, X, Plus } from 'lucide-react';
import { TerminalComponent } from '../../interface/components/TerminalComponent';
import { useKernelState } from '../../interface/hooks/useKernelState';
import * as kernel from '../../interface/services/kernelService';
import { handleTrymCommand } from '../../interface/services/trymonEngine/contract';

interface TerminalTab {
  id: string;
  title: string;
  output: string;
  history: string[];
}

export default function TerminalApp({ 
  userName,
  onTitleChange,
  onCloseWindow
}: { 
  userName: string;
  onTitleChange?: (title: string) => void;
  onCloseWindow?: () => void;
}) {
  const { ready } = useKernelState();

  const createNewTab = useCallback((customTitle?: string): TerminalTab => {
    const prompt = kernel.getShellPrompt();
    return {
      id: crypto.randomUUID(),
      title: customTitle || 'bash',
      output: prompt,
      history: []
    };
  }, []);

  const [tabs, setTabs] = useState<TerminalTab[]>(() => [createNewTab('bash #1')]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.id || '');
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const tabCounterRef = useRef(1);

  // Set active tab ID initially if empty
  useEffect(() => {
    if (!activeTabId && tabs.length > 0) {
      setActiveTabId(tabs[0].id);
    }
  }, [tabs, activeTabId]);

  const activeTab = tabs.find(t => t.id === activeTabId) || tabs[0];

  // Update initial tab prompt when kernel becomes ready
  // (Tab may have been created before kernel was fully initialized)
  useEffect(() => {
    if (ready) {
      const prompt = kernel.getShellPrompt();
      setTabs(prev => prev.map((tab, i) => 
        // Only update tabs that still show the default placeholder prompt
        i === 0 && (tab.output === '# ' || tab.output === '') 
          ? { ...tab, output: prompt }
          : tab
      ));
    }
  }, [ready]);

  // Update window title when active tab changes
  useEffect(() => {
    if (activeTab && onTitleChange) {
      onTitleChange(`Terminal - ${activeTab.title}`);
    }
  }, [activeTab?.title, onTitleChange]);

  const handleAddTab = useCallback(() => {
    tabCounterRef.current += 1;
    const newTab = createNewTab(`bash #${tabCounterRef.current}`);
    setTabs(prev => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, [createNewTab]);

  const handleCloseTab = useCallback((tabId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    
    setTabs(prev => {
      if (prev.length <= 1) {
        if (onCloseWindow) {
          onCloseWindow();
          return prev;
        }
        // Reset the single tab if cannot close window
        tabCounterRef.current = 1;
        const resetTab = createNewTab('bash #1');
        setActiveTabId(resetTab.id);
        return [resetTab];
      }

      const filtered = prev.filter(t => t.id !== tabId);
      if (activeTabId === tabId) {
        const closedIndex = prev.findIndex(t => t.id === tabId);
        const nextActive = filtered[Math.max(0, closedIndex - 1)];
        if (nextActive) {
          setActiveTabId(nextActive.id);
        }
      }
      return filtered;
    });
  }, [activeTabId, createNewTab, onCloseWindow]);

  const handleInput = useCallback((data: string) => {
    if (!activeTab) return;

    const trimmed = data.trim();

    // Command Interceptors
    if (trimmed === 'clear') {
      const prompt = kernel.getShellPrompt();
      setTabs(prev => prev.map(t => t.id === activeTab.id ? { ...t, output: prompt } : t));
      return;
    }

    if (trimmed === 'exit') {
      handleCloseTab(activeTab.id);
      return;
    }

    if (trimmed === 'hard-reset') {
      setTabs(prev => prev.map(t => 
        t.id === activeTab.id 
          ? { ...t, output: t.output + `\r\n\x1b[1;31m[CRITICAL]\x1b[0m Iniciando limpeza total do VFS e Memória...\r\n` } 
          : t
      ));
      
      setTimeout(() => {
        kernel.hardReset();
      }, 1500);
      return;
    }

    if (trimmed.startsWith('trym')) {
      // Single canonical trym implementation — see trymonEngine/contract.ts
      const targetTabId = activeTab.id;
      const outputSink = (text: string) => {
        setTabs(prev => prev.map(t =>
          t.id === targetTabId ? { ...t, output: t.output + text } : t
        ));
      };
      const handled = handleTrymCommand(trimmed, (text) => {
        outputSink(text);
        if (text.includes('\r\n\r\n') || text.endsWith('\r\n\r\n')) {
          outputSink(kernel.getShellPrompt());
        }
      });
      if (handled) return;
    }

    // Execute standard shell input via kernel
    const result = kernel.shellInput(data);
    
    setTabs(prev => prev.map(t => {
      if (t.id === activeTab.id) {
        return {
          ...t,
          output: t.output + (result || '')
        };
      }
      return t;
    }));
  }, [activeTab, handleCloseTab]);

  const handleStartRename = (tab: TerminalTab, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingTabId(tab.id);
    setEditingTitle(tab.title);
  };

  const handleFinishRename = (tabId: string) => {
    if (editingTitle.trim()) {
      setTabs(prev => prev.map(t => t.id === tabId ? { ...t, title: editingTitle.trim() } : t));
    }
    setEditingTabId(null);
  };

  // Keyboard shortcut for new tab (Ctrl+Shift+T or Ctrl+T) and close tab (Ctrl+W)
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      handleAddTab();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      if (activeTab) handleCloseTab(activeTab.id);
    }
  }, [handleAddTab, handleCloseTab, activeTab]);

  return (
    <div 
      className="terminal-window" 
      style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#0d1117' }}
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      <div className="terminal-tabs" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', background: 'rgba(22, 27, 34, 0.95)', borderBottom: '1px solid rgba(48, 54, 61, 0.6)', padding: '4px 8px 0', gap: '4px' }}>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isEditing = tab.id === editingTabId;

          return (
            <div
              key={tab.id}
              className={`terminal-tab ${isActive ? 'active' : ''}`}
              onClick={() => setActiveTabId(tab.id)}
              onDoubleClick={(e) => handleStartRename(tab, e)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 10px',
                borderRadius: '6px 6px 0 0',
                background: isActive ? '#0d1117' : 'rgba(30, 35, 45, 0.4)',
                border: isActive ? '1px solid rgba(48, 54, 61, 0.8)' : '1px solid transparent',
                borderBottom: isActive ? '1px solid #0d1117' : 'none',
                color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                fontSize: '12px',
                userSelect: 'none',
                transition: 'all 0.15s ease',
                position: 'relative',
                zIndex: isActive ? 2 : 1,
                minWidth: '100px',
                maxWidth: '180px'
              }}
              title="Clique para alternar. Duplo clique para renomear."
            >
              <TerminalIcon size={13} style={{ color: isActive ? 'var(--accent-cyan)' : 'var(--text-muted)' }} />
              
              {isEditing ? (
                <input
                  type="text"
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onBlur={() => handleFinishRename(tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleFinishRename(tab.id);
                    if (e.key === 'Escape') setEditingTabId(null);
                  }}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    background: '#161b22',
                    border: '1px solid var(--accent-cyan)',
                    color: '#fff',
                    borderRadius: '3px',
                    padding: '1px 4px',
                    fontSize: '11px',
                    width: '70px',
                    outline: 'none'
                  }}
                />
              ) : (
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {tab.title}
                </span>
              )}

              <button
                className="tab-close"
                onClick={(e) => handleCloseTab(tab.id, e)}
                title="Fechar aba (Ctrl+W)"
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  padding: '2px',
                  borderRadius: '3px',
                  display: 'flex',
                  alignItems: 'center',
                  opacity: 0.7,
                  transition: 'opacity 0.15s'
                }}
              >
                <X size={11} />
              </button>
            </div>
          );
        })}

        <button
          className="terminal-tab-add"
          onClick={handleAddTab}
          title="Nova Aba de Terminal (Ctrl+Shift+T)"
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            padding: '5px 8px',
            borderRadius: '4px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all 0.15s'
          }}
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="terminal-content" style={{ flexGrow: 1, position: 'relative', overflow: 'hidden' }}>
        {activeTab && (
          <TerminalComponent 
            key={activeTab.id}
            onInput={handleInput} 
            output={activeTab.output} 
            isRunning={ready}
            userName={userName}
          />
        )}
      </div>
    </div>
  );
}
