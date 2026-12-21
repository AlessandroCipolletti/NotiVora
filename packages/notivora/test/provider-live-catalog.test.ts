import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import tls from 'node:tls'
import { sesPeerInstalled } from '../dist/channels/ses.js'
import { generateVapidKeys } from '../dist/channels/web-push.js'
import type { SmtpSocket } from '../dist/channels/smtp.js'
import { FEATURE_IDS } from '../dist/features/ids.js'
import { PHASE1_PATHS, REQUIRED_PATHS, providerLiveMap, scenarios } from '../test-providers-dist/catalog.js'
import { writeReport } from '../test-providers-dist/report.js'
import { parseFlags, runSuite } from '../test-providers-dist/run.js'
import { assertAllowlistedDestination, assertBrevoLiveDestination, assertDiscordLiveWebhook, assertResendInboundDestination, assertResendLiveDestination, assertResendLivePublicBaseUrl, assertSesLiveDestination, assertSlackLiveWebhook, assertSmtpCaptureHost, assertSmtpLiveDestination, assertSmtpLiveUrl, assertTelegramLiveChatId, assertTwilioMagicDestination, assertTwilioMagicFrom, assertVonageLiveDestination, assertWebPushLiveEndpoint, invalidSecretReason, redact, resendInboundRecipient } from '../test-providers-dist/safety.js'
import {
  assertResendEmailPost,
  pollLastEvent,
  resendLastEventMatches,
  resendLiveAllowlist,
  resendLiveRecipient,
  resendPollRetryable,
  runResendFakeSend,
} from '../test-providers-dist/scenarios/resend.js'
import {
  assertResendInboundEmailPost,
  assertResendInboundReceivingGet,
  runResendInboundFakeSend,
} from '../test-providers-dist/scenarios/resend-inbound.js'
import { assertSesSendDestination, runSesFakeSend, sesSimulatorAllowlist, sesSimulatorRecipient } from '../test-providers-dist/scenarios/ses.js'
import { assertSesSnsCertUrl, isSignedBounceNotification, sesSnsAllowlist, sesSnsRecipient, signedBounceNotice } from '../test-providers-dist/scenarios/ses-sns.js'
import { assertTwilioSmsPost, runTwilioSmsFakeSend, twilioSmsLiveAllowlist, twilioSmsLiveRecipient } from '../test-providers-dist/scenarios/twilio-sms.js'
import {
  FAKE_MESSAGE_ID,
  applyBrevoSandboxHeader,
  assertBrevoSandboxPost,
  brevoLiveAllowlist,
  brevoLiveRecipient,
  runBrevoFakeSend,
} from '../test-providers-dist/scenarios/brevo.js'
import {
  FAKE_SLACK_WEBHOOK,
  assertSlackWebhookOk,
  assertSlackWebhookPost,
  runSlackFakeSend,
  slackLiveAllowlist,
  slackLiveText,
} from '../test-providers-dist/scenarios/slack.js'
import {
  FAKE_DISCORD_WEBHOOK,
  assertDiscordWebhookPost,
  discordLiveAllowlist,
  discordLiveContent,
  discordWebhookAccepted,
  runDiscordFakeSend,
} from '../test-providers-dist/scenarios/discord.js'
import {
  FAKE_SMTP_TO,
  emptyObservation,
  observeSmtpCaptureSocket,
  runSmtpFakeSend,
} from '../test-providers-dist/scenarios/smtp.js'
import {
  FAKE_VONAGE_TO,
  assertVonageSmsPost,
  isVonageLiveMessageId,
  runVonageSmsFakeSend,
  vonageSmsAcceptedId,
  vonageSmsLiveBody,
} from '../test-providers-dist/scenarios/vonage-sms.js'
import {
  FAKE_TELEGRAM_BOT_TOKEN,
  FAKE_TELEGRAM_BOT_USERNAME,
  FAKE_TELEGRAM_CHAT_ID,
  assertTelegramSendPost,
  proveTelegramGetMe,
  runTelegramFakeSend,
  telegramGetMeUrl,
  telegramLiveText,
  telegramSendAcceptedId,
} from '../test-providers-dist/scenarios/telegram.js'
import {
  FAKE_WEB_PUSH_ENDPOINT,
  assertWebPushPost,
  createFakeWebPushSubscription,
  runWebPushFakeSend,
  webPushAccepted,
  webPushExpired,
} from '../test-providers-dist/scenarios/web-push.js'

const RESEND_OUTBOUND = new Set(['resend-send-delivered', 'resend-send-bounced', 'resend-send-complained'])
const SES_SIMULATOR = new Set(['ses-simulator-success', 'ses-simulator-bounce'])
const TWILIO_SMS = new Set(['twilio-sms-test-credentials-success', 'twilio-sms-test-credentials-invalid-to'])
const BREVO_SANDBOX = new Set(['brevo-sandbox-template-send'])
const SLACK_WEBHOOK = new Set(['slack-incoming-webhook-send'])
const DISCORD_WEBHOOK = new Set(['discord-webhook-send'])
const SMTP_CAPTURE = new Set(['smtp-capture-send'])
const VONAGE_SMS = new Set(['vonage-sms-verified-send'])
const TELEGRAM = new Set(['telegram-getme-and-send'])
const WEB_PUSH = new Set(['web-push-stored-subscription'])
const RESEND_INBOUND = new Set(['resend-inbound-signed'])
const SES_SNS = new Set(['ses-sns-signed'])
const LANDED = new Set([...RESEND_OUTBOUND, ...SES_SIMULATOR, ...TWILIO_SMS, ...BREVO_SANDBOX, ...SLACK_WEBHOOK, ...DISCORD_WEBHOOK, ...SMTP_CAPTURE, ...VONAGE_SMS, ...TELEGRAM, ...WEB_PUSH, ...RESEND_INBOUND, ...SES_SNS])

const FEATURES = new Set<string>(FEATURE_IDS)

