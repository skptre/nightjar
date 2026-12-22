import { expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { useKeyboard } from './useKeyboard';

function Harness({ onAction, onSelectIndex }: { onAction: () => void; onSelectIndex: () => void }): null {
  useKeyboard({ postingIds: ['a', 'b'], selectedIndex: 0, onSelectIndex, onAction, onSearchFocus: () => {}, onEscape: () => {}, disabled: false });
  return null;
}
it('leaves system shortcuts alone and acts on plain keys', () => {
  const act = vi.fn(), select = vi.fn();
  render(<Harness onAction={act} onSelectIndex={select} />);
  fireEvent.keyDown(document, { key: 's', metaKey: true });
  fireEvent.keyDown(document, { key: 'x', ctrlKey: true });
  fireEvent.keyDown(document, { key: 'a', altKey: true });
  fireEvent.keyDown(document, { key: 'j', metaKey: true });
  fireEvent.keyDown(document, { key: 's', repeat: true });
  expect(act).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 's' });
  expect(act).toHaveBeenCalledWith('a', 'save');
});
