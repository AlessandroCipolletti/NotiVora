import type { TemplateRegistry } from './templates.js'

const stores = new WeakMap<object, TemplateRegistry>()

export function bindTemplates(client: object, templates: TemplateRegistry): void {
  stores.set(client, templates)
}

export function templatesOf(client: object): TemplateRegistry | undefined {
  return stores.get(client)
}

export function registerTemplates(client: object, extra: TemplateRegistry): void {
  const current = stores.get(client) ?? {}
  Object.assign(current, extra)
  stores.set(client, current)
}
