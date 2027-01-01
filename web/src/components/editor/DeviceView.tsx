'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { DEVICES, type Device } from '@/lib/gameUi/devices';

/** Around a device, so that one sees where it ends. */
const MARGIN = 12;

interface DeviceFrameProps {
  /** `null` fills the area, as without a frame. */
  device: Device | null;
  children: ReactNode;
}

/**
 * Holds the canvas and what is drawn over it, at the size of a device. Where there is less
 * room it is only drawn smaller: the game and its menus still measure the size of the device,
 * and so scale as they do there.
 */
export function DeviceFrame({ device, children }: DeviceFrameProps) {
  const area = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (!device || !area.current) return;
    const element = area.current;
    const fit = () => setScale(Math.min(1, Math.max(0.1, Math.min(
      (element.clientWidth - 2 * MARGIN) / device.width, (element.clientHeight - 2 * MARGIN) / device.height,
    ))));
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [device]);

  // The same elements with and without a device: a canvas that is made again loses the engine.
  return (
    <div ref={area} className="absolute inset-0">
      <div
        data-testid="device-frame"
        data-device={device?.id}
        className={device ? 'absolute left-1/2 top-1/2 overflow-hidden outline outline-1 outline-zinc-500' : 'absolute inset-0'}
        style={device ? { width: device.width, height: device.height, transform: `translate(-50%, -50%) scale(${scale})` } : undefined}
      >
        {children}
        {device && (
          // What the shadow covers is not safe: a notch, a rounded corner or the bar of the system.
          <div data-testid="safe-area" className="pointer-events-none absolute shadow-[0_0_0_100px_rgba(239,68,68,0.25)]" style={{ ...device.insets }} />
        )}
      </div>
    </div>
  );
}

interface DevicePickerProps {
  device: Device | null;
  onChange: (device: Device | null) => void;
}

/** Chooses the size at which menus and the game are shown. */
export function DevicePicker({ device, onChange }: DevicePickerProps) {
  const id = useId();
  return (
    <div className="flex items-center gap-1 rounded bg-zinc-900/80 px-2 py-1 text-xs text-zinc-300">
      <label htmlFor={id}>Show as</label>
      <select
        id={id}
        value={device?.id ?? ''}
        onChange={(event) => onChange(DEVICES.find((each) => each.id === event.target.value) ?? null)}
        className="rounded border border-zinc-700 bg-zinc-800 px-1 py-0.5 text-xs text-zinc-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-500"
      >
        <option value="">This window</option>
        {DEVICES.map(({ id: value, name }) => <option key={value} value={value}>{name}</option>)}
      </select>
    </div>
  );
}
