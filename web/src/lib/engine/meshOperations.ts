/**
 * Combine, union, subtract and intersect answer a frame after they are sent, on an
 * event. A caller that has to know the answer (the assistant) sends a request id with
 * the command, and the event handler hands the answer over here (#10635).
 *
 * Free of `@/stores` and `@/hooks`, because an API route can import it.
 */
import { newRequestId } from './requestId';
import { boundDisplayName } from '@/lib/text/boundDisplayName';

export type MeshOperationAnswer =
  /** `leftOut` names the objects without a shape, and is empty when there are none. `gone` counts ids of no object. `reshaped` names the children that moved to the result and look different there. */
  | { status: 'done'; name: string; entityId: string; leftOut: string; gone: number; reshaped: string }
  | { status: 'refused'; reason: string };

export type MeshOperationResult =
  | MeshOperationAnswer
  /** The command itself was refused, so no answer will come. */
  | { status: 'not-sent'; reason: string | undefined }
  /** No answer in time. A hidden tab draws no frames, so it can still come. */
  | { status: 'unanswered' };

/** Whether the engine took the command. Whether it then did it comes on the event. */
export interface MeshOperationSent {
  success: boolean;
  error?: string | undefined;
}

/** `names` in a sentence. The engine sends the first few, and the number of all. */
export function nameSome(names: string[], count = names.length): string {
  const shown = names.slice(0, 3).map(boundDisplayName);
  const more = count - shown.length;
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** Long, because one cut of two detailed shapes can take the engine seconds. */
export const MESH_OPERATION_TIMEOUT_MS = 10_000;

const waiting = new Map<string, (answer: MeshOperationAnswer) => void>();

/** @param send Sends the command with this id. */
export function runMeshOperation(send: (requestId: string) => MeshOperationSent): Promise<MeshOperationResult> {
  const requestId = newRequestId();
  return new Promise((resolve, reject) => {
    const settle = (result: MeshOperationResult) => {
      clearTimeout(timer);
      waiting.delete(requestId);
      resolve(result);
    };
    const timer = setTimeout(() => settle({ status: 'unanswered' }), MESH_OPERATION_TIMEOUT_MS);
    waiting.set(requestId, settle);
    try {
      const sent = send(requestId);
      if (!sent.success) settle({ status: 'not-sent', reason: sent.error });
    } catch (error) {
      reject(error);
      settle({ status: 'not-sent', reason: undefined });
    }
  });
}

/** Called by the event handler. An event without an id, or with an unknown one, is nobody's answer. */
export function answerMeshOperation(requestId: string | null | undefined, answer: MeshOperationAnswer): void {
  if (requestId) waiting.get(requestId)?.(answer);
}