test('provider live catalog lists every required path once', () => {
  const ids = scenarios.map((scenario) => scenario.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual([...ids].sort(), [...REQUIRED_PATHS].sort())
  for (const scenario of scenarios) {
    const hasSkip = typeof scenario.skipReason === 'string' && scenario.skipReason.trim() !== ''
    const hasRun = typeof scenario.run === 'function'
    assert.equal(hasSkip || hasRun, true, `${scenario.id} has neither a scenario nor a skip reason`)
    assert.equal(typeof scenario.provider, 'string')
    assert.equal(Array.isArray(scenario.features), true)
    assert.equal(scenario.tier === 'api' || scenario.tier === 'webhook', true)
    assert.equal(Array.isArray(scenario.requires), true)
    for (const feature of scenario.features) {
      assert.equal(FEATURES.has(feature), true, `${scenario.id} names unknown feature ${feature}`)
    }
  }
})

test('providerLive map is generated from the catalog and stays skipped', () => {
  const expected = providerLiveMap()
  const docs = JSON.parse(readFileSync(new URL('../../../docs/agents/capabilities.json', import.meta.url), 'utf8')) as {
    providerLiveSuite: string
    providerLive: Record<string, string>
    features: Record<string, { tested: boolean }>
  }
  const pkg = JSON.parse(readFileSync(new URL('../capabilities.json', import.meta.url), 'utf8')) as {
    providerLiveSuite: string
    providerLive: Record<string, string>
  }
  assert.equal(docs.providerLiveSuite, 'tested')
  assert.equal(pkg.providerLiveSuite, 'tested')
  assert.deepEqual(docs.providerLive, expected)
  assert.deepEqual(pkg.providerLive, expected)
  assert.equal(Object.values(expected).every((value) => value.startsWith('skipped: ')), true)
  assert.equal(expected['resend-send-delivered'], 'skipped: live run not recorded yet')
  assert.equal(expected['ses-simulator-success'], 'skipped: live run not recorded yet')
  assert.equal(expected['twilio-sms-test-credentials-success'], 'skipped: live run not recorded yet')
  assert.equal(expected['brevo-sandbox-template-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['slack-incoming-webhook-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['discord-webhook-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['smtp-capture-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['vonage-sms-verified-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['telegram-getme-and-send'], 'skipped: live run not recorded yet')
  assert.equal(expected['web-push-stored-subscription'], 'skipped: live run not recorded yet')
  assert.equal(expected['resend-inbound-signed'], 'skipped: live run not recorded yet')
  assert.equal(expected['ses-sns-signed'], 'skipped: live run not recorded yet')
  assert.equal(expected['twilio-whatsapp'], 'skipped: sandbox needs a phone join, a 3-day session, and approved templates')
  assert.equal(expected['twilio-sms-live-delivery'], 'skipped: needs a real handset and a public webhook')
  assert.equal(expected['production-inbox-or-phone'], 'skipped: never claimed')
  assert.equal(docs.features.resend?.tested, true)
  assert.equal(docs.features.ses?.tested, true)
  assert.equal(docs.features['twilio-sms']?.tested, true)
  assert.equal(docs.features.brevo?.tested, true)
  assert.equal(docs.features.slack?.tested, true)
  assert.equal(docs.features.discord?.tested, true)
  assert.equal(docs.features.smtp?.tested, true)
  assert.equal(docs.features['vonage-sms']?.tested, true)
  assert.equal(docs.features.telegram?.tested, true)
  assert.equal(docs.features['web-push']?.tested, true)
  for (const id of PHASE1_PATHS) {
    const row = scenarios.find((scenario) => scenario.id === id)
    assert.equal(row?.skipReason, undefined)
    assert.equal(typeof row?.run, 'function')
  }
})

test('provider live catalog keeps permanent skips skipped and does not call a provider', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('catalog test must not open a network socket')
  }) as typeof fetch
  try {
    for (const scenario of scenarios) {
      if (LANDED.has(scenario.id)) {
        assert.equal(scenario.skipReason, undefined)
        assert.equal(scenario.claimSkipReason, 'live run not recorded yet')
        assert.equal(scenario.liveRecorded, undefined)
        assert.equal(typeof scenario.run, 'function')
        if (RESEND_OUTBOUND.has(scenario.id)) {
          const event = scenario.id.endsWith('bounced') ? 'bounced' : scenario.id.endsWith('complained') ? 'complained' : 'delivered'
          assert.deepEqual(scenario.allowlist, resendLiveAllowlist(event))
          assert.equal(scenario.requires.includes('NOTIVORA_RESEND_API_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_EMAIL_FROM'), true)
        }
        if (SES_SIMULATOR.has(scenario.id)) {
          const kind = scenario.id.endsWith('bounce') ? 'bounce' : 'success'
          assert.deepEqual(scenario.allowlist, sesSimulatorAllowlist(kind))
          assert.equal(scenario.requires.includes('NOTIVORA_SES_ACCESS_KEY_ID'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_SES_SECRET_ACCESS_KEY'), true)
        }
        if (TWILIO_SMS.has(scenario.id)) {
          const kind = scenario.id.endsWith('invalid-to') ? 'invalid-to' : 'success'
          assert.deepEqual(scenario.allowlist, twilioSmsLiveAllowlist(kind))
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_TWILIO_TEST'), true)
        }
        if (BREVO_SANDBOX.has(scenario.id)) {
          assert.deepEqual(scenario.allowlist, brevoLiveAllowlist())
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID'), true)
        }
        if (SLACK_WEBHOOK.has(scenario.id)) {
          assert.deepEqual(scenario.allowlist, slackLiveAllowlist())
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL'), true)
        }
        if (DISCORD_WEBHOOK.has(scenario.id)) {
          assert.deepEqual(scenario.allowlist, discordLiveAllowlist())
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL'), true)
        }
        if (SMTP_CAPTURE.has(scenario.id)) {
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_SMTP_URL'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_EMAIL_FROM'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_SMTP_TO'), true)
        }
        if (VONAGE_SMS.has(scenario.id)) {
          assert.equal(scenario.requires.includes('NOTIVORA_VONAGE_API_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_VONAGE_API_SECRET'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_VONAGE_SMS_FROM'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_VONAGE_TO'), true)
        }
        if (TELEGRAM.has(scenario.id)) {
          assert.equal(scenario.requires.includes('NOTIVORA_TELEGRAM_BOT_TOKEN'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_TELEGRAM_BOT_USERNAME'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_TELEGRAM_WEBHOOK_SECRET'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID'), true)
        }
        if (WEB_PUSH.has(scenario.id)) {
          assert.equal(scenario.requires.includes('NOTIVORA_VAPID_PUBLIC_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_VAPID_PRIVATE_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_VAPID_SUBJECT'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION'), true)
        }
        if (RESEND_INBOUND.has(scenario.id)) {
          assert.equal(scenario.requires.includes('NOTIVORA_RESEND_API_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_EMAIL_FROM'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_RESEND_WEBHOOK_SECRET'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_REPLY_DOMAIN'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL'), true)
        }
        if (SES_SNS.has(scenario.id)) {
          assert.deepEqual(scenario.allowlist, sesSnsAllowlist())
          assert.equal(scenario.requires.includes('NOTIVORA_SES_ACCESS_KEY_ID'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_SES_SECRET_ACCESS_KEY'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_EMAIL_FROM'), true)
          assert.equal(scenario.requires.includes('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL'), true)
        }
        continue
      }
      assert.equal(typeof scenario.skipReason, 'string')
      assert.notEqual(scenario.skipReason?.trim(), '')
      await assert.rejects(() => scenario.run(), /this path has no live scenario/)
    }
    assert.equal(
      scenarios.find((scenario) => scenario.id === 'twilio-whatsapp')?.skipReason,
      'sandbox needs a phone join, a 3-day session, and approved templates',
    )
    assert.equal(
      scenarios.find((scenario) => scenario.id === 'twilio-sms-live-delivery')?.skipReason,
      'needs a real handset and a public webhook',
    )
    assert.equal(scenarios.find((scenario) => scenario.id === 'production-inbox-or-phone')?.skipReason, 'never claimed')
    assert.equal(
      scenarios.some((scenario) => scenario.id.includes('whatsapp') && !scenario.skipReason),
      false,
    )
    assert.equal(existsSync(new URL('../test-providers/scenarios/whatsapp.ts', import.meta.url)), false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('landed live scenarios refuse a destination that is not on the allowlist', () => {
  const files: Record<string, string> = {
    'resend.ts': 'assertResendLiveDestination',
    'ses.ts': 'assertSesLiveDestination',
    'twilio-sms.ts': 'assertTwilioMagicDestination',
    'brevo.ts': 'assertBrevoLiveDestination',
    'slack.ts': 'assertSlackLiveWebhook',
    'discord.ts': 'assertDiscordLiveWebhook',
    'smtp.ts': 'assertSmtpLiveDestination',
    'vonage-sms.ts': 'assertVonageLiveDestination',
    'telegram.ts': 'assertTelegramLiveChatId',
    'web-push.ts': 'assertWebPushLiveEndpoint',
    'resend-inbound.ts': 'assertResendInboundDestination',
    'ses-sns.ts': 'assertSesLiveDestination',
  }
  for (const [file, helper] of Object.entries(files)) {
    const text = readFileSync(new URL(`../test-providers/scenarios/${file}`, import.meta.url), 'utf8')
    assert.equal(text.includes(helper), true, `${file} must refuse a destination that is not on the allowlist`)
  }
})

test('provider live suite skips every path with no secrets and writes a redacted report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notivora-provider-live-'))
  const report = join(dir, 'report.json')
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: [], scenarios: [], report }, {})
    assert.equal(code, 0)
    assert.equal(lines.length, REQUIRED_PATHS.length)
    assert.equal(lines.every((line) => line.startsWith('skipped: ')), true)
    const json = JSON.parse(readFileSync(report, 'utf8')) as {
      entries: Array<{ id: string; status: string; durationMs: number; requestIds: string[] }>
    }
    assert.equal(json.entries.length, REQUIRED_PATHS.length)
    assert.equal(json.entries.every((entry) => entry.status === 'skipped'), true)
    assert.equal(json.entries.every((entry) => Array.isArray(entry.requestIds)), true)
    const markdown = readFileSync(join(dir, 'report.md'), 'utf8')
    assert.match(markdown, /duration|ms\)/)
    assert.equal(markdown.includes('re_'), false)
  } finally {
    console.log = originalLog
    rmSync(dir, { recursive: true, force: true })
  }
})

test('provider live Resend fake send stays offline and stores a provider message id', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Resend send must not open a network socket')
  }) as typeof fetch
  try {
    for (const event of ['delivered', 'bounced', 'complained'] as const) {
      const result = await runResendFakeSend(event, `offline${event}`)
      assert.equal(result.providerMessageId, 're_1')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Resend last_event matching accepts later delivered events and retries a missing retrieve', async () => {
  assert.equal(resendLastEventMatches('delivered', 'delivered'), true)
  assert.equal(resendLastEventMatches('delivered', 'opened'), true)
  assert.equal(resendLastEventMatches('delivered', 'clicked'), true)
  assert.equal(resendLastEventMatches('delivered', 'sent'), false)
  assert.equal(resendLastEventMatches('bounced', 'bounced'), true)
  assert.equal(resendLastEventMatches('complained', 'delivered'), false)
  assert.equal(resendLastEventMatches('complained', 'complained'), true)
  assert.equal(resendPollRetryable(404), true)
  assert.equal(resendPollRetryable(429), true)
  assert.equal(resendPollRetryable(503), true)
  assert.equal(resendPollRetryable(401), false)

  const destination = resendLiveRecipient('delivered', 'poll1')
  let calls = 0
  await pollLastEvent(
    'email_1',
    'delivered',
    destination,
    { NOTIVORA_RESEND_API_KEY: 're_test_poll' },
    (async () => {
      calls += 1
      if (calls === 1) return new Response('missing', { status: 404 })
      return new Response(JSON.stringify({ last_event: 'opened', to: [destination] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
  )
  assert.equal(calls, 2)

  await assert.rejects(
    () =>
      pollLastEvent(
        'email_2',
        'complained',
        resendLiveRecipient('complained', 'poll2'),
        { NOTIVORA_RESEND_API_KEY: 're_test_poll' },
        (async () =>
          new Response(JSON.stringify({ last_event: 'delivered', to: ['user@example.com'] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })) as typeof fetch,
      ),
    /allowlisted destination/,
  )
})

test('provider live SES fake send stays offline and stores a MessageId', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake SES send must not open a network socket')
  }) as typeof fetch
  try {
    for (const kind of ['success', 'bounce'] as const) {
      const result = await runSesFakeSend(kind, `offline${kind}`)
      assert.equal(result.providerMessageId, 'ses-message-1')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live SES SNS skips with no secrets and does not call AWS', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing SES SNS secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['ses'], scenarios: ['ses-sns-signed'] }, {})
    assert.equal(code, 0)
    assert.equal(lines[0]?.startsWith('skipped: ses-sns-signed'), true)
    assert.equal(lines.join('\n').includes('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL'), true)
    const missingUrl: string[] = []
    console.log = (message?: unknown) => {
      missingUrl.push(String(message ?? ''))
    }
    const missingCode = await runSuite(
      { providers: ['ses'], scenarios: ['ses-sns-signed'] },
      {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        NOTIVORA_EMAIL_FROM: 'suite@example.com',
      },
    )
    assert.equal(missingCode, 0)
    assert.equal(missingUrl[0]?.includes('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL'), true)
    assert.equal(missingUrl.join('\n').includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), false)
    const missingFrom: string[] = []
    console.log = (message?: unknown) => {
      missingFrom.push(String(message ?? ''))
    }
    const missingFromCode = await runSuite(
      { providers: ['ses'], scenarios: ['ses-sns-signed'] },
      {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
      },
    )
    assert.equal(missingFromCode, 0)
    assert.equal(missingFrom[0]?.includes('NOTIVORA_EMAIL_FROM'), true)
    assert.equal(missingFrom.join('\n').includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['ses'], scenarios: ['ses-sns-signed'] },
          {
            NOTIVORA_SES_REGION: 'eu-west-1',
            NOTIVORA_SES_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
            NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'http://127.0.0.1:8787',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL is present but invalid/,
    )
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live SES simulator skips with no secrets and does not call AWS', async () => {
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['ses'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: ses-simulator-success', 'skipped: ses-simulator-bounce', 'skipped: ses-sns-signed'],
    )
  } finally {
    console.log = originalLog
  }

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['ses'], scenarios: ['ses-simulator-success'] },
        {
          NOTIVORA_SES_REGION: 'eu-west-1',
          NOTIVORA_SES_ACCESS_KEY_ID: 'not-an-access-key',
          NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
          NOTIVORA_EMAIL_FROM: 'suite@example.com',
        },
      ),
    /NOTIVORA_SES_ACCESS_KEY_ID is present but invalid/,
  )
})

test('provider live SES SNS skips when the optional peer is missing', async (t) => {
  if (await sesPeerInstalled()) {
    t.skip('SES peer is installed in this environment')
    return
  }
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite(
      { providers: ['ses'], scenarios: ['ses-sns-signed'] },
      {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        NOTIVORA_EMAIL_FROM: 'suite@example.com',
        NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
      },
    )
    assert.equal(code, 0)
    assert.equal(lines[0]?.includes('@aws-sdk/client-sesv2 is not installed'), true)
    assert.equal(lines.join('\n').includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), false)
  } finally {
    console.log = originalLog
  }
})

test('provider live SES simulator skips when the optional peer is missing', async (t) => {
  if (await sesPeerInstalled()) {
    t.skip('SES peer is installed in this environment')
    return
  }
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite(
      { providers: ['ses'], scenarios: ['ses-simulator-success', 'ses-simulator-bounce'] },
      {
        NOTIVORA_SES_REGION: 'eu-west-1',
        NOTIVORA_SES_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        NOTIVORA_SES_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        NOTIVORA_EMAIL_FROM: 'suite@example.com',
      },
    )
    assert.equal(code, 0)
    assert.equal(lines.every((line) => line.includes('@aws-sdk/client-sesv2 is not installed')), true)
    assert.equal(lines.join('\n').includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), false)
  } finally {
    console.log = originalLog
  }
})

test('provider live Twilio SMS fake send stays offline and records success or invalid-to', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Twilio send must not open a network socket')
  }) as typeof fetch
  try {
    const success = await runTwilioSmsFakeSend('success', 'offlinesuccess')
    assert.equal(success.providerMessageId, 'SM_1')
    const invalid = await runTwilioSmsFakeSend('invalid-to', 'offlineinvalid')
    assert.equal(invalid.providerMessageId, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Twilio SMS skips with no secrets or a missing test flag', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Twilio secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['twilio-sms'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      [
        'skipped: twilio-sms-test-credentials-success',
        'skipped: twilio-sms-test-credentials-invalid-to',
        'skipped: twilio-sms-live-delivery',
      ],
    )

    const missingFlag: string[] = []
    console.log = (message?: unknown) => {
      missingFlag.push(String(message ?? ''))
    }
    const missingFlagCode = await runSuite(
      { providers: ['twilio-sms'], scenarios: ['twilio-sms-test-credentials-success'] },
      {
        NOTIVORA_TWILIO_ACCOUNT_SID: 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        NOTIVORA_TWILIO_AUTH_TOKEN: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        NOTIVORA_TWILIO_SMS_FROM: '+15005550006',
      },
    )
    assert.equal(missingFlagCode, 0)
    assert.equal(missingFlag[0]?.includes('NOTIVORA_PROVIDER_LIVE_TWILIO_TEST'), true)
    assert.equal(missingFlag.join('\n').includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), false)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['twilio-sms'], scenarios: ['twilio-sms-test-credentials-success'] },
        {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_AUTH_TOKEN: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_SMS_FROM: '+15555550100',
          NOTIVORA_PROVIDER_LIVE_TWILIO_TEST: '1',
        },
      ),
    /NOTIVORA_TWILIO_SMS_FROM is present but invalid/,
  )

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['twilio-sms'], scenarios: ['twilio-sms-test-credentials-success'] },
        {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_AUTH_TOKEN: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_SMS_FROM: '+15005550006',
          NOTIVORA_PROVIDER_LIVE_TWILIO_TEST: '0',
        },
      ),
    /NOTIVORA_PROVIDER_LIVE_TWILIO_TEST is present but invalid/,
  )

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['twilio-sms'], scenarios: ['twilio-sms-test-credentials-success'] },
        {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'not-a-sid',
          NOTIVORA_TWILIO_AUTH_TOKEN: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_SMS_FROM: '+15005550006',
          NOTIVORA_PROVIDER_LIVE_TWILIO_TEST: '1',
        },
      ),
    /NOTIVORA_TWILIO_ACCOUNT_SID is present but invalid/,
  )

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['twilio-sms'], scenarios: ['twilio-sms-test-credentials-success'] },
        {
          NOTIVORA_TWILIO_ACCOUNT_SID: 'ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          NOTIVORA_TWILIO_AUTH_TOKEN: 'not-a-twilio-token',
          NOTIVORA_TWILIO_SMS_FROM: '+15005550006',
          NOTIVORA_PROVIDER_LIVE_TWILIO_TEST: '1',
        },
      ),
    /NOTIVORA_TWILIO_AUTH_TOKEN is present but invalid/,
  )
})

