import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

/**
 * 浏览器观测：把一次“先预热、再正式测量、最后真实回访”的缓存暖化过程
 * 建模成带会话隔离的状态机。
 *
 * 背景：同一张生产图册两次点“查看沿线剖面”都能看到三段，但渲染一致不代表
 * 暖缓存成立——必须有本会话自己的回访字节证据（回访字节 < 预热字节）。
 * 同一次测量里两个浏览器标签页并发预热时，另一页的资源不能替本会话办成暖缓存。
 */
export const MODULE = 'browsersession'
export const ENTITY = '浏览器观测'
export const NAME = '浏览器观测'
export const OPERATION_TERM = '受理测量'

export const FIELDS = [
  '测量申请编号',
  '会话标签页',
  '观测阶段',
  '关联预载项',
  '图册资源路径',
  '预热首笔字节',
  '回访字节',
  '缓存开关',
  '渲染分段',
  '登记编号',
  '负责人',
  '生效版本',
  '附注',
]
export const REQUIRED_FIELDS = ['测量申请编号', '会话标签页', '图册资源路径', '预热首笔字节']

/** 浏览器观测阶段状态：区分正在预热、可开始正式测量、已完成回访等。 */
export const STATUS_ORDER = [
  '待受理',
  '已受理',
  '预热中',
  '可正式测量',
  '回访待复核',
  '回访完成',
  '待重新预热',
  '已撤回',
]

/** 动作到目标状态的登记；带门禁的动作在 local-service 里再做规则裁决。 */
export const ACTION_RULES: Record<string, string> = {
  受理测量: '已受理',
  开始预热: '预热中',
  预热完成: '可正式测量',
  发起回访: '回访待复核',
  复核通过: '回访完成',
  标记重新预热: '待重新预热',
  确认重新预热: '预热中',
  撤回记录: '已撤回',
}

/** 仍是进行中、需要复查人继续处理的阶段（pending=true）。 */
export const PENDING_STATUSES = ['待受理', '已受理', '预热中', '可正式测量', '回访待复核', '待重新预热']
/** 已经终结、无需再处理的阶段。 */
export const TERMINAL_STATUSES = ['回访完成', '已撤回']

const VALID_CACHE_SWITCHES = ['允许缓存', '禁用缓存']
const VALID_PHASES = STATUS_ORDER

/** 同一测量申请下，任一标签页进入这些阶段都算“仍有活跃浏览器访问”。 */
export const ACTIVE_SESSION_STATUSES = ['预热中', '可正式测量', '回访待复核']

function asNumber(value: unknown): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** 解析测量申请编号，便于把同一次测量的多个标签页会话归并到一起。 */
export function applicationKey(value: unknown): string {
  return String(value ?? '').trim()
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []

  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^BSES-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为BSES-XXXX')
  }
  const rows = listRows(MODULE)
  if (registeredId && rows.some((row) => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }

  const application = applicationKey(values['测量申请编号'])
  const tab = (values['会话标签页'] || '').trim()
  if (application && tab && rows.some(
    (row) => applicationKey(row['测量申请编号']) === application && String(row['会话标签页'] || '').trim() === tab,
  )) {
    warnings.push(`测量申请 ${application} 下标签页「${tab}」已登记过观测会话`)
  }

  if (asNumber(values['预热首笔字节']) === null && (values['预热首笔字节'] || '').trim()) {
    warnings.push('预热首笔字节必须为非负数字')
  }
  if (asNumber(values['回访字节']) === null && (values['回访字节'] || '').trim()) {
    warnings.push('回访字节必须为非负数字')
  }
  const cacheSwitch = (values['缓存开关'] || '').trim()
  if (cacheSwitch && !VALID_CACHE_SWITCHES.includes(cacheSwitch)) {
    warnings.push(`缓存开关应为${VALID_CACHE_SWITCHES.join('、')}之一`)
  }
  const phase = (values['观测阶段'] || '').trim()
  if (phase && !VALID_PHASES.includes(phase)) {
    warnings.push(`观测阶段应为${VALID_PHASES.join('、')}之一`)
  }
  return missing.length ? missing : warnings
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const resourcePath = (values['图册资源路径'] || '').trim()
  if (resourcePath) {
    const waterfalls = listRows('waterfall')
    if (waterfalls.length && !waterfalls.some((row) => String(row['资源路径'] || '').includes(resourcePath))) {
      issues.push('该图册资源路径在加载时序中未找到')
    }
    const cacheRows = listRows('cache')
    if (cacheRows.length && !cacheRows.some((row) => String(row['资源路径'] || '').includes(resourcePath))) {
      issues.push('该图册资源路径在缓存策略中未登记')
    }
  }
  const prefetchRef = (values['关联预载项'] || '').trim()
  if (prefetchRef) {
    const prefetches = listRows('prefetch')
    if (prefetches.length && !prefetches.some((row) => String(row['登记编号'] || '') === prefetchRef)) {
      issues.push(`关联预载项 ${prefetchRef} 在预加载项模块中未找到`)
    }
  }
  return issues
}

