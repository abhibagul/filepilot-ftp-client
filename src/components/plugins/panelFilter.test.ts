// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { applyFilter } from './panelFilter';

describe('filtering a panel as you type', () => {
  it('hides what does not match every word, and shows the empty note when nothing does', () => {
    document.body.innerHTML = `
      <input data-filter="sites">
      <ul><li data-filter-item="sites">shop.example.com</li><li data-filter-item="sites" data-filter-text="blog example net pending">Blog</li></ul>
      <p data-filter-empty="sites">No site matches</p>`;
    const visible = () => [...document.querySelectorAll('[data-filter-item]')].filter((el) => !el.hasAttribute('data-filter-hidden')).map((el) => el.textContent);
    applyFilter(document, 'sites', 'example');
    expect(visible()).toEqual(['shop.example.com', 'Blog']);
    applyFilter(document, 'sites', 'EXAMPLE pending');
    expect(visible()).toEqual(['Blog']);
    expect(document.querySelector('[data-filter-empty]')!.hasAttribute('data-filter-hidden')).toBe(true);
    applyFilter(document, 'sites', 'nothing');
    expect(visible()).toEqual([]);
    expect(document.querySelector('[data-filter-empty]')!.hasAttribute('data-filter-hidden')).toBe(false);
  });
});
