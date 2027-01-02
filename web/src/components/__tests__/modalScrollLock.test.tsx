/**
 * The page behind these overlays must not scroll while they are open (#10297).
 * `useScrollLock` holds it by hiding the overflow of the root element.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@/test/utils/componentTestUtils';
import { TUTORIALS } from '@/data/tutorials';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { GameDetailModal } from '../community/GameDetailModal';
import { NewProjectDialog } from '../dashboard/NewProjectDialog';
import { ProjectCard } from '../dashboard/ProjectCard';
import { DashboardLayout } from '../dashboard/DashboardLayout';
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
vi.mock('@clerk/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clerk/nextjs')>()), UserButton: () => null,
}));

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

  it('locks the actual dashboard main continuously across menu-to-confirmation and restores its styles', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    render(<DashboardLayout initialProjects={[project]} />);
    const main = screen.getByRole('main');
    main.style.overflowY = 'scroll';
    main.style.paddingRight = '7px';
    // Model a classic scrollbar disappearing in this actual mounted region;
    // jsdom has no layout, so use its before/after measured client widths.
    Object.defineProperty(main, 'clientWidth', { get: () => main.style.overflowY === 'hidden' ? 1000 : 985 });
    const card = screen.getByRole('heading', { name: 'Cave' }).closest('.group') as HTMLElement;
    fireEvent.click(within(card).getAllByRole('button')[0]);
    expect(pageOverflow()).toBe('hidden');
    expect(main.style.overflowY).toBe('hidden');
    expect(main.style.paddingRight).toBe('22px');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog', { name: 'Delete this project?' })).toBeVisible();
    expect(main.style.overflowY).toBe('hidden');
    expect(main.style.paddingRight).toBe('22px');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this project?' })).getByRole('button', { name: 'Cancel' }));
    expect(main.style.overflowY).toBe('scroll');
    expect(main.style.paddingRight).toBe('7px');
    expect(pageOverflow()).toBe('');
    expect(fetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'DELETE' }));
  });

  it('keeps the last project action reachable when the trigger is near the dashboard bottom edge', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    render(<DashboardLayout initialProjects={[project]} />);
    const main = screen.getByRole('main');
    const trigger = screen.getByRole('button', { name: 'Project actions for Cave' });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === main) return new DOMRect(0, 64, 800, 500);
      if (this === trigger) return new DOMRect(600, 500, 28, 28);
      return new DOMRect(0, 0, 160, 108);
    });
    fireEvent.click(trigger);
    const action = screen.getByRole('button', { name: 'Delete' });
    const menu = action.parentElement!;
    expect(main.contains(menu)).toBe(false); // no card or scrollport clipping ancestor
    expect(Number.parseFloat(menu.style.top) + 108).toBeLessThanOrEqual(500);
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(64);
    expect(main.style.overflowY).toBe('hidden');
    fireEvent.click(action);
    const confirmation = screen.getByRole('dialog', { name: 'Delete this project?' });
    expect(main.contains(confirmation)).toBe(false);
    expect(main.style.overflowY).toBe('hidden');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    expect(main.style.overflowY).toBe('');
    expect(fetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'DELETE' }));
  });

  it('repositions the portalled actions on resize and closes with Escape', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    render(<DashboardLayout initialProjects={[project]} />);
    const main = screen.getByRole('main');
    const trigger = screen.getByRole('button', { name: 'Project actions for Cave' });
    let triggerY = 100;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === main) return new DOMRect(20, 64, 580, 500);
      if (this === trigger) return new DOMRect(30, triggerY, 28, 28);
      return new DOMRect(0, 0, 160, 108);
    });
    fireEvent.click(trigger);
    const action = screen.getByRole('button', { name: 'Delete' });
    const menu = action.parentElement!;
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThan(triggerY + 28);
    expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(20);
    triggerY = 500;
    fireEvent(window, new Event('resize'));
    expect(Number.parseFloat(menu.style.top) + 108).toBeLessThanOrEqual(triggerY);
    expect(main.style.overflowY).toBe('hidden');
    fireEvent.keyDown(action, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(main.style.overflowY).toBe('');
  });

  it('keeps a dashboard container lock through overlapping confirmation and New Project dialog', () => {
    const project = { id: 'p', name: 'Cave', thumbnail: null, entityCount: 1, updatedAt: new Date().toISOString() };
    render(<DashboardLayout initialProjects={[project]} />);
    const main = screen.getByRole('main');
    const card = screen.getByRole('heading', { name: 'Cave' }).closest('.group') as HTMLElement;
    fireEvent.click(within(card).getAllByRole('button')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(main).getByRole('button', { name: 'New Project' }));
    const dialog = screen.getByRole('dialog', { name: 'New Project' });
    expect(main.style.overflowY).toBe('hidden');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this project?' })).getByRole('button', { name: 'Cancel' }));
    expect(main.style.overflowY).toBe('hidden');
    expect(pageOverflow()).toBe('hidden');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(main.style.overflowY).toBe('');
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
