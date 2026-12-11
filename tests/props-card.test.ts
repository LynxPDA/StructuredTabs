/**
 * The properties card must not offer a switch that cannot change anything.
 *
 * A synced issue carries `lockUrl: true` because it is a bookmark that has to
 * outlive any tab. The card rendered "Keep" anyway, with both states spelled out as
 * "Stays when the tab closes" and "Delete when the tab closes" — but
 * `dropUnpinnedNode` returns early for a row with `jiraIssue`, so turning the
 * switch off never deleted it. A control whose two states have the same effect is
 * worse than no control: it invites the user to fix something that is not wrong,
 * and then quietly ignores them.
 *
 * The row already hides its own lock button on a block row; this keeps the card in
 * step with it.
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

describe('the properties card of a synced issue', () => {
  it('does not offer the pin switch', () => {
    setLanguage('ru');
    const html = renderCard(BLOCK_ROW);
    // The card itself still works: the status chip is there, read-only.
    expect(html).toContain(t('props.statusFromJira', { status: 'In Progress' }));
    expect(html).not.toContain(t('props.pinOn'));
    expect(html).not.toContain(t('props.pinOff'));
    expect(html).not.toContain('props-pin');
  });

  /*
   * An ordinary tab keeps the switch: for it the promise is real, and
   * `dropUnpinnedNode` does delete a row with nothing of the user's on it.
   */
  it('still offers it to an ordinary tab', () => {
    setLanguage('ru');
    const html = renderCard({ lockUrl: true });
    expect(html).toContain('props-pin');
    expect(html).toContain(t('props.pinOn'));
  });
});
