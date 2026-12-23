/**
 * A code editor in a plugin's panel (<fp-code name="sql" data-language="sql">
 * in its HTML). The app's editor (Monaco) cannot run inside the panel's
 * shadow root, so it is drawn over the place the plugin left for it and
 * follows it. Its text goes to the plugin like an input's: a hidden input
 * with the same name (and "<name>_selection" with what is selected);
 * Ctrl+Enter runs the element's data-submit action.
 */
import { useEffect, useRef, useState } from 'react';
import Editor from '../../lib/monacoEditor';
import { useThemeStore } from '../../stores/themeStore';

export interface CodeSpec {
  language: string;
  /** Words offered as you type (table and column names). */
  completions: string[];
}

export function cleanCodeSpec(raw: unknown): CodeSpec {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const lang = String(o.language ?? 'sql').toLowerCase();
  return {
    language: /^[a-z0-9-]{1,24}$/.test(lang) ? lang : 'plaintext',
    completions: (Array.isArray(o.completions) ? o.completions : []).slice(0, 5000).map((w) => String(w).slice(0, 200)),
  };
}

// The words each editor offers, by its model (one provider a language).
const wordsByModel = new Map<string, string[]>();
const providers = new Set<string>();

function hidden(el: Element, name: string): HTMLInputElement {
  let input = el.querySelector<HTMLInputElement>(`input[type=hidden][name="${CSS.escape(name)}"]`);
  if (!input) {
    input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    el.appendChild(input);
  }
  return input;
}

export function PluginCode({
  el,
  container,
  spec,
  initial,
  onSubmit,
}: {
  /** The <fp-code> placeholder in the panel. */
  el: Element;
  /** The panel's box: the editor is placed over the placeholder inside it. */
  container: HTMLElement;
  spec: CodeSpec;
  /** The text the plugin gave (the element's text). */
  initial: string;
  onSubmit: (action: string) => void;
}) {
  const theme = useThemeStore((s) => s.theme);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const editorRef = useRef<any>(null);
  const given = useRef(initial);
  const name = el.getAttribute('name') || 'code';
  const submit = el.getAttribute('data-submit') || '';

  // The text goes to the plugin with the panel's other inputs.
  useEffect(() => {
    hidden(el, name).value = editorRef.current ? editorRef.current.getValue() : initial;
    hidden(el, `${name}_selection`);
  }, [el, name, initial]);

  // The plugin gave new text (e.g. a query from its history): show it.
  useEffect(() => {
    if (initial !== given.current) {
      given.current = initial;
      if (editorRef.current && editorRef.current.getValue() !== initial) editorRef.current.setValue(initial);
    }
  }, [initial]);

  // Follow the placeholder: its place and size in the panel.
  useEffect(() => {
    const place = () => {
      const a = el.getBoundingClientRect();
      const b = container.getBoundingClientRect();
      setBox((old) => {
        const next = { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height };
        return old.left === next.left && old.top === next.top && old.width === next.width && old.height === next.height ? old : next;
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    ro.observe(container);
    const scrollers: Element[] = [];
    for (let n: Node | null = el; n; n = n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentNode) if (n instanceof Element) scrollers.push(n);
    scrollers.forEach((s) => s.addEventListener('scroll', place, { passive: true }));
    window.addEventListener('resize', place);
    const timer = window.setInterval(place, 500);
    return () => {
      ro.disconnect();
      scrollers.forEach((s) => s.removeEventListener('scroll', place));
      window.removeEventListener('resize', place);
      window.clearInterval(timer);
    };
  }, [el, container]);

  useEffect(() => {
    const model = editorRef.current?.getModel?.();
    if (model) wordsByModel.set(model.uri.toString(), spec.completions);
  }, [spec.completions]);

  if (box.width < 10 || box.height < 10) return null;
  return (
    <div style={{ position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, zIndex: 1 }}>
      <Editor
        height="100%"
        defaultLanguage={spec.language}
        defaultValue={initial}
        theme={theme === 'light' ? 'light' : 'vs-dark'}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          fontFamily: "'Fira Code', ui-monospace, monospace",
          fontLigatures: false,
          lineNumbersMinChars: 3,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          renderLineHighlight: 'line',
          quickSuggestions: { other: true, comments: false, strings: false },
          tabSize: 2,
          padding: { top: 10, bottom: 10 },
        }}
        onChange={(v) => {
          hidden(el, name).value = v ?? '';
        }}
        onMount={(editor, monaco) => {
          editorRef.current = editor;
          hidden(el, name).value = editor.getValue();
          const model = editor.getModel();
          if (model) wordsByModel.set(model.uri.toString(), spec.completions);
          editor.onDidChangeCursorSelection(() => {
            const sel = editor.getSelection();
            hidden(el, `${name}_selection`).value = sel && model ? model.getValueInRange(sel) : '';
          });
          if (submit) editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => onSubmit(submit));
          if (!providers.has(spec.language)) {
            providers.add(spec.language);
            monaco.languages.registerCompletionItemProvider(spec.language, {
              provideCompletionItems: (m: any, position: any) => {
                const words = wordsByModel.get(m.uri.toString()) ?? [];
                const word = m.getWordUntilPosition(position);
                const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
                return { suggestions: words.map((w) => ({ label: w, kind: monaco.languages.CompletionItemKind.Field, insertText: w, range })) };
              },
            });
          }
        }}
      />
    </div>
  );
}