test('provider live Brevo fake send stays offline and stores a messageId', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Brevo send must not open a network socket')
  }) as typeof fetch
  try {
    const result = await runBrevoFakeSend('offlinebrevo')
    assert.equal(result.providerMessageId, FAKE_MESSAGE_ID)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Brevo sandbox skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Brevo secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['brevo'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: brevo-sandbox-template-send'],
    )
    assert.equal(lines.join('\n').includes('xkeysib-'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['brevo'], scenarios: ['brevo-sandbox-template-send'] },
          {
            NOTIVORA_BREVO_API_KEY: 'not-a-brevo-key',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID: '12',
          },
        ),
      /NOTIVORA_BREVO_API_KEY is present but invalid/,
    )

    await assert.rejects(
      () =>
        runSuite(
          { providers: ['brevo'], scenarios: ['brevo-sandbox-template-send'] },
          {
            NOTIVORA_BREVO_API_KEY: 'xkeysib-test-key',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID: '0',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID is present but invalid/,
    )

    const missingTemplate: string[] = []
    console.log = (message?: unknown) => {
      missingTemplate.push(String(message ?? ''))
    }
    const codeMissingTemplate = await runSuite(
      { providers: ['brevo'], scenarios: ['brevo-sandbox-template-send'] },
      {
        NOTIVORA_BREVO_API_KEY: 'xkeysib-test-key',
        NOTIVORA_EMAIL_FROM: 'suite@example.com',
      },
    )
    assert.equal(codeMissingTemplate, 0)
    assert.equal(missingTemplate[0]?.startsWith('skipped: brevo-sandbox-template-send'), true)
    assert.equal(missingTemplate.join('\n').includes('NOTIVORA_PROVIDER_LIVE_BREVO_TEMPLATE_ID'), true)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Telegram fake send stays offline and stores a message id', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Telegram send must not open a network socket')
  }) as typeof fetch
  try {
    const result = await runTelegramFakeSend('offlinetelegram')
    assert.equal(result.providerMessageId, '42')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Telegram skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Telegram secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['telegram'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: telegram-getme-and-send'],
    )
    assert.equal(lines.join('\n').includes(FAKE_TELEGRAM_BOT_TOKEN), false)
    const missingChat: string[] = []
    console.log = (message?: unknown) => {
      missingChat.push(String(message ?? ''))
    }
    const missingChatCode = await runSuite(
      { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
      {
        NOTIVORA_TELEGRAM_BOT_TOKEN: '123456789:AAFakeTelegramTokenValue',
        NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_live_bot',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram_live_webhook',
      },
    )
    assert.equal(missingChatCode, 0)
    assert.equal(missingChat[0]?.includes('NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID'), true)
    assert.equal(missingChat.join('\n').includes('AAFakeTelegramTokenValue'), false)
    const missingUsername: string[] = []
    console.log = (message?: unknown) => {
      missingUsername.push(String(message ?? ''))
    }
    const missingUsernameCode = await runSuite(
      { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
      {
        NOTIVORA_TELEGRAM_BOT_TOKEN: '123456789:AAFakeTelegramTokenValue',
        NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram_live_webhook',
        NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID: FAKE_TELEGRAM_CHAT_ID,
      },
    )
    assert.equal(missingUsernameCode, 0)
    assert.equal(missingUsername[0]?.includes('NOTIVORA_TELEGRAM_BOT_USERNAME'), true)
    assert.equal(missingUsername.join('\n').includes('AAFakeTelegramTokenValue'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
          {
            NOTIVORA_TELEGRAM_BOT_TOKEN: '123456789:AAFakeTelegramTokenValue',
            NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_live_bot',
            NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram_live_webhook',
            NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID: 'chat-not-an-id',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
          {
            NOTIVORA_TELEGRAM_BOT_TOKEN: 'not-a-bot-token',
            NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_live_bot',
            NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram_live_webhook',
            NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID: FAKE_TELEGRAM_CHAT_ID,
          },
        ),
      /NOTIVORA_TELEGRAM_BOT_TOKEN is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
          {
            NOTIVORA_TELEGRAM_BOT_TOKEN: '123456789:AAFakeTelegramTokenValue',
            NOTIVORA_TELEGRAM_BOT_USERNAME: 'x',
            NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'telegram_live_webhook',
            NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID: FAKE_TELEGRAM_CHAT_ID,
          },
        ),
      /NOTIVORA_TELEGRAM_BOT_USERNAME is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['telegram'], scenarios: ['telegram-getme-and-send'] },
          {
            NOTIVORA_TELEGRAM_BOT_TOKEN: '123456789:AAFakeTelegramTokenValue',
            NOTIVORA_TELEGRAM_BOT_USERNAME: 'notivora_live_bot',
            NOTIVORA_TELEGRAM_WEBHOOK_SECRET: 'bad secret',
            NOTIVORA_PROVIDER_LIVE_TELEGRAM_CHAT_ID: FAKE_TELEGRAM_CHAT_ID,
          },
        ),
      /NOTIVORA_TELEGRAM_WEBHOOK_SECRET is present but invalid/,
    )
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Web Push fake send stays offline and omits subscription secrets', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Web Push send must not open a network socket')
  }) as typeof fetch
  try {
    await runWebPushFakeSend('offlinewebpush')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Web Push skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Web Push secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['web-push'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: web-push-stored-subscription'],
    )
    const vapid = generateVapidKeys()
    const missingSubscription: string[] = []
    console.log = (message?: unknown) => {
      missingSubscription.push(String(message ?? ''))
    }
    const missingCode = await runSuite(
      { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
      {
        NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
        NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
        NOTIVORA_VAPID_SUBJECT: vapid.subject,
      },
    )
    assert.equal(missingCode, 0)
    assert.equal(missingSubscription[0]?.includes('NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION'), true)
    assert.equal(missingSubscription.join('\n').includes(vapid.privateKey), false)
    const fake = createFakeWebPushSubscription()
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
          {
            NOTIVORA_VAPID_PUBLIC_KEY: 'not-a-vapid-key',
            NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
            NOTIVORA_VAPID_SUBJECT: vapid.subject,
            NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION: JSON.stringify(fake),
          },
        ),
      /NOTIVORA_VAPID_PUBLIC_KEY is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
          {
            NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
            NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
            NOTIVORA_VAPID_SUBJECT: vapid.subject,
            NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION: JSON.stringify({
              endpoint: 'https://push.example/subscription',
              keys: fake.keys,
            }),
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
          {
            NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
            NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
            NOTIVORA_VAPID_SUBJECT: 'mailto:',
            NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION: JSON.stringify(fake),
          },
        ),
      /NOTIVORA_VAPID_SUBJECT is present but invalid/,
    )
    const expiredLines: string[] = []
    console.log = (message?: unknown) => {
      expiredLines.push(String(message ?? ''))
    }
    globalThis.fetch = (async () => new Response(null, { status: 410 })) as typeof fetch
    const expiredCode = await runSuite(
      { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
      {
        NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
        NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
        NOTIVORA_VAPID_SUBJECT: vapid.subject,
        NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION: JSON.stringify(fake),
      },
    )
    assert.equal(expiredCode, 0)
    assert.equal(expiredLines[0]?.startsWith('skipped: web-push-stored-subscription'), true)
    assert.equal(expiredLines.join('\n').includes('subscription expired'), true)
    assert.equal(expiredLines.join('\n').includes(vapid.privateKey), false)
    assert.equal(expiredLines.join('\n').includes(fake.keys.auth), false)
    const goneLines: string[] = []
    console.log = (message?: unknown) => {
      goneLines.push(String(message ?? ''))
    }
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch
    const goneCode = await runSuite(
      { providers: ['web-push'], scenarios: ['web-push-stored-subscription'] },
      {
        NOTIVORA_VAPID_PUBLIC_KEY: vapid.publicKey,
        NOTIVORA_VAPID_PRIVATE_KEY: vapid.privateKey,
        NOTIVORA_VAPID_SUBJECT: vapid.subject,
        NOTIVORA_PROVIDER_LIVE_WEB_PUSH_SUBSCRIPTION: JSON.stringify(fake),
      },
    )
    assert.equal(goneCode, 0)
    assert.equal(goneLines[0]?.startsWith('skipped: web-push-stored-subscription'), true)
    assert.equal(goneLines.join('\n').includes('subscription expired'), true)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Vonage SMS fake send stays offline and stores a message id', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Vonage send must not open a network socket')
  }) as typeof fetch
  try {
    const result = await runVonageSmsFakeSend('offlinevonage')
    assert.equal(result.providerMessageId, 'vonage_1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Vonage SMS skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Vonage secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['vonage-sms'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: vonage-sms-verified-send'],
    )
    assert.equal(lines.join('\n').includes('vonage_test_helper_secret'), false)
    const missingTo: string[] = []
    console.log = (message?: unknown) => {
      missingTo.push(String(message ?? ''))
    }
    const missingToCode = await runSuite(
      { providers: ['vonage-sms'], scenarios: ['vonage-sms-verified-send'] },
      {
        NOTIVORA_VONAGE_API_KEY: 'vonagekey',
        NOTIVORA_VONAGE_API_SECRET: 'vonage_test_secret',
        NOTIVORA_VONAGE_SMS_FROM: 'NotiVora',
      },
    )
    assert.equal(missingToCode, 0)
    assert.equal(missingTo[0]?.includes('NOTIVORA_PROVIDER_LIVE_VONAGE_TO'), true)
    assert.equal(missingTo.join('\n').includes('vonage_test_secret'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['vonage-sms'], scenarios: ['vonage-sms-verified-send'] },
          {
            NOTIVORA_VONAGE_API_KEY: 'vonagekey',
            NOTIVORA_VONAGE_API_SECRET: 'vonage_test_secret',
            NOTIVORA_VONAGE_SMS_FROM: 'NotiVora',
            NOTIVORA_PROVIDER_LIVE_VONAGE_TO: '15555550199',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_VONAGE_TO is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['vonage-sms'], scenarios: ['vonage-sms-verified-send'] },
          {
            NOTIVORA_VONAGE_API_KEY: 'vonagekey',
            NOTIVORA_VONAGE_API_SECRET: 'short',
            NOTIVORA_VONAGE_SMS_FROM: 'NotiVora',
            NOTIVORA_PROVIDER_LIVE_VONAGE_TO: FAKE_VONAGE_TO,
          },
        ),
      /NOTIVORA_VONAGE_API_SECRET is present but invalid/,
    )
    const missingFrom: string[] = []
    console.log = (message?: unknown) => {
      missingFrom.push(String(message ?? ''))
    }
    const missingFromCode = await runSuite(
      { providers: ['vonage-sms'], scenarios: ['vonage-sms-verified-send'] },
      {
        NOTIVORA_VONAGE_API_KEY: 'vonagekey',
        NOTIVORA_VONAGE_API_SECRET: 'vonage_test_secret',
        NOTIVORA_PROVIDER_LIVE_VONAGE_TO: FAKE_VONAGE_TO,
      },
    )
    assert.equal(missingFromCode, 0)
    assert.equal(missingFrom[0]?.includes('NOTIVORA_VONAGE_SMS_FROM'), true)
    assert.equal(missingFrom.join('\n').includes('vonage_test_secret'), false)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live SMTP fake send stays offline and omits the SMTP URL', async () => {
  const originalFetch = globalThis.fetch
  const originalNetConnect = net.connect
  const originalTlsConnect = tls.connect
  globalThis.fetch = (async () => {
    throw new Error('fake SMTP send must not open a network socket')
  }) as typeof fetch
  net.connect = (() => {
    throw new Error('fake SMTP send must not open a network socket')
  }) as typeof net.connect
  tls.connect = (() => {
    throw new Error('fake SMTP send must not open a network socket')
  }) as typeof tls.connect
  try {
    await runSmtpFakeSend('offlinesmtp')
  } finally {
    globalThis.fetch = originalFetch
    net.connect = originalNetConnect
    tls.connect = originalTlsConnect
  }
})

