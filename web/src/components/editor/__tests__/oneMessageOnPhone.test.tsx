// @vitest-environment jsdom
/** What opens by itself in the editor, on a phone and in a wide window (#10675). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CookieConsent } from '@/components/CookieConsent';
import { OnboardingGate } from '@/components/onboarding/OnboardingGate';
import { emitStatusEvent } from '@/hooks/useEngineStatus';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useEditorStore } from '@/stores/editorStore';
import { EngineCrashOverlay } from '../EngineCrashOverlay';
import { InitOverlay } from '../InitOverlay';
import { OnboardingChecklist } from '../OnboardingChecklist';
import { PhoneActions } from '../PhoneActions';
import { RemixQuarantineNotice } from '../RemixQuarantineNotice';
import { SceneLoadErrorNotice } from '../SceneLoadErrorNotice';
import { TutorialOverlay } from '../TutorialOverlay';

vi.mock('@/lib/analytics/posthog', () => ({ initPostHog: vi.fn() }));
const engine = vi.hoisted(() => ({ isCrashed: false }));
vi.mock('@/hooks/useEngine', async (original) => ({
  ...await original<typeof import('@/hooks/useEngine')>(), isEngineCrashed: () => engine.isCrashed, recoverEngine: async () => true,
}));

const MESSAGES = {
  error: () => screen.queryByText('Error: No GPU'),
  crash: () => screen.queryByText('Engine Crashed'),
  scene: () => screen.queryByText('Bad scene'),
  remix: () => screen.queryByText(/disabled for your safety/),
  // The first step of the tutorial welcomes the person as well.
  welcome: () => screen.queryAllByRole('dialog', { name: /welcome/i }).find((dialog) => !dialog.hasAttribute('data-tutorial-bubble')),
  tutorial: () => screen.queryByTestId('tutorial-bubble'),
  cookies: () => screen.queryByRole('region', { name: 'Cookie consent' }),
  checklist: () => screen.queryByText('Getting Started'),
};
const shown = () => Object.entries(MESSAGES).filter(([, find]) => find()).map(([name]) => name);

function open(width: number, disabledScripts = 0) {
  vi.stubGlobal('innerWidth', width);
  // Those of the page of a project first, as there.
  render(<><EngineCrashOverlay /><RemixQuarantineNotice count={disabledScripts} /><SceneLoadErrorNotice /><OnboardingChecklist /><CookieConsent /><TutorialOverlay /><OnboardingGate onRequestQuickStart={vi.fn()} quickStartOpen={false} /><InitOverlay /></>);
}

beforeEach(() => {
  localStorage.clear();
  useOnboardingStore.setState({ onboardingCompleted: false, isNewUser: true, activeTutorial: null, tutorialCompleted: {} });
});
afterEach(() => {
  cleanup();
  engine.isCrashed = false;
  useEditorStore.setState({ sceneLoadError: null });
  vi.unstubAllGlobals();
});

it('says one thing at a time on a phone, the most important first', async () => {
  open(390);
  await vi.waitFor(() => expect(shown()).toEqual(['welcome']));
  act(() => { emitStatusEvent({ phase: 'error', timestamp: 1, error: 'No GPU' }); });
  expect(shown()).toEqual(['error']);
  act(() => { emitStatusEvent({ phase: 'ready', timestamp: 2 }); });
  await vi.waitFor(() => expect(shown()).toEqual(['welcome']));
  act(() => { useOnboardingStore.setState({ onboardingCompleted: true, activeTutorial: 'first-scene', tutorialStep: 0 }); });
  expect(shown()).toEqual(['tutorial']);
  act(() => { useOnboardingStore.setState({ activeTutorial: null }); });
  expect(shown()).toEqual(['cookies']);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(shown()).toEqual(['checklist']);
  fireEvent.click(screen.getByTitle('Dismiss checklist'));
  expect(shown()).toEqual([]);
});

it('counts what the page of a project has to say as well', async () => {
  engine.isCrashed = true;
  useEditorStore.setState({ sceneLoadError: { reason: 'Bad scene' } as never });
  open(390, 2);
  expect(shown()).toEqual(['crash']);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recover Engine' })); });
  expect(shown()).toEqual(['scene']);
  act(() => useEditorStore.setState({ sceneLoadError: null }));
  expect(shown()).toEqual(['remix']);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss disabled scripts notice' }));
  await vi.waitFor(() => expect(shown()).toEqual(['welcome']));
});

it('leaves a wide window as it was', async () => {
  open(1280);
  await vi.waitFor(() => expect(shown()).toEqual(['welcome', 'cookies', 'checklist']));
});

it('has Undo, Redo and New Scene on a phone, and none of them while the game runs', async () => {
  const undo = vi.fn();
  const redo = vi.fn();
  const newScene = vi.fn(() => true);
  useEditorStore.setState({ engineMode: 'edit', undo, redo, newScene, canUndo: true, canRedo: false, sceneModified: true, projectId: null });
  render(<PhoneActions />);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(undo).toHaveBeenCalledOnce();
  expect((screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement).disabled).toBe(true);
  act(() => useEditorStore.setState({ canRedo: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
  expect(redo).toHaveBeenCalledOnce();
  // It asks before it throws away what is not saved.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New Scene' })); });
  expect(newScene).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
  expect(newScene).toHaveBeenCalledOnce();
  for (const button of screen.getAllByRole('button')) expect(button.className).toContain('h-11 w-11');
  act(() => useEditorStore.setState({ engineMode: 'play' }));
  expect(screen.queryAllByRole('button')).toEqual([]);
});
