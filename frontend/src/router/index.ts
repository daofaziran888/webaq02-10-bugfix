import { computed, reactive } from 'vue'

/**
 * 轻量路由：工作台只有「概览 + 按模块键」两类地址。用 History API 自己管理
 * 路径，避免为整个应用额外装入整套路由运行时；页面组件仍然懒加载。
 */
const modules = [
  'zone', 'control', 'leveling', 'traverse', 'detail', 'sketch', 'gnss', 'photo',
  'instrument', 'monument', 'transform', 'boundary', 'review', 'report', 'archive',
  'calc', 'metadata', 'handover',
]

const state = reactive({ path: '/' })

function normalize(path: string): string {
  const clean = path.replace(/\/+$/, '') || '/'
  return clean === '/' ? '/' : clean.replace(/\/$/, '')
}

function currentPath(): string {
  if (typeof window === 'undefined') return '/'
  return normalize(window.location.pathname)
}

export function navigate(path: string): void {
  const next = normalize(path)
  if (next === state.path) return
  if (typeof window !== 'undefined') {
    window.history.pushState({}, '', next)
  }
  state.path = next
}

export function moduleFromPath(path: string): string {
  const key = path.replace(/^\//, '')
  return modules.includes(key) ? key : 'overview'
}

if (typeof window !== 'undefined') {
  state.path = currentPath()
  window.addEventListener('popstate', () => {
    state.path = currentPath()
  })
}

export const route = computed(() => {
  const moduleKey = moduleFromPath(state.path)
  return {
    path: state.path,
    moduleKey,
    isOverview: moduleKey === 'overview',
  }
})

export { state as routeState }
