import { describe, it, expect } from 'vitest';
import { getDefaultTouchPreset } from '../touchControls';

describe('getDefaultTouchPreset', () => {
  it('should return platformer preset by default', () => {
    const config = getDefaultTouchPreset('platformer');
    expect(config.preset).toBe('platformer');
    expect(config.enabled).toBe(true);
    expect(config.autoDetect).toBe(true);
    expect(config.joystick).not.toBeNull();
    expect(config.joystick!.mode).toBe('floating');
    expect(config.joystick!.size).toBe(120);
    expect(config.buttons).toHaveLength(1);
    expect(config.buttons[0].action).toBe('jump');
  });

  it('should return platformer for unknown presets', () => {
    const config = getDefaultTouchPreset('unknown_preset');
    expect(config.preset).toBe('platformer');
  });

  it('should return fps preset with two joysticks', () => {
    const config = getDefaultTouchPreset('fps');
    expect(config.preset).toBe('fps');
    expect(config.joystick).not.toBeNull();
    expect(config.joystick!.position).toBe('bottom-left');
    expect(config.joystick!.mode).toBe('fixed');
    expect(config.lookJoystick).not.toBeNull();
    expect(config.lookJoystick!.position).toBe('bottom-right');
    expect(config.lookJoystick!.actions.horizontal).toBe('look_right');
    expect(config.buttons).toHaveLength(1);
    expect(config.buttons[0].action).toBe('shoot');
  });

  it('should return topdown preset with floating joystick', () => {
    const config = getDefaultTouchPreset('topdown');
    expect(config.preset).toBe('topdown');
    expect(config.joystick!.mode).toBe('floating');
    expect(config.buttons[0].action).toBe('interact');
  });

  it('should return racing preset with horizontal-only joystick', () => {
    const config = getDefaultTouchPreset('racing');
    expect(config.preset).toBe('racing');
    expect(config.joystick!.actions.horizontal).toBe('steer');
    expect(config.joystick!.actions.vertical).toBeNull();
    expect(config.buttons).toHaveLength(2);
    expect(config.buttons[0].action).toBe('gas');
    expect(config.buttons[1].action).toBe('brake');
  });

  it('should return puzzle preset with no joystick', () => {
    const config = getDefaultTouchPreset('puzzle');
    expect(config.preset).toBe('puzzle');
    expect(config.joystick).toBeNull();
    expect(config.buttons).toHaveLength(1);
    expect(config.buttons[0].action).toBe('interact');
  });

  it('should be case-insensitive', () => {
    const config = getDefaultTouchPreset('FPS');
    expect(config.preset).toBe('fps');
  });

  it('should always include base config fields', () => {
    for (const preset of ['platformer', 'fps', 'topdown', 'racing', 'puzzle']) {
      const config = getDefaultTouchPreset(preset);
      expect(config.enabled).toBe(true);
      expect(config.autoDetect).toBe(true);
      expect(config.autoReduceQuality).toBe(true);
      expect(config.preferredOrientation).toBe('any');
    }
  });
});
