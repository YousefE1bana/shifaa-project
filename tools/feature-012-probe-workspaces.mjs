import { mkdirSync, readdirSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

function linkOnce(source, destination) {
  try {
    symlinkSync(source, destination);
  } catch (error) {
    // Restaging the same target tree re-runs linking; an identical existing
    // symlink already resolves to the refreshed sources.
    if (error.code !== 'EEXIST' || readlinkSync(destination) !== source) throw error;
  }
}

export function linkProbeWorkspaces(root, workspaces) {
  for (const workspace of workspaces) {
    const installed = join('/opt/deps', workspace, 'node_modules');
    const target = join(root, workspace, 'node_modules');
    mkdirSync(join(target, '@shifaa'), { recursive: true });
    for (const dependency of readdirSync(installed)) {
      if (dependency.startsWith('.')) continue;
      if (dependency === '@shifaa') {
        for (const name of readdirSync(join(installed, dependency))) {
          if (workspaces.includes('packages/' + name)) {
            linkOnce(join(root, 'packages', name), join(target, dependency, name));
          }
        }
      } else {
        linkOnce(join(installed, dependency), join(target, dependency));
      }
    }
  }
}
