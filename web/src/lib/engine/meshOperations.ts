/**
 * Combine, union, subtract and intersect answer a frame after they are sent, on an
 * event. A caller that has to know the answer (the assistant) sends a request id with
 * the command, and the event handler hands the answer over here (#10635).
 *
 * Free of `@/stores` and `@/hooks`, because an API route can import it.
 */
import { newSceneExportRequestId } from './sceneExportWire';

export type MeshOperationAnswer =
  | { status: 'done'; name: string; entityId: string; leftOut: string[] }
  | { status: 'refused'; reason: string };

export type MeshOperationResult =
  | MeshOperationAnswer
  /** The command itself was refused, so no answer will come. */
  | { status: 'not-sent' }
  /** No answer in time. A hidden tab draws no frames, so it can still come. */
  | { status: 'unanswered' };

/** Long, because one cut of two detailed shapes can take the engine seconds. */
export const MESH_OPERATION_TIMEOUT_MS = 10_000;

const waiting = new Map<string, (answer: MeshOperationAnswer) => void>();

/** @param send Sends the command with this id. `false` means that it was refused. */
export function runMeshOperation(send: (requestId: string) => boolean): Promise<MeshOperationResult> {
  const requestId = newSceneExportRequestId();
  return new Promise((resolve, reject) => {
    const settle = (result: MeshOperationResult) => {
      clearTimeout(timer);
      waiting.delete(requestId);
      resolve(result);
    };
    const timer = setTimeout(() => settle({ status: 'unanswered' }), MESH_OPERATION_TIMEOUT_MS);
    waiting.set(requestId, settle);
    try {
      if (!send(requestId)) settle({ status: 'not-sent' });
    } catch (error) {
      reject(error);
      settle({ status: 'not-sent' });
    }
  });
}

/** Called by the event handler. An event without an id, or with an unknown one, is nobody's answer. */
export function answerMeshOperation(requestId: string | null | undefined, answer: MeshOperationAnswer): void {
  if (requestId) waiting.get(requestId)?.(answer);
}
