import type { GenerationJob } from '@/stores/generationStore';

/** Does the job belong to the open project? One without a project (made in an unsaved scene, or older) belongs to any. */
export function isJobOfProject(job: Pick<GenerationJob, 'projectId'>, openProjectId: string | null | undefined): boolean {
  return !job.projectId || job.projectId === openProjectId;
}
