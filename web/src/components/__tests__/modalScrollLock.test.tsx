/**
 * The page behind these overlays must not scroll while they are open (#10297).
 * `useScrollLock` holds it by hiding the overflow of the root element.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { TUTORIALS } from '@/data/tutorials';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { GameDetailModal } from '../community/GameDetailModal';
import { NewProjectDialog } from '../dashboard/NewProjectDialog';
import { ProjectCard } from '../dashboard/ProjectCard';
import { AssetDetailModal } from '../marketplace/AssetDetailModal';
import { AssetUploadDialog } from '../marketplace/AssetUploadDialog';
import { OnboardingPanel } from '../onboarding/OnboardingPanel';
import { OnboardingWizard } from '../onboarding/OnboardingWizard';
import { TutorialOverlay } from '../onboarding/TutorialOverlay';
import { WelcomeWizard } from '../onboarding/WelcomeWizard';
import { WhatsNewModal } from '../onboarding/WhatsNewModal';
import { SettingsPanel } from '../settings/SettingsPanel';
import { UpgradePrompt } from '../settings/UpgradePrompt';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const noop = () => {};
const pageOverflow = () => document.documentElement.style.overflow;
const initialOnboarding = useOnboardingStore.getState();

/** Open by being rendered: their parent renders them only then. */
const OPEN_WHILE_RENDERED: [string, ReactElement][] = [
  ['GameDetailModal', <GameDetailModal key="m" gameId="g" onClose={noop} />],
  ['AssetDetailModal', <AssetDetailModal key="m" assetId="a" onClose={noop} />],
  ['AssetUploadDialog', <AssetUploadDialog key="m" onClose={noop} onSuccess={noop} />],
  ['SettingsPanel', <SettingsPanel key="m" onClose={noop} />],
  ['UpgradePrompt', <UpgradePrompt key="m" feature="AI" requiredTier="creator" onClose={noop} />],
  ['OnboardingWizard', <OnboardingWizard key="m" onComplete={noop} />],
];

/** Always rendered in their page, and open when the store says so. */
const OPEN_FROM_STORE: [string, ReactElement, Partial<typeof initialOnboarding>][] = [
  ['WelcomeWizard', <WelcomeWizard key="m" onStartTutorial={noop} onChooseTemplate={noop} onSkip={noop} />, { isNewUser: true }],
  ['WhatsNewModal', <WhatsNewModal key="m" />, { showWhatsNew: true }],
  ['OnboardingPanel', <OnboardingPanel key="m" />, { showOnboardingPanel: true }],
  ['TutorialOverlay', <TutorialOverlay key="m" />, { activeTutorial: TUTORIALS[0].id, tutorialStep: 0 }],
];

describe('the page behind an overlay', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    vi.spyOn(console, 'error').mockImplementation(noop);
    useOnboardingStore.setState({ ...initialOnboarding, isNewUser: false });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(OPEN_WHILE_RENDERED)('is held by %s until it closes', (_name, overlay) => {
    const { unmount } = render(overlay);
    expect(pageOverflow()).toBe('hidden');
    unmount();
    expect(pageOverflow()).toBe('');
  });

  it.each(OPEN_FROM_STORE)('is held by %s only while it is open', (_name, overlay, open) => {
    render(overlay);
    expect(pageOverflow()).toBe('');
    act(() => { useOnboardingStore.setState(open); });
    expect(pageOverflow()).toBe('hidden');
    act(() => { useOnboardingStore.setState({ ...initialOnboarding, isNewUser: false }); });
    expect(pageOverflow()).toBe('');
  });

  it('is held by NewProjectDialog only while it is open', () => {
    const { rerender } = render(<NewProjectDialog isOpen={false} onClose={noop} onCreate={vi.fn()} />);
    expect(pageOverflow()).toBe('');
    rerender(<NewProjectDialog isOpen onClose={noop} onCreate={vi.fn()} />);
    expect(pageOverflow()).toBe('hidden');
  });

  it('is held by the menu of a project card only while it is open', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    render(<ProjectCard project={project} onOpen={noop} onDelete={noop} onRename={noop} />);
    const menuButton = screen.getAllByRole('button')[0];
    fireEvent.click(menuButton);
    expect(pageOverflow()).toBe('hidden');
    fireEvent.click(menuButton);
    expect(pageOverflow()).toBe('');
  });

  it('keeps the page locked when the project menu becomes a delete confirmation and Cancel never deletes', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    const onDelete = vi.fn();
    render(<ProjectCard project={project} onOpen={noop} onDelete={onDelete} onRename={noop} />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(pageOverflow()).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this project?')).toBeVisible();
    expect(pageOverflow()).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(pageOverflow()).toBe('');
  });

  it('releases the project confirmation lock only after the explicit delete action', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    const onDelete = vi.fn();
    render(<ProjectCard project={project} onOpen={noop} onDelete={onDelete} onRename={noop} />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(pageOverflow()).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('p');
    expect(pageOverflow()).toBe('');
  });

  it('preserves another overlay lock and restores the original inline styles only after final close', () => {
    const root = document.documentElement;
    const original = root.getAttribute('style');
    root.style.overflow = 'scroll';
    root.style.paddingRight = '7px';
    try {
      const outer = render(<GameDetailModal gameId="g" onClose={noop} />);
      const inner = render(<UpgradePrompt feature="AI" requiredTier="creator" onClose={noop} />);
      expect(pageOverflow()).toBe('hidden');
      inner.unmount();
      expect(pageOverflow()).toBe('hidden');
      outer.unmount();
      expect(pageOverflow()).toBe('scroll');
      expect(root.style.paddingRight).toBe('7px');
    } finally {
      cleanup();
      if (original === null) root.removeAttribute('style');
      else root.setAttribute('style', original);
    }
  });
});
