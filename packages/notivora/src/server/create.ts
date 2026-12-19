import { NotivoraError } from '../errors.js'
import { METHOD_OWNERS, type ClientMethod } from '../features/owners.js'
import {
  FEATURE_PRESETS,
  resolveFeatureSelection,
  type FeatureId,
  type FeaturePresetName,
} from '../features/registry.js'
import { runDoctor, type DoctorReport } from '../doctor.js'
import { migrate, migrateStatus, type MigrateStatus } from '../storage/migrate.js'
import { DEFAULT_AUTO_MIGRATE } from './defaults.js'

export interface CreateNotivoraConfig<F extends string | readonly string[] | undefined = string | readonly string[] | undefined> {
  databaseUrl: string
  features?: F
  autoMigrate?: boolean
}

export interface NotivoraClient {
  features: FeatureId[]
  migrate(): Promise<MigrateStatus>
  migrateStatus(): Promise<MigrateStatus>
  doctor(): Promise<DoctorReport>
}

type Trim<S extends string> = S extends ` ${infer Rest}` ? Trim<Rest> : S extends `${infer Rest} ` ? Trim<Rest> : S

type SplitComma<S extends string> = S extends `${infer Head},${infer Tail}` ? Trim<Head> | SplitComma<Tail> : Trim<S>

type ExpandToken<T extends string> = T extends FeaturePresetName
  ? (typeof FEATURE_PRESETS)[T][number]
  : T extends FeatureId
    ? T
    : never

type SelectedIds<F> = F extends string
  ? ExpandToken<SplitComma<F>>
  : F extends readonly (infer Item)[]
    ? Item extends string
      ? ExpandToken<SplitComma<Item>>
      : never
    : never

type IsWideSelection<F> = [F] extends [undefined]
  ? true
  : string extends F
    ? true
    : F extends string
      ? false
      : F extends readonly string[]
        ? string extends F[number]
          ? true
          : false
        : true

type MethodEnabled<F, Owner extends string> = Owner extends 'core' ? true : Owner extends SelectedIds<F> ? true : false

type NarrowedMethods<F> = {
  [M in ClientMethod as MethodEnabled<F, (typeof METHOD_OWNERS)[M]> extends true ? M : never]: NotivoraClient[M]
}

export type NotivoraClientFor<F> = IsWideSelection<F> extends true
  ? NotivoraClient
  : NarrowedMethods<F> & Pick<NotivoraClient, 'features'>

function selectedFeatures(config: CreateNotivoraConfig): FeatureId[] {
  const features = config.features ?? process.env.NOTIVORA_FEATURES
  return resolveFeatureSelection(features)
}

export function createNotivora<const F extends string | readonly string[] | undefined = undefined>(
  config: CreateNotivoraConfig<F>,
): NotivoraClientFor<F> {
  const features = selectedFeatures(config)
  const autoMigrate = config.autoMigrate ?? DEFAULT_AUTO_MIGRATE

  const client: NotivoraClient = {
    features,
    async migrate() {
      return migrate({ databaseUrl: config.databaseUrl, features })
    },
    async migrateStatus() {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return migrateStatus({ databaseUrl: config.databaseUrl, features })
    },
    async doctor() {
      if (autoMigrate) await migrate({ databaseUrl: config.databaseUrl, features })
      return runDoctor({ databaseUrl: config.databaseUrl, features })
    },
  }

  return new Proxy(client, {
    get(target, property, receiver) {
      if (typeof property === 'string' && property in METHOD_OWNERS) {
        const owner = METHOD_OWNERS[property as ClientMethod]
        if (owner !== 'core' && !features.includes(owner)) {
          throw new NotivoraError('FEATURE_NOT_ENABLED', `Feature "${owner}" is not enabled.`)
        }
      }
      return Reflect.get(target, property, receiver)
    },
  }) as NotivoraClientFor<F>
}
