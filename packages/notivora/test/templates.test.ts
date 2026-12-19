import assert from 'node:assert/strict'
import test from 'node:test'
import { defineTemplates } from '../dist/server/index.js'
import { createNotivoraForTests } from '../dist/testing/index.js'
import { openDriver } from '../dist/storage/driver.js'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    locales: {
      it: {
        channels: {
          inApp: { title: 'Fattura {{invoiceId}}', body: 'Pagata {{invoiceId}}' },
          email: {
            subject: 'Fattura {{invoiceId}}',
            text: 'Pagata {{invoiceId}} {{name}}',
            html: '<p>{{name}}</p>',
          },
        },
      },
    },
    data: {} as { invoiceId: string; name: string },
    channels: {
      inApp: { title: 'Invoice {{invoiceId}}', body: 'Paid {{invoiceId}}' },
      email: {
        subject: 'Invoice {{invoiceId}}',
        text: 'Paid {{invoiceId}} {{name}}',
        html: '<p>{{name}}</p>',
      },
    },
  },
})

async function notificationCount(databaseUrl: string): Promise<number> {
  const driver = await openDriver(databaseUrl)
  try {
    const rows = await driver.all<{ id: string }>('SELECT id FROM notivora_notifications')
    return rows.length
  } finally {
    await driver.close()
  }
}

async function storedPayload(databaseUrl: string): Promise<{
  inline: { title?: string; body?: string }
  rendered?: { email?: { subject?: string; text?: string; html?: string } }
}> {
  const driver = await openDriver(databaseUrl)
  try {
    const row = await driver.get<{ data_json: string }>('SELECT data_json FROM notivora_notifications')
    return JSON.parse(row?.data_json ?? '{}') as {
      inline: { title?: string; body?: string }
      rendered?: { email?: { subject?: string; text?: string; html?: string } }
    }
  } finally {
    await driver.close()
  }
}

test('a missing template variable throws and inserts nothing', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'missing-var',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(await notificationCount(databaseUrl), 0)
})

test('HTML placeholders are escaped and text stays raw', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'escape-html',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'A&B<br>' },
  })
  const payload = await storedPayload(databaseUrl)
  assert.equal(payload.rendered?.email?.html, '<p>A&amp;B&lt;br&gt;</p>')
  assert.equal(payload.rendered?.email?.text, 'Paid inv_1 A&B<br>')
  assert.equal(payload.rendered?.email?.subject, 'Invoice inv_1')
})

test('locale it wins when present and fr falls back to en', async () => {
  const italian = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await italian.notifications.send({
    idempotencyKey: 'locale-it',
    to: { subjectId: 'user-1', locale: 'it' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'Ada' },
  })
  const italianPayload = await storedPayload(italian.databaseUrl)
  assert.equal(italianPayload.inline.title, 'Fattura inv_1')

  const fallback = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await fallback.notifications.send({
    idempotencyKey: 'locale-fr',
    to: { subjectId: 'user-1', locale: 'fr' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'Ada' },
  })
  const fallbackPayload = await storedPayload(fallback.databaseUrl)
  assert.equal(fallbackPayload.inline.title, 'Invoice inv_1')
})

test('an unknown template throws TEMPLATE_UNKNOWN', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'unknown-template',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        template: 'missing',
        data: { invoiceId: 'inv_1', name: 'Ada' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_UNKNOWN',
  )
  assert.equal(await notificationCount(databaseUrl), 0)
})

test('a channel object with both text and providerTemplateId throws at registration', () => {
  assert.throws(
    () =>
      defineTemplates({
        mixed: {
          defaultLocale: 'en',
          data: {} as Record<string, string>,
          channels: {
            email: { subject: 'Hi', text: 'Body', providerTemplateId: 'tmpl_1' },
          },
        },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
})

test('replay of a rendered send returns the first notification', async () => {
  const { notifications } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  const first = await notifications.send({
    idempotencyKey: 'rendered-once',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'Ada' },
  })
  const replay = await notifications.send({
    idempotencyKey: 'rendered-once',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_2', name: 'Bob' },
  })
  assert.equal(replay.notificationId, first.notificationId)
})

test('send with template throws FEATURE_NOT_ENABLED when templates is off', async () => {
  const { notifications } = await createNotivoraForTests({ features: 'inbox', templates })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'templates-off',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        template: 'invoice-paid',
        data: { invoiceId: 'inv_1', name: 'Ada' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'FEATURE_NOT_ENABLED',
  )
})

test('rendered in-app copy is listed in the inbox', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'inbox-rendered',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'Ada' },
  })
  const listed = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const body = (await listed.json()) as { items: Array<{ title: string | null; body: string | null }> }
  assert.equal(body.items[0]?.title, 'Invoice inv_1')
  assert.equal(body.items[0]?.body, 'Paid inv_1')
})

