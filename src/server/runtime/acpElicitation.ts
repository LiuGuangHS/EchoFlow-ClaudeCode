import { z } from 'zod'
import { acpLabel } from './acpProjection.js'
import type { ApprovalRequest, RuntimeAnswer, RuntimeQuestion } from './contract.js'

const choice = z.object({ const: z.string(), title: z.string(), description: z.string().nullish() })
const choices = z.array(choice).min(1).max(64)
const values = z.array(z.string()).min(1).max(64)
const fieldSchema = z.object({
  title: z.string().nullish(),
  description: z.string().nullish(),
  type: z.enum(['string', 'boolean', 'number', 'integer', 'array']),
  enum: values.nullish(),
  oneOf: choices.nullish(),
  items: z.object({ enum: values.nullish(), anyOf: choices.nullish() }).nullish(),
  minimum: z.number().nullish(), maximum: z.number().nullish(),
  minLength: z.number().nullish(), maxLength: z.number().nullish(),
  minItems: z.number().nullish(), maxItems: z.number().nullish(),
  // The shared question card cannot enforce regex or URI-specific constraints.
  pattern: z.null().optional(),
  format: z.null().optional(),
})

const formSchema = z.object({
  properties: z.record(z.string().min(1).max(128), fieldSchema),
  required: z.array(z.string()).nullish(),
})

type Field = z.infer<typeof fieldSchema>
type Option = z.infer<typeof choice>

function optionsFor(field: Field): Option[] {
  if (field.type === 'boolean') return [{ title: 'true', const: 'true' }, { title: 'false', const: 'false' }]
  const options = field.type === 'array' ? field.items?.anyOf : field.oneOf
  if (options) return options
  const labels = field.type === 'array' ? field.items?.enum : field.enum
  return (labels ?? []).map(label => ({ const: label, title: label }))
}

function readValue(field: Field, options: Map<string, string>, value: string) {
  if (field.type === 'array') {
    const selected = value.split(/,\s*/)
    if (selected.length < (field.minItems ?? 0) || selected.length > (field.maxItems ?? options.size) ||
        new Set(selected).size !== selected.length || selected.some(label => !options.has(label))) return
    return selected.map(label => options.get(label)!)
  }
  if (field.type === 'boolean') return options.has(value) ? value === 'true' : undefined
  if (field.type === 'integer' || field.type === 'number') {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return
    const number = Number(value)
    if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isSafeInteger(number)) ||
        number < (field.minimum ?? -Infinity) || number > (field.maximum ?? Infinity)) return
    return number
  }
  const text = options.size ? options.get(value) : value
  if (text === undefined) return
  const length = Array.from(text).length
  if (length >= (field.minLength ?? 0) && length <= (field.maxLength ?? 8192)) return text
}

/** Keep the type schema and option values in the driver. A reply only supplies visible labels or text. */
export function projectElicitation(schema: unknown): ApprovalRequest['form'] {
  const parsed = formSchema.safeParse(schema)
  if (!parsed.success) return
  const { properties, required } = parsed.data
  const fields = Object.entries(properties)
  if (!fields.length || fields.length > 16 || required?.some(key => !Object.hasOwn(properties, key))) return
  const questions: RuntimeQuestion[] = []
  const answers = new Map<string, { key: string; field: Field; values: Map<string, string> }>()
  for (const [key, field] of fields) {
    const question = acpLabel(field.title || field.description || key, 512)
    if (!question || answers.has(question) || Object.hasOwn(Object.prototype, question) || Object.hasOwn(Object.prototype, key)) return
    const labels = new Map<string, string>()
    const multiSelect = field.type === 'array'
    const options: RuntimeQuestion['options'] = []
    for (const option of optionsFor(field)) {
      const label = acpLabel(option.title)
      if (!label || labels.has(label) || (multiSelect && label.includes(',')) || option.const.length > 8192) return
      labels.set(label, option.const)
      const description = acpLabel(option.description, 512)
      options.push({ label, ...(description && { description }) })
    }
    if (multiSelect && !options.length) return
    const header = acpLabel(field.title && field.description ? field.description : key, 128)
    questions.push({ question, header, multiSelect, options })
    answers.set(question, { key, field, values: labels })
  }

  return {
    questions,
    readAnswers(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return
      const content: RuntimeAnswer = {}
      for (const [question, raw] of Object.entries(input)) {
        const entry = answers.get(question)
        if (!entry || typeof raw !== 'string' || !raw.trim() || raw.length > 8192) return
        const value = readValue(entry.field, entry.values, raw.trim())
        if (value === undefined) return
        content[entry.key] = value
      }
      if (!Object.keys(content).length || required?.some(key => !Object.hasOwn(content, key))) return
      return content
    },
  }
}
