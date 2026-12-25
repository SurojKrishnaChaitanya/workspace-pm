/**
 * How much one workspace may hold. Not billing limits (those arrive with plans in Phase 3):
 * safety limits, so one runaway script or one mistake cannot fill the database or make a page
 * too heavy to load. Each is generous for a real team.
 */

/** Active and archived together. */
export const MAX_PROJECTS_PER_WORKSPACE = 50;

/**
 * The board loads a whole project at once, in pages of 200, and the web app stops after 25
 * pages: so this is also the most a board can show.
 */
export const MAX_TASKS_PER_PROJECT = 5000;

export const MAX_COMMENTS_PER_TASK = 500;
