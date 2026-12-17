import { useEffect, useRef } from 'react';
import Editor from '../../lib/monacoEditor';
import { useThemeStore } from '../../stores/themeStore';
import { FP_API, fpTypeDeclarations, signature } from '../../lib/fpApi';
import { EVENT_FIELDS } from '../../stores/automationStore';

/** Set up `fp` help in the code editor once: types, hover docs, snippets. */
function setupFp(monaco: any): { dispose(): void } {
  if (!(window as any).__fpTypesAdded) {
    (window as any).__fpTypesAdded = true;
    const js = monaco.languages.typescript?.javascriptDefaults;
    js?.addExtraLib(fpTypeDeclarations(EVENT_FIELDS), 'ts:filepilot-fp.d.ts');
    // A script runs inside an async function: top-level await and return are fine.
    js?.setDiagnosticsOptions({ ...js.getDiagnosticsOptions(), diagnosticCodesToIgnore: [1108, 1375, 1378, 1431] });
  }
  return monaco.languages.registerCompletionItemProvider('javascript', {
    triggerCharacters: ['.'],
    provideCompletionItems: (model: any, position: any) => {
      const before = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
      // After "fp." the types already suggest the calls.
      if (before.endsWith('fp.')) return { suggestions: [] };
      return {
        suggestions: FP_API.map((c) => ({
          label: `fp.${c.name}`,
          kind: monaco.languages.CompletionItemKind.Method,
          insertText: `${c.sync ? '' : 'await '}fp.${c.name}(${c.params.map((p, n) => `\${${n + 1}:${p.name.replace('...', '')}}`).join(', ')})`,
          insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
          documentation: { value: `${c.description}\n\n\`\`\`js\n${c.example}\n\`\`\`` },
          detail: signature(c),
        })),
      };
    },
  });
}

export function ScriptEditor({
  value,
  onChange,
  height = '100%',
  readOnly = false,
  ariaLabel = 'Script',
}: {
  value: string;
  onChange?: (v: string) => void;
  height?: string | number;
  readOnly?: boolean;
  ariaLabel?: string;
}) {
  const theme = useThemeStore((s) => s.theme);
  const completions = useRef<{ dispose(): void } | null>(null);
  useEffect(() => () => completions.current?.dispose(), []);
  return (
    <Editor
      height={height}
      defaultLanguage="javascript"
      value={value}
      theme={theme === 'light' ? 'light' : 'vs-dark'}
      onChange={(v) => onChange?.(v ?? '')}
      onMount={(_editor: unknown, monaco: unknown) => {
        completions.current?.dispose();
        completions.current = setupFp(monaco);
      }}
      options={{
        readOnly,
        ariaLabel,
        minimap: { enabled: false },
        fontSize: 12,
        fontFamily: 'Fira Code, Menlo, Monaco, Consolas, Courier New, monospace',
        lineNumbersMinChars: 3,
        automaticLayout: true,
        scrollBeyondLastLine: false,
        tabSize: 2,
      }}
    />
  );
}
