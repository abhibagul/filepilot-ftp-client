/**
 * The "file already exists" question for pasting: the same dialog as for
 * transfers, asked one name at a time. askPasteConflict resolves with the
 * choice, or null when the paste is cancelled.
 */
import { useState } from 'react';
import { create } from 'zustand';
import { ConflictDialog, type ConflictSide } from './ConflictDialog';
import type { ConflictAction } from './conflictView';

export interface PasteQuestion {
  name: string;
  index: number;
  total: number;
  incoming: ConflictSide;
  existing: ConflictSide;
  keepBothAs: string;
}

type Answer = { action: ConflictAction; all: boolean } | null;

const useQuestion = create<{ q: (PasteQuestion & { resolve: (a: Answer) => void }) | null }>(() => ({ q: null }));

export function askPasteConflict(q: PasteQuestion): Promise<Answer> {
  return new Promise((resolve) => {
    useQuestion.getState().q?.resolve(null);
    useQuestion.setState({ q: { ...q, resolve } });
  });
}

function answer(a: Answer) {
  const q = useQuestion.getState().q;
  useQuestion.setState({ q: null });
  q?.resolve(a);
}

export function PasteConflictHost() {
  const q = useQuestion((s) => s.q);
  const [action, setAction] = useState<ConflictAction>('overwrite');
  const [all, setAll] = useState(false);
  if (!q) return null;
  return (
    <ConflictDialog
      key={`${q.name}:${q.index}`}
      name={q.name}
      index={q.index}
      total={q.total}
      incoming={q.incoming}
      existing={q.existing}
      keepBothAs={q.keepBothAs}
      action={action}
      onAction={setAction}
      applyToAll={all}
      onApplyToAll={setAll}
      onCancel={() => answer(null)}
      onConfirm={() => answer({ action, all })}
    />
  );
}
