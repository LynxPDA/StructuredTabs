/**
 * A synced issue carries `lockUrl: true` because it is a bookmark that has to
 * outlive any tab, and the card has to say so without pretending the switch works.
 *
 * Two wrong answers came first. Leaving it live promised deletion on the "off"
 * state, which `dropUnpinnedNode` never performs for a row with `jiraIssue`. Hiding
 * it dropped a fact the user should see: that same `lockUrl` is what lets
 * `adoptReopenedBookmark` bind a reopened issue back to its row instead of leaving
 * a duplicate in Unsorted — measured, not assumed: with `lockUrl: false` the tab
 * stayed unbound.
 *
 * So the value is stated and locked, which is exactly how the status chip next to
 * it already behaves.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodePropsDrawer } from '@/components/NodePropsDrawer';
import { setLanguage, t } from '@/lib/i18n';
import type { TreeNode } from '@/lib/types';

const noop = () => {};

function renderCard(node: Partial<TreeNode>): string {
  return renderToStaticMarkup(
    createElement(NodePropsDrawer, {
      node: {
        id: 'n1',
        workspaceId: 'w1',
        parentId: null,
        type: 'tab',
        order: 'a0',
        title: 'AT-1 — Summary',
        collapsed: false,
        ...node,
      } as TreeNode,
      onPatch: noop,
      onClose: noop,
    }),
  );
}

/** The `props-pin` button, so assertions cannot match a status segment instead. */
function pinButton(html: string): string | null {
  const match = /<button[^>]*props-pin[^>]*>/.exec(html);
  return match ? match[0] : null;
}

/** A block row as the sync writes one: pinned, sleeping, owned by the query. */
const BLOCK_ROW: Partial<TreeNode> = {
  tabState: 'saved',
  lockUrl: true,
  status: 'in_progress',
  url: 'https://jira.example/browse/AT-1',
  jiraIssue: {
    key: 'AT-1',
    folderNodeId: 'f1',
    remoteStatusName: 'In Progress',
  },
};

describe('the pin switch on a synced issue', () => {
  it('is shown, states the real value, and cannot be pressed', () => {
    setLanguage('ru');
    const html = renderCard(BLOCK_ROW);
    const button = pinButton(html);
    expect(button).not.toBeNull();
    // The value is stated, not hidden.
    expect(button).toContain('is-on');
    expect(html).toContain(t('props.pinOn'));
    // And it is locked, in the markup as well as for the eye.
    expect(button).toContain('disabled');
    expect(button).toContain('aria-disabled');
    // The tooltip says where the value comes from, and is not the status one:
    // the chip next to it explains the colour, not why the row is kept.
    expect(button).toContain(`title="${t('props.pinFromJira')}"`);
    expect(button).not.toContain(t('props.statusFromJira', { status: 'In Progress' }));
  });

  /* Reading it as "off" would be a lie: the row is kept. */
  it('never offers the delete state on a block row', () => {
    setLanguage('ru');
    const html = renderCard(BLOCK_ROW);
    expect(html).not.toContain(t('props.pinOff'));
  });

  /*
   * An ordinary tab keeps a live switch: for it the promise is real, and
   * `dropUnpinnedNode` does delete a row with nothing of the user's on it.
   */
  it('stays live on an ordinary tab', () => {
    setLanguage('ru');
    const html = renderCard({ lockUrl: true });
    const button = pinButton(html);
    expect(button).not.toBeNull();
    expect(button).not.toContain('disabled');
    expect(html).toContain(t('props.pinOn'));
  });
});
