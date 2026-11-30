import { useState } from 'react';
import type { OpenDocument } from '../types';
import { belowButton, PopupMenu, type MenuAnchor } from './PopupMenu';

// Over a document whose file was moved or deleted outside Folio and can't be followed for
// certain, or a file without notes that may be such a document's. The reader says which.
export function MovedBar({
  doc,
  onLink,
  onChoose,
  onNot,
}: {
  doc: OpenDocument;
  // The missing document `id`, which was at `from`, is the file at `path`.
  onLink: (id: string, from: string, path: string) => void;
  // Picks the file in a dialog.
  onChoose: () => void;
  // The file isn't the missing document `was`.
  onNot: (was: string) => void;
}) {
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const { missing } = doc;
  if (missing)
    return (
      <div className="moved-bar" role="status">
        <span title={doc.path}>文件已被移动或删除{doc.unsaved ? '，新的改动还没保存' : ''}</span>
        <button
          className="link-button"
          aria-haspopup={missing.length ? 'menu' : undefined}
          onClick={(e) => {
            if (!missing.length) onChoose();
            else setMenu(menu ? null : belowButton(e.currentTarget));
          }}
        >
          选择现在的位置
        </button>
        {menu ? (
          <PopupMenu
            at={menu}
            label="文件现在的位置"
            onClose={() => setMenu(null)}
            items={[
              ...missing.map((path) => ({
                label: path,
                onSelect: () => onLink(doc.id, doc.path, path),
              })),
              { label: '其他文件…', onSelect: onChoose },
            ]}
          />
        ) : null}
      </div>
    );
  const was = doc.was?.[0];
  // Once it has notes of its own, it's a document by itself.
  if (!was || doc.data.annotations.length || doc.data.note.trim()) return null;
  return (
    <div className="moved-bar" role="status">
      <span title={was.path}>这是原来的「{was.path}」吗？</span>
      <button className="link-button" onClick={() => onLink(was.id, was.path, doc.path)}>
        是，接上批注
      </button>
      <button className="link-button" onClick={() => onNot(was.id)}>
        不是
      </button>
    </div>
  );
}
