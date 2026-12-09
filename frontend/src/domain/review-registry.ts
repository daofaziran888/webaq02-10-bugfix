/**
 * 审查台账的二级注册表。
 *
 * 领域模块（review.ts）保持同步、无副作用的查询口径；真正的台账实现由
 * 服务层在第一次办理审查/报告动作时注入，这样模块入口和首屏脚本都不会
 * 静态带上整份流转实现。
 */
import type * as ReviewWorkflow from './review-workflow'

let impl: typeof ReviewWorkflow | null = null
const pending: { resolve: (value: typeof ReviewWorkflow) => void }[] = []

export function installReviewWorkflow(module: typeof ReviewWorkflow): void {
  impl = module
  while (pending.length) pending.shift()!.resolve(module)
}

export function reviewWorkflowForModule(): typeof ReviewWorkflow | null {
  return impl
}

export async function loadReviewWorkflow(): Promise<typeof ReviewWorkflow> {
  if (impl) return impl
  const module = await import('./review-workflow')
  installReviewWorkflow(module)
  return module
}
