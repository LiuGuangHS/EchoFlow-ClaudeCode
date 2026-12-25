import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { expect, it, vi } from 'vitest'

import { useSettingsStore } from '@/stores/settingsStore'
import { ProfileEditModal } from './ProfileEditModal'
import { DEFAULT_PROFILE, type ActivityProfile } from './useActivityProfile'

it('describes both profile fields and keeps avatar guidance separate from their names', () => {
  const { locale } = useSettingsStore.getState()
  useSettingsStore.setState({ locale: 'en' })
  try {
    const profile: ActivityProfile = {
      profile: DEFAULT_PROFILE,
      readOnly: false,
      error: 'Save failed',
      status: null,
      isLoading: false,
      isEditing: true,
      isSaving: false,
      draftDisplayName: 'Orbit',
      draftSubtitle: 'example.org',
      setDraftDisplayName: vi.fn(),
      setDraftSubtitle: vi.fn(),
      startEdit: vi.fn(),
      cancelEdit: vi.fn(),
      save: vi.fn(),
      uploadAvatar: vi.fn(),
      removeAvatar: vi.fn(),
    }
    render(<ProfileEditModal profile={profile} />)

    const name = screen.getByRole('textbox', { name: 'Display name' })
    const subtitle = screen.getByRole('textbox', { name: 'Second line' })
    expect(name).toHaveAccessibleDescription(/Edit the display name and second line/)
    expect(subtitle).toHaveAccessibleDescription(/URLs in the second line open as links/)
    expect(screen.getByRole('button', { name: 'Change avatar' }))
      .toHaveAccessibleDescription('PNG, JPEG, or WebP up to 2 MB.')
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed')

    fireEvent.change(name, { target: { value: 'Moon' } })
    fireEvent.change(subtitle, { target: { value: 'example.com' } })
    expect(profile.setDraftDisplayName).toHaveBeenCalledWith('Moon')
    expect(profile.setDraftSubtitle).toHaveBeenCalledWith('example.com')
  } finally {
    useSettingsStore.setState({ locale })
  }
})
