import { AgentPlanData } from './types';

/** Heuristic planner used when no live AI model is configured. */
export function heuristicPlan(goal: string): AgentPlanData {
  const g = goal.toLowerCase();

  if (g.includes('create') && g.includes('node')) {
    return {
      reasoning: 'Creating a Node.js project.',
      steps: [
        { description: 'Inspect the workspace', tool: 'filesystem.list', dependencies: [] },
        { description: 'Create the project directory', tool: 'project.create', dependencies: [] },
        { description: 'Create the main source file', tool: 'filesystem.write', dependencies: ['project.create'] },
        { description: 'Create the package manifest', tool: 'filesystem.write', dependencies: ['project.create'] },
      ],
    };
  }

  if (g.includes('create') && (g.includes('project') || g.includes('app') || g.includes('react'))) {
    return {
      reasoning: 'Creating a new project.',
      steps: [
        { description: 'Inspect the workspace', tool: 'filesystem.list', dependencies: [] },
        { description: 'Create the project directory', tool: 'project.create', dependencies: [] },
        { description: 'Create the project files', tool: 'filesystem.write', dependencies: ['project.create'] },
      ],
    };
  }

  if (g.includes('read') || g.includes('explain') || g.includes('inspect')) {
    return {
      reasoning: 'Inspecting and explaining a file.',
      steps: [
        { description: 'List workspace contents', tool: 'filesystem.list', dependencies: [] },
        { description: 'Read the requested file', tool: 'filesystem.read', dependencies: ['filesystem.list'] },
      ],
    };
  }

  if (g.includes('delete')) {
    return {
      reasoning: 'User requested a destructive operation.',
      steps: [
        { description: 'Confirm the destructive action', tool: null, dependencies: [] },
        { description: 'Execute the deletion', tool: 'filesystem.delete', dependencies: [] },
      ],
    };
  }

  if (g.includes('test') || g.includes('run')) {
    return {
      reasoning: 'Running a project command.',
      steps: [
        { description: 'Inspect the project', tool: 'project.inspect', dependencies: [] },
        { description: 'Run the requested command', tool: 'terminal.execute', dependencies: [] },
      ],
    };
  }

  return {
    reasoning: 'Investigate the request.',
    steps: [
      { description: 'Understand the request', tool: null, dependencies: [] },
      { description: 'Inspect the relevant workspace', tool: 'filesystem.list', dependencies: [] },
    ],
  };
}