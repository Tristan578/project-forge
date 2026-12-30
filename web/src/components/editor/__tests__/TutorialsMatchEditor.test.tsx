/**
 * The hands-on tutorials (#10729) beside the real controls, with the real stores. Only the engine
 * is not there: what it would report is written into the store.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { TUTORIALS } from '@/data/tutorials';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useComplexityStore } from '@/stores/complexitySlice';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { handleMaterialEvent } from '@/hooks/events/materialEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { ChatInput } from '@/components/chat/ChatInput';
import { InspectorPanel } from '../InspectorPanel';
import { MobileToolbar } from '../MobileToolbar';
import { PlayControls } from '../PlayControls';
import { SceneHierarchy } from '../SceneHierarchy';
import { ScriptEditorPanel } from '../ScriptEditorPanel';
import { Sidebar } from '../Sidebar';
import { TutorialOverlay } from '../TutorialOverlay';

vi.mock('../CodeEditor', () => ({ CodeEditor: () => null }));

const HANDS_ON = TUTORIALS.filter(({ id }) => id !== 'capabilities');
const before = useEditorStore.getState();

const node = (entityId: string, name: string) => ({ entityId, name, parentId: null, children: [], components: ['Mesh3d'], visible: true });
const at = (y: number) => ({ entityId: 'cube', position: [0, y, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] });

/** The editor with a cube in it, selected. */
function openEditor() {
  useEditorStore.setState({
    sceneGraph: { nodes: { cube: node('cube', 'Cube') }, rootIds: ['cube'] },
    selectedIds: new Set(['cube']), primaryId: 'cube', primaryName: 'Cube', primaryTransform: at(0),
    primaryMaterial: { baseColor: [1, 1, 1, 1], metallic: 0, perceptualRoughness: 0.5, reflectance: 0.5, emissive: [0, 0, 0, 1], emissiveExposureWeight: 1, alphaMode: 'opaque', alphaCutoff: 0.5, doubleSided: false, unlit: false } as never,
    allScripts: {}, physicsEnabled: false, primaryPhysics: null, engineMode: 'edit',
  });
  return render(
    <>
      <Sidebar />
      <SceneHierarchy />
      <PlayControls />
      <InspectorPanel />
      <ScriptEditorPanel />
      <ChatInput />
      <TutorialOverlay />
    </>,
  );
}

const addScript = () => fireEvent.click(document.querySelector('#collapsible-panel-script button')!);

function startAt(tutorialId: string, stepId: string) {
  const tutorialStep = TUTORIALS.find(({ id }) => id === tutorialId)!.steps.findIndex(({ id }) => id === stepId);
  act(() => { useOnboardingStore.setState({ activeTutorial: tutorialId, tutorialStep }); });
}
const stepShown = () => {
  const { activeTutorial, tutorialStep } = useOnboardingStore.getState();
  return TUTORIALS.find(({ id }) => id === activeTutorial)?.steps[tutorialStep]?.id;
};
const wait = (ms = 1000) => act(() => { vi.advanceTimersByTime(ms); });

/** Everything a person can read on the page: texts, and the names of icons. */
function names() {
  const found: string[] = [];
  for (const element of document.querySelectorAll('*')) {
    if (element.closest('[data-tutorial-bubble]')) continue;
    found.push(element.getAttribute('aria-label') ?? '', element.getAttribute('title') ?? '');
    for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE) found.push(child.textContent?.trim() ?? '');
  }
  return found;
}

beforeEach(() => {
  vi.useFakeTimers();
  setCommandDispatcher(vi.fn());
  useComplexityStore.getState().setLevel('beginner');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useOnboardingStore.setState({ activeTutorial: null, tutorialStep: 0, tutorialCompleted: {} });
  useEditorStore.setState(before, true);
  localStorage.clear();
});

describe('what the hands-on tutorials name', () => {
  it('is in the editor: each target, on a phone what opens it, and each name in quotes', () => {
    openEditor();
    const onPage = new Set<string>();
    const targets = new Set<string>();
    const look = () => {
      names().forEach((name) => onPage.add(name));
      for (const { steps } of HANDS_ON) {
        for (const { target, actionRequired } of steps) {
          for (const selector of [target, actionRequired?.type === 'shows' ? actionRequired.value : undefined]) {
            if (selector && document.querySelector(selector)) targets.add(selector);
          }
        }
      }
    };
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Entity' })[0]);
    look();
    fireEvent.click(screen.getByRole('button', { name: 'Complexity Level' }));
    look();
    fireEvent.click(screen.getByRole('option', { name: /Intermediate/ }));
    addScript();
    act(() => { useEditorStore.setState({ physicsEnabled: true, primaryPhysics: { bodyType: 'dynamic', colliderShape: 'auto', restitution: 0, friction: 0.5, density: 1, gravityScale: 1 } as never }); });
    look();
    cleanup();
    render(<MobileToolbar onToggleLeft={vi.fn()} onToggleRight={vi.fn()} onQuickStart={vi.fn()} />);
    names().forEach((name) => onPage.add(name));

    for (const { id, steps } of HANDS_ON) {
      for (const step of steps) {
        const where = `${id}, ${step.id}`;
        if (step.target) expect(targets, where).toContain(step.target);
        if (step.actionRequired?.type === 'shows') expect(targets, where).toContain(step.actionRequired.value);
        if (step.opener) expect(document.querySelector(step.opener), `${where}: ${step.opener}`).not.toBeNull();
        for (const [, name] of step.description.matchAll(/"([^"]+)"/g)) {
          expect([...onPage].some((text) => text === name || text.startsWith(`${name} (`)), `${where}: "${name}"`).toBe(true);
        }
      }
    }
  });
});

