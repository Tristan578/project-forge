/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { toast } from 'sonner';
import { audioManager } from '@/lib/audio/audioManager';
import { useEditorStore } from '@/stores/editorStore';
import type { AssetMetadata } from '@/stores/slices/types';
import AdaptiveMusicInspector from '../AdaptiveMusicInspector';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const sound = (id: string, name: string) => ({ id, name, kind: 'audio' }) as AssetMetadata;
const segment = (name: string, assetId: string) => ({ name, stems: [{ name: 'music', assetId }] });
const before = useEditorStore.getState();
let setUp: MockInstance<typeof audioManager.setAdaptiveMusic>;
let change: MockInstance<typeof audioManager.transitionMusic>;

beforeEach(() => {
  setUp = vi.spyOn(audioManager, 'setAdaptiveMusic').mockImplementation(() => {});
  change = vi.spyOn(audioManager, 'transitionMusic').mockReturnValue(null);
  useEditorStore.setState({ assetRegistry: { a1: sound('a1', 'calm.mp3'), a2: sound('a2', 'combat.mp3') } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(toast.error).mockClear();
  useEditorStore.setState(before, true);
});

const add = (name: string, assetId: string) => {
  fireEvent.change(screen.getByLabelText('Segment name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Segment sound'), { target: { value: assetId } });
  fireEvent.click(screen.getByText('Add segment'));
};

it('defines segments by hand, and fades to the one that is clicked', () => {
  render(<AdaptiveMusicInspector />);
  add('calm', 'a1');
  add('combat', 'a2');
  const segments = [segment('calm', 'a1'), segment('combat', 'a2')];
  // The first segment plays, and can be heard.
  expect(setUp).toHaveBeenLastCalledWith('default', segments[0].stems, { initialIntensity: 1, segments, segment: 'calm' });
  expect(useEditorStore.getState().musicSegments).toEqual(segments);
  expect(screen.getByText('calm').getAttribute('aria-pressed')).toBe('true');

  fireEvent.change(screen.getByLabelText('Crossfade (seconds)'), { target: { value: '2.5' } });
  fireEvent.click(screen.getByText('combat'));
  expect(change).toHaveBeenCalledWith('default', 'combat', 2500);
  expect(screen.getByText('combat').getAttribute('aria-pressed')).toBe('true');
});

it('keeps the shown segment, and says why, when the music did not change', () => {
  useEditorStore.getState().setMusicSegments([segment('calm', 'a1'), segment('combat', 'gone')], 'calm');
  change.mockReturnValue('No sound of the segment "combat" is loaded.');
  render(<AdaptiveMusicInspector />);
  fireEvent.click(screen.getByText('combat'));
  expect(toast.error).toHaveBeenCalledWith('No sound of the segment "combat" is loaded.');
  expect(screen.getByText('calm').getAttribute('aria-pressed')).toBe('true');
});

it('plays on in another segment when the current one is removed, and stops with the last', () => {
  const stop = vi.spyOn(audioManager, 'stopAdaptiveMusic').mockImplementation(() => {});
  useEditorStore.getState().setMusicSegments([segment('calm', 'a1'), segment('combat', 'a2')], 'calm');
  useEditorStore.setState({ adaptiveMusicIntensity: 0.4 });
  render(<AdaptiveMusicInspector />);
  fireEvent.click(screen.getByLabelText('Remove segment calm'));
  expect(setUp).toHaveBeenLastCalledWith('default', segment('combat', 'a2').stems, expect.objectContaining({ segment: 'combat', initialIntensity: 0.4 }));
  fireEvent.click(screen.getByLabelText('Remove segment combat'));
  expect(stop).toHaveBeenCalledWith('default');
  expect(useEditorStore.getState()).toMatchObject({ musicSegments: [], currentMusicSegment: '' });
});

it('refuses a second segment of the same name, and stems that would replace the segments', () => {
  useEditorStore.getState().setMusicSegments([segment('calm', 'a1')], 'calm');
  render(<AdaptiveMusicInspector />);
  add(' calm ', 'a2');
  expect(toast.error).toHaveBeenLastCalledWith('There is already a segment "calm".');
  fireEvent.click(screen.getByText('Configure Stems'));
  expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('Remove them before'));
  expect(setUp).not.toHaveBeenCalled();
});

it('says what is needed when the project has no sound', () => {
  useEditorStore.setState({ assetRegistry: {} });
  render(<AdaptiveMusicInspector />);
  expect(screen.getByText(/Import a sound in the Asset Panel/)).toBeInTheDocument();
});
