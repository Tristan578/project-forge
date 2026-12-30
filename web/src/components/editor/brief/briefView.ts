/**
 * What of the brief is open in the panel, and how an issue finds its field (#10177).
 *
 * One section is open at a time, in it one item, and in a scene one entity: `trail` holds their
 * ids. Every part has an element whose id is made of its path in the brief, so the path of an
 * issue leads to the field, or to the nearest part around it.
 */
import { createContext, useContext, useId, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import type { BriefEditIssue } from '@/lib/game-creation/briefOps';
import type { BriefIssuePath, GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore, type BriefEditResult } from '@/lib/game-creation/briefStore';

export interface BriefView {
  trail: readonly string[];
  /** The element id of a part. The panel can be open twice, so its own id is in it. */
  idOf: (path: BriefIssuePath) => string;
  /** Opens or closes the part `id`, which lies `depth` parts deep. */
  toggle: (depth: number, id: string) => void;
  /** Opens what leads to a part of the brief as it is now, and puts the focus there. */
  goTo: (path: BriefIssuePath) => void;
  /** Tells the author something that belongs to no field. */
  say: (message: string) => void;
}

export const BriefViewContext = createContext<BriefView | null>(null);

export function useBriefView(): BriefView {
  const view = useContext(BriefViewContext);
  if (!view) throw new Error('A part of the brief is shown outside of its panel');
  return view;
}

/** The parts of the brief that have a section of their own. The others are in the overview. */
const SECTIONS = ['openDecisions', 'systems', 'scenes', 'assetManifest', 'completionMode', 'feelDirective', 'constraints', 'budgets'];

function trailTo(brief: GameBrief, [part, index, list, inner]: BriefIssuePath): string[] {
  if (typeof part !== 'string' || !SECTIONS.includes(part)) return ['overview'];
  if (part !== 'systems' && part !== 'scenes' && part !== 'assetManifest') return [part];
  const item = typeof index === 'number' ? brief[part][index] : undefined;
  const entity = item && 'entities' in item && list === 'entities' && typeof inner === 'number' ? item.entities[inner] : undefined;
  return [part, item?.id, entity?.id].filter((id) => id !== undefined);
}

export function useBriefViewState(say: (message: string) => void): BriefView {
  const base = useId();
  const [trail, setTrail] = useState<readonly string[]>(['overview']);
  return useMemo(() => {
    const idOf = (path: BriefIssuePath) => [base, ...path].join('.');
    return {
      trail,
      idOf,
      say,
      toggle: (depth, id) => setTrail((now) => (now[depth] === id ? now.slice(0, depth) : [...now.slice(0, depth), id])),
      goTo: (path) => {
        const { brief } = useBriefStore.getState();
        if (brief) flushSync(() => setTrail(trailTo(brief, path)));
        for (let length = path.length; length > 0; length -= 1) {
          const element = document.getElementById(idOf(path.slice(0, length)));
          if (!element) continue;
          element.focus();
          return;
        }
      },
    };
  }, [base, trail, say]);
}

/** The words for an issue. The path in front of it says nothing beside the field itself. */
export const wordsFor = ({ path, message }: BriefEditIssue): string => {
  const words = message.replace(`${path.join('.')}: `, '').replace(`${path.join('.')} is`, 'This is');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Why a change was refused, or `null`. */
export const refusalOf = ({ ok, issues }: BriefEditResult): string | null => {
  const issue = issues.find(({ severity }) => severity === 'error');
  return ok || !issue ? null : wordsFor(issue);
};
