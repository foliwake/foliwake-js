// create-foliwake: create a Foliwake site frontend. The command is `create-foliwake` (bin.ts); createProject is
// the same run without its report, for a wrapper that adds its own steps (the Foliwake CLI's `foliwake create`).
export { type CreateIO, EXIT_CANCELLED, createProject, runCreate } from './create.js';
export type { DemoSource } from './demo.js';
export { type ProjectFile, projectFiles } from './files.js';
export {
  type CreateAnswers,
  type CreateRequest,
  CreateUsageError,
  DEFAULT_FOLDER,
  DEFAULT_TEMPLATE,
  TEMPLATES,
  type TemplateName,
  localSiteId,
  suggestSiteId,
} from './options.js';
export { KIT_TYPES_PATH, LOCAL_SCHEMA_PATH, writeKitTypes, writeLocalSchema } from './editor-files.js';
export { type CreateResult, nextSteps, printResult, shellWord } from './report.js';
export { projectProblems } from './validate.js';
