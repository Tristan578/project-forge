import type { GenerationJob } from '@/stores/generationStore';

/** Does the job belong to the open project? Legacy jobs without an owner field belong to any; new unsaved-scene jobs explicitly have null. */
export function isJobOfProject(job: Pick<GenerationJob, 'projectId'>, openProjectId: string | null | undefined): boolean {
  return job.projectId === undefined || job.projectId === (openProjectId ?? null);
}
