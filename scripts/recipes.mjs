import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const recipes = [
  'core-send',
  'inbox-send',
  'transactional-email',
  'resend-send',
  'resend-bounce',
  'authvora-send-mail',
  'preference-opt-out',
  'fallback-route',
  'smtp-send',
  'brevo-template-send',
  'ses-send',
  'workspace-fanout',
  'payvora-owner-notice',
  'actor-notice',
  'twilio-sms-send',
  'vonage-sms-send',
  'telegram-bind',
  'slack-send',
  'discord-send',
  'action-link',
  'web-push-send',
  'reply-in-app',
  'reply-resend-fake',
  'reply-twilio-fake',
  'reply-vonage-fake',
  'reply-telegram-fake',
  'whatsapp-session',
  'ses-inbound-fake',
  'product-send',
  'workspace-preset',
  'interactive-preset',
  'personal-send',
  'platform-workspace-send',
]

for (const recipe of recipes) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/recipes', `${recipe}.mjs`)], {
    cwd: root,
    stdio: 'inherit',
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const example = spawnSync(
  process.execPath,
  ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'examples/express-minimal/server.ts', '--check'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NOTIVORA_DATABASE_URL: 'sqlite:memory:express-minimal' },
  },
)
if (example.status !== 0) process.exit(example.status ?? 1)
