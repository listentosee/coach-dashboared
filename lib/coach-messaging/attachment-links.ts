export const MESSAGE_ATTACHMENT_BUCKET = 'messages'

const inlineImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

export function inlineMessageAttachmentType(contentType: string) {
  const type = contentType.split(';', 1)[0].trim().toLowerCase()
  return inlineImageTypes.has(type) ? type : null
}

export function messageAttachmentLink(name: string, key: string, contentType: string) {
  const url = '/api/messaging/file?path=' + encodeURIComponent(key)
  const label = name.replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&')
  const imagePrefix = inlineMessageAttachmentType(contentType) ? '!' : ''
  return { url, markdown: '\n' + imagePrefix + '[' + label + '](' + url + ')\n' }
}
