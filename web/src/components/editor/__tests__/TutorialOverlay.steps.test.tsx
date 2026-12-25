/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { TUTORIALS } from '@/data/tutorials';
import { useComplexityStore } from '@/stores/complexitySlice';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { TutorialOverlay } from '../TutorialOverlay';

const node = (entityId: string, name: string) => ({ entityId, name, parentId: null, children: [], components: [], visible: true });
const step = () => {
  const { activeTutorial, tutorialStep } = useOnboardingStore.getState();
  return TUTORIALS.find(({ id }) => id === activeTutorial)?.steps[tutorialStep]?.id;
};
const goTo = (tutorial: string, id: string) => {
  act(() => {
    useOnboardingStore.setState({
      activeTutorial: tutorial,
      tutorialStep: TUTORIALS.find((t) => t.id === tutorial)!.steps.findIndex((s) => s.id === id),
    });
  });
};
const wait = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };
const nextButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Next' });
const at = (y: number) => ({ entityId: 'c', position: [0, y, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }) as never;

describe('TutorialOverlay follows the person (#10729)', () => {
  const width = window.innerWidth;
  beforeEach(() => {
    vi.useFakeTimers();
    useEditorStore.setState({
      sceneGraph: { nodes: { c: node('c', 'Cube') }, rootIds: ['c'] },
      primaryId: 'c', primaryName: 'Cube', primaryTransform: at(0), engineMode: 'edit', allScripts: {},
    });
  });
  afterEach(() => {
    cleanup();
    act(() => { useOnboardingStore.setState({ activeTutorial: null, tutorialStep: 0 }); });
    useComplexityStore.getState().setLevel('beginner');
    window.innerWidth = width;
    vi.useRealTimers();
  });

  it('goes on by itself once, however often the state changes afterwards', () => {
    render(<TutorialOverlay />);
    goTo('first-scene', 'add-cube');
    act(() => useEditorStore.setState({ primaryId: null, primaryName: null }));
    for (let i = 0; i < 4; i += 1) {
      act(() => useEditorStore.setState({ sceneGraph: { nodes: { c: node('c', 'Cube'), [`n${i}`]: node(`n${i}`, 'Cube') }, rootIds: [] } }));
      wait(200);
    }
    wait(5000);
    expect(step()).toBe('select-cube');
  });

  it('waits for Next after a move, so that a drag is not cut short', () => {
    render(<TutorialOverlay />);
    goTo('first-scene', 'move-cube');
    expect(nextButton().disabled).toBe(true);
    for (const y of [0.1, 0.5, 1]) {
      act(() => useEditorStore.setState({ primaryTransform: at(y) }));
      wait(1000);
    }
    expect(step()).toBe('move-cube');
    expect(nextButton().disabled).toBe(false);
  });

  it('leaves a card on screen whose action was done before, and lets the person go on', () => {
    render(<TutorialOverlay />);
    goTo('make-it-move', 'select-cube');
    wait(5000);
    expect(step()).toBe('select-cube');
    fireEvent.click(nextButton());
    expect(step()).toBe('add-script');
  });

  it('points at the first place that can be seen, and at a better one when it appears', () => {
    const shown: string[] = [];
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(Number(this.dataset.at ?? 0), 0, 10, 10);
    });
    const Editor = ({ sectionOpen, drawerOpen }: { sectionOpen: boolean; drawerOpen: boolean }) => (
      <>
        <button aria-label="Inspector" data-at="100" />
        <div inert={!drawerOpen}>
          <button aria-controls="collapsible-panel-material" data-at="200" />
          <div hidden={!sectionOpen}><input data-testid="material-base-color" data-at="300" /></div>
        </div>
        <TutorialOverlay />
      </>
    );
    const look = () => { wait(200); shown.push(screen.getByTestId('tutorial-highlight').style.left); };
    const { rerender } = render(<Editor sectionOpen={false} drawerOpen={false} />);
    goTo('first-scene', 'change-color');
    look();
    rerender(<Editor sectionOpen={false} drawerOpen />);
    look();
    rerender(<Editor sectionOpen drawerOpen />);
    look();
    expect(shown).toEqual(['92px', '192px', '292px']);
  });

  it('describes the drawers on a small window', () => {
    window.innerWidth = 600;
    render(<TutorialOverlay />);
    goTo('first-scene', 'change-color');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(expect.stringContaining('Open "Inspector" at the bottom right'));
  });

  it('offers the tutorial that comes next on the last card', () => {
    render(<TutorialOverlay />);
    goTo('first-scene', 'congratulations');
    fireEvent.click(screen.getByRole('button', { name: 'Next: Make It Move' }));
    expect(useOnboardingStore.getState().tutorialCompleted['first-scene']).toBe(true);
    expect(step()).toBe('welcome');
    expect(useOnboardingStore.getState().activeTutorial).toBe('make-it-move');
  });

  it('shows the physics section to a beginner who starts the tutorial about it', () => {
    expect(useComplexityStore.getState().isInspectorSectionVisible('physics')).toBe(false);
    act(() => useOnboardingStore.getState().startTutorial('physics-playground'));
    expect(useComplexityStore.getState().isInspectorSectionVisible('physics')).toBe(true);
    act(() => {
      useComplexityStore.getState().setLevel('expert');
      useOnboardingStore.getState().startTutorial('physics-playground');
    });
    expect(useComplexityStore.getState().level).toBe('expert');
  });
});
