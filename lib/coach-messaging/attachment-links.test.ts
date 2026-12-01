import { describe, expect, it } from 'vitest'
import { messageAttachmentLink } from './attachment-links'

describe('message attachment Markdown', () => {
  const key = 'fixture/attachments/token/fixture.png'
  const url = '/api/messaging/file?path=fixture%2Fattachments%2Ftoken%2Ffixture.png'

  it('keeps the existing encoded path format for uploaded images and drafts', () => {
    expect(messageAttachmentLink('Fixture image', key, 'image/png')).toEqual({
      url,
      markdown: '\n![Fixture image](' + url + ')\n',
    })
  })

  it('renders active content as a file link and escapes the display label', () => {
    expect(messageAttachmentLink('Fixture [file]\nlabel', key, 'image/svg+xml')).toEqual({
      url,
      markdown: '\n[Fixture \\[file\\] label](' + url + ')\n',
    })
  })
})
