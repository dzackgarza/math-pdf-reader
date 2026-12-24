/**
 * The weekly run of qc-push.yml has every case. A push has one case for each claim, because each
 * push waits for its cases: total cost is the number of runs times the time of a run.
 */
export const WEEKLY = ["schedule", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME ?? "");

/** The cases that this run has. A push names the ones that it leaves to the weekly run. */
export function cases<const T>(push: readonly T[], weekly: readonly T[]): T[] {
  if (WEEKLY) {
    return [...push, ...weekly];
  }
  console.log(`Not run here, the weekly run has them: ${JSON.stringify(weekly)}`);
  return [...push];
}
