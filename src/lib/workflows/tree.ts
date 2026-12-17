/**
 * Editing the steps of a workflow: steps can hold steps ("For each", "If"),
 * so they form a tree. Every function returns a new tree (nothing changes in
 * place), which keeps undo and React updates simple.
 */
import type { Step } from './types';

/** Where in the tree: a list of steps. parentId null = the top level. */
export interface Slot {
  parentId: string | null;
  branch: 'children' | 'elseChildren';
  index: number;
}

export interface Found {
  step: Step;
  /** The list it is in. */
  list: Step[];
  index: number;
  parent: Step | null;
  branch: 'children' | 'elseChildren';
  /** Steps it is inside, outermost first. */
  ancestors: Step[];
}

export function findStep(steps: Step[], id: string, parent: Step | null = null, branch: Found['branch'] = 'children', ancestors: Step[] = []): Found | null {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.id === id) return { step: s, list: steps, index: i, parent, branch, ancestors };
    for (const b of ['children', 'elseChildren'] as const) {
      const inner = s[b];
      if (inner) {
        const found = findStep(inner, id, s, b, [...ancestors, s]);
        if (found) return found;
      }
    }
  }
  return null;
}

/** Change the step with this id. */
export function updateStep(steps: Step[], id: string, change: (s: Step) => Step): Step[] {
  return steps.map((s) => {
    if (s.id === id) return change(s);
    let next = s;
    for (const b of ['children', 'elseChildren'] as const) {
      if (next[b]) {
        const inner = updateStep(next[b]!, id, change);
        if (inner !== next[b]) next = { ...next, [b]: inner };
      }
    }
    return next;
  });
}

export function removeStep(steps: Step[], id: string): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.id === id) continue;
    let next = s;
    for (const b of ['children', 'elseChildren'] as const) {
      if (next[b]) next = { ...next, [b]: removeStep(next[b]!, id) };
    }
    out.push(next);
  }
  return out;
}

/** Put a step into a slot. */
export function insertStep(steps: Step[], slot: Slot, step: Step): Step[] {
  if (slot.parentId === null) {
    const list = [...steps];
    list.splice(Math.max(0, Math.min(slot.index, list.length)), 0, step);
    return list;
  }
  return updateStep(steps, slot.parentId, (p) => {
    const list = [...(p[slot.branch] ?? [])];
    list.splice(Math.max(0, Math.min(slot.index, list.length)), 0, step);
    return { ...p, [slot.branch]: list };
  });
}

/** Is `id` the step `ancestorId` or inside it? (A step can't move into itself.) */
export function isInside(steps: Step[], id: string, ancestorId: string): boolean {
  if (id === ancestorId) return true;
  const found = findStep(steps, id);
  return !!found?.ancestors.some((a) => a.id === ancestorId);
}

/** Move a step to a slot (the slot's index counts as before the move). */
export function moveStepTo(steps: Step[], id: string, slot: Slot): Step[] {
  const found = findStep(steps, id);
  if (!found) return steps;
  if (slot.parentId && isInside(steps, slot.parentId, id)) return steps;
  let index = slot.index;
  const sameList = (found.parent?.id ?? null) === slot.parentId && found.branch === slot.branch;
  if (sameList && found.index < index) index -= 1;
  const without = removeStep(steps, id);
  return insertStep(without, { ...slot, index }, found.step);
}

/** Move a step up or down in its list; at the ends it leaves its "For each" / "If". */
export function moveStepBy(steps: Step[], id: string, delta: -1 | 1): Step[] {
  const found = findStep(steps, id);
  if (!found) return steps;
  const target = found.index + delta;
  if (target >= 0 && target < found.list.length) {
    return moveStepTo(steps, id, {
      parentId: found.parent?.id ?? null,
      branch: found.branch,
      index: delta === 1 ? target + 1 : target,
    });
  }
  // Out of the container, before or after it.
  if (!found.parent) return steps;
  const outer = findStep(steps, found.parent.id)!;
  return moveStepTo(steps, id, {
    parentId: outer.parent?.id ?? null,
    branch: outer.branch,
    index: delta === 1 ? outer.index + 1 : outer.index,
  });
}

/** A copy with new ids (also for the steps inside). */
export function cloneStep(step: Step, newId: () => string): Step {
  return {
    ...structuredClone(step),
    id: newId(),
    children: step.children?.map((c) => cloneStep(c, newId)),
    elseChildren: step.elseChildren?.map((c) => cloneStep(c, newId)),
  };
}

export function duplicateStep(steps: Step[], id: string, newId: () => string): { steps: Step[]; copy: Step | null } {
  const found = findStep(steps, id);
  if (!found) return { steps, copy: null };
  const copy = cloneStep(found.step, newId);
  return {
    steps: insertStep(steps, { parentId: found.parent?.id ?? null, branch: found.branch, index: found.index + 1 }, copy),
    copy,
  };
}

/** Every step, depth first. */
export function allStepsOf(steps: Step[]): Step[] {
  return steps.flatMap((s) => [s, ...allStepsOf(s.children ?? []), ...allStepsOf(s.elseChildren ?? [])]);
}

let idSeq = 0;
export const newStepId = () => `s-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;
