/**
 * When a tutorial step is done (#10729): what the person changed since the step began, compared
 * with how things were then. Free of React and stores, so that each action can be tested alone.
 */
import type { TutorialAction } from '@/data/tutorials';

/** What the steps look at. `TutorialOverlay` reads it from the stores. */
export interface TutorialFacts {
  /** Names of the objects in the scene, by id. */
  names: Readonly<Record<string, string>>;
  selectedId: string | null;
  selectedName: string | null;
  position: readonly number[] | null;
  color: readonly number[] | null;
  physicsOn: boolean;
  bodyType: string | null;
  /** Code of the selected object's script. */
  script: string | null;
  playing: boolean;
  chatOpen: boolean;
  /** How many messages the person has sent. */
  sentMessages: number;
}

const differs = (a: readonly number[] | null, b: readonly number[] | null) =>
  a !== null && b !== null && a.some((value, index) => Math.abs(value - b[index]) > 0.001);

const isNamed = (name: string | null | undefined, value: string | undefined) =>
  value === undefined || (name ?? '').toLowerCase().startsWith(value.toLowerCase());

/**
 * @param action What the step asks for.
 * @param before How things were when the step began, for the object that is selected now; see {@link startingPoint}.
 * @param now How things are.
 * @returns Whether the step is done. Also at the very start, when there is nothing left to do.
 */
export function isActionDone(action: TutorialAction, before: TutorialFacts, now: TutorialFacts): boolean {
  switch (action.type) {
    case 'entity-created':
      return Object.entries(now.names).some(([id, name]) => !Object.hasOwn(before.names, id) && isNamed(name, action.value));
    case 'select-entity':
      return now.selectedId !== null && isNamed(now.selectedName, action.value);
    case 'transform-change':
      return differs(before.position, now.position);
    case 'material-change':
      return differs(before.color, now.color);
    case 'physics-enabled':
      return now.physicsOn && (action.value === undefined || now.bodyType === action.value);
    case 'script-added':
      return now.script !== null;
    case 'script-edit':
      return now.script !== null && before.script !== null && now.script !== before.script;
    case 'chat-open':
      return now.chatOpen;
    case 'chat-message':
      return now.sentMessages > before.sentMessages;
    case 'play-mode':
      return now.playing;
    case 'edit-mode':
      return !now.playing;
  }
}

/**
 * Selecting another object is not a change to it, and its details arrive a moment after the
 * selection. So they are compared with the first ones that arrived for this object.
 * @returns `before`, with what belongs to the selected object taken from `now` where that is new.
 */
export function startingPoint(before: TutorialFacts, now: TutorialFacts): TutorialFacts {
  const same = before.selectedId === now.selectedId;
  if (same && (before.position || !now.position) && (before.color || !now.color) && (before.script !== null || now.script === null)) {
    return before;
  }
  return {
    ...before,
    selectedId: now.selectedId,
    selectedName: now.selectedName,
    position: same ? before.position ?? now.position : now.position,
    color: same ? before.color ?? now.color : now.color,
    script: same ? before.script ?? now.script : now.script,
  };
}
