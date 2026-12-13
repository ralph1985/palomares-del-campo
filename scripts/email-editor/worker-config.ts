import path from 'node:path';
import type { MailTestConfiguration } from './config.ts';
export function readWorkerControls(env: NodeJS.ProcessEnv, config: MailTestConfiguration) {
  const flag = (key: string) => {
    const value = env[key] ?? 'false';
    if (!['true', 'false'].includes(value)) throw new Error('Invalid worker flag.');
    return value === 'true';
  };
  if (config.mode !== 'worker' || config.authMode !== 'dkim')
    throw new Error('Worker requires worker mode and DKIM.');
  const enabled = flag('WEB_EDIT_WORKER_ENABLED');
  const publishEnabled = flag('WEB_EDIT_PUBLISH_ENABLED');
  const retries = Number(env.WEB_EDIT_WORKER_RETRY_LIMIT ?? 3);
  if (!Number.isInteger(retries) || retries < 1 || retries > 5)
    throw new Error('Invalid retry limit.');
  const backupDirectory = env.WEB_EDIT_BACKUP_DIR;
  if (
    !backupDirectory ||
    !path.isAbsolute(backupDirectory) ||
    backupDirectory === config.stateDirectory
  )
    throw new Error('Separate private backup directory required.');
  return { enabled, publishEnabled, retries, backupDirectory };
}