test('provider live SMTP observer ignores message bodies and waits for DATA accept', async () => {
  const writes: string[] = []
  const replies = [
    { code: 235, text: '235 2.7.0 Authentication successful' },
    { code: 250, text: '250 2.1.0 Ok' },
    { code: 354, text: '354 End data with <CR><LF>.<CR><LF>' },
    { code: 250, text: '250 2.0.0 queued as smtp_1' },
  ]
  const inner: SmtpSocket = {
    async write(chunk) {
      writes.push(chunk)
    },
    async readReply() {
      const reply = replies.shift()
      if (!reply) throw new Error('missing fake SMTP reply')
      return reply
    },
    async startTls() {
      return
    },
    async close() {
      return
    },
  }
  const state = emptyObservation()
  const socket = observeSmtpCaptureSocket(inner, state, FAKE_SMTP_TO)
  await socket.write('AUTH PLAIN dGVzdA==\r\n')
  await socket.readReply()
  assert.equal(state.auth, true)
  await socket.write(`RCPT TO:<${FAKE_SMTP_TO}>\r\n`)
  await socket.readReply()
  assert.equal(state.accepted, false)
  await socket.write('DATA\r\n')
  await socket.readReply()
  assert.equal(state.accepted, false)
  await socket.write(`Subject: check\r\n\r\nRCPT TO:<other@example.com>\r\nSTARTTLS\r\n.\r\n`)
  assert.deepEqual(state.recipients, [FAKE_SMTP_TO])
  assert.equal(state.accepted, false)
  await socket.readReply()
  assert.equal(state.accepted, true)
  await socket.startTls()
  assert.equal(state.startTls, true)
  assert.equal(writes.length, 4)
})

test('provider live SMTP capture skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  const originalNetConnect = net.connect
  const originalTlsConnect = tls.connect
  globalThis.fetch = (async () => {
    throw new Error('missing SMTP secrets must not open a network socket')
  }) as typeof fetch
  net.connect = (() => {
    throw new Error('missing SMTP secrets must not open a network socket')
  }) as typeof net.connect
  tls.connect = (() => {
    throw new Error('missing SMTP secrets must not open a network socket')
  }) as typeof tls.connect
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['smtp'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: smtp-capture-send'],
    )
    assert.equal(lines.join('\n').includes('smtp://'), false)
    assert.equal(lines.join('\n').includes('smtps://'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['smtp'], scenarios: ['smtp-capture-send'] },
          {
            NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'https://smtp.example.test',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_SMTP_TO: FAKE_SMTP_TO,
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_SMTP_URL is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['smtp'], scenarios: ['smtp-capture-send'] },
          {
            NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'smtp://sandbox.smtp.mailtrap.io:2525',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_SMTP_TO: FAKE_SMTP_TO,
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_SMTP_URL is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['smtp'], scenarios: ['smtp-capture-send'] },
          {
            NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'smtp://user:secret@sandbox.smtp.mailtrap.io:2525',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_SMTP_TO: 'not-an-email',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_SMTP_TO is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['smtp'], scenarios: ['smtp-capture-send'] },
          {
            NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'smtp://user@sandbox.smtp.mailtrap.io:2525',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_PROVIDER_LIVE_SMTP_TO: FAKE_SMTP_TO,
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_SMTP_URL is present but invalid/,
    )
    const missingFrom: string[] = []
    console.log = (message?: unknown) => {
      missingFrom.push(String(message ?? ''))
    }
    const missingFromCode = await runSuite(
      { providers: ['smtp'], scenarios: ['smtp-capture-send'] },
      {
        NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'smtp://user:secret@sandbox.smtp.mailtrap.io:2525',
        NOTIVORA_PROVIDER_LIVE_SMTP_TO: FAKE_SMTP_TO,
      },
    )
    assert.equal(missingFromCode, 0)
    assert.equal(missingFrom[0]?.includes('NOTIVORA_EMAIL_FROM'), true)
    assert.equal(missingFrom.join('\n').includes('smtp://'), false)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
    net.connect = originalNetConnect
    tls.connect = originalTlsConnect
  }
})

