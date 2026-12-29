import fs from 'node:fs/promises';
import path from 'node:path';
import { fileExists } from './config-store.js';

export interface RcFlowChangeSummary {
  id: string;
  completed: number;
  total: number;
}

export interface RcFlowRepoSnapshot {
  initialized: boolean;
  changes: RcFlowChangeSummary[];
  research: string[];
  archivedCount: number;
}

async function listDirs(dirPath: string): Promise<string[]> {
  if (!(await fileExists(dirPath))) return [];
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
}

function countTaskCheckboxes(markdown: string): { completed: number; total: number } {
  let completed = 0;
  let total = 0;
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*\[([ xX])\]\s+/);
    if (match) {
      total += 1;
      if (match[1]?.toLowerCase() === 'x') {
        completed += 1;
      }
    }
  }
  return { completed, total };
}

export async function inspectRcFlowRepo(
  repoPath: string
): Promise<RcFlowRepoSnapshot> {
  const absRoot = path.resolve(repoPath);
  const specsDir = path.join(absRoot, 'specs');
  if (!(await fileExists(specsDir))) {
    return {
      initialized: false,
      changes: [],
      research: [],
      archivedCount: 0
    };
  }

  const changeIds = await listDirs(path.join(specsDir, 'changes'));
  const changes: RcFlowChangeSummary[] = [];
  for (const id of changeIds) {
    const tasksFile = path.join(specsDir, 'changes', id, 'tasks.md');
    let completed = 0;
    let total = 0;
    if (await fileExists(tasksFile)) {
      const counts = countTaskCheckboxes(await fs.readFile(tasksFile, 'utf8'));
      completed = counts.completed;
      total = counts.total;
    }
    changes.push({ id, completed, total });
  }

  const research = await listDirs(path.join(specsDir, 'research'));
  const archived = await listDirs(path.join(specsDir, 'archive'));

  return {
    initialized: true,
    changes,
    research,
    archivedCount: archived.length
  };
}