/** 同一次测量申请下，除给定行外是否还有活跃的浏览器访问。 */
export function hasConcurrentActiveSession(application: string, excludeId?: number): boolean {
  const key = applicationKey(application)
  if (!key) return false
  return listRows(MODULE).some(
    (row) =>
      Number(row.id) !== Number(excludeId) &&
      applicationKey(row['测量申请编号']) === key &&
      ACTIVE_SESSION_STATUSES.includes(String(row.status)),
  )
}

/**
 * 暖缓存证据是否成立：
 * 1. 必须是本会话自己的回访（会话标签页一致，不接受别的标签页顶替）；
 * 2. 预热与回访字节都已采集；
 * 3. 回访传输字节严格小于预热首笔字节；
 * 4. 禁用缓存时回访不可能命中，直接判不成立。
 * 仅“三段都渲染出来”不算证据。
 */
export function hasWarmCacheEvidence(row: EntryRow): boolean {
  if (String(row['缓存开关'] || '').trim() === '禁用缓存') return false
  const warm = asNumber(row['预热首笔字节'])
  const revisit = asNumber(row['回访字节'])
  if (warm === null || revisit === null) return false
  return revisit < warm
}

export type ReviewIssue = { rowId: number; message: string }

/** 回访待复核时给出证据裁决：证据不足不能进入回访完成。 */
export function reviewBlocker(row: EntryRow): string | null {
  if (String(row.status) !== '回访待复核') return null
  const cacheSwitch = String(row['缓存开关'] || '').trim()
  if (cacheSwitch === '禁用缓存') {
    return '禁用缓存下回访仍传输完整字节，不具备暖缓存证据，不能按本轮已暖处理'
  }
  const warm = asNumber(row['预热首笔字节'])
  const revisit = asNumber(row['回访字节'])
  if (warm === null || revisit === null) {
    return '缺少预热或回访的实际传输字节，仅凭三段渲染一致不能认定暖缓存'
  }
  if (revisit >= warm) {
    return `回访字节 ${revisit}B 未小于预热首笔 ${warm}B，未观察到本会话暖缓存效果`
  }
  return null
}

