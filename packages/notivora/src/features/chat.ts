import type { FeatureDefinition } from './definition.js'

export const CHAT_FEATURES = {
  'web-push': {
    id: 'web-push',
    summary: 'VAPID web push. Stores subject-scoped subscriptions on notivora_endpoints.',
    requires: { all: [], any: [] },
    tables: ['notivora_endpoints'],
    routes: ['PUT /notivora/push-subscriptions', 'DELETE /notivora/push-subscriptions/:id'],
    env: ['NOTIVORA_VAPID_PUBLIC_KEY', 'NOTIVORA_VAPID_PRIVATE_KEY', 'NOTIVORA_VAPID_SUBJECT'],
    tasks: [],
    liveState: 'Stored push subscriptions block disable until they are revoked.',
    docs: 'docs/agents/features/web-push.md',
    inbound: false,
    providerGroup: null,
    endpointScope: 'subject',
  },
  telegram: {
    id: 'telegram',
    summary:
      'Telegram connect link and outbound. Shared endpoints, link tokens, and provider events. Connection list and revoke routes live on core.',
    requires: { all: [], any: [] },
    tables: ['notivora_endpoints', 'notivora_link_tokens', 'notivora_provider_events'],
    routes: ['POST /notivora/webhooks/telegram', 'POST /notivora/links/telegram'],
    env: ['NOTIVORA_TELEGRAM_BOT_TOKEN', 'NOTIVORA_TELEGRAM_WEBHOOK_SECRET', 'NOTIVORA_TELEGRAM_BOT_USERNAME'],
    tasks: [],
    liveState: 'Stored Telegram chat ids block disable until they are revoked.',
    docs: 'docs/agents/telegram.md',
    inbound: true,
    providerGroup: null,
    endpointScope: 'subject',
  },
  slack: {
    id: 'slack',
    summary:
      'Slack workspace webhook outbound. Shared endpoints and provider events. Connection list and revoke routes live on core.',
    requires: { all: [], any: [] },
    tables: ['notivora_endpoints', 'notivora_provider_events'],
    routes: ['POST /notivora/webhooks/slack'],
    env: ['NOTIVORA_SLACK_SIGNING_SECRET'],
    tasks: [],
    liveState:
      'NOTIVORA_SLACK_SIGNING_SECRET is required only when actions or replies are also selected. Stored Slack webhook URLs block disable until they are revoked.',
    docs: 'docs/agents/features/slack.md',
    inbound: true,
    providerGroup: null,
    endpointScope: 'tenant',
  },
  discord: {
    id: 'discord',
    summary:
      'Discord workspace webhook outbound. Shared endpoints and provider events. Connection list and revoke routes live on core.',
    requires: { all: [], any: [] },
    tables: ['notivora_endpoints', 'notivora_link_tokens', 'notivora_provider_events'],
    routes: ['POST /notivora/webhooks/discord'],
    env: ['NOTIVORA_DISCORD_PUBLIC_KEY'],
    tasks: [],
    liveState:
      'NOTIVORA_DISCORD_PUBLIC_KEY is required only when actions or replies are also selected. Stored Discord webhook URLs block disable until they are revoked.',
    docs: 'docs/agents/features/discord.md',
    inbound: true,
    providerGroup: null,
    endpointScope: 'tenant',
  },
} as const satisfies Record<'web-push' | 'telegram' | 'slack' | 'discord', FeatureDefinition>
