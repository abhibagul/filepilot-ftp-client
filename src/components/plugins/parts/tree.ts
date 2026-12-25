/**
 * Customizing: trees[id] may be { nodes, actions } with actions: [{ id, icon, label }] (buttons on each node, shown
 * on hover; a click runs <id>:<node id>); a node's own actions, badge and tone; data-lines draws guide lines;
 * data-row-menu="menu" opens that <fp-menu> on a right-click (values.context = the node's id); data-indent="20";
 * data-folders="toggle": a click on a node with children opens or closes it (only the others are chosen);
 * selected="id": the node chosen (a new one given by the plugin is chosen again on its next drawing).
 *
 * <fp-tree data-tree="id" data-action="open" data-checkboxes data-find="Filter">: a tree FilePilot draws from
 * render()'s trees[id] (nodes: { id, label, icon, count, sub, tone, children: [...] | 'later', checked }).
 * What is open, chosen and ticked stays between redraws. Opening a node whose children are 'later' runs
 * the action tree-open:<node id> (values.tree = the tree's id): give them in the next render.
 * Choosing a node runs <data-action>:<node id>; values[<tree id>] = the ticked ids (with data-checkboxes).
 */
import { badgeOf, h, hexColor, icon, setValue, text, tone } from './dom';
import type { Part, PartsHost } from './types';

export interface TreeNode {
  id: string;
  label: string;
  icon?: string;
  count?: string;
  sub?: string;
  tone?: string;
  children?: TreeNode[] | 'later';
  checked?: boolean;
  badge?: string;
  badgeColor?: string;
  actions?: TreeAction[];
}
export interface TreeAction {
  id: string;
  icon?: string;
  label: string;
}

const cleanActions = (raw: unknown): TreeAction[] | undefined =>
  Array.isArray(raw)
    ? raw.slice(0, 4).flatMap((a) => {
        const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        const id = text(x.id, 80);
        return /^[A-Za-z0-9._:-]{1,80}$/.test(id) ? [{ id, icon: x.icon ? text(x.icon, 40) : undefined, label: text(x.label ?? id, 60) }] : [];
      })
    : undefined;

/** trees[id]: nodes, or { nodes, actions } (buttons on every node). */
export function cleanTreeSpec(raw: unknown): { nodes: TreeNode[]; actions: TreeAction[] } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    return { nodes: cleanTree(o.nodes), actions: cleanActions(o.actions) ?? [] };
  }
  return { nodes: cleanTree(raw), actions: [] };
}

const MAX_NODES = 20000;

/** A plugin's nodes, cleaned: ids and labels as text, at most 20,000 in all. */
export function cleanTree(raw: unknown): TreeNode[] {
  let count = 0;
  const walk = (list: unknown, depth: number): TreeNode[] => {
    if (!Array.isArray(list) || depth > 32) return [];
    const out: TreeNode[] = [];
    for (const n of list) {
      if (count >= MAX_NODES || !n || typeof n !== 'object') break;
      const o = n as Record<string, unknown>;
      const id = text(o.id ?? o.label, 300);
      if (!id) continue;
      count++;
      out.push({
        id,
        label: text(o.label ?? o.id, 300),
        icon: o.icon ? text(o.icon, 40) : undefined,
        count: o.count === undefined || o.count === null ? undefined : text(o.count, 30),
        sub: o.sub ? text(o.sub, 200) : undefined,
        tone: tone(o.tone),
        children: o.children === 'later' ? 'later' : Array.isArray(o.children) ? walk(o.children, depth + 1) : undefined,
        checked: typeof o.checked === 'boolean' ? o.checked : undefined,
        badge: o.badge === undefined || o.badge === null || o.badge === '' ? undefined : text(o.badge, 30),
        badgeColor: hexColor(o.badgeColor),
        actions: cleanActions(o.actions),
      });
    }
    return out;
  };
  return walk(raw, 0);
}

interface Keep {
  open: Set<string>;
  selected: string | null;
  /** The node the plugin last gave as selected. */
  given: string | null;
  checked: Map<string, boolean>;
  find: string;
  focus: string | null;
}

const ids = (nodes: TreeNode[]): string[] => nodes.flatMap((n) => [n.id, ...(Array.isArray(n.children) ? ids(n.children) : [])]);

