import type { FeatureDefinition } from './definition.js'

export const INBOX_FEATURES = {
  'in-app': {
    id: 'in-app',
    summary: 'Durable inbox. Rows are deliveries with channel in_app. No extra table.',
    requires: { all: [], any: [] },
    tables: [],
    routes: [
      'GET /notivora/inbox',
      'POST /notivora/inbox/:deliveryId/read',
      'POST /notivora/inbox/read-all',
    ],
    env: [],
    tasks: [],
    liveState: 'No live state blocks disable. Unread rows stay.',
    docs: 'docs/agents/features/in-app.md',
    inbound: false,
    providerGroup: null,
    endpointScope: null,
  },
} as const satisfies Record<'in-app', FeatureDefinition>
