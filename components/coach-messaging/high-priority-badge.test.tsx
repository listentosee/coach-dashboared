// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MessageListItem } from './message-list-item'
import { MessageViewer } from './message-viewer'

afterEach(cleanup)

const row = { displayName: 'Fixture Sender', timestamp: 'now', avatarColorClass: 'bg-blue-500', initials: 'FS' }

describe('high-priority marker', () => {
  it('shows on a high-priority inbox row only', () => {
    const { rerender } = render(<MessageListItem {...row} highPriority />)
    expect(screen.getByText('High priority')).toBeTruthy()

    rerender(<MessageListItem {...row} />)
    expect(screen.queryByText('High priority')).toBeNull()
  })

  it('shows in the reader for a high-priority message only', () => {
    const { rerender } = render(<MessageViewer senderName="Fixture Sender" createdAt="now" body="Body" highPriority />)
    expect(screen.getByText('High priority')).toBeTruthy()

    rerender(<MessageViewer senderName="Fixture Sender" createdAt="now" body="Body" />)
    expect(screen.queryByText('High priority')).toBeNull()
  })
})
