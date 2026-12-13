import { choice, matching } from './validation.ts';

export function readEditorialModelConfiguration(environment: NodeJS.ProcessEnv) {
  return {
    model: matching(
      environment.WEB_EDIT_CODEX_MODEL?.trim() || 'gpt-6-luna',
      /^[a-z0-9][a-z0-9._-]{0,99}$/,
    ),
    effort: choice(environment.WEB_EDIT_CODEX_REASONING_EFFORT?.trim() || 'medium', [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]),
  };
}
