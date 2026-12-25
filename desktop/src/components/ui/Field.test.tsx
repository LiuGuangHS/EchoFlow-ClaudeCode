import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { describe, expect, it, vi } from 'vitest'
import { Input } from './Input'
import { SearchField } from './SearchField'
import { SelectField } from './SelectField'
import { TextArea } from './TextArea'

describe('field feedback', () => {
  it('keeps external instructions when switching from a hint to an error', () => {
    function form(error?: string) {
      const props = { hint: 'Optional', error, 'aria-describedby': 'instructions' }
      return (
        <>
          <p id="instructions">Local only</p>
          <Input label="Name" {...props} />
          <TextArea label="Notes" {...props} />
          <SelectField label="Scope" labelHidden options={[]} value="" onChange={() => {}} {...props} />
        </>
      )
    }
    const { rerender } = render(form())
    const fields = ['Name', 'Notes', 'Scope'].map(label => screen.getByLabelText(label))
    for (const field of fields) expect(field).toHaveAccessibleDescription('Local only Optional')
    rerender(form('Required'))
    for (const field of fields) {
      expect(field).toHaveAccessibleDescription('Local only Required')
      expect(field).toBeInvalid()
    }
    expect(screen.getAllByRole('alert')).toHaveLength(3)
    expect(screen.queryByText('Optional')).not.toBeInTheDocument()
  })

  it('prevents clearing a disabled search field', () => {
    const onChange = vi.fn()
    render(<SearchField disabled label="Search" clearLabel="Clear" value="abc" onChange={onChange} />)
    const clear = screen.getByRole('button', { name: 'Clear' })
    expect(clear).toBeDisabled()
    fireEvent.click(clear)
    expect(onChange).not.toHaveBeenCalled()
  })
})
