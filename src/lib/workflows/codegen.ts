/**
 * "Show as code": a block workflow as an equivalent fp script, to learn the
 * API or to go on in code. One way only: code is not turned back into blocks.
 */
import { stepDef } from './catalog';
import type { Location, Step, Workflow } from './types';

const q = (s: unknown) => JSON.stringify(s === undefined || s === null ? '' : String(s));

/** A string with {tokens} as a JS template literal. */
function tpl(text: unknown): string {
  const s = text === undefined || text === null ? '' : String(text);
  if (!s.includes('{')) return q(s);
  const body = s
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
    .replace(/\{([a-zA-Z_][\w.]*)(?::([^}]+))?\}/g, (_, key: string, format?: string) =>
      format ? `\${fill('${key}', '${format}')}` : key === 'date' || key === 'time' || key === 'datetime' || key === 'weekday' ? `\${fill('${key}')}` : `\${v.${key} ?? ''}`
    );
  return `\`${body}\``;
}

/** The connection of a place, as fp takes it. */
function where(l: Location | string | undefined, names: (id: string) => string): string {
  const c = typeof l === 'string' ? l : (l?.connection ?? 'local');
  switch (c) {
    case 'local':
      return 'null';
    case 'trigger':
      return 'fp.event.connectionId';
    case 'item':
      return 'v.item.connection';
    case 'active':
      return "(await fp.connections())[0]?.id /* the server in front */";
    default:
      return q(names(c));
  }
}

