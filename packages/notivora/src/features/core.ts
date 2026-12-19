import { CONNECTION_ROUTES } from './ids.js'
import type { CoreDefinition } from './definition.js'

export const CORE_FEATURE: CoreDefinition = {
  id: 'core',
  alwaysOn: true,
  summary:
    'Always-on delivery core. Shared columns tenant_id and actor_subject_id live on notivora_notifications from the first migrate. Connection routes GET/POST/DELETE /notivora/endpoints are recorded here because they are not owned by one channel.',
  requires: { all: [], any: [] },
  tables: [
    'notivora_schema_migrations',
    'notivora_features',
    'notivora_feature_config',
    'notivora_provider_secrets',
    'notivora_notifications',
    'notivora_deliveries',
  ],
  routes: ['GET /notivora/health', ...CONNECTION_ROUTES],
  env: ['NOTIVORA_DATABASE_URL', 'NOTIVORA_FEATURES'],
  tasks: ['dispatch'],
  liveState: 'Core stays on. Disable does not drop tables.',
  docs: 'docs/agents/host-integration.md',
  inbound: false,
  providerGroup: null,
  endpointScope: null,
}