test('provider live Discord fake send stays offline and omits the webhook URL', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Discord send must not open a network socket')
  }) as typeof fetch
  try {
    const result = await runDiscordFakeSend('offlinediscord')
    assert.equal(result.providerMessageId, 'discord-message-1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Discord webhook skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Discord secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['discord'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: discord-webhook-send'],
    )
    assert.equal(lines.join('\n').includes('discord.com/api/webhooks/'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['discord'], scenarios: ['discord-webhook-send'] },
          { NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL: 'https://example.com/hooks' },
        ),
      /NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['discord'], scenarios: ['discord-webhook-send'] },
          { NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL: 'https://discord.com/' },
        ),
      /NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['discord'], scenarios: ['discord-webhook-send'] },
          { NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL: 'https://user:pass@discord.com/api/webhooks/1/secret' },
        ),
      /NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL is present but invalid/,
    )
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Slack fake send stays offline and omits the webhook URL', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Slack send must not open a network socket')
  }) as typeof fetch
  try {
    await runSlackFakeSend('offlineslack')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Slack webhook skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Slack secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['slack'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      ['skipped: slack-incoming-webhook-send'],
    )
    assert.equal(lines.join('\n').includes('hooks.slack.com/services/'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['slack'], scenarios: ['slack-incoming-webhook-send'] },
          { NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL: 'https://example.com/hooks' },
        ),
      /NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid/,
    )
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Resend outbound skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Resend secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['resend'], scenarios: ['resend-send-delivered'] }, {})
    assert.equal(code, 0)
    assert.equal(lines[0]?.startsWith('skipped: resend-send-delivered'), true)
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live Resend inbound fake send stays offline and stores a provider message id', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('fake Resend inbound send must not open a network socket')
  }) as typeof fetch
  try {
    const result = await runResendInboundFakeSend('offlineinbound')
    assert.equal(result.providerMessageId, 're_1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider live Resend inbound skips with no secrets and does not open a socket', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('missing Resend inbound secrets must not open a network socket')
  }) as typeof fetch
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['resend'], scenarios: ['resend-inbound-signed'] }, {})
    assert.equal(code, 0)
    assert.equal(lines[0]?.startsWith('skipped: resend-inbound-signed'), true)
    assert.equal(lines.join('\n').includes('NOTIVORA_REPLY_DOMAIN'), true)
    assert.equal(lines.join('\n').includes('NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL'), true)
    const missingDomain: string[] = []
    console.log = (message?: unknown) => {
      missingDomain.push(String(message ?? ''))
    }
    const missingCode = await runSuite(
      { providers: ['resend'], scenarios: ['resend-inbound-signed'] },
      {
        NOTIVORA_RESEND_API_KEY: 're_live_suite_key',
        NOTIVORA_EMAIL_FROM: 'suite@example.com',
        NOTIVORA_RESEND_WEBHOOK_SECRET: 'whsec_live_suite_secret',
        NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
      },
    )
    assert.equal(missingCode, 0)
    assert.equal(missingDomain[0]?.includes('NOTIVORA_REPLY_DOMAIN'), true)
    assert.equal(missingDomain.join('\n').includes('whsec_live_suite_secret'), false)
    const missingFrom: string[] = []
    console.log = (message?: unknown) => {
      missingFrom.push(String(message ?? ''))
    }
    const missingFromCode = await runSuite(
      { providers: ['resend'], scenarios: ['resend-inbound-signed'] },
      {
        NOTIVORA_RESEND_API_KEY: 're_live_suite_key',
        NOTIVORA_RESEND_WEBHOOK_SECRET: 'whsec_live_suite_secret',
        NOTIVORA_REPLY_DOMAIN: 'reply.example.com',
        NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
      },
    )
    assert.equal(missingFromCode, 0)
    assert.equal(missingFrom[0]?.includes('NOTIVORA_EMAIL_FROM'), true)
    assert.equal(missingFrom.join('\n').includes('whsec_live_suite_secret'), false)
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['resend'], scenarios: ['resend-inbound-signed'] },
          {
            NOTIVORA_RESEND_API_KEY: 're_live_suite_key',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_RESEND_WEBHOOK_SECRET: 'not-a-webhook-secret',
            NOTIVORA_REPLY_DOMAIN: 'reply.example.com',
            NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
          },
        ),
      /NOTIVORA_RESEND_WEBHOOK_SECRET is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['resend'], scenarios: ['resend-inbound-signed'] },
          {
            NOTIVORA_RESEND_API_KEY: 're_live_suite_key',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_RESEND_WEBHOOK_SECRET: 'whsec_live_suite_secret',
            NOTIVORA_REPLY_DOMAIN: 'not a domain',
            NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'https://hooks.example.com',
          },
        ),
      /NOTIVORA_REPLY_DOMAIN is present but invalid/,
    )
    await assert.rejects(
      () =>
        runSuite(
          { providers: ['resend'], scenarios: ['resend-inbound-signed'] },
          {
            NOTIVORA_RESEND_API_KEY: 're_live_suite_key',
            NOTIVORA_EMAIL_FROM: 'suite@example.com',
            NOTIVORA_RESEND_WEBHOOK_SECRET: 'whsec_live_suite_secret',
            NOTIVORA_REPLY_DOMAIN: 'reply.example.com',
            NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL: 'http://127.0.0.1:8787',
          },
        ),
      /NOTIVORA_PROVIDER_LIVE_PUBLIC_BASE_URL is present but invalid/,
    )
  } finally {
    console.log = originalLog
    globalThis.fetch = originalFetch
  }
})

test('provider live suite skips one provider and refuses a present invalid secret', async () => {
  const lines: string[] = []
  const originalLog = console.log
  console.log = (message?: unknown) => {
    lines.push(String(message ?? ''))
  }
  try {
    const code = await runSuite({ providers: ['resend'], scenarios: [] }, {})
    assert.equal(code, 0)
    assert.deepEqual(
      lines.map((line) => line.split(' — ')[0]),
      [
        'skipped: resend-send-delivered',
        'skipped: resend-send-bounced',
        'skipped: resend-send-complained',
        'skipped: resend-inbound-signed',
      ],
    )
  } finally {
    console.log = originalLog
  }

  await assert.rejects(
    () =>
      runSuite(
        { providers: ['resend'], scenarios: [] },
        { NOTIVORA_RESEND_API_KEY: 'live_not_a_resend_key', NOTIVORA_EMAIL_FROM: 'suite@example.com' },
      ),
    /NOTIVORA_RESEND_API_KEY is present but invalid/,
  )
})

