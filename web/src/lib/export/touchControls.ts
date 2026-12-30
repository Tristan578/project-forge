/** The presets of the Mobile Controls in the scene settings. */

export interface VirtualJoystickConfig {
  position: 'bottom-left' | 'bottom-right';
  size: number; // pixels (default 120)
  deadZone: number; // 0-1 (default 0.15)
  opacity: number; // 0-1 (default 0.6)
  mode: 'fixed' | 'floating'; // fixed: always visible, floating: appears on touch
  actions: {
    horizontal: string; // input action name e.g. 'move_right'
    vertical: string | null; // input action name e.g. 'move_forward', null for horizontal-only
  };
}

export interface VirtualButtonConfig {
  id: string;
  action: string; // existing input action name (e.g., 'jump')
  position: { x: number; y: number }; // percent-based (0-100)
  size: number; // pixels (default 60)
  icon: string; // icon label text (e.g. '↑', '⊕', '↻')
  label?: string;
  opacity: number; // 0-1 (default 0.6)
}

export interface MobileTouchConfig {
  enabled: boolean;
  autoDetect: boolean;
  preset: string; // 'platformer' | 'fps' | 'topdown' | 'racing' | 'puzzle' | 'custom'
  joystick: VirtualJoystickConfig | null;
  lookJoystick?: VirtualJoystickConfig | null;
  buttons: VirtualButtonConfig[];
  preferredOrientation: 'any' | 'landscape' | 'portrait';
  autoReduceQuality: boolean;
}

/**
 * Get default touch preset based on input preset name
 */
export function getDefaultTouchPreset(inputPreset: string): MobileTouchConfig {
  const baseConfig = {
    enabled: true,
    autoDetect: true,
    preferredOrientation: 'any' as const,
    autoReduceQuality: true,
  };

  switch (inputPreset.toLowerCase()) {
    case 'fps':
      return {
        ...baseConfig,
        preset: 'fps',
        joystick: {
          position: 'bottom-left',
          size: 100,
          deadZone: 0.15,
          opacity: 0.6,
          mode: 'fixed',
          actions: { horizontal: 'move_right', vertical: 'move_forward' },
        },
        lookJoystick: {
          position: 'bottom-right',
          size: 100,
          deadZone: 0.15,
          opacity: 0.6,
          mode: 'fixed',
          actions: { horizontal: 'look_right', vertical: 'look_up' },
        },
        buttons: [
          {
            id: 'shoot',
            action: 'shoot',
            position: { x: 50, y: 70 },
            size: 70,
            icon: '⊕',
            opacity: 0.6,
          },
        ],
      };

    case 'topdown':
      return {
        ...baseConfig,
        preset: 'topdown',
        joystick: {
          position: 'bottom-left',
          size: 110,
          deadZone: 0.15,
          opacity: 0.6,
          mode: 'floating',
          actions: { horizontal: 'move_right', vertical: 'move_forward' },
        },
        buttons: [
          {
            id: 'interact',
            action: 'interact',
            position: { x: 85, y: 75 },
            size: 70,
            icon: '✋',
            opacity: 0.6,
          },
        ],
      };

    case 'racing':
      return {
        ...baseConfig,
        preset: 'racing',
        joystick: {
          position: 'bottom-left',
          size: 100,
          deadZone: 0.15,
          opacity: 0.6,
          mode: 'fixed',
          actions: { horizontal: 'steer', vertical: null },
        },
        buttons: [
          {
            id: 'gas',
            action: 'gas',
            position: { x: 85, y: 80 },
            size: 70,
            icon: '▲',
            opacity: 0.6,
          },
          {
            id: 'brake',
            action: 'brake',
            position: { x: 85, y: 60 },
            size: 60,
            icon: '▼',
            opacity: 0.6,
          },
        ],
      };

    case 'puzzle':
      return {
        ...baseConfig,
        preset: 'puzzle',
        joystick: null,
        buttons: [
          {
            id: 'interact',
            action: 'interact',
            position: { x: 50, y: 85 },
            size: 60,
            icon: '✋',
            opacity: 0.6,
          },
        ],
      };

    case 'platformer':
    default:
      return {
        ...baseConfig,
        preset: 'platformer',
        joystick: {
          position: 'bottom-left',
          size: 120,
          deadZone: 0.15,
          opacity: 0.6,
          mode: 'floating',
          actions: { horizontal: 'move_right', vertical: 'move_forward' },
        },
        buttons: [
          {
            id: 'jump',
            action: 'jump',
            position: { x: 85, y: 75 },
            size: 80,
            icon: '↑',
            opacity: 0.6,
          },
        ],
      };
  }
}
