import type { DoubanHotItem, DoubanRail } from '@shared/types'

/**
 * 豆瓣「热播」榜单（口径与修狗TV一致）：
 * 接口 `m.douban.com/rexxar/api/v2/subject_collection/<集合>/items`，
 * 必须同时带浏览器 UA 与 Referer: https://m.douban.com/（缺一个会被 418 / 403）。
 *
 * 豆瓣条目只承担导航：点卡片不取豆瓣详情，而是拿片名去已启用的影视源里搜索播放。
 */

export const DOUBAN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

/** 豆瓣接口与图床共用的请求头（img*.doubanio.com 有防盗链） */
export const DOUBAN_HEADERS: Record<string, string> = {
  'User-Agent': DOUBAN_UA,
  Referer: 'https://m.douban.com/'
}

/** 与修狗TV相同的 5 个固定榜单（2026-10 实测均可用） */
export const DOUBAN_COLLECTIONS: Array<{ id: string; name: string }> = [
  { id: 'movie_hot', name: '热播电影' },
  { id: 'tv_hot', name: '热播剧集' },
  { id: 'show_hot', name: '热播综艺' },
  { id: 'tv_animation', name: '热门动漫' },
  { id: 'movie_top250', name: 'Top250' }
]

const DEFAULT_BASE = 'https://m.douban.com/rexxar/api/v2/subject_collection'
const RAIL_COUNT = 18
const TTL = 8 * 60 * 1000
const TIMEOUT = 10_000

interface CacheEntry {
  at: number
  items: DoubanHotItem[]
}
const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<DoubanHotItem[]>>()

function collectionBase(): string {
  const env = (process.env.BAOMIHUA_DOUBAN_BASE || '').trim()
  return env ? env.replace(/\/+$/, '') : DEFAULT_BASE
}

function str(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

/** 豆瓣图床缩略段提升到原图：s/m/l_ratio_poster → raw（常见 1000–1500 宽，铺大图才清晰） */
export function highResDoubanPoster(url: string): string {
  const raw = (url ?? '').trim()
  if (!raw) return ''
  const at = raw.indexOf('@')
  const head = at === -1 ? raw : raw.slice(0, at)
  const tail = at === -1 ? '' : raw.slice(at)
  for (const token of ['s_ratio_poster', 'm_ratio_poster', 'l_ratio_poster']) {
    if (head.includes(token)) return head.replace(token, 'raw') + tail
  }
  return raw
}

function posterOf(raw: Record<string, unknown>): string {
  const cover = raw.cover as Record<string, unknown> | undefined
  if (cover && typeof cover === 'object') {
    const url = str(cover.url)
    if (url) return highResDoubanPoster(url)
  }
  const pic = raw.pic as Record<string, unknown> | undefined
  if (pic && typeof pic === 'object') {
    for (const size of ['large', 'normal', 'small']) {
      const url = str(pic[size])
      if (url) return highResDoubanPoster(url)
    }
  }
  return ''
}

function scoreOf(raw: Record<string, unknown>): string | undefined {
  const rating = raw.rating as Record<string, unknown> | undefined
  const value = Number(rating?.value)
  return Number.isFinite(value) && value > 0 ? value.toFixed(1) : undefined
}

function subtitleOf(raw: Record<string, unknown>): string | undefined {
  const episodes = str(raw.episodes_info)
  if (episodes) return episodes
  const card = str(raw.card_subtitle)
  if (!card) return undefined
  // 形如「2026 / 中国大陆 / 剧情 …」：只取前两段，角标不至于太长
  const parts = card
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' / ')
  return parts || undefined
}

export function parseDoubanHotItems(raw: unknown): DoubanHotItem[] {
  if (!Array.isArray(raw)) return []
  const out: DoubanHotItem[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const title = str(row.title)
    if (!title || seen.has(title)) continue
    const poster = posterOf(row)
    if (!poster) continue
    seen.add(title)
    const score = scoreOf(row)
    const year = str(row.year)
    const subtitle = subtitleOf(row)
    out.push({
      id: str(row.id) || title,
      title,
      poster,
      ...(score ? { score } : {}),
      ...(year ? { year } : {}),
      ...(subtitle ? { subtitle } : {})
    })
  }
  return out
}

async function fetchCollection(id: string): Promise<DoubanHotItem[]> {
  const url = `${collectionBase()}/${encodeURIComponent(id)}/items?start=0&count=${RAIL_COUNT}`
  const res = await fetch(url, {
    headers: { ...DOUBAN_HEADERS, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT)
  })
  if (!res.ok) throw new Error(`豆瓣接口返回 ${res.status}`)
  const data = (await res.json()) as Record<string, unknown>
  return parseDoubanHotItems(data?.subject_collection_items)
}

async function loadCollection(id: string, force: boolean): Promise<DoubanHotItem[]> {
  const cached = cache.get(id)
  if (!force && cached && Date.now() - cached.at < TTL) return cached.items
  const pending = inflight.get(id)
  if (pending && !force) return pending
  const task = fetchCollection(id)
    .then((items) => {
      if (items.length) cache.set(id, { at: Date.now(), items })
      return items
    })
    .finally(() => {
      if (inflight.get(id) === task) inflight.delete(id)
    })
  inflight.set(id, task)
  return task
}

/** 首页 5 条豆瓣热播榜单；单个榜单失败只跳过它，不影响其它行 */
export async function listDoubanRails(force = false): Promise<DoubanRail[]> {
  const results = await Promise.allSettled(
    DOUBAN_COLLECTIONS.map(async (c) => ({
      id: c.id,
      name: c.name,
      items: await loadCollection(c.id, force)
    }))
  )
  const rails: DoubanRail[] = []
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.items.length) rails.push(r.value)
  }
  return rails
}

export function clearDoubanCache(): void {
  cache.clear()
  inflight.clear()
}
