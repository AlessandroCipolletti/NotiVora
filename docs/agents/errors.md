# Errors

Every code the package throws or returns is listed here. Doctor and `config.get` never print a secret value.

| Code | Meaning |
|------|---------|
| `ACTION_ALREADY_TAKEN` | The action token was already consumed. |
| `ACTION_EXPIRED` | The action token has expired. |
| `ACTION_NOT_FOUND` | The action token was not found. |
| `ADDRESS_MISSING` | The recipient has no address for that channel. The channel is skipped. |
| `AUDIENCE_AND_TO` | `send` received both `to` and `audience`. |
| `AUDIENCE_TOO_LARGE` | The audience is larger than `maxRecipients`. |
| `CHANNEL_NOT_ENABLED` | An explicit channel is not enabled for that workspace. |
| `CONFIG_SECRET_INVALID` | A stored provider secret could not be read. |
| `CONFIG_SECRET_MISSING` | `setSecret` ran without `NOTIVORA_CONFIG_SECRET`. |
| `DATABASE_URL_MISSING` | `NOTIVORA_DATABASE_URL` is missing. |
| `DISABLE_APPLY_REJECTED` | `features disable --apply` is rejected. Disable does not drop tables. |
| `FEATURE_DEPENDENCY_MISSING` | A selected feature is missing a required feature. |
| `FEATURE_NOT_AVAILABLE` | The feature is outside the stored install catalog. |
| `FEATURE_NOT_ENABLED` | The feature is not enabled for that workspace. |
| `FEATURES_NOT_CONFIGURED` | No feature selection was provided. |
| `FORBIDDEN` | The caller lacks the required `configureScope`, names another workspace, or is not an owner. |
| `GONE` | A Web Push endpoint is gone. The subscription is revoked. |
| `HTTP_429` | The provider asked the dispatcher to retry later. |
| `HTTP_5XX` | A provider 5xx was stored without echoing a secret or webhook URL. |
| `HTTP_<status>` | A provider HTTP status stored on a delivery, such as `HTTP_400` or `HTTP_503`. |
| `IDEMPOTENCY_KEY_REQUIRED` | `send` requires `idempotencyKey`. |
| `INBOUND_CHANNEL_MISSING` | `replies` is on, `in-app` is off, and no inbound channel is selected. |
| `INBOUND_SIGNATURE_INVALID` | The inbound webhook signature is missing or invalid. |
| `INIT_EXISTS` | `init --apply` refused to overwrite a file. Re-run with `--force`. |
| `INVALID_INPUT` | The request or constructor input is not valid. |
| `INVALID_RECIPE` | `init --recipe` must be `node`, `express`, or `next`. |
| `MCP_PEER_MISSING` | `notivora mcp` ran without the optional `@modelcontextprotocol/server` peer. |
| `NOT_FOUND` | The row, route, or feature is not available. |
| `NO_ADAPTER` | No adapter is registered for that channel. |
| `NO_ROUTE` | No channel is available for the send. |
| `PEER_MISSING` | An optional peer is not installed. |
| `PREFERENCE_LOCKED` | Category `security` cannot be opted out. |
| `PROVIDER_GROUP_CONFLICT` | One workspace selected two email providers or two SMS providers. |
| `PROVIDER_NOT_CONFIGURED` | The provider keys for that workspace are missing. |
| `PROVIDER_REJECTED` | The provider rejected the send. |
| `RECIPIENT_RESOLVER_MISSING` | `audience.roles` needs `resolveTenantRecipients`. |
| `REPLY_AMBIGUOUS` | Informational on an inbound payload whose correlation is `ambiguous`. It is not thrown. |
| `REPLY_REQUIRES_SINGLE_RECIPIENT` | `expectsReply` needs one recipient. |
| `REPLY_WINDOW_EXPIRED` | The reply window is closed. |
| `RETRYABLE` | Dispatch will retry the delivery. |
| `SUPPRESSED` | No channel remained. `send` stores the notification and returns status `suppressed`. |
| `TEMPLATE_DATA_INVALID` | Template data or a provider template payload is not valid. |
| `TEMPLATE_UNKNOWN` | The template id is not registered. |
| `TRANSPORT_ERROR` | The provider transport failed and the delivery may retry. |
| `UNAUTHENTICATED` | `authenticate` returned `null` or threw. |
| `UNKNOWN_FEATURE` | The feature id is not in the registry. |
| `UNKNOWN_PROVIDER` | The provider id is not a runtime secret provider. |
| `UNKNOWN_SECRET_KEY` | The secret key is not a registry env key for that provider. |
| `UNKNOWN_TOOL` | The MCP tool name is not `manifest_lookup`, `doctor`, or `feature_lookup`. |
| `UNSUPPORTED_DATABASE` | The database URL scheme is not sqlite, postgres, mysql, or mariadb. |
| `UNSUBSCRIBE_INVALID` | The unsubscribe token is missing, expired, or has a bad signature. |
| `UNSUPPORTED_FEATURE` | The feature id is known and unsupported. |
| `WHATSAPP_TEMPLATE_REQUIRED` | A business-initiated WhatsApp send needs an approved template. |
