/**
 * 模块级领域逻辑的懒加载注册表。
 *
 * 工作台只需要当前模块的 validate / actionTarget / 快照函数，不需要把 18 个
 * 模块和全部跨模块数据流一起塞进首屏脚本。domainFor 改为按模块键动态导入，
 * 首屏只带当前模块与共享页面。
 */

export interface DomainModule {
  MODULE: string
  validate(values: Record<string, string>): string[]
  actionTarget(action: string): string | undefined
}

const LOADERS: Record<string, () => Promise<DomainModule>> = {
  zone: () => import('./zone'),
  control: () => import('./control'),
  leveling: () => import('./leveling'),
  traverse: () => import('./traverse'),
  detail: () => import('./detail'),
  sketch: () => import('./sketch'),
  gnss: () => import('./gnss'),
  photo: () => import('./photo'),
  instrument: () => import('./instrument'),
  monument: () => import('./monument'),
  transform: () => import('./transform'),
  boundary: () => import('./boundary'),
  review: () => import('./review'),
  report: () => import('./report'),
  archive: () => import('./archive'),
  calc: () => import('./calc'),
  metadata: () => import('./metadata'),
  handover: () => import('./handover'),
}

const loaded = new Map<string, DomainModule>()

export async function domainFor(key: string): Promise<DomainModule> {
  const cached = loaded.get(key)
  if (cached) return cached
  const loader = LOADERS[key]
  if (!loader) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  const domain = await loader()
  loaded.set(key, domain)
  return domain
}
