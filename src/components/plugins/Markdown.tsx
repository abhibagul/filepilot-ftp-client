/**
 * A plugin's README or changelog, from markdown. Cleaned like plugin HTML:
 * no scripts, styles, frames or forms, and no images (a page must not load
 * anything from the internet). Links open in the browser.
 */
import { useMemo } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { openUrl } from '@tauri-apps/plugin-opener';

const PURIFY = {
  FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'style', 'link', 'meta', 'base', 'svg'],
  FORBID_ATTR: ['style', 'srcset', 'ping', 'target'],
};

const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Images become their description and HTML in the markdown stays text, before
// DOMPurify cleans what is left.
const markdown = new Marked({
  gfm: true,
  async: false,
  renderer: {
    image: ({ text }) => (text ? `<em>[${escape(text)}]</em>` : ''),
    html: ({ text }) => escape(text),
  },
});

export function renderMarkdown(text: string): string {
  const html = markdown.parse(text) as string;
  // In a wrapper: some DOMs (happy-dom, in tests) drop the first element's tag.
  return DOMPurify.sanitize(`<div>${html}</div>`, PURIFY) as string;
}

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className={`fp-markdown ${className}`}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest('a');
        if (!link) return;
        e.preventDefault();
        const href = link.getAttribute('href') ?? '';
        if (/^https?:\/\//i.test(href)) openUrl(href).catch(() => {});
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
