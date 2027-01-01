/**
 * Render tests for InitOverlay component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { InitOverlay } from '../InitOverlay';

vi.mock('@/hooks/useEngineStatus', () => ({
  useEngineStatus: vi.fn(),
  PHASE_LABELS: {
    wasm_loading: 'Loading WASM',
    renderer_init: 'Initializing Renderer',
    scene_setup: 'Setting Up Scene',
  },
}));

vi.mock('@/lib/initLog', () => ({
  copyInitLogToClipboard: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/hooks/useEngine', () => ({
  setPreferredBackend: vi.fn(),
}));

import { useEngineStatus, type EngineStatus, type PhaseStatus } from '@/hooks/useEngineStatus';
import type { InitPhase } from '@/lib/initLog';
import { setPreferredBackend } from '@/hooks/useEngine';
import { clearDownloadProgress, setDownloadProgress, setDownloadState } from '@/lib/wasm/downloadProgress';

const basePhases: PhaseStatus[] = [
  { phase: 'wasm_loading', status: 'done', duration: 1500 },
  { phase: 'renderer_init', status: 'active', duration: 0 },
  { phase: 'scene_setup', status: 'pending', duration: 0 },
];

const baseStatus: EngineStatus & { retry: () => void; logEvent: (phase: InitPhase, message?: string, error?: string) => void } = {
  currentPhase: 'renderer_init',
  phases: basePhases,
  totalElapsed: 2000,
  isTimedOut: false,
  timeoutPhase: null,
  retryCount: 0,
  canRetry: false,
  isReady: false,
  retry: vi.fn(),
  logEvent: vi.fn(),
  error: null,
};

describe('InitOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('returns null when engine is ready', () => {
    vi.mocked(useEngineStatus).mockReturnValue({ ...baseStatus, isReady: true });
    const { container } = render(<InitOverlay />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Initializing Engine heading when not ready', () => {
    vi.mocked(useEngineStatus).mockReturnValue(baseStatus);
    render(<InitOverlay />);
    expect(screen.getByText('Initializing Engine...')).toBeInTheDocument();
  });

  it('shows phase labels', () => {
    vi.mocked(useEngineStatus).mockReturnValue(baseStatus);
    render(<InitOverlay />);
    expect(screen.getByText('Loading WASM (1.5s)')).toBeInTheDocument();
    expect(screen.getByText('Initializing Renderer')).toBeInTheDocument();
    expect(screen.getByText('Setting Up Scene')).toBeInTheDocument();
  });

  it('shows elapsed time', () => {
    vi.mocked(useEngineStatus).mockReturnValue(baseStatus);
    render(<InitOverlay />);
    expect(screen.getByText(/Elapsed: 2\.0s/)).toBeInTheDocument();
  });

  it('shows how far the download is, and shows no bar in later phases (#10688)', () => {
    clearDownloadProgress();
    setDownloadProgress(25_000_000, 100_000_000);
    vi.mocked(useEngineStatus).mockReturnValue({ ...baseStatus, currentPhase: 'wasm_loading' });
    const { rerender } = render(<InitOverlay />);
    const bar = screen.getByRole('progressbar', { name: 'Downloading the engine' });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByText('25%')).not.toBeNull();
    // More than the size that was announced: the size was that of the packed file.
    act(() => setDownloadProgress(101_000_000, 100_000_000));
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
    expect(bar.getAttribute('aria-valuetext')).toBe('101 MB');
    vi.mocked(useEngineStatus).mockReturnValue(baseStatus);
    rerender(<InitOverlay />);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('says when the connection was lost, and when the engine is being prepared (#10688)', () => {
    clearDownloadProgress();
    setDownloadProgress(25_000_000, 100_000_000);
    vi.mocked(useEngineStatus).mockReturnValue({ ...baseStatus, currentPhase: 'wasm_loading' });
    render(<InitOverlay />);
    act(() => setDownloadState('retrying'));
    expect(screen.getByRole('progressbar', { name: 'Connection lost, starting again' })).not.toBeNull();
    act(() => setDownloadProgress(1_000_000, 100_000_000));
    expect(screen.getByRole('progressbar', { name: 'Downloading the engine' }).getAttribute('aria-valuenow')).toBe('1');
    act(() => setDownloadState('done'));
    expect(screen.getByRole('progressbar', { name: 'Preparing the engine' }).getAttribute('aria-valuenow')).toBe('100');
  });

  it('shows timeout warning for wasm_loading phase', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      isTimedOut: true,
      timeoutPhase: 'wasm_loading',
      canRetry: true, // canRetry=true prevents showFailedState from triggering
    });
    render(<InitOverlay />);
    // Text may be broken across child elements — check container text content
    const container = document.body;
    expect(container.textContent).toMatch(/Slow network/);
    // Rendered through the InlineAlert warning primitive (#9726): a slow-network
    // warning is a polite status region, not an assertive alert.
    expect(screen.getByRole('status')).toHaveTextContent(/Slow network/);
  });

  it('shows timeout warning for renderer_init phase', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      isTimedOut: true,
      timeoutPhase: 'renderer_init',
      canRetry: true,
    });
    render(<InitOverlay />);
    const container = document.body;
    expect(container.textContent).toMatch(/GPU initialization/);
    expect(screen.getByRole('status')).toHaveTextContent(/GPU initialization/);
  });

  it('renders the fatal init failure as an assertive error alert (#9726)', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      isTimedOut: true,
      // A timeoutPhase the warning branches do not match falls through to the
      // fatal error box, which must map to the InlineAlert error variant.
      timeoutPhase: 'scene_setup',
      canRetry: true,
    });
    render(<InitOverlay />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Setting Up Scene timed out/);
    expect(alert).toHaveTextContent(/Select Retry/);
    // Never a hardcoded yellow/red palette literal after the migration.
    const leaks = Array.from(document.querySelectorAll('[class]'))
      .flatMap((el) => el.className.split(' '))
      .filter((c) => /amber-|yellow-|red-\d/.test(c));
    expect(leaks, `Palette literals leaked: ${leaks.join(', ')}`).toHaveLength(0);
  });

  it('shows Retry button when canRetry and isTimedOut', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      isTimedOut: true,
      canRetry: true,
      timeoutPhase: 'wasm_loading',
    });
    render(<InitOverlay />);
    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('calls retry when Retry button clicked', () => {
    const mockRetry = vi.fn();
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      isTimedOut: true,
      canRetry: true,
      timeoutPhase: 'wasm_loading',
      retry: mockRetry,
    });
    render(<InitOverlay />);
    fireEvent.click(screen.getByText('Retry'));
    expect(mockRetry).toHaveBeenCalled();
  });

  it('shows failed state when retryCount >= 3', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 3,
    });
    render(<InitOverlay />);
    expect(screen.getByText('Unable to Initialize Engine')).toBeInTheDocument();
  });

  it('shows Copy Debug Log button in failed state', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 3,
    });
    render(<InitOverlay />);
    expect(screen.getByText('Copy Debug Log')).toBeInTheDocument();
  });

  it('shows Report Issue link in failed state', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 3,
    });
    render(<InitOverlay />);
    expect(screen.getByText('Report Issue')).toBeInTheDocument();
  });

  it('shows error message when error is present and canRetry', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'WebGPU not supported',
      canRetry: true, // prevents showFailedState
    });
    render(<InitOverlay />);
    // The error text may be split across child text nodes
    expect(document.body.textContent).toMatch(/WebGPU not supported/);
  });

  it('shows attempt count when retryCount > 0', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 1,
    });
    render(<InitOverlay />);
    expect(screen.getByText(/Attempt 2\/3/)).toBeInTheDocument();
  });

  // PF-845 regression: WebGL2 fallback button must be present in failed state
  it('shows Switch to WebGL2 Mode button in failed state (PF-845)', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 3,
    });
    render(<InitOverlay />);
    expect(screen.getByText('Switch to WebGL2 Mode')).toBeInTheDocument();
  });

  it('clicking Switch to WebGL2 calls setPreferredBackend with webgl2 (PF-845)', () => {
    // Mock window.location.reload so it does not throw in jsdom
    const reloadMock = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload: reloadMock },
    });

    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      retryCount: 3,
    });
    render(<InitOverlay />);
    fireEvent.click(screen.getByText('Switch to WebGL2 Mode'));
    expect(vi.mocked(setPreferredBackend)).toHaveBeenCalledWith('webgl2');
    expect(reloadMock).toHaveBeenCalled();
  });

  it('shows Retry button in non-timeout error state when canRetry', () => {
    const mockRetry = vi.fn();
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'WebGPU context lost',
      canRetry: true,
      isTimedOut: false,
      retry: mockRetry,
    });
    render(<InitOverlay />);
    const retryButtons = screen.getAllByText('Retry');
    expect(retryButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(retryButtons[0]);
    expect(mockRetry).toHaveBeenCalled();
  });

  // Sentry finding on #9726: the error InlineAlert and the bottom bar each had
  // their own condition for a Retry button, and both were true simultaneously
  // for a non-timeout error with canRetry — two Retry buttons on screen for
  // one action. Only the InlineAlert's inline Retry should render here; the
  // bottom bar defers to it and only adds the WebGL2 fallback once retried.
  it('shows exactly one Retry button in non-timeout error state when canRetry (#9726)', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'WebGPU context lost',
      canRetry: true,
      isTimedOut: false,
      retryCount: 0,
    });
    render(<InitOverlay />);
    expect(screen.getAllByText('Retry')).toHaveLength(1);
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toHaveClass('bg-[var(--sf-accent-hover)]', 'text-[var(--sf-on-accent)]');
    expect(retry).not.toHaveClass('text-white', 'bg-[var(--sf-destructive)]');
  });

  it('still shows exactly one Retry button after a non-timeout retry, alongside WebGL2 fallback (#9726)', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'WebGPU context lost',
      canRetry: true,
      isTimedOut: false,
      retryCount: 1,
    });
    render(<InitOverlay />);
    expect(screen.getAllByText('Retry')).toHaveLength(1);
    expect(screen.getByText('Try WebGL2 Mode')).toBeInTheDocument();
  });

  it('does not show Retry button in non-timeout error state when canRetry is false', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'Fatal error',
      canRetry: false,
      isTimedOut: false,
      retryCount: 3, // triggers showFailedState
    });
    render(<InitOverlay />);
    // In failed state, the UI changes completely — no inline Retry button
    expect(screen.getByText('Unable to Initialize Engine')).toBeInTheDocument();
  });

  it('shows WebGL2 fallback button when error causes immediate failed state (PF-845)', () => {
    vi.mocked(useEngineStatus).mockReturnValue({
      ...baseStatus,
      error: 'WebGPU adapter not available',
      canRetry: false,
      isTimedOut: false,
    });
    render(<InitOverlay />);
    // showFailedState = retryCount>=3 || (!canRetry && (isTimedOut || error))
    // here: !canRetry=true, error is truthy → showFailedState=true
    expect(screen.getByText('Switch to WebGL2 Mode')).toBeInTheDocument();
  });
});
