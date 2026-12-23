import { StrictMode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _forgetProjectStartsInMemory, readProjectStart, stashProjectStart,
} from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingAttemptStore } from '@/stores/onboardingAttemptStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useUserStore } from '@/stores/userStore';
import { useProjectStart } from '../useProjectStart';

const TEXT = 'a space platformer with lasers';
const openQuickStart = vi.fn();
const fetchBalance = vi.fn(async () => {});

const profile = (spendableTokens: number) => {
  useUserStore.setState({ tier: 'starter', spendableTokens, activeFeatures: null, profileLoaded: true, createdAt: '2026-12-01T00:00:00Z' });
};
const start = () => renderHook(() => useProjectStart(openQuickStart), { wrapper: StrictMode });
/** What a reload leaves. */
const reload = () => { cleanup(); _forgetProjectStartsInMemory(); };

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  _forgetProjectStartsInMemory();
  useUserStore.setState({ tier: 'starter', spendableTokens: 0, activeFeatures: null, profileLoaded: false, createdAt: null, tokenBalance: null, fetchBalance });
  useEditorStore.setState({ projectId: 'p1', orchestratorStatus: 'idle' });
  useOnboardingAttemptStore.getState().endAttempt();
});
afterEach(cleanup);

describe('useProjectStart with a description (#10149)', () => {
  it('waits for the profile, holds back the welcome dialog meanwhile, and opens once', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    const { result } = start();
    expect(result.current).toMatchObject({ holdsWelcome: true, idea: null });
    expect(openQuickStart).not.toHaveBeenCalled();

    act(() => profile(50));
    await waitFor(() => expect(openQuickStart).toHaveBeenCalled());
    expect(openQuickStart).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ holdsWelcome: true, idea: { text: TEXT, agreed: true } });
    // The plan compares its cost with this.
    expect(fetchBalance).toHaveBeenCalled();
    expect(useOnboardingStore.getState().onboardingPath).toBe('ai');
    expect(useOnboardingAttemptStore.getState().pending).toBe(true);
  });

  it('opens once when everything is known from the start', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useUserStore.setState({ tokenBalance: { monthlyRemaining: 50, monthlyTotal: 50, addon: 0, total: 50, nextRefillDate: null } });
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalled());
    expect(openQuickStart).toHaveBeenCalledTimes(1);
    expect(readProjectStart('p1')?.tries).toBe(1);
  });

  it('gives the text back after a reload, and does not plan again by itself', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    reload();
    const { result } = start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(2));
    expect(result.current.idea).toMatchObject({ text: TEXT, agreed: false, note: expect.stringContaining('reloaded') });
  });

  it('does not plan for an account whose tokens are gone, and keeps the text', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(0);
    const { result } = start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    expect(result.current.idea).toEqual({ text: TEXT, agreed: false });
  });

  it('leaves it to the server when the profile could not be loaded', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    useUserStore.setState({ profileLoaded: true });
    const { result } = start();
    await waitFor(() => expect(result.current.idea).toEqual({ text: TEXT, agreed: true }));
  });

  it('is over when the dialog is closed', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => result.current.forgetIdea());
    expect(result.current).toMatchObject({ holdsWelcome: false, idea: null });
    reload();
    expect(readProjectStart('p1')).toBeNull();
  });

  it('is over for a reload when the game is being built', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => { useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' }); });
    expect(readProjectStart('p1')).not.toBeNull();
    act(() => { useEditorStore.setState({ orchestratorStatus: 'executing' }); });
    expect(readProjectStart('p1')).toBeNull();
  });

  it('stops what still runs for the project that was open before', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' });
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    expect(useEditorStore.getState().orchestratorStatus).toBe('cancelled');
  });

  it('does nothing for a project that has none, or for another project', () => {
    stashProjectStart('p2', { kind: 'description', text: TEXT });
    profile(50);
    expect(start().result.current).toMatchObject({ holdsWelcome: false, idea: null });
    expect(openQuickStart).not.toHaveBeenCalled();
  });
});
