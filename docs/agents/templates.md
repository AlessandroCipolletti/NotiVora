# Templates

Hosts register templates in code with `defineTemplates`. `send({ template, data })` renders them. There is no template table and no template editor. `inline` remains valid.

```ts
import { createNotivora, defineTemplates } from 'notivora/server'

const templates = defineTemplates({
  'invoice-paid': {
    defaultLocale: 'en',
    data: {} as { invoiceId: string },
    channels: {
      inApp: { title: 'Invoice paid', body: '{{invoiceId}}' },
    },
  },
})

const notifications = createNotivora({
  databaseUrl: process.env.NOTIVORA_DATABASE_URL ?? '',
  features: ['in-app', 'templates'],
  templates,
})

await notifications.send({
  idempotencyKey: 'invoice-paid:inv_1',
  to: { subjectId: 'user-1' },
  category: 'product',
  channels: ['in_app'],
  template: 'invoice-paid',
  data: { invoiceId: 'inv_1' },
})
```

`{{name}}` is replaced with `data.name`. Extra data keys are allowed. HTML values escape `&`, `<`, `>`, `"`, and `'`. Subject and text stay raw. `to.locale` is used when that locale exists on the template, otherwise `defaultLocale`. A locale override keeps default channels that the locale does not replace.

- `TEMPLATE_UNKNOWN`: the template id is not registered.
- `TEMPLATE_DATA_INVALID`: a placeholder has no data key, a channel mixes inline copy and `providerTemplateId`, or the template still contains an unknown placeholder. Values in `data` may contain `{{`.

Selecting `templates` adds no table and no route. If `templates` is not selected, `send({ template })` throws `FEATURE_NOT_ENABLED`.

## Configure

- Feature id: `templates`
- tested: true
- Env keys: none
- Secret field names: none
- Enable with `NOTIVORA_FEATURES`.
- Enable for one workspace with `config.setFeatures`.
- Webhook path: none
- Workspace webhook path: none
- Do not add a second client for this provider.
