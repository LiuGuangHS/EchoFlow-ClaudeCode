import { getAgentProfile } from '../../utils/agentProfile.js'
import { isAgentSwarmsEnabled } from '../../utils/agentSwarmsEnabled.js'

export const DESCRIPTION = 'Create a new task in the task list'

export function getPrompt(): string {
  if (getAgentProfile() === 'lean') {
    return 'Create a task with an actionable subject and description. Use a task list for complex multi-step work or when requested; skip trivial tasks. Check the existing list to avoid duplicates. New tasks start pending. Update status when starting and finishing work; mark completed only after the work is done and verified.'
  }
  const teammateContext = isAgentSwarmsEnabled()
    ? ' Assign work to teammates only within the authorized scope.'
    : ''

  const teammateTips = isAgentSwarmsEnabled()
    ? `- Include enough detail in the description for another agent to understand and complete the task
- New tasks are created with status 'pending' and no owner - use TaskUpdate with the \`owner\` parameter to assign them
`
    : ''

  return `Create tasks when requested or when work benefits from explicit dependencies, distinct deliverables, or handoffs. Skip routine steps and simple questions. Reuse relevant tasks and update status when work starts or is verified complete.${teammateContext}

## Task Fields

- **subject**: A brief, actionable title in imperative form (e.g., "Fix authentication bug in login flow")
- **description**: What needs to be done
- **activeForm** (optional): Present continuous form shown in the spinner when the task is in_progress (e.g., "Fixing authentication bug"). If omitted, the spinner shows the subject instead.

All tasks are created with status \`pending\`.

## Tips

- Create tasks with clear, specific subjects that describe the outcome
- After creating tasks, use TaskUpdate to set up dependencies (blocks/blockedBy) if needed
${teammateTips}- Check TaskList first to avoid creating duplicate tasks
`
}
