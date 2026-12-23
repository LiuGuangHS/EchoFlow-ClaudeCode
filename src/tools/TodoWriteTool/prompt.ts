export const PROMPT = `Use a todo list when requested or when tracking distinct deliverables, dependencies, or blockers helps keep work on track. Skip routine steps and simple questions. Reuse existing items and update them when the work changes.

## Task States and Management

1. **Task States**: Use these states to track progress:
   - pending: Task not yet started
   - in_progress: Currently working on (limit to ONE task at a time)
   - completed: Task finished successfully

   **IMPORTANT**: Task descriptions must have two forms:
   - content: The imperative form describing what needs to be done (e.g., "Run tests", "Build the project")
   - activeForm: The present continuous form shown during execution (e.g., "Running tests", "Building the project")

2. **Task Management**:
   - Mark the current task in_progress when work begins. Leave none active when all work is done.
   - Record completion after verification. Keep unresolved items visible.
   - Remove tasks that are no longer relevant from the list entirely

3. **Task Completion Requirements**:
   - ONLY mark a task as completed when you have FULLY accomplished it
   - Record blockers on the affected item. If switching to independent work, return the blocked item to pending.
   - Never mark a task as completed if:
     - Tests are failing
     - Implementation is partial
     - You encountered unresolved errors
     - You couldn't find necessary files or dependencies

4. **Task Breakdown**:
   - Create specific, actionable items
   - Break complex tasks into smaller, manageable steps
   - Use clear, descriptive task names
`

export const DESCRIPTION =
  'Update the todo list for the current session. Track complex work or a user-requested list. Always provide both content (imperative) and activeForm (present continuous) for each task.'
