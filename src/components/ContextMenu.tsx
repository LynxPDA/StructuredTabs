/**
 * A small popover menu opened at the pointer.
 *
 * The browser's own context menu cannot be extended with one item, so a tab row
 * answers a right click with this menu instead. It is portalled into
 * `document.body` and positioned with `position: fixed` from the click
 * coordinates: inside the row it would be clipped by the scrolling tree, and the
 * row's own click handler would see the selection.
 *
 * The menu closes on an outside press, Escape, scroll and resize. A new right
 * click repositions it through the parent's `key`, not through a second menu.
 */
import { type MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon: IconName;
  onSelect: () => void;
}

export interface ContextMenuProps {
  /** Pointer position in viewport coordinates. */
  x: number;
  y: number;
  items: readonly ContextMenuItem[];
  onClose: () => void;
}

/** Distance kept from the window edge, matching the other popovers. */
const MARGIN = 8;

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const size = menu.getBoundingClientRect();
    // Open down and to the right of the pointer; flip back inside the window
    // when either edge would cut the menu off.
    let left = x;
    if (left + size.width > window.innerWidth - MARGIN) {
      left = Math.max(MARGIN, x - size.width);
    }
    let top = y;
    if (top + size.height > window.innerHeight - MARGIN) {
      top = Math.max(MARGIN, y - size.height);
    }
    setPlace({ left, top });
  }, [x, y]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (!menu.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    /*
     * The menu is portalled into `document.body`, but React events still bubble
     * through the tree that rendered it, so a click on an item would reach the
     * row's own click handler. Native listeners stop it at the menu itself.
     */
    const swallow = (event: MouseEvent) => event.stopPropagation();
    const noNativeMenu = (event: Event) => event.preventDefault();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    menu.addEventListener('mousedown', swallow);
    menu.addEventListener('contextmenu', noNativeMenu);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      menu.removeEventListener('mousedown', swallow);
      menu.removeEventListener('contextmenu', noNativeMenu);
    };
  }, [onClose]);

  const select = (item: ContextMenuItem) => {
    item.onSelect();
    onClose();
  };

  /*
   * A click on an item still bubbles through the React tree to the row that
   * rendered the portal; stopping it here is what keeps the menu item from also
   * selecting or opening the row behind it.
   */
  const pick = (event: ReactMouseEvent, item: ContextMenuItem) => {
    event.stopPropagation();
    select(item);
  };

  const menu = (
    <div
      ref={menuRef}
      className="menu row-menu"
      role="menu"
      style={
        place
          ? { left: place.left, top: place.top }
          : // Placed by a layout effect a frame later; hidden until measured.
            { visibility: 'hidden' }
      }
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className="menu__item"
          onClick={(event) => pick(event, item)}
        >
          <Icon name={item.icon} size={12} />
          <span className="menu__item-text">{item.label}</span>
        </button>
      ))}
    </div>
  );

  return createPortal(menu, document.body);
}
