import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/stores/editorStore', () => ({ useEditorStore: { getState: vi.fn(() => ({})) } }));
vi.mock('@/lib/assets/projectAssets', () => ({ modelUnusable: vi.fn() }));
vi.mock('@/lib/toast', () => ({ dismissToast: vi.fn(), showLoading: vi.fn(), showPersistentError: vi.fn(), showInfo: vi.fn() }));

import { modelUnusable } from '@/lib/assets/projectAssets';
import { dismissToast, showInfo, showLoading, showPersistentError } from '@/lib/toast';
import { handleMaterialEvent } from '../materialEvents';
import { createMockSetGet } from './eventTestUtils';

const send = (type: string, data: Record<string, unknown>) => {
  const { set, get } = createMockSetGet();
  return handleMaterialEvent(type, data, set, get);
};

describe('what the engine finds out after an import was accepted', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps a notice up for a model that cannot be shown, one for each model', () => {
    const failed = { assetId: 'a1', name: 'chair.glb', reason: 'a part of it could not be read' };
    expect(send('MODEL_LOAD_FAILED', failed)).toBe(true);
    expect(showPersistentError).toHaveBeenCalledExactlyOnceWith(
      'The model "chair.glb" cannot be shown: a part of it could not be read. Its empty object stays in the scene until you delete it.',
      { id: 'model-load-failed:chair.glb' },
    );
    expect(modelUnusable).toHaveBeenCalledExactlyOnceWith('a1', failed.reason, 'chair.glb');
  });

  // #10682: the page stands still while a model is decoded.
  it('says how many models are left, in one place, until there are none', () => {
    for (const [left, text] of [[3, 'Loading 3 models.'], [1, 'Loading 1 model.']] as const) {
      expect(send('MODELS_LOADING', { left })).toBe(true);
      expect(showLoading).toHaveBeenLastCalledWith(expect.stringContaining(text), { id: 'models-loading' });
    }
    expect(dismissToast).not.toHaveBeenCalled();
    expect(send('MODELS_LOADING', { left: 0 })).toBe(true);
    expect(dismissToast).toHaveBeenCalledExactlyOnceWith('models-loading');
    expect(showLoading).toHaveBeenCalledTimes(2);
  });

  it('says that cameras were left out', () => {
    expect(send('MODEL_CAMERAS_LEFT_OUT', { name: 'room.glb' })).toBe(true);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('cameras in "room.glb" were left out'));
  });

  it('says that a sheet was not cut into frames', () => {
    expect(send('SPRITE_SHEET_LEFT_WHOLE', { name: 'Hero' })).toBe(true);
    expect(showPersistentError).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/"Hero".*fewer rows and columns/), { id: 'sprite-sheet-left-whole:Hero' },
    );
  });

  // The bridge runs in a browser only, so its source stands in for it.
  it.each([
    ['emit_model_load_failed', 'MODEL_LOAD_FAILED', ['assetId', 'name', 'reason']],
    ['emit_models_loading', 'MODELS_LOADING', ['left']],
    ['emit_model_cameras_left_out', 'MODEL_CAMERAS_LEFT_OUT', ['name']],
    ['emit_sprite_sheet_left_whole', 'SPRITE_SHEET_LEFT_WHOLE', ['name']],
  ])('%s sends what is read here', (emitter, event, keys) => {
    const source = readFileSync(join(__dirname, '../../../../../engine/src/bridge/events.rs'), 'utf8');
    const body = source.split(`pub fn ${emitter}(`)[1]?.split(/\r?\n\}/)[0] ?? '';
    expect(body).toMatch(new RegExp(`^ +emit_event\\("${event}"`, 'm'));
    for (const key of keys) expect(body).toContain(`"${key}":`);
  });
});
