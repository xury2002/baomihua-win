import type { TmdbEnrichInfo, TmdbEnrichInput, TmdbEnrichMap } from '@shared/types'
import { getSettings } from './settings'

/**
 * TMDB 影片资料增强：按片名 + 年份匹配，取高清横图、海报、评分与剧情简介。
 *
 * - 只在设置里开启并填写 API Key 后生效；未配置时直接返回空，不影响首页与详情页。
 * - API 优先走 api.tmdb.org（国内可达），失败再试 api.themoviedb.org；
 * - 图床自动在官方与镜像间选一条可用线路（可用环境变量覆盖，便于测试）。
 */

/** 内置公共 TMDB API Key（v3）：设置里留空时使用，用户填写自己的 Key 可覆盖 */
export const BUILTIN_TMDB_API_KEY = 'ab250e44f31930e781d38d10757970be'

const DEFAULT_API_BASES = ['https://api.tmdb.org/3', 'https://api.themoviedb.org/3']
const DEFAULT_IMAGE_BASES = [
  'https://image.tmdb.org/t/p/',
  'https://down.nigx.cn/image.tmdb.org/t/p/',
  'https://seep.eu.org/https://image.tmdb.org/t/p/',
  'https://jsnzkpg4.pages.dev/https://image.tmdb.org/t/p/'
]
const PROBE_IMAGE_PATH = 'w185/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg'
const API_TIMEOUT = 8_000
const IMAGE_PROBE_TIMEOUT = 4_000
const CACHE_TTL = 24 * 60 * 60 * 1000
const MISS_TTL = 6 * 60 * 60 * 1000
const MAX_CACHE = 300
const MAX_ITEMS = 24

interface TmdbFetchResult {
  ok: boolean
  status: number
  data: Record<string, unknown> | null
}

const cache = new Map<string, { at: number; info: TmdbEnrichInfo | null }>()
const inflight = new Map<string, Promise<TmdbEnrichInfo | null>>()
let imageBasePromise: Promise<string> | null = null

function apiBases(): string[] {
  const env = (process.env.BAOMIHUA_TMDB_API_BASE || '').trim()
  return env ? [env.replace(/\/+$/, '')] : DEFAULT_API_BASES
}

