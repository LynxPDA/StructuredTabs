/**
 * Note content is rendered as HTML, so it is worth proving it stays data.
 *
 * `web-ext lint` reports six `UNSAFE_VAR_ASSIGNMENT` warnings in the Firefox
 * build. All six point inside bundled libraries — React DOM's `dangerouslySetInnerHTML`
 * path, markdown-it's entity decoder, and Tiptap's injected stylesheet — and none
 * of them is reachable from user content by our own code: `src/` contains no
 * `innerHTML`, no `document.write` and no `dangerouslySetInnerHTML` at all.
 *
 * The warnings are therefore a property of the dependencies, not a verdict. What
 * can actually be decided here is whether a note can execute anything, and that
 * depends on the pipeline, not on the linter: `rehype-raw` is not installed, so
 * raw HTML never becomes markup, and `react-markdown` blanks URLs it considers
 * dangerous. These tests pin both behaviours, because either one silently
 * changing would turn a warning into a hole.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/** Renders markdown with exactly the plugin set `MarkdownView` uses. */
async function render(markdown: string): Promise<string> {
  const [{ default: ReactMarkdown }, { default: remarkGfm }] = await Promise.all([
    import('react-markdown'),
    import('remark-gfm'),
  ]);
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, markdown),
  );
}

const HOSTILE = [
  '<img src=x onerror="window.__pwned = 1">',
  '<script>window.__pwned = 2</script>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<svg onload="window.__pwned = 3"></svg>',
].join('\n\n');

describe('a note cannot execute markup', () => {
  it('escapes raw HTML instead of rendering it', async () => {
    const html = await render(HOSTILE);
    // The tags survive as literal text, which is the point: they are displayed,
    // not parsed. An `onerror` appearing inside escaped text is harmless.
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<svg');
    expect(html).toContain('&lt;img');
  });

  it('blanks a javascript: link', async () => {
    const html = await render('[click](javascript:window.pwned=1)');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href=""');
  });

  it('blanks a data: link', async () => {
    const html = await render('[click](data:text/html,<script>1</script>)');
    expect(html).not.toContain('data:text/html');
  });

  it('keeps an ordinary link intact', async () => {
    // The guard must be narrow: a fix that blots out every URL would pass the
    // tests above and break the feature.
    const html = await render('[ok](https://example.com/page)');
    expect(html).toContain('href="https://example.com/page"');
  });

  it('keeps inline code that looks like a tag', async () => {
    const html = await render('Use `<div>` for a block.');
    expect(html).toContain('<code>&lt;div&gt;</code>');
  });
});