function lines(steps: Step[], indent: string, names: (id: string) => string, out: string[]) {
  for (const s of steps) {
    const p = s.params;
    const def = stepDef(s.kind);
    if (!s.enabled) {
      out.push(`${indent}// (turned off) ${def?.title ?? s.kind}`);
      continue;
    }
    const L = (k: string) => (p[k] ?? {}) as Location;
    const path = (k: string) => tpl(L(k).path);
    const w = (k: string) => where(L(k), names);
    const body: string[] = [];
    switch (s.kind) {
      case 'copy':
      case 'move':
        body.push(
          `await fp.${s.kind}(${w('from')}, ${path('from')}, ${w('to')}, ${path('to')} + '/' + ${path('from')}.split(/[\\\\/]/).pop());`
        );
        break;
      case 'sync': {
        const exclude = String(p.exclude ?? '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        body.push(`await fp.sync(${w('from')}, ${path('from')}, ${w('to')}, ${path('to')}${exclude.length ? `, { exclude: ${JSON.stringify(exclude)} }` : ''});`);
        break;
      }
      case 'rename':
        body.push(`await fp.rename(${w('target')}, ${path('target')}, ${tpl(p.newName)});`);
        break;
      case 'delete':
        body.push(`await fp.delete(${w('target')}, ${path('target')});`);
        break;
      case 'mkdir':
        body.push(`await fp.mkdir(${w('folder')}, ${path('folder')});`);
        break;
      case 'download-url':
        body.push(`await fp.downloadUrl(${tpl(p.url)}, ${w('to')}, ${path('to')});`);
        break;
      case 'write-text':
        body.push(`await fp.writeText(${w('file')}, ${path('file')}, ${tpl(p.text)});`);
        break;
      case 'zip':
        body.push(`v.archive = await fp.zip(${w('target')}, ${path('target')}, ${tpl(p.archiveName)});`);
        break;
      case 'unzip':
        body.push(`await fp.unzip(${w('archive')}, ${path('archive')}, ${tpl(p.folder)});`);
        break;
      case 'encrypt':
        body.push(`await fp.encrypt(${tpl(p.file)}, ${p.output ? tpl(p.output) : `${tpl(p.file)} + '.enc'`}, PASSWORD /* set it above */);`);
        break;
      case 'decrypt':
        body.push(`await fp.decrypt(${tpl(p.file)}, ${tpl(p.output)}, PASSWORD /* set it above */);`);
        break;
      case 'chmod':
        body.push(`await fp.chmod(${w('target')}, ${path('target')}, ${q(p.mode)});`);
        break;
      case 'for-each': {
        const opts: Record<string, unknown> = {};
        if (p.pattern) opts.pattern = p.pattern;
        if (p.what && p.what !== 'files') opts.what = p.what;
        if (p.recursive) opts.recursive = true;
        if (p.olderThanDays !== undefined && p.olderThanDays !== '') opts.olderThanDays = Number(p.olderThanDays);
        if (p.newerThanDays !== undefined && p.newerThanDays !== '') opts.newerThanDays = Number(p.newerThanDays);
        body.push(`for (const f of await fp.find(${w('in')}, ${path('in')}, ${JSON.stringify(opts)})) {`);
        body.push(`  v.item = { ...f, connection: ${w('in')} };`);
        const inner: string[] = [];
        lines(s.children ?? [], '  ', names, inner);
        body.push(...inner, '}');
        break;
      }
      case 'keep-newest':
        body.push(`await fp.keepNewest(${w('in')}, ${path('in')}, ${Number(p.count ?? 0)}${p.pattern ? `, { pattern: ${q(p.pattern)} }` : ''});`);
        break;
      case 'if': {
        let cond: string;
        switch (p.condition) {
          case 'missing':
            cond = `!(await fp.exists(${w('target')}, ${path('target')}))`;
            break;
          case 'previous-failed':
            cond = 'previousFailed';
            break;
          case 'previous-ok':
            cond = '!previousFailed';
            break;
          case 'compare':
            cond = `${tpl(p.left)} ${p.op === 'not-equals' ? '!==' : p.op === 'greater' ? '>' : p.op === 'less' ? '<' : '==='} ${tpl(p.right)}`;
            break;
          default:
            cond = `await fp.exists(${w('target')}, ${path('target')})`;
        }
        body.push(`if (${cond}) {`);
        const yes: string[] = [];
        lines(s.children ?? [], '  ', names, yes);
        body.push(...yes);
        if (s.elseChildren?.length) {
          const no: string[] = [];
          lines(s.elseChildren, '  ', names, no);
          body.push('} else {', ...no);
        }
        body.push('}');
        break;
      }
      case 'wait':
        body.push(`await fp.sleep(${Number(p.seconds ?? 0) * 1000});`);
        break;
      case 'stop':
        body.push(p.as === 'failed' ? `throw new Error(${tpl(p.message || 'Stopped')});` : `fp.log(${tpl(p.message || 'Stopped')});\nreturn;`);
        break;
      case 'ask':
        body.push(`// "Ask me" (${q(p.question)}) only works in blocks.`);
        break;
      case 'run-workflow':
        body.push('// "Run another workflow" only works in blocks.');
        break;
      case 'ssh':
        body.push(`fp.log(await fp.ssh(${where(String(p.server ?? 'active'), names)}, ${tpl(p.commands)}));`);
        break;
      case 'http': {
        const method = String(p.method || 'GET');
        body.push(`await fp.http(${tpl(p.url)}${method !== 'GET' ? `, { method: ${q(method)}${p.body ? `, body: ${tpl(p.body)}` : ''} }` : ''});`);
        break;
      }
      case 'desktop-notify':
        body.push(`await fp.desktopNotify(${tpl(p.title || '{workflow}')}, ${tpl(p.message)});`);
        break;
      case 'toast':
        body.push(`fp.toast(${tpl(p.message)}, ${q(p.type || 'info')});`);
        break;
      case 'webhook':
        body.push(`await fp.notify(${q(p.url)}, ${tpl(p.message)});`);
        break;
      case 'log':
        body.push(`fp.log(${tpl(p.message)});`);
        break;
      case 'script':
        body.push(`{ // Run JavaScript`, ...String(p.code ?? '').split('\n').map((l) => `  ${l}`), '}');
        break;
      default:
        body.push(`// ${def?.title ?? s.kind}: not available in code`);
    }
    const tracked = s.onError === 'continue' && !['for-each', 'if'].includes(s.kind);
    if (tracked) {
      out.push(`${indent}try {`);
      body.forEach((b) => b.split('\n').forEach((l) => out.push(`${indent}  ${l}`)));
      out.push(`${indent}  previousFailed = false;`, `${indent}} catch (err) {`, `${indent}  previousFailed = true;`, `${indent}  fp.log('Problem: ' + err.message);`, `${indent}}`);
    } else {
      body.forEach((b) => b.split('\n').forEach((l) => out.push(`${indent}${l}`)));
    }
  }
}

/** The workflow as a script. `names(id)` gives a saved connection's name. */
export function workflowToCode(wf: Workflow, names: (id: string) => string): string {
  if (wf.mode === 'code') return wf.code ?? '';
  const body: string[] = [];
  lines(wf.steps, '', names, body);
  const needsFill = body.some((l) => l.includes('fill('));
  const head = [
    `// ${wf.name}, as code (made from its blocks).`,
    '// v: values you can use, like the {tokens} in blocks.',
    `const v = { ...(fp.event ?? {}), workflow: ${q(wf.name)} };`,
    'let previousFailed = false;',
  ];
  if (needsFill) {
    head.push(
      'const fill = (key, format) => {',
      "  const d = key === 'date' || key === 'time' || key === 'datetime' || key === 'weekday' ? new Date() : new Date(key.split('.').reduce((o, k) => o?.[k], v));",
      "  const p = (n) => String(n).padStart(2, '0');",
      "  const f = format ?? { date: 'yyyy-MM-dd', time: 'HH-mm-ss', datetime: 'yyyy-MM-dd_HH-mm-ss' }[key];",
      "  if (key === 'weekday') return d.toLocaleDateString('en', { weekday: 'long' });",
      "  return f.replace('yyyy', d.getFullYear()).replace('MM', p(d.getMonth() + 1)).replace('dd', p(d.getDate())).replace('HH', p(d.getHours())).replace('mm', p(d.getMinutes())).replace('ss', p(d.getSeconds()));",
      '};'
    );
  }
  return [...head, '', ...body].join('\n');
}