test('HTML escaping covers quotes and apostrophes, and extra data keys are allowed', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'escape-quotes',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: `O'Reilly "A"`, extra: 'ignored' },
  })
  const payload = await storedPayload(databaseUrl)
  assert.equal(payload.rendered?.email?.html, '<p>O&#39;Reilly &quot;A&quot;</p>')
  assert.equal(payload.rendered?.email?.text, `Paid inv_1 O'Reilly "A"`)
})

test('a locale override keeps default channels that the locale does not replace', async () => {
  const partial = defineTemplates({
    notice: {
      defaultLocale: 'en',
      locales: {
        it: { channels: { inApp: { title: 'Ciao {{name}}', body: 'IT {{name}}' } } },
      },
      data: {} as { name: string },
      channels: {
        inApp: { title: 'Hello {{name}}', body: 'EN {{name}}' },
        email: { subject: 'Hello {{name}}', text: 'EN {{name}}', html: '<b>{{name}}</b>' },
      },
    },
  })
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates: partial,
  })
  await notifications.send({
    idempotencyKey: 'partial-locale',
    to: { subjectId: 'user-1', locale: 'it' },
    category: 'product',
    channels: ['in_app'],
    template: 'notice',
    data: { name: 'Ada' },
  })
  const payload = await storedPayload(databaseUrl)
  assert.equal(payload.inline.title, 'Ciao Ada')
  assert.equal(payload.rendered?.email?.subject, 'Hello Ada')
})

test('an empty template id throws and inserts nothing', async () => {
  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await assert.rejects(
    () =>
      notifications.send({
        idempotencyKey: 'empty-template',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        template: '   ',
        data: { invoiceId: 'inv_1', name: 'Ada' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT',
  )
  assert.equal(await notificationCount(databaseUrl), 0)
})

test('an unknown placeholder throws and data may contain braces', async () => {
  const unknown = defineTemplates({
    notice: {
      defaultLocale: 'en',
      data: {} as { name: string },
      channels: { inApp: { title: 'Hello {{bad-name}}', body: 'Body' } },
    },
  })
  const broken = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates: unknown,
  })
  await assert.rejects(
    () =>
      broken.notifications.send({
        idempotencyKey: 'unknown-placeholder',
        to: { subjectId: 'user-1' },
        category: 'product',
        channels: ['in_app'],
        template: 'notice',
        data: { name: 'Ada' },
      }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TEMPLATE_DATA_INVALID',
  )
  assert.equal(await notificationCount(broken.databaseUrl), 0)

  const { notifications, databaseUrl } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'braces-in-data',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    template: 'invoice-paid',
    data: { invoiceId: 'inv_1', name: 'Ada {{x}}' },
  })
  const payload = await storedPayload(databaseUrl)
  assert.equal(payload.rendered?.email?.text, 'Paid inv_1 Ada {{x}}')
})

test('inline send still works when templates are registered', async () => {
  const { notifications, handler } = await createNotivoraForTests({
    features: ['in-app', 'templates'],
    templates,
  })
  await notifications.send({
    idempotencyKey: 'inline-still',
    to: { subjectId: 'user-1' },
    category: 'product',
    channels: ['in_app'],
    inline: { title: 'Inline', body: 'Still works' },
  })
  const listed = await handler(
    new Request('http://notivora.local/notivora/inbox', {
      headers: { 'x-subject-id': 'user-1' },
    }),
  )
  const body = (await listed.json()) as { items: Array<{ title: string | null }> }
  assert.equal(body.items[0]?.title, 'Inline')
})