describe('following a tutorial word for word', () => {
  it('Make It Move ends with a cube that turns', () => {
    openEditor();
    startAt('make-it-move', 'select-cube');
    wait(); // The cube is selected already.
    expect(stepShown()).toBe('open-script-tab');
    addScript();
    wait();
    expect(stepShown()).toBe('choose-template');
    const menu = screen.getByRole('combobox', { name: 'Apply script template' });
    fireEvent.change(menu, { target: { value: screen.getByRole<HTMLOptionElement>('option', { name: 'Rotating Object' }).value } });
    wait();
    expect(stepShown()).toBe('press-play');
    expect(useEditorStore.getState().allScripts.cube).toMatchObject({ enabled: true, source: expect.stringContaining('forge.rotate') });
    act(() => { useEditorStore.setState({ engineMode: 'play' }); });
    wait();
    expect(stepShown()).toBe('congratulations');
  });

  it('a drag is one step, and selecting something else is none', () => {
    openEditor();
    startAt('first-scene', 'move-cube');
    act(() => { useEditorStore.setState({ primaryTransform: { ...at(0), entityId: 'other' } }); });
    wait();
    expect(stepShown()).toBe('move-cube');
    act(() => { useEditorStore.setState({ primaryTransform: at(0) }); });
    for (const y of [1, 2, 3]) act(() => { useEditorStore.getState().setPrimaryTransform(at(y)); });
    wait();
    expect(stepShown()).toBe('change-color');
  });

  it('a color is a step, and what the engine sends with a selection is none', () => {
    openEditor();
    const { primaryMaterial } = useEditorStore.getState();
    const materialOf = (entityId: string, baseColor: number[]) => ({ ...primaryMaterial, baseColor, entityId });
    const select = (entityId: string, baseColor: number[]) => {
      act(() => {
        handleTransformEvent('SELECTION_CHANGED', { selectedIds: [entityId], primaryId: entityId, primaryName: entityId }, vi.fn(), useEditorStore.getState);
        handleTransformEvent('TRANSFORM_CHANGED', { ...at(0), entityId }, vi.fn(), useEditorStore.getState);
        // A new object is reported twice.
        handleMaterialEvent('MATERIAL_CHANGED', materialOf(entityId, baseColor), vi.fn(), useEditorStore.getState);
        handleMaterialEvent('MATERIAL_CHANGED', materialOf(entityId, baseColor), vi.fn(), useEditorStore.getState);
      });
      wait();
    };
    startAt('first-scene', 'move-cube');
    select('cube', [1, 1, 1, 1]);
    expect(stepShown()).toBe('move-cube');
    startAt('first-scene', 'change-color');
    select('cube', [1, 1, 1, 1]);
    select('other', [0, 0, 1, 1]);
    select('cube', [1, 1, 1, 1]);
    expect(stepShown()).toBe('change-color');
    act(() => { useEditorStore.getState().updateMaterial('cube', { ...useEditorStore.getState().primaryMaterial!, baseColor: [1, 0, 0, 1] }); });
    wait();
    expect(stepShown()).toBe('add-light');
  });

  it('Physics goes on when physics is on, and the chat step when the chat is open', () => {
    openEditor();
    startAt('physics-playground', 'show-physics');
    wait();
    expect(stepShown()).toBe('show-physics');
    act(() => { useComplexityStore.getState().setLevel('intermediate'); });
    wait();
    expect(stepShown()).toBe('enable-physics');
    act(() => { useEditorStore.setState({ physicsEnabled: true }); });
    wait();
    expect(stepShown()).toBe('press-play');
    startAt('ai-chat', 'open-chat');
    wait();
    expect(stepShown()).toBe('first-prompt');
  });

  it('highlights what opens the Inspector until it is open', () => {
    const phone = (inspector: boolean) => (
      <>
        <button type="button" aria-label="Inspector" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ left: 300, top: 600, width: 44, height: 44 }) as DOMRect; }} />
        <div aria-hidden={!inspector}><button type="button" aria-controls="collapsible-panel-material" ref={(el) => { if (el) el.getBoundingClientRect = () => ({ left: 20, top: 100, width: 200, height: 20 }) as DOMRect; }} /></div>
        <TutorialOverlay />
      </>
    );
    const { rerender } = render(phone(false));
    startAt('first-scene', 'change-color');
    expect(screen.getByTestId('tutorial-highlight').style.left).toBe('292px');
    rerender(phone(true));
    wait(250);
    expect(screen.getByTestId('tutorial-highlight').style.left).toBe('12px');
  });
});
