import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { useUserStore } from '@/stores/userStore';
import { GAME_PLAN_TOKEN_COST } from '@/lib/tokens/pricing';
import { NewProjectDialog } from '../NewProjectDialog';

const fetchProfile = vi.fn(async () => {});

/** An account whose profile has been loaded. */
function account(tier: 'starter' | 'hobbyist', spendableTokens: number) {
  useUserStore.setState({ tier, spendableTokens, profileLoaded: true, createdAt: '2026-12-01T00:00:00Z', activeFeatures: null, fetchProfile });
}

const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Project name' });
const ideaField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What is your game about?' });
const way = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });
const planButton = () => screen.getByRole('button', { name: `Create and plan (${GAME_PLAN_TOKEN_COST} tokens)` });

function open(props: Partial<Parameters<typeof NewProjectDialog>[0]> = {}) {
  const onCreate = vi.fn<Parameters<typeof NewProjectDialog>[0]['onCreate']>(async () => null);
  const onClose = vi.fn();
  const view = render(<NewProjectDialog isOpen onClose={onClose} onCreate={onCreate} {...props} />);
  return { onCreate, onClose, ...view };
}

describe('NewProjectDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    account('starter', 42);
  });
  afterEach(cleanup);

  it('renders nothing when not open', () => {
    const { container } = render(<NewProjectDialog isOpen={false} onClose={vi.fn()} onCreate={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  describe('a description (#10149)', () => {
    it('is where it opens, ready to type', () => {
      open();
      expect(screen.getByRole('dialog', { name: 'New Project' })).toBeInTheDocument();
      expect(way('Describe your game').checked).toBe(true);
      expect(document.activeElement).toBe(ideaField());
    });

    it('names the project after itself until the person writes a name', async () => {
      const { onCreate } = open();
      await userEvent.type(ideaField(), 'a space platformer with lasers');
      expect(nameField().value).toBe('Space platformer with lasers');
      await userEvent.clear(nameField());
      await userEvent.type(nameField(), 'Star Run');
      await userEvent.type(ideaField(), ' and cats');
      expect(nameField().value).toBe('Star Run');
      await userEvent.click(planButton());
      expect(onCreate).toHaveBeenCalledExactlyOnceWith('Star Run', { kind: 'description', text: 'a space platformer with lasers and cats', projectType: '2d' });
    });

    it('says what planning costs, what the person has, and that nothing is built without asking', () => {
      open();
      expect(ideaField()).toHaveAccessibleDescription(
        expect.stringContaining(`AI does for you is paid with tokens. Planning your game costs ${GAME_PLAN_TOKEN_COST}. You have 42.`),
      );
      expect(ideaField()).toHaveAccessibleDescription(expect.stringContaining('Nothing is built until you agree.'));
    });

    it('cannot be sent empty, and is limited to what the server takes', async () => {
      const { onCreate } = open();
      expect(planButton()).toBeDisabled();
      await userEvent.type(ideaField(), '   ');
      expect(planButton()).toBeDisabled();
      expect(onCreate).not.toHaveBeenCalled();
      expect(ideaField().maxLength).toBe(1000);
    });

    it('starts with Ctrl+Enter, while Enter is a new line', async () => {
      const { onCreate } = open();
      await userEvent.type(ideaField(), 'cats{Enter}and dogs');
      expect(onCreate).not.toHaveBeenCalled();
      await userEvent.keyboard('{Control>}{Enter}{/Control}');
      expect(onCreate).toHaveBeenCalledExactlyOnceWith('Cats', { kind: 'description', text: 'cats\nand dogs', projectType: '3d' });
    });

    it('is not offered to an account without tokens, which is told so before anything is created', async () => {
      account('starter', 0);
      const { onCreate } = open();
      await userEvent.type(ideaField(), 'cats');
      expect(planButton()).toBeDisabled();
      const link = screen.getByRole('link', { name: /See the plans/ });
      expect(link).toHaveAttribute('href', '/pricing');
      // In another tab, so that the description stays.
      expect(link).toHaveAttribute('target', '_blank');
      await userEvent.click(way('Empty project'));
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      expect(onCreate).toHaveBeenCalledExactlyOnceWith('My Game', { kind: 'empty', projectType: '3d' });
    });

    it('is not offered to a free account whose tokens are not enough', async () => {
      account('starter', GAME_PLAN_TOKEN_COST - 1);
      open();
      await userEvent.type(ideaField(), 'cats');
      expect(planButton()).toBeDisabled();
      expect(screen.getByRole('link', { name: /See the plans/ })).toBeInTheDocument();
      act(() => account('starter', GAME_PLAN_TOKEN_COST));
      expect(planButton()).toBeEnabled();
    });

    it('is possible as soon as tokens bought in another tab are there', async () => {
      account('starter', 0);
      open();
      await userEvent.type(ideaField(), 'cats');
      fetchProfile.mockImplementationOnce(async () => account('starter', 100));
      fireEvent(window, new Event('focus'));
      await waitFor(() => expect(planButton()).toBeEnabled());
    });

    it('tells a paying account with too few tokens what to do with and without a key of its own', async () => {
      account('hobbyist', 3);
      open();
      await userEvent.type(ideaField(), 'cats');
      const notice = screen.getByText(/and you have 3\./);
      expect(notice).toHaveTextContent('If you have added your own Anthropic key, planning takes none of them, and you can go on. If not, buy tokens');
      expect(screen.getByRole('link', { name: /buy tokens/ })).toHaveAttribute('href', '/settings?tab=tokens');
      expect(screen.getByRole('button', { name: `Create and plan (up to ${GAME_PLAN_TOKEN_COST} tokens)` })).toBeEnabled();
    });

    it('chooses 2D or 3D from the description, until the person chooses', async () => {
      const { onCreate } = open();
      expect(way('With depth (3D)').checked).toBe(true);
      await userEvent.type(ideaField(), 'a top-down game');
      expect(way('Flat (2D)').checked).toBe(true);
      await userEvent.click(way('With depth (3D)'));
      await userEvent.type(ideaField(), ' in 2D');
      expect(way('With depth (3D)').checked).toBe(true);
      await userEvent.click(planButton());
      expect(onCreate).toHaveBeenCalledExactlyOnceWith('Top-down game in 2D', { kind: 'description', text: 'a top-down game in 2D', projectType: '3d' });
    });

    it('names both prices to a paying account with enough tokens', () => {
      account('hobbyist', 300);
      open();
      expect(ideaField()).toHaveAccessibleDescription(expect.stringContaining('costs 15, or none with your own Anthropic key. You have 300.'));
    });

    it('does not claim to know the balance when the profile cannot be loaded', async () => {
      useUserStore.setState({ tier: 'starter', spendableTokens: 0, profileLoaded: true, createdAt: null });
      open();
      await userEvent.type(ideaField(), 'cats');
      expect(screen.queryByText(/you have/i)).toBeNull();
      expect(planButton()).toBeEnabled();
    });
  });

  describe('a template (#10150)', () => {
    it('offers every starter game, with its dimension, and names the project after the one chosen', async () => {
      const { onCreate } = open({ initialKind: 'template' });
      const { TEMPLATE_REGISTRY } = await import('@/data/templates');
      for (const { id } of TEMPLATE_REGISTRY) expect(await screen.findByTestId(`new-project-template-${id}`)).toBeInTheDocument();
      expect(way('3D Platformer').checked).toBe(true);
      expect(way('2D Fighter')).toHaveAccessibleDescription(expect.stringMatching(/^2D\. /));
      await userEvent.click(way('2D Fighter'));
      expect(nameField().value).toBe('2D Fighter');
      await userEvent.click(screen.getByRole('button', { name: 'Create from template' }));
      expect(onCreate).toHaveBeenCalledExactlyOnceWith('2D Fighter', { kind: 'template', templateId: '2d-fighter' });
    });

    it('has the focus when it is what the dialog opens with', () => {
      open({ initialKind: 'template' });
      expect(document.activeElement).toBe(way('Start from a template'));
    });

    it('needs no tokens', async () => {
      account('starter', 0);
      open({ initialKind: 'template' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Create from template' })).toBeEnabled());
    });
  });

  it('creates an empty project from the name with Enter', async () => {
    const { onCreate, onClose } = open({ initialKind: 'empty' });
    await userEvent.clear(nameField());
    await userEvent.type(nameField(), '  Cool Project {Enter}');
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('Cool Project', { kind: 'empty', projectType: '3d' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('creates an empty project in 2D or 3D, as the person chooses (#10671)', async () => {
    const { onCreate } = open({ initialKind: 'empty' });
    expect(way('With depth (3D)').checked).toBe(true);
    await userEvent.click(way('Flat (2D)'));
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('My Game', { kind: 'empty', projectType: '2d' });
  });

  it('needs a name', async () => {
    open({ initialKind: 'empty' });
    await userEvent.clear(nameField());
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });

  it('is operated with the arrow keys', async () => {
    open();
    way('Describe your game').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(way('Start from a template').checked).toBe(true);
  });

  it('keeps everything that was typed when the project cannot be created', async () => {
    const { onClose } = open({ onCreate: async () => 'Your plan allows 1 project.' });
    await userEvent.type(ideaField(), 'cats');
    await userEvent.click(planButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your plan allows 1 project.');
    expect(ideaField().value).toBe('cats');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the description when it is closed by mistake', async () => {
    const { rerender, onClose, onCreate } = open();
    await userEvent.type(ideaField(), 'cats');
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<NewProjectDialog isOpen={false} onClose={onClose} onCreate={onCreate} />);
    rerender(<NewProjectDialog isOpen onClose={onClose} onCreate={onCreate} />);
    expect(ideaField().value).toBe('cats');
  });

  it('cannot be closed or sent again while the project is being created', async () => {
    const onCreate = vi.fn(() => new Promise<string | null>(() => {}));
    const { onClose } = open({ onCreate });
    await userEvent.type(ideaField(), 'cats');
    await userEvent.click(planButton());
    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
