import { describe, expect, it, vi } from 'vitest';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen } from '@/stores/uiBuilderTypes';
import { createGameScreens } from '../gameScreens';

const screen = (id: string, extra: Partial<UIScreen> = {}): UIScreen => ({
  id, name: `${id} name`, widgets: [{ ...createWidget('text', { name: 'Title' }), id: 'w' }], visible: false, showOnStart: false, showOnKey: null,
  transition: { type: 'none', durationMs: 0, easing: 'linear' }, zIndex: 0, backgroundColor: 'transparent',
  blockInput: false, sceneIds: null, ...extra,
});
const setUp = (...screens: UIScreen[]) => {
  const changed = vi.fn();
  const game = createGameScreens(screens, 'main', changed);
  return { game, changed, open: () => game.open().map(({ id }) => id) };
};

describe('the screens of a running game', () => {
  it('open and close by id and by name, the highest last', () => {
    const { game, open, changed } = setUp(screen('a', { showOnStart: true, zIndex: 5 }), screen('b'), screen('c', { visible: true, sceneIds: ['other'] }));
    expect(open()).toEqual(['a']);
    game.act('show', 'b name');
    expect(open()).toEqual(['b', 'a']);
    game.act('show', 'b');
    expect(changed).toHaveBeenCalledOnce();
    game.act('toggle', 'a');
    expect(open()).toEqual(['b']);
    game.act('hide_all', '');
    expect([open(), game.visible()]).toEqual([[], { a: false, b: false, c: false }]);
    expect(game.act('show', 'nobody')).toBe(false);
  });

  it('keep what scripts change apart from what the author made', () => {
    const made = screen('a');
    const before = structuredClone(made);
    const { game, changed } = setUp(made);
    const change = (more: object) => game.change({ action: '', screen: 'a', widget: 'Title', ...more });
    change({ action: 'set_text', text: 'Hello' });
    change({ action: 'set_visible', visible: false });
    change({ action: 'set_style', style: { color: 'red', fontSize: 32, unknown: 1 } });
    change({ action: 'set_style', style: { color: 'red' } });
    expect(game.override('a', { id: 'w' })).toEqual({ text: 'Hello', visible: false, style: { color: 'red', fontSize: 32 } });
    expect([changed.mock.calls.length, game.version()]).toEqual([3, 3]);
    expect(change({ widget: 'nobody' })).toBe(false);
    expect(made).toEqual(before);
  });
});