export const treePart: Part = (host: PartsHost) => {
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-tree[data-tree]'))) drawTree(host, el);
};

function drawTree(host: PartsHost, el: HTMLElement) {
  const id = el.dataset.tree || '';
  const { nodes, actions: allActions } = cleanTreeSpec(host.data.trees?.[id]);
  const indent = Math.max(8, Math.min(40, Number(el.dataset.indent) || 16));
  const rowMenu = el.dataset.rowMenu;
  if (el.hasAttribute('data-lines')) el.classList.add('fp-tree-lines');
  const key = `tree:${id}`;
  const keep: Keep = host.keep.get(key) ?? { open: new Set(), selected: el.getAttribute('selected'), checked: new Map(), find: '', focus: null, given: el.getAttribute('selected') };
  host.keep.set(key, keep);
  // The plugin chose another node (a key opened elsewhere): that one is chosen now.
  const given = el.getAttribute('selected');
  if (given !== keep.given) {
    keep.given = given;
    if (given) keep.selected = keep.focus = given;
  }
  const foldersToggle = el.dataset.folders === 'toggle';
  // Opened by the plugin: data-open="a,b".
  for (const o of (el.dataset.open || '').split(',').filter(Boolean)) if (!keep.open.has(`!${o}`)) keep.open.add(o);
  const checkboxes = el.hasAttribute('data-checkboxes');
  const action = el.dataset.action;
  const isChecked = (n: TreeNode) => keep.checked.get(n.id) ?? n.checked ?? false;

  const box = h('div', { class: 'fp-tree-box' });
  el.replaceChildren();
  if (el.dataset.find !== undefined) {
    const find = h('input', { class: 'fp-tree-find', type: 'search', placeholder: el.dataset.find || 'Filter', 'aria-label': el.dataset.find || 'Filter', value: keep.find });
    find.addEventListener('input', () => {
      keep.find = find.value;
      draw();
    });
    el.append(find);
  }
  el.append(box);

  /** Matches the filter, or has a child that does. */
  const shows = (n: TreeNode, q: string): boolean => !q || n.label.toLowerCase().includes(q) || (Array.isArray(n.children) && n.children.some((c) => shows(c, q)));

  const tick = (n: TreeNode, value: boolean) => {
    keep.checked.set(n.id, value);
    // Ticking a folder ticks what is in it (what has been loaded).
    if (Array.isArray(n.children)) for (const c of n.children) tick(c, value);
  };

  function draw() {
    const q = keep.find.trim().toLowerCase();
    const rows: HTMLElement[] = [];
    const walk = (list: TreeNode[], depth: number) => {
      for (const n of list) {
        if (!shows(n, q)) continue;
        const hasKids = n.children === 'later' || (Array.isArray(n.children) && n.children.length > 0);
        const open = hasKids && (keep.open.has(n.id) || (!!q && Array.isArray(n.children)));
        const loading = open && n.children === 'later';
        const row = h(
          'div',
          {
            role: 'treeitem',
            class: 'fp-tree-row',
            'data-node': n.id,
            'aria-level': depth + 1,
            'aria-expanded': hasKids ? String(open) : null,
            'aria-selected': String(keep.selected === n.id),
            tabindex: (keep.focus ?? keep.selected ?? nodes[0]?.id) === n.id ? 0 : -1,
            'data-tone': n.tone,
            'data-context-menu': rowMenu,
            'data-context': rowMenu ? n.id : null,
            style: `padding-left:${6 + depth * indent}px;--fp-tree-depth:${depth};--fp-tree-indent:${indent}px`,
          },
          h('span', { class: `fp-tree-chev${hasKids ? '' : ' none'}`, 'data-fp-toggle': hasKids ? '' : null, 'aria-hidden': 'true' }),
          checkboxes ? h('input', { type: 'checkbox', class: 'fp-tree-check', tabindex: -1, 'aria-label': `Tick ${n.label}`, checked: isChecked(n) }) : null,
          icon(n.icon),
          h('span', { class: 'fp-tree-label' }, n.label, n.sub ? h('small', {}, n.sub) : null),
          loading ? h('span', { class: 'fp-tree-spin', 'aria-label': 'Loading' }) : null,
          n.badge ? badgeOf(n.badge, n.badgeColor, tone(n.tone)) : null,
          n.count !== undefined ? h('span', { class: 'fp-tree-count' }, n.count) : null,
          (n.actions ?? allActions).length
            ? h('span', { class: 'fp-row-actions' }, ...(n.actions ?? allActions).map((a) => h('button', { type: 'button', class: 'small icon quiet', 'data-row-action': a.id, tabindex: -1, 'aria-label': `${a.label}: ${n.label}`, 'data-tip': a.label }, a.icon ? icon(a.icon) : a.label)))
            : null,
        );
        rows.push(row);
        if (open && Array.isArray(n.children)) walk(n.children, depth + 1);
      }
    };
    walk(nodes, 0);
    box.replaceChildren(...(rows.length ? rows : [h('div', { class: 'fp-tree-none' }, q ? 'Nothing matches' : 'Empty')]));
    if (checkboxes) setValue(el, id, ids(nodes).filter((x) => keep.checked.get(x) ?? find(nodes, x)?.checked));
    host.iconsChanged();
  }

  const find = (list: TreeNode[], nodeId: string): TreeNode | undefined => {
    for (const n of list) {
      if (n.id === nodeId) return n;
      if (Array.isArray(n.children)) {
        const f = find(n.children, nodeId);
        if (f) return f;
      }
    }
    return undefined;
  };

  const toggle = (n: TreeNode) => {
    if (keep.open.has(n.id)) {
      keep.open.delete(n.id);
      keep.open.add(`!${n.id}`);
      draw();
      return;
    }
    keep.open.delete(`!${n.id}`);
    keep.open.add(n.id);
    draw();
    // Its children come from the plugin.
    if (n.children === 'later') host.act(`tree-open:${n.id}`, { tree: id });
  };
  const choose = (n: TreeNode) => {
    keep.selected = n.id;
    keep.focus = n.id;
    draw();
    if (action) host.act(`${action}:${n.id}`, {});
  };

  box.setAttribute('role', 'tree');
  box.setAttribute('aria-label', el.getAttribute('aria-label') || 'Tree');
  if (checkboxes) box.setAttribute('aria-multiselectable', 'true');
  box.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fp-tree-row');
    const n = row && find(nodes, row.dataset.node || '');
    if (!row || !n) return;
    e.stopPropagation();
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>('[data-row-action]');
    if (b) return host.act(`${b.dataset.rowAction}:${n.id}`, {}, b);
    if (t.classList.contains('fp-tree-check')) {
      tick(n, (t as HTMLInputElement).checked);
      draw();
      return;
    }
    if (t.closest('[data-fp-toggle]') || (foldersToggle && n.children)) toggle(n);
    else choose(n);
  });
  box.addEventListener('dblclick', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fp-tree-row');
    const n = row && find(nodes, row.dataset.node || '');
    if (n && n.children && !(e.target as HTMLElement).classList.contains('fp-tree-check')) toggle(n);
  });
  box.addEventListener('keydown', (e) => {
    const rows = Array.from(box.querySelectorAll<HTMLElement>('.fp-tree-row'));
    const at = rows.findIndex((r) => r === host.root.activeElement);
    const row = rows[at];
    const n = row && find(nodes, row.dataset.node || '');
    const go = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!r) return;
      keep.focus = r.dataset.node || null;
      rows.forEach((x) => x.setAttribute('tabindex', x === r ? '0' : '-1'));
      r.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (n && e.key === 'ArrowRight' && n.children && !keep.open.has(n.id)) toggle(n);
    else if (n && e.key === 'ArrowLeft' && keep.open.has(n.id)) toggle(n);
    else if (n && (e.key === 'Enter' || e.key === ' ')) {
      if (e.key === ' ' && checkboxes) {
        tick(n, !isChecked(n));
        draw();
      } else if (foldersToggle && n.children) toggle(n);
      else choose(n);
    } else return;
    e.preventDefault();
    e.stopPropagation();
    // Drawn again: the row with the keys gets them back.
    if (['ArrowRight', 'ArrowLeft', 'Enter', ' '].includes(e.key)) box.querySelector<HTMLElement>(`.fp-tree-row[data-node="${CSS.escape(keep.focus ?? '')}"]`)?.focus();
  });
  draw();
}
