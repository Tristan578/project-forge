/**
 * Cutscene MCP handlers.
 * Implements: generate_cutscene, play_cutscene, stop_cutscene,
 *             list_cutscenes, delete_cutscene
 */

import { z } from 'zod';
import { useEditorStore } from '@/stores/editorStore';
import type { ToolCallContext, ToolHandler } from './types';
import { parseArgs } from './types';
import type { CutscenePlayer } from '@/lib/cutscene/player';
import { lookupOwn, hasOwnKey } from '@/lib/utils/ownLookup';

// Module-level reference to the active player so stop_cutscene can reach it.
let activePlayer: CutscenePlayer | null = null;

/** From a Stop that was sent here until the engine reports it. */
let isStopping = false;

function stopEngine(ctx: ToolCallContext): void {
  ctx.dispatchCommand('stop', {});
  if (isStopping || useEditorStore.getState().engineMode === 'edit') return;
  isStopping = true;
  const unsubscribe = useEditorStore.subscribe(({ engineMode }) => {
    if (engineMode !== 'edit') return;
    isStopping = false;
    unsubscribe();
  });
}

export const cutsceneHandlers: Record<string, ToolHandler> = {
  generate_cutscene: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        prompt: z.string().min(1),
        duration: z.number().positive().max(60).optional(),
      }),
      args,
    );
    if (p.error) return p.error;

    const { generateCutscene } = await import('@/lib/ai/cutsceneGenerator');
    const { useCutsceneStore } = await import('@/stores/cutsceneStore');

    // Build entity refs from the current scene graph nodes (not the graph object itself)
    const nodes = ctx.store.sceneGraph?.nodes ?? {};
    const sceneEntities = Object.entries(nodes).map(
      ([id, node]) => ({
        id,
        name: (node as { name?: string }).name ?? id,
        type: (node as { entityType?: string }).entityType ?? 'unknown',
      }),
    );

    try {
      const cutscene = await generateCutscene({
        prompt: p.data.prompt,
        sceneEntities,
        duration: p.data.duration,
      });

      useCutsceneStore.getState().addCutscene(cutscene);

      return {
        success: true,
        result: {
          cutsceneId: cutscene.id,
          name: cutscene.name,
          duration: cutscene.duration,
          trackCount: cutscene.tracks.length,
          message: `Generated cutscene "${cutscene.name}" (${cutscene.duration}s, ${cutscene.tracks.length} tracks)`,
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to generate cutscene',
      };
    }
  },

  play_cutscene: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        cutsceneId: z.string().min(1),
      }),
      args,
    );
    if (p.error) return p.error;

    const { useCutsceneStore } = await import('@/stores/cutsceneStore');
    const { CutscenePlayer } = await import('@/lib/cutscene/player');
    const { createCutsceneDispatcher, createPlaybackGate } = await import('@/lib/cutscene/dispatch');

    // `lookupOwn`, not a bare index: `z.string().min(1)` accepts `__proto__`, and
    // a bare read would hand back the truthy `Object.prototype`. That walks past
    // this guard, dispatches `play` below, and only then throws inside
    // `player.load` on `cutscene.tracks` — leaving the engine in Play mode with
    // no player to stop it, after this handler has already stopped whatever was
    // legitimately running.
    const cutscene = lookupOwn(useCutsceneStore.getState().cutscenes, p.data.cutsceneId);
    if (!cutscene) {
      return { success: false, error: `Cutscene "${p.data.cutsceneId}" not found` };
    }

    // Enter play mode before starting the cutscene
    ctx.dispatchCommand('play', {});

    // Stop any existing player before starting a new one.
    // Clear the reference BEFORE calling stop() so the onStop callback sees
    // activePlayer = null and skips its own 'stop' dispatch — we already
    // handled transition here and do not want a stale 'stop' after the new
    // play command.
    if (activePlayer) {
      const prev = activePlayer;
      activePlayer = null;
      prev.stop();
    }

    const gate = createPlaybackGate(ctx.dispatchCommand, useEditorStore, isStopping);
    const player = new CutscenePlayer({
      // Not ctx.dispatchCommand directly: a dialogue keyframe emits a command the
      // engine does not know, and an engine rejection logs for a developer but
      // plays nothing for the viewer. See lib/cutscene/dispatch.ts.
      dispatchCommand: createCutsceneDispatcher(gate.dispatch),
      onComplete: () => {
        gate.close();
        activePlayer = null;
        useCutsceneStore.getState().setActiveCutscene(null);
        stopEngine(ctx);
      },
      onStop: () => {
        // Only dispatch 'stop' when a cutscene was actually playing.
        // load() calls stop() internally to reset state — at that point activePlayer
        // is still null (set after load returns), so we must not fire 'stop'
        // prematurely and cancel the play command that was just dispatched.
        // Also skip if stop_cutscene already cleared activePlayer and dispatched 'stop'.
        const wasPlaying = activePlayer !== null;
        gate.close();
        activePlayer = null;
        useCutsceneStore.getState().setActiveCutscene(null);
        if (wasPlaying) {
          stopEngine(ctx);
        }
      },
    });

    // load() calls this.stop() internally (resets state), which fires onStop.
    // Both activePlayer and activeCutsceneId MUST be set AFTER load finishes.
    player.load(cutscene);
    activePlayer = player;
    useCutsceneStore.getState().setActiveCutscene(p.data.cutsceneId);
    player.play();

    return {
      success: true,
      result: {
        message: `Playing cutscene "${cutscene.name}"`,
        duration: cutscene.duration,
      },
    };
  },

  stop_cutscene: async (_args, ctx) => {
    const { useCutsceneStore } = await import('@/stores/cutsceneStore');
    const state = useCutsceneStore.getState();

    if (state.playbackState === 'idle' || state.playbackState === 'stopped') {
      return { success: false, error: 'No cutscene is currently playing' };
    }

    // Stop the active player's rAF loop if one exists.
    // Clear the reference BEFORE calling stop() so the onStop callback sees
    // activePlayer = null and skips its own 'stop' dispatch — we dispatch it
    // directly below to ensure the caller's engine context receives the cleanup.
    if (activePlayer) {
      const player = activePlayer;
      activePlayer = null;
      player.stop();
    }

    state.setActiveCutscene(null);
    state.setPlaybackState('stopped');
    state.setPlaybackTime(0);
    stopEngine(ctx);

    return { success: true, result: { message: 'Cutscene stopped' } };
  },

  list_cutscenes: async (_args, _ctx) => {
    const { useCutsceneStore } = await import('@/stores/cutsceneStore');
    const cutscenes = Object.values(useCutsceneStore.getState().cutscenes).map((c) => ({
      id: c.id,
      name: c.name,
      duration: c.duration,
      trackCount: c.tracks.length,
    }));

    return {
      success: true,
      result: {
        cutscenes,
        count: cutscenes.length,
      },
    };
  },

  delete_cutscene: async (args, ctx) => {
    const p = parseArgs(
      z.object({
        cutsceneId: z.string().min(1),
      }),
      args,
    );
    if (p.error) return p.error;

    const { useCutsceneStore } = await import('@/stores/cutsceneStore');
    const state = useCutsceneStore.getState();

    // Membership, not the value — see the note in `play_cutscene`. A bare
    // `state.cutscenes['__proto__']` is truthy, so this guard would pass and
    // `deleteCutscene` would go on to delete a key that was never there.
    if (!hasOwnKey(state.cutscenes, p.data.cutsceneId)) {
      return { success: false, error: `Cutscene "${p.data.cutsceneId}" not found` };
    }

    // Stop the active player if the deleted cutscene is currently playing.
    // Must dispatch 'stop' to the engine explicitly — same pattern as
    // stop_cutscene. Setting activePlayer = null before player.stop() prevents
    // the onStop callback from double-dispatching, so we dispatch here.
    if (activePlayer && state.activeCutsceneId === p.data.cutsceneId) {
      const player = activePlayer;
      activePlayer = null;
      player.stop();
      state.setActiveCutscene(null);
      stopEngine(ctx);
    }

    state.deleteCutscene(p.data.cutsceneId);

    return {
      success: true,
      result: { message: `Deleted cutscene "${p.data.cutsceneId}"` },
    };
  },
};
