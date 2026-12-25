/**
 * The mixer panel with the real store: what the author does must reach the engine,
 * because the engine is what saves the mixer (#10627).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { AudioMixerPanel } from '../AudioMixerPanel';

const engine = vi.fn();

describe('AudioMixerPanel and the engine', () => {
  beforeEach(() => {
    engine.mockReset();
    setCommandDispatcher(engine);
    useEditorStore.setState(useEditorStore.getInitialState());
    render(<AudioMixerPanel />);
  });
  afterEach(cleanup);

  it('sends each step of a slider, a mute, an effect and a new bus', () => {
    const music = () => screen.getByRole('slider', { name: 'music volume' });
    fireEvent.change(music(), { target: { value: '60' } });
    fireEvent.change(music(), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mute sfx' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add effect to sfx' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'lowpass' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Bus' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New bus name' }), { target: { value: 'Dialogue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(engine.mock.calls).toEqual([
      ['update_audio_bus', { busName: 'music', volume: 0.6 }],
      ['update_audio_bus', { busName: 'music', volume: 0.3 }],
      ['update_audio_bus', { busName: 'sfx', muted: true }],
      ['set_bus_effects', { busName: 'sfx', effects: [{ effectType: 'lowpass', params: { frequency: 1000, q: 1 }, enabled: true }] }],
      ['create_audio_bus', { name: 'Dialogue', volume: 1 }],
    ]);
    expect(useEditorStore.getState().sceneModified).toBe(true);
  });
});
