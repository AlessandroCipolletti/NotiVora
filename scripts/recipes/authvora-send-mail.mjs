import assert from 'node:assert/strict'
import { createAuthvoraSendMail } from '../../packages/notivora/dist/server/index.js'
import { createNotivoraForTests } from '../../packages/notivora/dist/testing/index.js'

const { notifications, resend } = await createNotivoraForTests({
  features: 'transactional-email',
})
const sendMail = createAuthvoraSendMail({
  notifications,
  publicBaseUrl: 'https://app.example',
  appName: 'Example',
})

await sendMail({
  type: 'email_verification',
  to: 'ada@example.com',
  locale: 'en',
  data: {
    firstName: 'Ada',
    lastName: 'Lovelace',
    token: 'verify-token-recipe',
    expiresAt: '2026-01-02T00:00:00.000Z',
  },
})
assert.equal(resend.requests.length, 1)
assert.equal(resend.requests[0].url, 'https://api.resend.com/emails')

await sendMail({
  type: 'email_verification',
  to: 'ada@example.com',
  locale: 'en',
  data: {
    firstName: 'Ada',
    lastName: 'Lovelace',
    token: 'verify-token-recipe',
    expiresAt: '2026-01-02T00:00:00.000Z',
  },
})
assert.equal(resend.requests.length, 1)

console.log('authvora-send-mail: ok')
