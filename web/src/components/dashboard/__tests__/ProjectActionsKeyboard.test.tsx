import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, cleanup, render, screen, waitFor, within } from '@/test/utils/componentTestUtils';
import { DashboardLayout } from '../DashboardLayout';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@clerk/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clerk/nextjs')>()), UserButton: () => null,
}));

const projects = ['First', 'Middle', 'Last'].map((name, i) => ({
  id: `p${i}`, name, thumbnail: null, entityCount: 1, updatedAt: '2027-01-01T00:00:00Z',
}));
const fetchMock = vi.fn();
const mount = (items = projects) => {
  render(<DashboardLayout initialProjects={items} />);
  const main = screen.getByRole('main');
  main.scrollTop = 180;
  const actions = (name: string) => within(screen.getByRole('heading', { name }).closest('.group') as HTMLElement).getByRole('button');
  return { main, actions, user: userEvent.setup() };
};

beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('dashboard keyboard project actions', () => {
  it('names the project and shows its trigger on keyboard focus', async () => {
    const { actions } = mount();
    const trigger = actions('First');
    trigger.focus();
    expect(trigger).toHaveAccessibleName('Project actions for First');
    expect(trigger.className).toContain('focus-visible:opacity-100');
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('traverses all actions in both directions and closes at either portal edge without jumping cards', async () => {
    const { actions, main, user } = mount();
    const trigger = actions('First');
    trigger.focus();
    await user.keyboard('{Enter}');
    const open = screen.getByRole('button', { name: 'Open' });
    expect(main.contains(open)).toBe(false);
    expect(open).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(actions('Last')).not.toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
    await user.tab(); await user.tab(); await user.tab();
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(main.scrollTop).toBe(180);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns Escape from the menu, traps confirmation focus and restores safe Cancel/Escape without mutation', async () => {
    const { actions, main, user } = mount();
    const trigger = actions('Middle');
    trigger.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    const confirm = async () => {
      await user.keyboard('{Enter}');
      await user.tab(); await user.tab();
      await user.keyboard('{Enter}');
      const dialog = screen.getByRole('dialog', { name: 'Delete this project?' });
      const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
      await waitFor(() => expect(cancel).toHaveFocus());
      return { dialog, cancel, deleteButton: within(dialog).getByRole('button', { name: 'Delete' }) };
    };
    const { dialog, cancel, deleteButton } = await confirm();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(main.contains(dialog)).toBe(false);
    await user.tab({ shift: true });
    expect(deleteButton).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    const second = await confirm();
    await user.keyboard('{Enter}');
    expect(second.dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(main.scrollTop).toBe(180);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deletes only the invoking project after an explicit confirmation', async () => {
    const { actions, user } = mount();
    fetchMock.mockResolvedValue({ ok: true });
    actions('Middle').focus();
    await user.keyboard('{Enter}');
    await user.tab(); await user.tab();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Delete this project?' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/projects/p1', expect.objectContaining({ method: 'DELETE' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Middle' })).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Last' })).toBeInTheDocument();
  });


  it('fits the portalled group above a trigger near the bottom and preserves keyboard focus on resize', async () => {
    const { actions, main, user } = mount();
    const trigger = actions('Middle');
    let triggerY = 500;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === main) return new DOMRect(20, 64, 580, 500);
      if (this === trigger) return new DOMRect(560, triggerY, 28, 28);
      return new DOMRect(0, 0, 160, 108);
    });
    trigger.focus();
    await user.keyboard('{Enter}');
    const group = screen.getByRole('group', { name: 'Actions for Middle' });
    expect(main.contains(group)).toBe(false);
    expect(Number.parseFloat(group.style.top) + 108).toBeLessThanOrEqual(triggerY);
    expect(Number.parseFloat(group.style.left) + 160).toBeLessThanOrEqual(600);
    expect(within(group).getByRole('button', { name: 'Open' })).toHaveFocus();
    triggerY = 100;
    window.dispatchEvent(new Event('resize'));
    expect(Number.parseFloat(group.style.top)).toBeGreaterThan(triggerY + 28);
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    expect(main.scrollTop).toBe(180);
  });


  const beginDelete = async (name: string, user: ReturnType<typeof userEvent.setup>, actions: (name: string) => HTMLElement) => {
    const origin = actions(name);
    origin.focus();
    await user.keyboard('{Enter}');
    await user.tab(); await user.tab();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Delete this project?' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await user.tab();
    await user.keyboard('{Enter}');
    expect(dialog).not.toBeInTheDocument();
    return origin;
  };

  it.each([
    ['Middle', 'Last', projects], ['Last', 'Middle', projects], ['First', null, [projects[0]]],
  ] as const)('restores the confirmed origin pending, then focuses next/prior/new project after removal: %s', async (name, next, items) => {
    const { actions, main, user } = mount([...items]);
    let settle!: (response: { ok: boolean }) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    const origin = await beginDelete(name, user, actions);
    expect(origin).toHaveFocus();
    expect(main.scrollTop).toBe(180);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/projects/${projects.find(p => p.name === name)!.id}`, expect.objectContaining({ method: 'DELETE' }));
    settle({ ok: true });
    await waitFor(() => expect(origin).not.toBeInTheDocument());
    expect(next ? actions(next) : screen.getByRole('button', { name: 'New Project' })).toHaveFocus();
  });

  it('retains original focus if the async DELETE fails', async () => {
    const { actions, user } = mount();
    let settle!: (response: { ok: boolean }) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    const origin = await beginDelete('Middle', user, actions);
    expect(origin).toHaveFocus();
    await act(async () => { settle({ ok: false }); });
    expect(origin).toBeInTheDocument();
    expect(origin).toHaveFocus();
  });

  it('does not steal focus when the creator intentionally moves while DELETE is pending', async () => {
    const { actions, user } = mount();
    let settle!: (response: { ok: boolean }) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    const origin = await beginDelete('Middle', user, actions);
    const other = actions('First');
    other.focus();
    settle({ ok: true });
    await waitFor(() => expect(origin).not.toBeInTheDocument());
    expect(other).toHaveFocus();
  });

  it('puts the exact long project identity in the bounded shared dialog body, not the header', async () => {
    const name = 'Unbroken'.repeat(25);
    const { actions, user } = mount([{ ...projects[0], name }]);
    actions(name).focus();
    await user.keyboard('{Enter}'); await user.tab(); await user.tab(); await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Delete this project?' });
    const identity = within(dialog).getByText(`Project name: ${name}`);
    expect(identity.closest('[data-dialog-body]')).not.toBeNull();
    expect(identity.className).toContain('[overflow-wrap:anywhere]');
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel.closest('[data-dialog-actions]')).not.toBeNull();
    expect(cancel).toHaveAccessibleDescription(`Project name: ${name}`);
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toHaveAccessibleDescription(`Project name: ${name}`);
  });

});
