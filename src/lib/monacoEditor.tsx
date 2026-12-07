// The code editors, loaded the first time one is shown (Monaco is large).
import { lazy, Suspense, type ComponentProps } from 'react';
import type RealEditor from '@monaco-editor/react';
import type { DiffEditor as RealDiffEditor } from '@monaco-editor/react';

const load = () => import('./monacoSetup');
const LazyEditor = lazy(() => load().then((m) => ({ default: m.Editor })));
const LazyDiffEditor = lazy(() => load().then((m) => ({ default: m.DiffEditor })));

export function Editor(props: ComponentProps<typeof RealEditor>) {
  return (
    <Suspense fallback={props.loading ?? null}>
      <LazyEditor {...props} />
    </Suspense>
  );
}

export function DiffEditor(props: ComponentProps<typeof RealDiffEditor>) {
  return (
    <Suspense fallback={props.loading ?? null}>
      <LazyDiffEditor {...props} />
    </Suspense>
  );
}

export default Editor;
