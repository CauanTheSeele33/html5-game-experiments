import React, { useState } from 'react';
import Editor from '@monaco-editor/react';
import { transform } from 'sucrase';
import { zipSync, strToU8 } from 'fflate';
import * as kernel from '../../interface/services/kernelService';
import { Package, FileCode, Code, Settings, X } from 'lucide-react';

interface IdeAppProps {
  onTitleChange?: (title: string) => void;
  onCloseWindow?: () => void;
}

const DEFAULT_TS_CODE = `// Bem-vindo ao Trymon IDE!
// Use a API nativa Trymon.UI para montar a tela do seu App.

Trymon.UI.setWindowTitle("Meu App TypeScript");

Trymon.UI.addText("title", "Bem-vindo ao Trymon OS 2.0!");

Trymon.UI.addButton("btn1", "Me clique!", () => {
  Trymon.UI.setText("title", "Você clicou no botão com sucesso!");
  Trymon.OS.notify("Sucesso!");
});
`;

export const IdeApp: React.FC<IdeAppProps> = ({ onTitleChange }) => {
  const [code, setCode] = useState(DEFAULT_TS_CODE);
  const [appName, setAppName] = useState('Meu App');
  const [isBuilding, setIsBuilding] = useState(false);

  const [toast, setToast] = useState<{message: string, isError: boolean} | null>(null);

  // Trigger title change on mount
  React.useEffect(() => {
    if (onTitleChange) {
      onTitleChange(`Trymon Studio - ${appName}`);
    }
  }, [appName, onTitleChange]);

  const showToast = (message: string, isError: boolean = false) => {
    setToast({ message, isError });
    setTimeout(() => {
      setToast(null);
    }, 4000);
  };

  const handleExport = () => {
    setIsBuilding(true);
    setTimeout(() => {
      try {
        // 1. Compile TS to JS using Sucrase
        const compiled = transform(code, { transforms: ['typescript'] }).code;
        
        // 2. Create Manifest
        const manifest = {
          name: appName,
          version: '1.0.0',
          entrypoint: 'main.js'
        };

        // 3. Zip with fflate
        const zipData = {
          'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
          'main.js': strToU8(compiled)
        };

        const zippedBuffer = zipSync(zipData);
        
        // 4. Save to Trymon OS Desktop
        const safeName = appName.trim().replace(/\s+/g, '_') || 'app';
        const desktopPath = `/home/trymon/Desktop/${safeName}.trymon`;
        
        kernel.createFile(desktopPath); // Create node
        kernel.writeBinaryFile(desktopPath, zippedBuffer); // Write data
        kernel.saveVFSState(); // Persist

        showToast(`App "${appName}" compilado no Desktop!`, false);
      } catch (err: any) {
        console.error(err);
        showToast(`Erro ao compilar: ${err.message}`, true);
      } finally {
        setIsBuilding(false);
      }
    }, 200); // Small timeout to allow UI update for isBuilding state
  };

  return (
    <div className="ide-app-root">
      {/* Toast Notification */}
      {toast && (
        <div className="ide-toast-container">
          <div className={`ide-toast ${toast.isError ? 'error' : ''}`}>
            {toast.isError ? <X size={16} /> : <Package size={16} />}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="ide-toolbar">
        <div className="ide-toolbar-left">
          <Code size={18} className="ide-toolbar-icon" />
          <span className="ide-toolbar-title">Trymon Studio</span>
        </div>
        
        <div className="ide-toolbar-right">
          <div className="ide-project-input-group">
            <span className="ide-project-label">Projeto:</span>
            <input 
              type="text" 
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              className="ide-project-input"
              placeholder="Nome do App"
            />
          </div>
          <button 
            onClick={handleExport}
            disabled={isBuilding}
            className="ide-build-btn"
          >
            {isBuilding ? (
              <Settings size={16} className="animate-spin" />
            ) : (
              <Package size={16} />
            )}
            {isBuilding ? 'Compilando...' : 'Build (.trymon)'}
          </button>
        </div>
      </div>

      {/* Editor Layout */}
      <div className="ide-layout">
        {/* Sidebar */}
        <div className="ide-sidebar">
          <div className="ide-sidebar-header">
            Projeto
          </div>
          <div className="ide-sidebar-item active">
            <FileCode size={14} className="ide-sidebar-item-icon ts" />
            <span>main.ts</span>
          </div>
          <div className="ide-sidebar-item">
            <FileCode size={14} className="ide-sidebar-item-icon json" />
            <span>manifest.json</span>
          </div>
        </div>

        {/* Monaco Editor */}
        <div className="ide-editor-container">
          <Editor
            height="100%"
            defaultLanguage="typescript"
            theme="trymon-dark"
            value={code}
            onChange={(val) => setCode(val || '')}
            beforeMount={(monaco) => {
              monaco.editor.defineTheme('trymon-dark', {
                base: 'vs-dark',
                inherit: true,
                rules: [],
                colors: {
                  'editor.background': '#0d1117',
                  'editor.lineHighlightBackground': '#1c2128',
                  'editor.selectionBackground': '#0070f380',
                  'editorGutter.background': '#0d1117',
                }
              });
            }}
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              fontFamily: '"Fira Code", monospace',
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              smoothScrolling: true,
              padding: { top: 16 }
            }}
          />
        </div>
      </div>
    </div>
  );
};
