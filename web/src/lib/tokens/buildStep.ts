/** The step of a build that a generation request belongs to. */
export interface BuildStep {
  reservationId: string;
  stepId: string;
}

/** On a request to a generation route: `<reservation id>/<step id>`. */
export const BUILD_STEP_HEADER = 'x-build-step';

const BUILD_STEP_PATTERN = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/([\w-]{1,64})$/;

/** @returns Null when the header is not one. */
export function parseBuildStep(header: string): BuildStep | null {
  const [, reservationId, stepId] = BUILD_STEP_PATTERN.exec(header) ?? [];
  return reservationId && stepId ? { reservationId, stepId } : null;
}