test('provider live safety helpers refuse bad destinations and redact secrets', async () => {
  assert.throws(() => assertAllowlistedDestination('user@example.com', ['delivered+*@resend.dev']))
  assertAllowlistedDestination('delivered+abc@resend.dev', ['delivered+*@resend.dev'])
  assert.throws(() => assertResendLiveDestination('user@example.com', 'delivered'))
  assert.throws(() => assertResendLiveDestination('bounced+abc@resend.dev', 'delivered'))
  assertResendLiveDestination(resendLiveRecipient('delivered', 'abc123'), 'delivered')
  assert.throws(() => assertResendInboundDestination('user@example.com', 'reply.example.com'))
  assert.throws(() => assertResendInboundDestination('notivora-live+abc123@other.example.com', 'reply.example.com'))
  assertResendInboundDestination(resendInboundRecipient('reply.example.com', 'abc123'), 'reply.example.com')
  assert.throws(() => assertResendLivePublicBaseUrl('http://hooks.example.com'))
  assert.throws(() => assertResendLivePublicBaseUrl('https://127.0.0.1:8787'))
  assert.throws(() => assertResendLivePublicBaseUrl('https://user:pass@hooks.example.com'))
  assert.throws(() => assertResendLivePublicBaseUrl('https://hooks.example.com/notivora'))
  assert.throws(() => assertResendLivePublicBaseUrl('https://192.168.1.10'))
  assertResendLivePublicBaseUrl('https://hooks.example.com')
  assert.throws(() =>
    assertResendInboundReceivingGet('https://api.resend.com/emails/receiving/abc', { method: 'POST' }),
  )
  assertResendInboundReceivingGet('https://api.resend.com/emails/receiving/abc', { method: 'GET' })
  const inboundPost = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: resendInboundRecipient('reply.example.com', 'abc123'), subject: 'check', text: 'check' }),
  }
  assert.throws(() =>
    assertResendInboundEmailPost(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: 'user@example.com', subject: 'check', text: 'check' }),
      },
      resendInboundRecipient('reply.example.com', 'abc123'),
      'reply.example.com',
    ),
  )
  assertResendInboundEmailPost(
    'https://api.resend.com/emails',
    inboundPost,
    resendInboundRecipient('reply.example.com', 'abc123'),
    'reply.example.com',
  )
  assert.equal(redact('secret whsec_live_suite_secret'), 'secret [redacted]')
  assert.equal(
    readFileSync(new URL('../test-providers/scenarios/resend-inbound.ts', import.meta.url), 'utf8').includes('signSvixPayload'),
    false,
  )
  assert.equal(sesSnsRecipient(), 'bounce@simulator.amazonses.com')
  assert.throws(() => assertSesSnsCertUrl('https://example.com/cert.pem'))
  assert.throws(() => assertSesSnsCertUrl('http://sns.eu-west-1.amazonaws.com/cert.pem'))
  assert.throws(() => assertSesSnsCertUrl('https://user:pass@sns.eu-west-1.amazonaws.com/cert.pem'))
  assertSesSnsCertUrl('https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc.pem')
  assert.deepEqual(
    signedBounceNotice(
      JSON.stringify({
        Type: 'Notification',
        MessageId: 'sns-bounce-1',
        SignatureVersion: '1',
        Signature: 'dGVzdA==',
        SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem',
        Message: JSON.stringify({ notificationType: 'Bounce', mail: { messageId: 'ses-message-1' } }),
      }),
    ),
    { eventId: 'sns-bounce-1', mailMessageId: 'ses-message-1' },
  )
  assert.equal(
    isSignedBounceNotification(
      JSON.stringify({
        Type: 'Notification',
        MessageId: 'sns-bounce-1',
        SignatureVersion: '1',
        SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem',
        Message: JSON.stringify({ notificationType: 'Bounce', mail: { messageId: 'ses-message-1' } }),
      }),
    ),
    false,
  )
  assert.equal(
    isSignedBounceNotification(
      JSON.stringify({
        Type: 'SubscriptionConfirmation',
        MessageId: 'sns-subscribe-1',
        Signature: 'dGVzdA==',
        SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem',
      }),
    ),
    false,
  )
  assert.equal(
    readFileSync(new URL('../test-providers/scenarios/ses-sns.ts', import.meta.url), 'utf8').includes('snsVerifier'),
    false,
  )
  const resendPost = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: resendLiveRecipient('delivered', 'abc123'), subject: 'check', text: 'check' }),
  }
  assert.throws(() =>
    assertResendEmailPost(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: 'user@example.com', subject: 'check', text: 'check' }),
      },
      'delivered',
      resendLiveRecipient('delivered', 'abc123'),
    ),
  )
  assert.throws(() =>
    assertResendEmailPost(
      'https://example.com/emails',
      resendPost,
      'delivered',
      resendLiveRecipient('delivered', 'abc123'),
    ),
  )
  assert.throws(() =>
    assertResendEmailPost(
      'https://api.resend.com/emails',
      { method: 'GET', headers: resendPost.headers, body: resendPost.body },
      'delivered',
      resendLiveRecipient('delivered', 'abc123'),
    ),
  )
  assert.throws(() =>
    assertResendEmailPost(
      'https://api.resend.com/emails',
      { method: 'POST', body: resendPost.body },
      'delivered',
      resendLiveRecipient('delivered', 'abc123'),
    ),
  )
  assertResendEmailPost(
    'https://api.resend.com/emails',
    resendPost,
    'delivered',
    resendLiveRecipient('delivered', 'abc123'),
  )
  assert.throws(() => assertAllowlistedDestination('user@example.com', ['success@simulator.amazonses.com']))
  assert.throws(() => assertSesLiveDestination('user@example.com', 'success'))
  assert.throws(() => assertSesLiveDestination('bounce@simulator.amazonses.com', 'success'))
  assert.throws(() => assertSesLiveDestination('complaint@simulator.amazonses.com', 'success'))
  assertSesLiveDestination(sesSimulatorRecipient('success'), 'success')
  assertSesLiveDestination(sesSimulatorRecipient('bounce'), 'bounce')
  assert.throws(() =>
    assertSesSendDestination(
      {
        FromEmailAddress: 'suite@example.com',
        Destination: { ToAddresses: ['user@example.com'] },
        Content: { Simple: { Subject: { Data: 'x' }, Body: { Text: { Data: 'y' } } } },
      },
      'success',
    ),
  )
  assertSesSendDestination(
    {
      FromEmailAddress: 'suite@example.com',
      Destination: { ToAddresses: ['success@simulator.amazonses.com'] },
      Content: { Simple: { Subject: { Data: 'x' }, Body: { Text: { Data: 'y' } } } },
    },
    'success',
  )
  assert.throws(() => assertTwilioMagicDestination('+15555550100', 'success'))
  assert.throws(() => assertTwilioMagicDestination('+15005550001', 'success'))
  assertTwilioMagicDestination(twilioSmsLiveRecipient('success'), 'success')
  assertTwilioMagicDestination(twilioSmsLiveRecipient('invalid-to'), 'invalid-to')
  assert.throws(() => assertTwilioMagicFrom('+15555550100'))
  assertTwilioMagicFrom('+15005550006')
  const successPost = {
    method: 'POST',
    body: 'To=%2B15005550006&From=%2B15005550006&Body=check',
  }
  assert.throws(() =>
    assertTwilioSmsPost(
      'https://api.twilio.com/2010-04-01/Accounts/ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/Messages.json',
      { method: 'POST', body: 'To=%2B15555550100&From=%2B15005550006&Body=check' },
      'success',
      twilioSmsLiveRecipient('success'),
    ),
  )
  assert.throws(() =>
    assertTwilioSmsPost(
      'https://example.com/Messages.json',
      successPost,
      'success',
      twilioSmsLiveRecipient('success'),
    ),
  )
  assert.throws(() =>
    assertTwilioSmsPost(
      'https://api.twilio.com/2010-04-01/Accounts/ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/Messages.json',
      { method: 'GET', body: successPost.body },
      'success',
      twilioSmsLiveRecipient('success'),
    ),
  )
  assertTwilioSmsPost(
    'https://api.twilio.com/2010-04-01/Accounts/ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/Messages.json',
    successPost,
    'success',
    twilioSmsLiveRecipient('success'),
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_TWILIO_ACCOUNT_SID: 'not-a-sid' }, ['NOTIVORA_TWILIO_ACCOUNT_SID']),
    'NOTIVORA_TWILIO_ACCOUNT_SID is present but invalid',
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_TWILIO_AUTH_TOKEN: 'not-a-twilio-token' }, ['NOTIVORA_TWILIO_AUTH_TOKEN']),
    'NOTIVORA_TWILIO_AUTH_TOKEN is present but invalid',
  )
  assert.equal(redact('token twilio_test_token_value', ['twilio_test_token_value']), 'token [redacted]')
  assert.throws(() => assertBrevoLiveDestination('user@example.com'))
  assert.throws(() => assertBrevoLiveDestination('notivora-live+abc@customer.example'))
  assertBrevoLiveDestination(brevoLiveRecipient('abc123'))
  const sandboxInit = applyBrevoSandboxHeader('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      to: [{ email: brevoLiveRecipient('abc123') }],
      templateId: 12,
      params: { run: 'abc123' },
      headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.com>' },
    }),
  })
  assert.equal(new Headers(sandboxInit.headers).get('X-Sib-Sandbox'), 'drop')
  const sandboxBody = JSON.parse(String(sandboxInit.body)) as {
    headers?: { 'X-Sib-Sandbox'?: string; 'List-Unsubscribe'?: string }
  }
  assert.equal(sandboxBody.headers?.['X-Sib-Sandbox'], 'drop')
  assert.equal(sandboxBody.headers?.['List-Unsubscribe'], '<mailto:unsubscribe@example.com>')
  const otherHost = applyBrevoSandboxHeader('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'X-Sib-Sandbox': 'drop' },
  })
  assert.equal(new Headers(otherHost.headers).get('X-Sib-Sandbox'), null)
  assert.throws(() =>
    assertBrevoSandboxPost(
      'https://api.brevo.com/v3/smtp/email',
      {
        method: 'POST',
        headers: { 'X-Sib-Sandbox': 'drop' },
        body: JSON.stringify({ to: [{ email: 'user@example.com' }], templateId: 12, params: { run: 'abc123' } }),
      },
      brevoLiveRecipient('abc123'),
      '12',
    ),
  )
  assert.throws(() =>
    assertBrevoSandboxPost(
      'https://api.brevo.com/v3/smtp/email',
      {
        method: 'POST',
        headers: { 'X-Sib-Sandbox': 'drop' },
        body: JSON.stringify({
          to: [{ email: brevoLiveRecipient('abc123') }],
          templateId: 12,
          params: { run: 'abc123' },
        }),
      },
      brevoLiveRecipient('abc123'),
      '12',
    ),
  )
  assert.throws(() =>
    applyBrevoSandboxHeader('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      body: 'not-json',
    }),
  )
  assertBrevoSandboxPost(
    'https://api.brevo.com/v3/smtp/email',
    sandboxInit,
    brevoLiveRecipient('abc123'),
    '12',
  )
  assert.equal(
    readFileSync(new URL('../src/channels/brevo.ts', import.meta.url), 'utf8').includes('X-Sib-Sandbox'),
    false,
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_BREVO_API_KEY: 'not-a-brevo-key' }, ['NOTIVORA_BREVO_API_KEY']),
    'NOTIVORA_BREVO_API_KEY is present but invalid',
  )
  assert.equal(redact('key xkeysib-secret-value', ['xkeysib-secret-value']), 'key [redacted]')
  assert.equal(redact('key xkeysib-secret-value'), 'key [redacted]')
  assert.throws(() => assertDiscordLiveWebhook('https://example.com/hooks'))
  assert.throws(() => assertDiscordLiveWebhook('http://discord.com/api/webhooks/1/secret'))
  assert.throws(() => assertDiscordLiveWebhook('https://discord.com/api/webhooks/'))
  assert.throws(() => assertDiscordLiveWebhook('https://user:pass@discord.com/api/webhooks/1/secret'))
  assertDiscordLiveWebhook(FAKE_DISCORD_WEBHOOK)
  assert.equal(await discordWebhookAccepted(new Response(null, { status: 204 })), false)
  assert.equal(await discordWebhookAccepted(new Response('{}', { status: 200 })), false)
  assert.equal(
    await discordWebhookAccepted(new Response(JSON.stringify({ id: '12345678901234567' }), { status: 200 })),
    true,
  )
  const discordPost = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: discordLiveContent('abc123') }),
  }
  const discordPostUrl = `${FAKE_DISCORD_WEBHOOK}?wait=true`
  assert.throws(() =>
    assertDiscordWebhookPost('https://example.com/hooks', discordPost, FAKE_DISCORD_WEBHOOK, discordLiveContent('abc123')),
  )
  assert.throws(() =>
    assertDiscordWebhookPost(
      'https://discord.com/api/webhooks/1/other-webhook?wait=true',
      discordPost,
      FAKE_DISCORD_WEBHOOK,
      discordLiveContent('abc123'),
    ),
  )
  assert.throws(() =>
    assertDiscordWebhookPost(FAKE_DISCORD_WEBHOOK, discordPost, FAKE_DISCORD_WEBHOOK, discordLiveContent('abc123')),
  )
  assert.throws(() =>
    assertDiscordWebhookPost(
      discordPostUrl,
      { method: 'POST', body: discordPost.body },
      FAKE_DISCORD_WEBHOOK,
      discordLiveContent('abc123'),
    ),
  )
  assert.throws(() =>
    assertDiscordWebhookPost(
      discordPostUrl,
      { method: 'GET', headers: discordPost.headers, body: discordPost.body },
      FAKE_DISCORD_WEBHOOK,
      discordLiveContent('abc123'),
    ),
  )
  assert.throws(() =>
    assertDiscordWebhookPost(
      discordPostUrl,
      {
        method: 'POST',
        headers: discordPost.headers,
        body: JSON.stringify({ content: discordLiveContent('abc123'), components: [] }),
      },
      FAKE_DISCORD_WEBHOOK,
      discordLiveContent('abc123'),
    ),
  )
  assertDiscordWebhookPost(discordPostUrl, discordPost, FAKE_DISCORD_WEBHOOK, discordLiveContent('abc123'))
  assert.equal(
    invalidSecretReason(
      { NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL: 'https://example.com/hooks' },
      ['NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL'],
    ),
    'NOTIVORA_PROVIDER_LIVE_DISCORD_WEBHOOK_URL is present but invalid',
  )
  assert.equal(
    redact('url https://discord.com/api/webhooks/1/secret-discord-do-not-leak'),
    'url https://discord.com/api/webhooks/[redacted]',
  )
  assert.throws(() => assertSlackLiveWebhook('https://example.com/hooks'))
  assert.throws(() => assertSlackLiveWebhook('http://hooks.slack.com/services/T000/B000/secret'))
  assert.throws(() => assertSlackLiveWebhook('https://hooks.slack.com/'))
  assertSlackLiveWebhook(FAKE_SLACK_WEBHOOK)
  const slackPost = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: slackLiveText('abc123') }),
  }
  assert.throws(() =>
    assertSlackWebhookPost('https://example.com/hooks', slackPost, FAKE_SLACK_WEBHOOK, slackLiveText('abc123')),
  )
  assert.throws(() =>
    assertSlackWebhookPost(
      'https://hooks.slack.com/services/T000/B000/other-webhook',
      slackPost,
      FAKE_SLACK_WEBHOOK,
      slackLiveText('abc123'),
    ),
  )
  assert.throws(() =>
    assertSlackWebhookPost(
      FAKE_SLACK_WEBHOOK,
      { method: 'POST', body: slackPost.body },
      FAKE_SLACK_WEBHOOK,
      slackLiveText('abc123'),
    ),
  )
  assert.throws(() =>
    assertSlackWebhookPost(
      FAKE_SLACK_WEBHOOK,
      { method: 'GET', body: slackPost.body },
      FAKE_SLACK_WEBHOOK,
      slackLiveText('abc123'),
    ),
  )
  assert.throws(() =>
    assertSlackWebhookPost(
      FAKE_SLACK_WEBHOOK,
      {
        method: 'POST',
        body: JSON.stringify({ text: slackLiveText('abc123'), blocks: [] }),
      },
      FAKE_SLACK_WEBHOOK,
      slackLiveText('abc123'),
    ),
  )
  assertSlackWebhookPost(FAKE_SLACK_WEBHOOK, slackPost, FAKE_SLACK_WEBHOOK, slackLiveText('abc123'))
  await assert.rejects(() => assertSlackWebhookOk(new Response('invalid', { status: 200 })), /HTTP 200 ok/)
  await assertSlackWebhookOk(new Response('ok', { status: 200 }))
  assert.equal(
    invalidSecretReason(
      { NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL: 'https://example.com/hooks' },
      ['NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL'],
    ),
    'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid',
  )
  assert.equal(
    invalidSecretReason(
      { NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL: 'https://hooks.slack.com/' },
      ['NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL'],
    ),
    'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid',
  )
  assert.equal(
    redact('url https://hooks.slack.com/services/T000/B000/secret'),
    'url https://hooks.slack.com/[redacted]',
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_PROVIDER_LIVE_SMTP_URL: 'https://smtp.example.test' }, [
      'NOTIVORA_PROVIDER_LIVE_SMTP_URL',
    ]),
    'NOTIVORA_PROVIDER_LIVE_SMTP_URL is present but invalid',
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_PROVIDER_LIVE_SMTP_TO: 'not-an-email' }, ['NOTIVORA_PROVIDER_LIVE_SMTP_TO']),
    'NOTIVORA_PROVIDER_LIVE_SMTP_TO is present but invalid',
  )
  assert.equal(redact('url smtp://user:secret@sandbox.smtp.mailtrap.io:2525'), 'url smtp://[redacted]')
  assert.throws(() => assertSmtpLiveUrl('https://smtp.example.test'), /capture smtp or smtps URL/)
  assert.throws(() => assertSmtpLiveDestination('other@example.com', FAKE_SMTP_TO), /allowlist/)
  assert.throws(
    () => assertSmtpCaptureHost({ host: 'smtp.example.test', port: 587, secure: false }, { host: 'sandbox.smtp.mailtrap.io', port: 2525, secure: false }),
    /capture server/,
  )
  assertSmtpLiveUrl('smtp://user:secret@sandbox.smtp.mailtrap.io:2525')
  assertSmtpLiveDestination(FAKE_SMTP_TO, FAKE_SMTP_TO)
  assertSmtpCaptureHost(
    { host: 'sandbox.smtp.mailtrap.io', port: 2525, secure: false },
    { host: 'sandbox.smtp.mailtrap.io', port: 2525, secure: false },
  )
  assertSmtpCaptureHost(
    { host: 'Sandbox.SMTP.Mailtrap.io', port: 2525, secure: false },
    { host: 'sandbox.smtp.mailtrap.io', port: 2525, secure: false },
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_PROVIDER_LIVE_VONAGE_TO: '15555550199' }, ['NOTIVORA_PROVIDER_LIVE_VONAGE_TO']),
    'NOTIVORA_PROVIDER_LIVE_VONAGE_TO is present but invalid',
  )
  assert.throws(() => assertVonageLiveDestination('+15555550100', FAKE_VONAGE_TO), /allowlist/)
  assertVonageLiveDestination(FAKE_VONAGE_TO, FAKE_VONAGE_TO)
  const vonagePost = {
    method: 'POST',
    headers: {
      authorization: 'Basic dGVzdA==',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ from: 'NotiVora', to: '15555550199', text: vonageSmsLiveBody('abc123') }).toString(),
  }
  assert.throws(
    () =>
      assertVonageSmsPost(
        'https://rest.nexmo.com/sms/json',
        { ...vonagePost, body: new URLSearchParams({ from: 'NotiVora', to: '15555550100', text: vonageSmsLiveBody('abc123') }).toString() },
        FAKE_VONAGE_TO,
        vonageSmsLiveBody('abc123'),
      ),
    /allowlist/,
  )
  assert.throws(
    () => assertVonageSmsPost('https://example.com/sms/json', vonagePost, FAKE_VONAGE_TO, vonageSmsLiveBody('abc123')),
    /SMS JSON API/,
  )
  assertVonageSmsPost('https://rest.nexmo.com/sms/json', vonagePost, FAKE_VONAGE_TO, vonageSmsLiveBody('abc123'))
  assert.equal(isVonageLiveMessageId('34000000077DC588'), true)
  assert.equal(isVonageLiveMessageId('aaaaaaaa-bbbb-cccc-dddd-0123456789ab'), true)
  assert.equal(isVonageLiveMessageId('vonage_1'), false)
  assert.equal(
    await vonageSmsAcceptedId(
      new Response(
        JSON.stringify({
          messages: [{ status: '0', 'message-id': 'aaaaaaaa-bbbb-cccc-dddd-0123456789ab' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ),
    'aaaaaaaa-bbbb-cccc-dddd-0123456789ab',
  )
  assert.equal(
    await vonageSmsAcceptedId(
      new Response(JSON.stringify({ messages: [{ status: '9', 'message-id': 'aaaaaaaa-bbbb-cccc-dddd-0123456789ab' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
    '',
  )
  const telegramPost = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: FAKE_TELEGRAM_CHAT_ID, text: telegramLiveText('abc123') }),
  }
  assert.throws(
    () =>
      assertTelegramSendPost(
        `https://api.telegram.org/bot${FAKE_TELEGRAM_BOT_TOKEN}/sendMessage`,
        { ...telegramPost, body: JSON.stringify({ chat_id: '1', text: telegramLiveText('abc123') }) },
        FAKE_TELEGRAM_BOT_TOKEN,
        FAKE_TELEGRAM_CHAT_ID,
        telegramLiveText('abc123'),
      ),
    /allowlist/,
  )
  assert.throws(
    () =>
      assertTelegramSendPost(
        'https://example.com/sendMessage',
        telegramPost,
        FAKE_TELEGRAM_BOT_TOKEN,
        FAKE_TELEGRAM_CHAT_ID,
        telegramLiveText('abc123'),
      ),
    /sendMessage/,
  )
  assert.throws(
    () =>
      assertTelegramSendPost(
        `https://api.telegram.org/bot${FAKE_TELEGRAM_BOT_TOKEN}/sendMessage`,
        { ...telegramPost, body: JSON.stringify({ chat_id: Number(FAKE_TELEGRAM_CHAT_ID), text: telegramLiveText('abc123') }) },
        FAKE_TELEGRAM_BOT_TOKEN,
        FAKE_TELEGRAM_CHAT_ID,
        telegramLiveText('abc123'),
      ),
    /allowlist/,
  )
  assert.throws(
    () =>
      assertTelegramSendPost(
        `https://api.telegram.org/bot${FAKE_TELEGRAM_BOT_TOKEN}/sendMessage`,
        {
          ...telegramPost,
          body: JSON.stringify({ chat_id: FAKE_TELEGRAM_CHAT_ID, text: telegramLiveText('abc123'), parse_mode: 'HTML' }),
        },
        FAKE_TELEGRAM_BOT_TOKEN,
        FAKE_TELEGRAM_CHAT_ID,
        telegramLiveText('abc123'),
      ),
    /chat_id, text/,
  )
  assertTelegramSendPost(
    `https://api.telegram.org/bot${FAKE_TELEGRAM_BOT_TOKEN}/sendMessage`,
    telegramPost,
    FAKE_TELEGRAM_BOT_TOKEN,
    FAKE_TELEGRAM_CHAT_ID,
    telegramLiveText('abc123'),
  )
  assert.throws(() => assertTelegramLiveChatId('1', FAKE_TELEGRAM_CHAT_ID), /allowlist/)
  assertTelegramLiveChatId('-1001234567890', '-1001234567890')
  assert.equal(
    await telegramSendAcceptedId(
      new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
    '99',
  )
  assert.equal(
    await telegramSendAcceptedId(
      new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    ),
    '',
  )
  await proveTelegramGetMe({
    fetch: async (url) => {
      assert.equal(url, telegramGetMeUrl(FAKE_TELEGRAM_BOT_TOKEN))
      return new Response(JSON.stringify({ ok: true, result: { is_bot: true, username: FAKE_TELEGRAM_BOT_USERNAME } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    botToken: FAKE_TELEGRAM_BOT_TOKEN,
    botUsername: FAKE_TELEGRAM_BOT_USERNAME,
  })
  await assert.rejects(
    () =>
      proveTelegramGetMe({
        fetch: async () =>
          new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        botToken: FAKE_TELEGRAM_BOT_TOKEN,
        botUsername: FAKE_TELEGRAM_BOT_USERNAME,
      }),
    /getMe did not accept the bot token/,
  )
  assert.equal(
    invalidSecretReason({ NOTIVORA_SES_ACCESS_KEY_ID: 'not-an-access-key' }, ['NOTIVORA_SES_ACCESS_KEY_ID']),
    'NOTIVORA_SES_ACCESS_KEY_ID is present but invalid',
  )
  assert.equal(redact('secret wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', ['wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY']), 'secret [redacted]')
  assert.equal(invalidSecretReason({ NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL: 'https://example.com' }), 'NOTIVORA_PROVIDER_LIVE_SLACK_WEBHOOK_URL is present but invalid')
  assert.equal(redact('key re_secret_value', ['re_secret_value']), 'key [redacted]')
  assert.throws(() => parseFlags(['--provider']), /--provider needs a value/)
  const dir = mkdtempSync(join(tmpdir(), 'notivora-provider-report-'))
  try {
    writeReport(
      join(dir, 'out.json'),
      [{ id: 'resend-send-delivered', provider: 'resend', status: 'skipped', reason: 're_secret_value', durationMs: 1, requestIds: ['re_secret_value'] }],
      ['re_secret_value'],
    )
    const json = readFileSync(join(dir, 'out.json'), 'utf8')
    assert.equal(json.includes('re_secret_value'), false)
    assert.match(json, /\[redacted\]/)
    const report = JSON.parse(json) as { entries: Array<{ requestIds: string[] }> }
    assert.deepEqual(report.entries[0]?.requestIds, ['[redacted]'])
    writeReport(
      join(dir, 'slack.json'),
      [{
        id: 'slack-incoming-webhook-send',
        provider: 'slack',
        status: 'failed',
        reason: 'Slack incoming webhook did not accept the send (https://hooks.slack.com/services/T000/B000/secret)',
        durationMs: 1,
        requestIds: ['https://hooks.slack.com/services/T000/B000/secret'],
      }],
      ['https://hooks.slack.com/services/T000/B000/secret'],
    )
    const slackJson = readFileSync(join(dir, 'slack.json'), 'utf8')
    const slackMarkdown = readFileSync(join(dir, 'slack.md'), 'utf8')
    assert.equal(slackJson.includes('hooks.slack.com/services/'), false)
    assert.equal(slackMarkdown.includes('hooks.slack.com/services/'), false)
    writeReport(
      join(dir, 'discord.json'),
      [{
        id: 'discord-webhook-send',
        provider: 'discord',
        status: 'failed',
        reason: 'Discord webhook did not accept the send (https://discord.com/api/webhooks/1/secret-discord-do-not-leak)',
        durationMs: 1,
        requestIds: ['https://discord.com/api/webhooks/1/secret-discord-do-not-leak'],
      }],
      ['https://discord.com/api/webhooks/1/secret-discord-do-not-leak'],
    )
    const discordJson = readFileSync(join(dir, 'discord.json'), 'utf8')
    const discordMarkdown = readFileSync(join(dir, 'discord.md'), 'utf8')
    assert.equal(discordJson.includes('discord.com/api/webhooks/1/'), false)
    assert.equal(discordMarkdown.includes('discord.com/api/webhooks/1/'), false)
    writeReport(
      join(dir, 'smtp.json'),
      [{
        id: 'smtp-capture-send',
        provider: 'smtp',
        status: 'failed',
        reason: 'SMTP capture did not accept the send (smtp://user:secret-smtp-do-not-leak@sandbox.smtp.mailtrap.io:2525)',
        durationMs: 1,
        requestIds: ['smtp://user:secret-smtp-do-not-leak@sandbox.smtp.mailtrap.io:2525'],
      }],
      ['smtp://user:secret-smtp-do-not-leak@sandbox.smtp.mailtrap.io:2525'],
    )
    const smtpJson = readFileSync(join(dir, 'smtp.json'), 'utf8')
    const smtpMarkdown = readFileSync(join(dir, 'smtp.md'), 'utf8')
    assert.equal(smtpJson.includes('secret-smtp-do-not-leak'), false)
    assert.equal(smtpMarkdown.includes('secret-smtp-do-not-leak'), false)
    assert.equal(smtpJson.includes('smtp://user:'), false)
    assert.equal(smtpMarkdown.includes('smtp://user:'), false)
    writeReport(
      join(dir, 'vonage.json'),
      [{
        id: 'vonage-sms-verified-send',
        provider: 'vonage-sms',
        status: 'failed',
        reason: 'Vonage did not accept the send (vonage_live_secret_do_not_leak)',
        durationMs: 1,
        requestIds: ['vonage_live_secret_do_not_leak'],
      }],
      ['vonage_live_secret_do_not_leak'],
    )
    const vonageJson = readFileSync(join(dir, 'vonage.json'), 'utf8')
    const vonageMarkdown = readFileSync(join(dir, 'vonage.md'), 'utf8')
    assert.equal(vonageJson.includes('vonage_live_secret_do_not_leak'), false)
    assert.equal(vonageMarkdown.includes('vonage_live_secret_do_not_leak'), false)
    writeReport(
      join(dir, 'telegram.json'),
      [{
        id: 'telegram-getme-and-send',
        provider: 'telegram',
        status: 'failed',
        reason: 'Telegram getMe did not accept the bot token (https://api.telegram.org/bot123456789:AALiveTelegramTokenDoNotLeak/getMe)',
        durationMs: 1,
        requestIds: ['https://api.telegram.org/bot123456789:AALiveTelegramTokenDoNotLeak/getMe'],
      }],
      ['123456789:AALiveTelegramTokenDoNotLeak'],
    )
    const telegramJson = readFileSync(join(dir, 'telegram.json'), 'utf8')
    const telegramMarkdown = readFileSync(join(dir, 'telegram.md'), 'utf8')
    assert.equal(telegramJson.includes('AALiveTelegramTokenDoNotLeak'), false)
    assert.equal(telegramMarkdown.includes('AALiveTelegramTokenDoNotLeak'), false)
    assert.equal(telegramJson.includes('api.telegram.org/bot123456789'), false)
    assert.equal(telegramMarkdown.includes('api.telegram.org/bot123456789'), false)
    assert.equal(redact('token 123456789:AALiveTelegramTokenDoNotLeakXX'), 'token [redacted]')
  const webPushPost = {
    method: 'POST',
    headers: {
      authorization: 'vapid t=fake, k=fake',
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '86400',
    },
    body: new Uint8Array([1, 2, 3]),
  }
  assert.throws(() => assertWebPushLiveEndpoint('https://push.example/subscription'), /allowlist/)
  assert.throws(() => assertWebPushLiveEndpoint('http://fcm.googleapis.com/fcm/send/notivora-live-fake'), /allowlist/)
  assertWebPushLiveEndpoint('https://fcm.googleapis.com/fcm/send/notivora-live-fake')
  assertWebPushLiveEndpoint('https://android.googleapis.com/gcm/send/notivora-live-fake')
  assertWebPushLiveEndpoint('https://updates.push.services.mozilla.com/wpush/v2/notivora-live-fake')
  assertWebPushLiveEndpoint('https://web.push.apple.com/notivora-live-fake')
  assertWebPushLiveEndpoint('https://wns2-par02p.notify.windows.com/w/?token=notivora-live-fake')
  assert.throws(
    () => assertWebPushPost('https://example.com/push', webPushPost, FAKE_WEB_PUSH_ENDPOINT),
    /allowlist/,
  )
  assertWebPushPost(FAKE_WEB_PUSH_ENDPOINT, webPushPost, FAKE_WEB_PUSH_ENDPOINT)
  assert.throws(
    () => assertWebPushPost(FAKE_WEB_PUSH_ENDPOINT, { ...webPushPost, body: new Uint8Array() }, FAKE_WEB_PUSH_ENDPOINT),
    /encrypted body/,
  )
  assert.equal(webPushAccepted(201), true)
  assert.equal(webPushExpired(410), true)
  assert.equal(webPushExpired(404), true)
  assert.equal(webPushExpired(201), false)
  writeReport(
    join(dir, 'web-push.json'),
    [{
      id: 'web-push-stored-subscription',
      provider: 'web-push',
      status: 'failed',
      reason: 'Web Push did not accept the send (vapid-private-do-not-leak auth-secret-do-not-leak)',
      durationMs: 1,
      requestIds: ['https://fcm.googleapis.com/fcm/send/secret-endpoint-do-not-leak'],
    }],
    ['vapid-private-do-not-leak', 'auth-secret-do-not-leak', 'https://fcm.googleapis.com/fcm/send/secret-endpoint-do-not-leak'],
  )
  const webPushJson = readFileSync(join(dir, 'web-push.json'), 'utf8')
  const webPushMarkdown = readFileSync(join(dir, 'web-push.md'), 'utf8')
  assert.equal(webPushJson.includes('vapid-private-do-not-leak'), false)
  assert.equal(webPushMarkdown.includes('vapid-private-do-not-leak'), false)
  assert.equal(webPushJson.includes('auth-secret-do-not-leak'), false)
  assert.equal(webPushMarkdown.includes('auth-secret-do-not-leak'), false)
  assert.equal(webPushJson.includes('secret-endpoint-do-not-leak'), false)
  assert.equal(webPushMarkdown.includes('secret-endpoint-do-not-leak'), false)
  assert.equal(
    redact('endpoint https://fcm.googleapis.com/fcm/send/secret-endpoint-do-not-leak'),
    'endpoint https://push.example/[redacted]',
  )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
