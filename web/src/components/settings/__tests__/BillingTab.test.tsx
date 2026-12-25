/**
 * Render tests for BillingTab component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@/test/utils/componentTestUtils';
import { fireEvent, waitFor } from '@testing-library/react';
import { useRouter } from 'next/navigation';
import { BillingTab } from '../BillingTab';
import { useUnsavedWorkStore } from '@/stores/unsavedWorkStore';
import { useUserStore } from '@/stores/userStore';

vi.mock('@/stores/userStore', () => ({
  useUserStore: vi.fn(() => ({})),
}));

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push: vi.fn() })),
}));

vi.mock('lucide-react', () => ({
  CreditCard: (props: Record<string, unknown>) => <span data-testid="credit-card-icon" {...props} />,
  ExternalLink: (props: Record<string, unknown>) => <span data-testid="external-link-icon" {...props} />,
}));

function setupUserStore(tier = 'starter', tokenBalance = { total: 1000, monthlyRemaining: 800, monthlyTotal: 1000, addon: 0 }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useUserStore).mockImplementation((selector: any) => {
    const state = { tier, tokenBalance };
    return typeof selector === 'function' ? selector(state) : state;
  });
}

const askBeforeLosingWork = vi.hoisted(() => vi.fn(async () => false));
vi.mock('@/lib/projects/unsavedWork', () => ({ askBeforeLosingWork }));

describe('BillingTab', () => {
  it.each([true, false])('asks about unsaved work before it goes to the prices only in the editor (%s)', async (isEditor) => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push } as never);
    useUnsavedWorkStore.setState({ isWatched: isEditor });
    render(<BillingTab />);
    fireEvent.click(await screen.findByRole('button', { name: /upgrade/i }));
    await Promise.resolve();
    expect(askBeforeLosingWork).toHaveBeenCalledTimes(isEditor ? 1 : 0);
    expect(push.mock.calls).toEqual(isEditor ? [] : [['/pricing']]);
    useUnsavedWorkStore.setState({ isWatched: false });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setupUserStore();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        tier: 'starter',
        stripeCustomerId: null,
        billingCycleStart: null,
        nextRefillDate: null,
      }),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('shows loading state initially', () => {
    global.fetch = vi.fn().mockReturnValue(new Promise(() => {}));
    render(<BillingTab />);
    expect(screen.getByText('Loading billing information...')).toBeDefined();
  });

  it('renders Current Plan heading after loading', async () => {
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Current Plan')).toBeDefined();
    });
  });

  it('renders tier name for starter tier', async () => {
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getAllByText(/starter/i).length).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders Upgrade Plan button for starter tier', async () => {
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Upgrade Plan')).toBeDefined();
    });
  });

  it('renders Manage Subscription button for non-starter tiers', async () => {
    setupUserStore('hobbyist');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        tier: 'hobbyist',
        stripeCustomerId: 'cus_123',
        billingCycleStart: '2024-01-01',
        nextRefillDate: '2024-02-01',
      }),
    });
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Manage Subscription')).toBeDefined();
    });
  });

  describe('Manage Subscription from a restricted region', () => {
    const billing = { tier: 'hobbyist', stripeCustomerId: 'cus_123', billingCycleStart: '2024-01-01', nextRefillDate: '2024-02-01' };
    const mockFetch = (portal: Array<{ ok: boolean; status: number; json?: () => Promise<unknown> }>) => {
      const queue = [...portal];
      global.fetch = vi.fn((input: RequestInfo | URL) =>
        String(input).startsWith('/api/billing/portal')
          ? Promise.resolve(queue.shift())
          : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(billing) }),
      ) as unknown as typeof fetch;
    };

    it('retries with flow=cancel on a 451 and tells the user only cancelling is available', async () => {
      setupUserStore('hobbyist');
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      mockFetch([
        { ok: false, status: 451 },
        { ok: true, status: 200, json: () => Promise.resolve({ url: 'https://billing.stripe.com/p/session' }) },
      ]);
      render(<BillingTab />);
      const button = await screen.findByText('Manage Subscription');
      button.click();
      await waitFor(() => expect(open).toHaveBeenCalledWith('https://billing.stripe.com/p/session', '_blank'));
      const urls = vi.mocked(global.fetch).mock.calls.map((c) => String(c[0]));
      expect(urls).toContain('/api/billing/portal');
      expect(urls).toContain('/api/billing/portal?flow=cancel');
      expect((await screen.findByRole('status')).textContent).toContain('only cancel');
      open.mockRestore();
    });

    it('shows an error when even the cancel flow is refused', async () => {
      setupUserStore('hobbyist');
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      mockFetch([{ ok: false, status: 451 }, { ok: false, status: 451 }]);
      render(<BillingTab />);
      (await screen.findByText('Manage Subscription')).click();
      expect((await screen.findByRole('alert')).textContent).toContain('not available in your region');
      expect(open).not.toHaveBeenCalled();
      open.mockRestore();
    });
  });

  it('shows upgrade message for starter tier', async () => {
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Upgrade to unlock more features')).toBeDefined();
    });
  });

  it('shows Token Usage section for paid tiers', async () => {
    setupUserStore('creator', { total: 5000, monthlyRemaining: 4200, monthlyTotal: 5000, addon: 0 });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        tier: 'creator',
        stripeCustomerId: 'cus_456',
        billingCycleStart: '2024-01-01',
        nextRefillDate: null,
      }),
    });
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Token Usage')).toBeDefined();
    });
  });

  it('shows monthly token balance for paid tiers', async () => {
    setupUserStore('creator', { total: 5000, monthlyRemaining: 4200, monthlyTotal: 5000, addon: 0 });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tier: 'creator', stripeCustomerId: null, billingCycleStart: null, nextRefillDate: null }),
    });
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText(/Monthly tokens/)).toBeDefined();
    });
  });

  it('shows add-on tokens when addon > 0', async () => {
    setupUserStore('pro', { total: 10200, monthlyRemaining: 10000, monthlyTotal: 10000, addon: 200 });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tier: 'pro', stripeCustomerId: null, billingCycleStart: null, nextRefillDate: null }),
    });
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText(/Add-on tokens/)).toBeDefined();
    });
  });

  it('shows billing cycle start for paid tiers with billing data', async () => {
    setupUserStore('hobbyist', { total: 2000, monthlyRemaining: 1800, monthlyTotal: 2000, addon: 0 });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        tier: 'hobbyist',
        stripeCustomerId: 'cus_123',
        billingCycleStart: '2024-01-01',
        nextRefillDate: '2024-02-01',
      }),
    });
    render(<BillingTab />);
    await waitFor(() => {
      expect(screen.getByText('Started:')).toBeDefined();
      expect(screen.getByText('Next renewal:')).toBeDefined();
    });
  });
});