export function aggregations(rows: EntryRow[]) {
  const count = rows.length
  const byPhase = Object.fromEntries(STATUS_ORDER.map((status) => [status, 0])) as Record<string, number>
  const applicationSet = new Set<string>()
  let activeSessions = 0
  let warmEvidence = 0
  let blockedReviews = 0
  for (const row of rows) {
    byPhase[String(row.status)] = (byPhase[String(row.status)] || 0) + 1
    applicationSet.add(applicationKey(row['测量申请编号']))
    if (ACTIVE_SESSION_STATUSES.includes(String(row.status))) activeSessions += 1
    if (hasWarmCacheEvidence(row)) warmEvidence += 1
    if (reviewBlocker(row)) blockedReviews += 1
  }
  return {
    totalApplications: applicationSet.size,
    activeSessions,
    warming: byPhase['预热中'] || 0,
    readyToMeasure: byPhase['可正式测量'] || 0,
    pendingReview: byPhase['回访待复核'] || 0,
    revisitCompleted: byPhase['回访完成'] || 0,
    warmEvidenceCount: warmEvidence,
    blockedReviewCount: blockedReviews,
    warmEvidenceRate: count ? Math.round((warmEvidence / count) * 10000) / 100 : 0,
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}聚合快照`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
    aggregations: aggregations(rows),
  }
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/**
 * 动作门禁：返回 null 表示放行，返回字符串表示拦截原因。
 * 规则要点：
 * - 状态只能沿观测阶段顺序推进，不能越级；
 * - 开始预热时若同一测量申请另有活跃会话，本会话转入待重新预热，
 *   不允许另一标签页的资源替本会话办成暖缓存；
 * - 复核通过必须有本会话自己的暖缓存字节证据。
 */
export function guardAction(action: string, row: EntryRow): string | null {
  const status = String(row.status)
  const target = ACTION_RULES[action]
  if (!target) return `没有登记「${action}」这个动作`

  switch (action) {
    case '受理测量':
      if (status !== '待受理') return `当前阶段为「${status}」，测量申请已受理，无需重复受理`
      return null
    case '开始预热': {
      if (status !== '已受理') {
        return `只有「已受理」的测量申请能开始预热，当前阶段为「${status}」`
      }
      // 并发不在此硬拦截：放行动作，由落盘规则把本会话改道到「待重新预热」，
      // 确保另一标签页的资源不能替本会话办成暖缓存。
      return null
    }
    case '预热完成':
      if (status !== '预热中') return `预热尚未进行，不能标记完成，当前阶段为「${status}」`
      return null
    case '发起回访':
      if (status !== '可正式测量') return `只有「可正式测量」阶段能发起真实回访，当前阶段为「${status}」`
      return null
    case '复核通过': {
      if (status !== '回访待复核') return `当前阶段为「${status}」，没有待复核的回访`
      return reviewBlocker(row)
    }
    case '标记重新预热':
      if (!ACTIVE_SESSION_STATUSES.includes(status)) {
        return `仅活跃会话可标记为待重新预热，当前阶段为「${status}」`
      }
      return null
    case '确认重新预热':
      if (status !== '待重新预热') return `只有「待重新预热」的会话能确认后重新开始，当前阶段为「${status}」`
      if (hasConcurrentActiveSession(applicationKey(row['测量申请编号']), Number(row.id))) {
        return '另一标签页会话仍在活跃访问，请等其结束后再重新预热，避免会话间缓存顶替'
      }
      return null
    case '撤回记录':
      if (TERMINAL_STATUSES.includes(status)) return `会话已终结（${status}），不能再撤回`
      return null
    default:
      return null
  }
}

export function detectAnomalies(rows: EntryRow[]): ReviewIssue[] {
  const anomalies: ReviewIssue[] = []
  for (const row of rows) {
    const blocker = reviewBlocker(row)
    if (blocker) {
      anomalies.push({ rowId: Number(row.id), message: blocker })
    }
    const application = applicationKey(row['测量申请编号'])
    if (application && hasConcurrentActiveSession(application, Number(row.id)) && ACTIVE_SESSION_STATUSES.includes(String(row.status))) {
      anomalies.push({
        rowId: Number(row.id),
        message: `测量申请 ${application} 存在并发标签页会话，暖缓存只能按各自会话的字节证据分别认定`,
      })
    }
    if (String(row.status) === '回访完成' && !hasWarmCacheEvidence(row)) {
      anomalies.push({
        rowId: Number(row.id),
        message: '已标记回访完成但缺少本会话暖缓存字节证据，请回退复核',
      })
    }
  }
  return anomalies
}
