'use client';

import { Component, lazy, useState, type ComponentType, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { captureException } from '@/lib/monitoring/sentry-client';

/** `panel` fills the place of the panel. `dialog` has no place of its own, so it is a note in the corner. */
type PartKind = 'panel' | 'dialog';

interface PartBoundaryProps {
  /** As the person knows it, for example "Audio Mixer". */
  name: string;
  kind?: PartKind;
  /** The person has not asked for it: a dialog that is closed. It fails in silence until they do. */
  isIdle?: boolean;
  /** Closes the dialog where it was opened, so that it can be opened again. Without it, "Close" only puts the note away. */
  onClose?: () => void;
  /** Before the part is drawn again. */
  onRetry?: () => void;
  children: ReactNode;
}

/**
 * Lets one part of the editor fail alone (#10789). Without it, one panel whose code cannot be
 * loaded takes the scene, the engine and unsaved work off the screen with it.
 *
 * Not for the viewport: `WasmErrorBoundary` is for what happens to the engine.
 */
export class PartBoundary extends Component<PartBoundaryProps, { hasFailed: boolean; isHidden: boolean }> {
  constructor(props: PartBoundaryProps) {
    super(props);
    this.state = { hasFailed: false, isHidden: false };
  }

  static getDerivedStateFromError() {
    return { hasFailed: true, isHidden: false };
  }

  componentDidCatch(error: Error) {
    captureException(error, { boundary: 'PartBoundary', part: this.props.name });
    console.error(`[PartBoundary] ${this.props.name} could not be shown:`, error);
  }

  private retry = () => {
    this.props.onRetry?.();
    this.setState({ hasFailed: false });
  };

  render() {
    const { name, kind = 'panel', onClose, children } = this.props;
    if (!this.state.hasFailed) return children;
    if (this.state.isHidden || this.props.isIdle) return null;
    const note = (
      <div role="alert" className="max-w-sm rounded-[var(--sf-radius-md)] border border-[var(--sf-border)] bg-[var(--sf-bg-elevated)] p-4 text-sm text-[var(--sf-text)] shadow-lg">
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle size={16} aria-hidden="true" className="shrink-0 text-[var(--sf-warning)]" />
          {name} could not be shown
        </p>
        <p className="mt-2 text-xs text-[var(--sf-text-secondary)]">
          The rest of the editor still works, and your project is still open. Check your connection and try again.
          If that does not help, there may be a newer version of SpawnForge. Save your project and reload the page to get it.
        </p>
        <div className="mt-3 flex gap-2">
          <Button size="sm" onClick={this.retry}>
            <RotateCcw size={13} aria-hidden="true" />
            Try again
          </Button>
          {kind === 'dialog' && (
            <Button size="sm" variant="ghost" onClick={onClose ?? (() => this.setState({ isHidden: true }))}>Close</Button>
          )}
        </div>
      </div>
    );
    return kind === 'panel'
      ? <div className="flex h-full w-full items-center justify-center overflow-auto bg-[var(--sf-bg-surface)] p-3">{note}</div>
      : <div className="fixed bottom-16 left-4 z-50">{note}</div>;
  }
}

/** A dialog that is always drawn gives these two, even if it does not use them itself. */
interface Opening {
  open?: boolean;
  onClose?: () => void;
}

/** What a function component takes. One without parameters takes nothing. */
type PropsOf<Part> = Part extends (props: infer Props) => unknown ? (unknown extends Props ? object : Props) : never;

/**
 * A part of the editor whose code is loaded when it is first drawn, and which can fail alone.
 *
 * `React.lazy` keeps a failed load for good, so "Try again" needs a new one. The caller has the
 * `Suspense` around it, as with `lazy`. Call it at module level.
 */
export function lazyPart<Part extends (props: never) => ReactNode>(
  name: string,
  load: () => Promise<{ default: Part }>,
  kind: PartKind = 'panel',
): ComponentType<PropsOf<Part> & Opening> {
  type Props = PropsOf<Part> & Opening;
  // The props that come in are the ones that `Part` takes, which TypeScript cannot see through `lazy`.
  const loadPart = load as unknown as () => Promise<{ default: ComponentType<Props> }>;
  let Latest = lazy(loadPart);
  return function LazyPart(props: Props) {
    const [Loaded, setLoaded] = useState(() => Latest);
    return (
      <PartBoundary
        name={name}
        kind={kind}
        isIdle={props.open === false}
        {...(props.onClose && { onClose: props.onClose })}
        onRetry={() => {
          Latest = lazy(loadPart);
          setLoaded(() => Latest);
        }}
      >
        <Loaded {...props} />
      </PartBoundary>
    );
  };
}