async function tmdbFetch(
  path: string,
  params: Record<string, string>,
  apiKey: string
): Promise<TmdbFetchResult> {
  const bases = apiBases()
  const qs = new URLSearchParams(params)
  const headers: Record<string, string> = { Accept: 'application/json' }
  // v4 Read Access Token（JWT）走 Authorization 头；v3 API Key 走 api_key 参数
  if (apiKey.startsWith('eyJ')) headers.Authorization = `Bearer ${apiKey}`
  else qs.set('api_key', apiKey)

  let lastError: unknown = null
  for (const base of bases) {
    try {
      const res = await fetch(`${base}/${path}?${qs.toString()}`, {
        headers,
        signal: AbortSignal.timeout(API_TIMEOUT)
      })
      if (res.status === 401 || res.status === 404 || res.status === 429) {
        return { ok: false, status: res.status, data: null }
      }
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`)
        continue
      }
      const data = (await res.json()) as Record<string, unknown>
      return { ok: true, status: res.status, data }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError instanceof Error ? lastError : new Error('无法连接 TMDB')
}

/** 测试 API Key：GET /configuration 返回 200 即有效 */
export async function testTmdb(apiKey: string): Promise<{ ok: boolean; message: string }> {
  const key = (apiKey ?? '').trim() || BUILTIN_TMDB_API_KEY
  try {
    const res = await tmdbFetch('configuration', {}, key)
    if (res.ok) return { ok: true, message: 'TMDB 连接成功，API Key 可用' }
    if (res.status === 401) return { ok: false, message: 'API Key 无效或已失效（401）' }
    if (res.status === 429) return { ok: false, message: '请求过于频繁（429），请稍后再试' }
    return { ok: false, message: `TMDB 返回异常（${res.status}）` }
  } catch (err) {
    return { ok: false, message: `连接 TMDB 失败：${(err as Error).message}` }
  }
}

async function resolveImageBase(): Promise<string> {
  const env = (process.env.BAOMIHUA_TMDB_IMAGE_BASE || '').trim()
  if (env) return env.replace(/\/+$/, '') + '/'
  if (!imageBasePromise) {
    imageBasePromise = (async () => {
      const candidates = DEFAULT_IMAGE_BASES
      const results = await Promise.allSettled(
        candidates.map(async (base) => {
          const res = await fetch(base + PROBE_IMAGE_PATH, {
            signal: AbortSignal.timeout(IMAGE_PROBE_TIMEOUT)
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          // 探测只关心可用性，不下载整张图
          try {
            await res.body?.cancel()
          } catch {
            /* 忽略 */
          }
          return base
        })
      )
      for (let i = 0; i < candidates.length; i++) {
        if (results[i].status === 'fulfilled') return candidates[i]
      }
      return DEFAULT_IMAGE_BASES[0]
    })()
  }
  return imageBasePromise
}

function normalizeTitle(value: string): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[\s·・:：\-—–_,，.。!！?？'"“”‘’()（）[\]【】《》]/g, '')
}

/** 去掉「国语 / HD / 更新至12集」之类的后缀与括号注释，尽量还原片名本身 */
function cleanTitle(raw: string): string {
  let t = (raw ?? '').trim()
  t = t.replace(/[[【(（][^\]】)）]{0,24}[\]】)）]/g, ' ')
  t = t.replace(
    /(?:国语版?|粤语版?|普通话|中字|双语|中英双字|HDTV|HD|4K|1080P|720P|蓝光|原画|高清|未删减|完整版|完结|更新至?\s*\d+\s*集?|全\s*\d+\s*集)/gi,
    ' '
  )
  return t.replace(/\s+/g, ' ').trim()
}

function yearOf(date: unknown): string {
  const m = /^(\d{4})/.exec(String(date ?? ''))
  return m ? m[1] : ''
}

function kindHintOf(typeName?: string): '' | 'movie' | 'tv' {
  const t = typeName ?? ''
  if (/剧|电视|综艺|动漫|动画|番|纪录|短剧/.test(t)) return 'tv'
  if (/电影|片/.test(t)) return 'movie'
  return ''
}

interface SearchItem {
  id?: number
  media_type?: string
  title?: string
  name?: string
  original_title?: string
  original_name?: string
  overview?: string
  release_date?: string
  first_air_date?: string
  backdrop_path?: string
  poster_path?: string
  popularity?: number
  vote_average?: number
}

function scoreCandidate(item: SearchItem, queryNorm: string, year: number, hint: string): number {
  const names = [item.title, item.name, item.original_title, item.original_name]
    .filter((x): x is string => Boolean(x))
    .map(normalizeTitle)
  let score = -1
  if (names.includes(queryNorm)) {
    score = 100
  } else if (
    queryNorm.length >= 4 &&
    names.some((n) => n.length >= 4 && (n.startsWith(queryNorm) || queryNorm.startsWith(n)))
  ) {
    score = 60
  }
  if (score < 0) return -1
  if (year) {
    const cy = Number(yearOf(item.release_date || item.first_air_date)) || 0
    if (cy) {
      const diff = Math.abs(cy - year)
      // 年份对不上（重名翻拍）宁可不匹配，避免用错影片的资料
      if (diff > 1) return -1
      score += diff === 0 ? 20 : 8
    }
  }
  if (hint && item.media_type === hint) score += 6
  score += Math.min(5, Math.log10((item.popularity ?? 0) + 1))
  return score
}

function pickBackdropPath(detail: Record<string, unknown>, fallbackPath?: string): string {
  const images = (detail.images as { backdrops?: Array<Record<string, unknown>> } | undefined)?.backdrops
  const list = Array.isArray(images) ? images : []
  const usable = list.filter((b) => {
    const path = typeof b.file_path === 'string' ? b.file_path : ''
    const w = Number(b.width) || 0
    const h = Number(b.height) || 0
    const ar = Number(b.aspect_ratio) || (h ? w / h : 0)
    return path && w >= 1280 && h >= 700 && ar >= 1.5
  })
  const score = (b: Record<string, unknown>): number => {
    const lang = b.iso_639_1
    const langScore = lang === 'zh' ? 8 : lang == null ? 6 : lang === 'en' ? 3 : 0
    return langScore + Math.min(6, Number(b.vote_average) || 0) + Math.min(3, (Number(b.vote_count) || 0) / 5)
  }
  usable.sort((a, b) => score(b) - score(a))
  const picked = usable[0]?.file_path
  if (typeof picked === 'string' && picked) return picked
  const own = typeof detail.backdrop_path === 'string' ? detail.backdrop_path : ''
  return own || fallbackPath || ''
}

async function lookupOne(name: string, yearStr: string | undefined, typeName: string | undefined, apiKey: string): Promise<TmdbEnrichInfo | null> {
  const cleaned = cleanTitle(name) || name.trim()
  const queryNorm = normalizeTitle(cleaned)
  if (!queryNorm) return null
  const year = Number(String(yearStr ?? '').trim().slice(0, 4)) || 0
  const hint = kindHintOf(typeName)

  const search = async (query: string): Promise<SearchItem[]> => {
    const res = await tmdbFetch(
      'search/multi',
      { query, language: 'zh-CN', include_adult: 'false', page: '1' },
      apiKey
    )
    if (!res.ok || !res.data) return []
    const rows = Array.isArray(res.data.results) ? (res.data.results as SearchItem[]) : []
    return rows.filter((r) => r && (r.media_type === 'movie' || r.media_type === 'tv'))
  }

  let rows = await search(cleaned)
  if (!rows.length && cleaned !== name.trim()) rows = await search(name.trim())
  if (!rows.length) return null

  const scored = rows
    .map((item) => ({ item, score: scoreCandidate(item, queryNorm, year, hint) }))
    .filter((x) => x.score >= 80)
    .sort((a, b) => b.score - a.score)
  if (!scored.length) return null

  const best = scored[0].item
  const kind = best.media_type === 'tv' ? 'tv' : 'movie'
  const id = Number(best.id) || 0
  if (!id) return null

  const imageBase = await resolveImageBase()
  let detail: Record<string, unknown> | null = null
  try {
    const res = await tmdbFetch(
      `${kind}/${id}`,
      {
        language: 'zh-CN',
        append_to_response: 'images',
        include_image_language: 'zh,en,null'
      },
      apiKey
    )
    if (res.ok) detail = res.data
  } catch {
    detail = null
  }

  const row = detail ?? (best as Record<string, unknown>)
  let overview = String(row.overview ?? '').trim() || String(best.overview ?? '').trim()
  if (!overview) {
    // 中文资料偶尔缺简介，补一次英文简介
    try {
      const en = await tmdbFetch(`${kind}/${id}`, { language: 'en-US' }, apiKey)
      if (en.ok && en.data) overview = String(en.data.overview ?? '').trim()
    } catch {
      /* 忽略，没有简介就回退到影视源简介 */
    }
  }

  const backdropPath = pickBackdropPath(detail ?? {}, best.backdrop_path)
  const posterPath =
    (typeof row.poster_path === 'string' && row.poster_path) ||
    (typeof best.poster_path === 'string' && best.poster_path) ||
    ''
  const vote = Number(row.vote_average ?? best.vote_average) || 0
  const info: TmdbEnrichInfo = {
    tmdbId: id,
    mediaType: kind,
    title: String(row.title ?? row.name ?? best.title ?? best.name ?? '').trim() || undefined,
    year: yearOf(row.release_date ?? row.first_air_date ?? best.release_date ?? best.first_air_date) || undefined,
    overview: overview || undefined,
    score: vote > 0 ? vote.toFixed(1) : undefined,
    backdrop: backdropPath ? `${imageBase}w1280${backdropPath}` : undefined,
    backdropHd: backdropPath ? `${imageBase}original${backdropPath}` : undefined,
    poster: posterPath ? `${imageBase}w500${posterPath}` : undefined
  }
  return info
}

function cacheSet(cacheKey: string, info: TmdbEnrichInfo | null): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(cacheKey, { at: Date.now(), info })
}

/** 核心批量查询：传入 API Key，返回 key → TMDB 资料（未匹配到的不出现在结果里） */
export async function lookupTmdb(items: TmdbEnrichInput[], apiKey: string): Promise<TmdbEnrichMap> {
  const out: TmdbEnrichMap = {}
  const list = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS)
  const queue: Array<{ item: TmdbEnrichInput; cacheKey: string }> = []
  const seenKeys = new Set<string>()

  for (const raw of list) {
    const key = String(raw?.key ?? '').trim()
    const name = String(raw?.name ?? '').trim()
    if (!key || !name || seenKeys.has(key)) continue
    seenKeys.add(key)
    const cacheKey = `${normalizeTitle(cleanTitle(name) || name)}|${String(raw.year ?? '').trim()}`
    const hit = cache.get(cacheKey)
    if (hit && Date.now() - hit.at < (hit.info ? CACHE_TTL : MISS_TTL)) {
      if (hit.info) out[key] = hit.info
      continue
    }
    queue.push({ item: raw, cacheKey })
  }
  if (!queue.length) return out

  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++
      if (index >= queue.length) return
      const { item, cacheKey } = queue[index]
      try {
        let task = inflight.get(cacheKey)
        if (!task) {
          task = lookupOne(item.name, item.year, item.typeName, apiKey)
            .then((info) => {
              cacheSet(cacheKey, info)
              return info
            })
            .finally(() => inflight.delete(cacheKey))
          inflight.set(cacheKey, task)
        }
        const info = await task
        if (info) out[item.key] = info
      } catch {
        // 单个失败不影响其它条目，也不缓存失败
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()))
  return out
}

/** 供渲染进程调用：设置里开启且填了 Key 才会真正请求 */
export async function enrichTmdb(items: TmdbEnrichInput[]): Promise<TmdbEnrichMap> {
  const settings = await getSettings()
  const tmdb = settings.tmdb
  if (tmdb && tmdb.enabled === false) return {}
  // 用户自己的 Key 优先，留空则使用内置公共 Key
  const key = tmdb?.apiKey?.trim() || BUILTIN_TMDB_API_KEY
  if (!key) return {}
  return lookupTmdb(items, key)
}

/** 设置变更（换 Key）时清掉缓存 */
export function clearTmdbCache(): void {
  cache.clear()
  inflight.clear()
}
