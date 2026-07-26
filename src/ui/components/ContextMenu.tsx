// ContextMenu.tsx - Right-click context menu with backdrop

import { useEffect, useRef, useCallback, useState } from 'preact/hooks';
import { Fragment } from 'preact';

export interface ContextMenuItem {
  label?: string;
  action: () => void;
  danger?: boolean;
  separator?: boolean;
  submenu?: ContextMenuItem[];
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  position: { x: number; y: number };
  onClose: () => void;
}

export function ContextMenu({ items, position, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  // Submenu visibility must live in state - the parent rebuilds `items` on
  // every render, so toggling the DOM node's style directly gets wiped out by
  // the next re-render (e.g. any store update while the submenu is open).
  const [openSubmenu, setOpenSubmenu] = useState<number | null>(null);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  // Focus the first item on mount
  useEffect(() => {
    const firstItem = menuRef.current?.querySelector('button');
    firstItem?.focus();
  }, []);

  // Adjust position to stay within viewport
  const adjustedPos = useCallback(() => {
    if (!menuRef.current) return position;
    const rect = menuRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let x = position.x;
    let y = position.y;
    if (x + rect.width > vw) x = vw - rect.width - 8;
    if (y + rect.height > vh) y = vh - rect.height - 8;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    return { x, y };
  }, [position]);

  const pos = adjustedPos();

  const handleItemClick = (item: ContextMenuItem) => {
    if (item.submenu) return; // submenu items are handled inline
    item.action();
    onClose();
  };

  const handleSubmenuItemClick = (item: ContextMenuItem) => {
    item.action();
    onClose();
  };

  const renderSubmenu = (subitems: ContextMenuItem[]) => (
    <div className="dso-context-submenu-items" role="menu">
      {subitems.map((sub, idx) => (
        <Fragment key={idx}>
          {sub.separator ? (
            <div className="dso-context-separator" />
          ) : (
            <button
              className={`dso-context-item ${sub.danger ? 'dso-context-item--danger' : ''}`}
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                handleSubmenuItemClick(sub);
              }}
            >
              {sub.label}
            </button>
          )}
        </Fragment>
      ))}
    </div>
  );

  return (
    <>
      {/* Backdrop */}
      <div
        className="dso-context-backdrop"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        aria-hidden="true"
      />
      {/* Menu */}
      <div
        ref={menuRef}
        className="dso-context-menu"
        style={{
          left: `${pos.x}px`,
          top: `${pos.y}px`,
        }}
        role="menu"
        data-dso-modal="context-menu"
      >
        {items.map((item, idx) => (
          <Fragment key={idx}>
            {item.separator ? (
              <div className="dso-context-separator" />
            ) : item.submenu ? (
              <div className="dso-context-submenu">
                <button
                  className={`dso-context-item ${item.danger ? 'dso-context-item--danger' : ''}`}
                  role="menuitem"
                  aria-haspopup="true"
                  aria-expanded={openSubmenu === idx}
                  onMouseEnter={() => setOpenSubmenu(idx)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenSubmenu(openSubmenu === idx ? null : idx);
                  }}
                >
                  {item.label}
                  <span className="dso-context-submenu-arrow" aria-hidden="true">
                    <svg viewBox="0 0 16 16" fill="currentColor">
                      <path
                        fillRule="evenodd"
                        d="M6.776 1.553a.5.5 0 01.671.223l3 6a.5.5 0 010 .448l-3 6a.5.5 0 11-.894-.448L9.44 8 6.553 2.224a.5.5 0 01.223-.671z"
                      />
                    </svg>
                  </span>
                </button>
                {openSubmenu === idx && renderSubmenu(item.submenu)}
              </div>
            ) : (
              <button
                className={`dso-context-item ${item.danger ? 'dso-context-item--danger' : ''}`}
                role="menuitem"
                onClick={() => handleItemClick(item)}
              >
                {item.label}
              </button>
            )}
          </Fragment>
        ))}
      </div>
    </>
  );
}
