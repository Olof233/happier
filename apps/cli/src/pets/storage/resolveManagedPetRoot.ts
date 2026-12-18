import { join } from 'node:path';

import { resolveCliHappyHomeDir } from '@/utils/path/resolveCliHappyHomeDir';

export function resolveManagedPetRoot(happyHomeDir: string = resolveCliHappyHomeDir(process.env)): string {
  return join(happyHomeDir, 'pets', 'imports');
}
