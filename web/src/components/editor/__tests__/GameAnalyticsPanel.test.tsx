/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@/test/utils/componentTestUtils';
import { GameAnalyticsPanel } from '../GameAnalyticsPanel';

describe('GameAnalyticsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('says that sessions are not recorded, and shows no zeros, when it gets none', () => {
    const { container } = render(<GameAnalyticsPanel />);
    expect(screen.getByRole('note').textContent).toContain('not recorded yet');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/analytics');
    expect(container.textContent).not.toMatch(/\b0(s|%)?/);
  });

  it('renders with empty sessions array', () => {
    const { container } = render(<GameAnalyticsPanel sessions={[]} />);
    expect(container.firstChild).not.toBeNull();
  });
});
