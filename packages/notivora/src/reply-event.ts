import type { MediaFetchResult } from './media.js'
import type { ReplyEvent, ReplyMedia } from './replies.js'

const INBOUND_ID = 'inboundId'

export function stampReplyEvent(event: ReplyEvent, inboundId: string): ReplyEvent {
  const next: ReplyEvent =
    event.correlation === 'ambiguous' ? { ...event, code: 'REPLY_AMBIGUOUS' } : { ...event }
  Object.defineProperty(next, INBOUND_ID, { value: inboundId, enumerable: false })
  return next
}

export function inboundIdOf(event: ReplyEvent): string | undefined {
  const value = (event as ReplyEvent & { inboundId?: unknown }).inboundId
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export function attachMediaFetch(
  event: ReplyEvent,
  fetchMedia: (inboundId: string) => Promise<MediaFetchResult>,
): ReplyEvent {
  if (!event.media) return event
  const inboundId = inboundIdOf(event)
  if (!inboundId) return event
  const media: ReplyMedia = { ...event.media }
  Object.defineProperty(media, 'fetch', {
    enumerable: false,
    value: () => fetchMedia(inboundId),
  })
  return { ...event, media }
}
