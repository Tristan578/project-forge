/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@/test/utils/componentTestUtils';
import { GameAnalyticsPanel } from '../GameAnalyticsPanel';
import type { PlayerSession } from '@/lib/analytics/gameAnalytics';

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
    const link = screen.getByRole('link', { name: /published game play counts.*new tab/i });
    expect(link).toHaveAttribute('href', '/dashboard/analytics');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('button', { name: 'Export analytics as CSV' })).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\b0(s|%)?/);
  });

  it('shows an actual zero count, but undefined rates and durations, for a recorded empty dataset', () => {
    render(<GameAnalyticsPanel sessions={[]} />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByText('Sessions').nextElementSibling).toHaveTextContent(/^0$/);
    expect(screen.getByText('Avg Duration').nextElementSibling).toHaveTextContent('Not available');
    expect(screen.getByText('Completion').nextElementSibling).toHaveTextContent('Not available');
    expect(screen.getByRole('button', { name: 'Export analytics as CSV' })).toBeDisabled();
    expect(screen.getByText('No sessions recorded yet.')).toBeInTheDocument();
  });

  it('shows calculated metrics for supplied sessions, then returns to unavailable when data is omitted', () => {
    const sessions: PlayerSession[] = [
      { sessionId: 'fixture-1', startTime: 0, duration: 20_000, events: [{ type: 'LEVEL_COMPLETE', timestamp: 20_000 }] },
      { sessionId: 'fixture-2', startTime: 0, duration: 40_000, events: [] },
    ];
    const { rerender } = render(<GameAnalyticsPanel sessions={sessions} />);
    expect(screen.getByText('Sessions').nextElementSibling).toHaveTextContent(/^2$/);
    expect(screen.getByText('Avg Duration').nextElementSibling).toHaveTextContent(/^30s$/);
    expect(screen.getByText('Completion').nextElementSibling).toHaveTextContent(/^50%$/);
    expect(screen.getByRole('button', { name: 'Export analytics as CSV' })).toBeEnabled();
    rerender(<GameAnalyticsPanel />);
    expect(screen.getByRole('note')).toHaveTextContent('not recorded yet');
    expect(screen.queryByText('Avg Duration')).not.toBeInTheDocument();
  });
});
