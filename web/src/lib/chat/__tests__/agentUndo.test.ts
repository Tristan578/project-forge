import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import { handleAudioEvent } from '@/hooks/events/audioEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { executeToolCall } from '@/lib/chat/executor';
import { showPersistentWarning } from '@/lib/toast';

vi.mock('@/lib/toast', async (original) => ({ ...(await original<object>()), showPersistentWarning: vi.fn() }));

const none = () => ({}) as never;
const engineReports = (type: string, data: Record<string, unknown>) =>
  [handleAudioEvent, handleTransformEvent].some((handle) => handle(type, data, none, none));
const script = (entityId: string, source: string, enabled = true) => engineReports('SCRIPT_CHANGED', { entityId, script: { source, enabled } });
const history = () => engineReports('HISTORY_CHANGED', { canUndo: true, canRedo: true, undoDescription: null, redoDescription: null });
const agent = (name: string) => executeToolCall(name, {}, useEditorStore.getState());
const node = (entityId: string, name: string) => ({ entityId, name, parentId: null, children: [], components: [], visible: true });

describe('an undo or redo by an agent (#10588)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    // Ends what the test before this one waited for.
    useEditorStore.setState({ canUndo: true });
    await agent('undo');
    history();
    vi.advanceTimersByTime(1001);
    vi.mocked(showPersistentWarning).mockClear();
    useEditorStore.setState({
      canUndo: true, canRedo: true, allScripts: {},
      sceneGraph: { rootIds: ['1', '2'], nodes: { 1: node('1', 'Door'), 2: node('2', 'Wall') } },
    });
  });
  afterEach(() => vi.useRealTimers());

  it.each(['undo', 'redo'])('tells the person which scripts the %s turned back on', async (step) => {
    script('2', 'old()', false);
    await agent(step);
    // However long the engine takes: a hidden tab gets no frames.
    vi.advanceTimersByTime(60_000);
    history();
    script('1', 'open()');
    script('2', 'old()');
    expect(showPersistentWarning).toHaveBeenLastCalledWith(expect.stringContaining('back on: "Door", "Wall". It runs when you press Play'), { id: 'agent-undo-script' });
  });

  it('tells when an older script replaces the one that is on', async () => {
    script('1', 'new()');
    await agent('undo');
    script('1', 'old()');
    history();
    expect(showPersistentWarning).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a script that was on, was turned off, or that the editor set', async () => {
    script('1', 'open()');
    await agent('undo');
    script('1', 'open()');
    script('1', 'open()', false);
    engineReports('SCRIPT_CHANGED', { entityId: '1', script: null });
    useEditorStore.getState().setScript('2', 'mine()', true);
    script('2', 'mine()');
    expect(showPersistentWarning).not.toHaveBeenCalled();
  });

  it('says nothing about an undo by the person, also after one by an agent', async () => {
    useEditorStore.getState().undo();
    script('1', 'open()');
    await agent('undo');
    history();
    vi.advanceTimersByTime(1001);
    useEditorStore.getState().undo();
    script('2', 'open()');
    expect(showPersistentWarning).not.toHaveBeenCalled();
  });
});
