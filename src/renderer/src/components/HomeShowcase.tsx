import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { DoubanRail as DoubanRailData, HistoryGroup } from '@shared/types'
import { Icon } from '@/components/icons'
import { Poster } from '@/components/Poster'

/** 大图轮播自动切换间隔 */
const HERO_INTERVAL = 6000

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 首页全屏大图轮播的一条内容（可来自豆瓣热播 + TMDB/豆瓣剧照，或影视源推荐兜底） */
export interface HeroSlide {
  key: string
  title: string
  /** 竖版海报（无横图时做模糊铺底 + 右侧清晰海报卡） */
  poster?: string
  /** 横版高清大图（TMDB 横图 / 豆瓣剧照 / 影视源横图） */
  backdrop?: string
  overview?: string
  /** 标题下的元信息，如：2026 / 西班牙 / 豆瓣 8.4 */
  meta?: string[]
  /** 来源说明，如：豆瓣热播 · 热播电影 */
  sourceLabel?: string
  /** 搜索片源用的片名 */
  searchQuery: string
  /** 有值显示「立即观看」；没有则只有「搜索片源」 */
  detailTo?: string
}

/**
 * 首页顶部「今日焦点」全屏大图轮播。
 * 切换动效：淡入淡出 + 当前帧缓慢推近（Ken Burns）+ 文案上浮 + 竖图海报卡滑入 + 进度段动画。
 */
export function HomeHero({ items }: { items: HeroSlide[] }): JSX.Element | null {
  const navigate = useNavigate()
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const total = items.length

  // 列表刷新后条目可能变少，把索引收回到有效范围
  useEffect(() => {
    if (total > 0 && index >= total) setIndex(0)
  }, [index, total])

  useEffect(() => {
    if (total <= 1 || paused || hovered || prefersReducedMotion()) return
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % total), HERO_INTERVAL)
    return () => window.clearInterval(timer)
  }, [total, paused, hovered, index])

  if (!total) return null
  const go = (dir: number): void => setIndex((i) => (i + dir + total) % total)

  return (
    <section
      className={`home-hero${paused ? ' is-paused' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-roledescription="carousel"
      aria-label="今日焦点"
    >
      {items.map((item, i) => {
        const active = i === index
        const pick = (urls: Array<string | undefined>): string =>
          urls.find((u): u is string => Boolean(u) && !failed[u as string]) || ''
        // 横图优先；没有横图时才用竖版海报做模糊铺底 + 右侧清晰海报卡
        const wide = pick([item.backdrop])
        const poster = pick([item.poster])
        const bg = wide || poster
        const meta = item.meta ?? []
        const searchTo = `/search?wd=${encodeURIComponent(item.searchQuery)}`
        return (
          <article
            className={`home-hero-slide${active ? ' is-active' : ''}${wide ? ' has-wide' : ''}`}
            key={item.key}
            aria-hidden={!active}
          >
            {bg ? (
              <img
                className="home-hero-bg"
                src={bg}
                alt=""
                draggable={false}
                onError={() => setFailed((f) => ({ ...f, [bg]: true }))}
              />
            ) : null}
            {!wide && poster ? (
              <div className="home-hero-poster" aria-hidden="true">
                <Poster src={poster} name={item.title} />
              </div>
            ) : null}
            <div className="home-hero-shade" />
            <div className="home-hero-content">
              <div className="home-hero-eyebrow">
                <span className="home-hero-eyebrow-tag">今日焦点</span>
                {item.sourceLabel ? <span className="home-hero-eyebrow-src">来自 {item.sourceLabel}</span> : null}
              </div>
              <h2 className="home-hero-title" title={item.title}>
                {item.title}
              </h2>
              {meta.length ? (
                <div className="home-hero-meta">
                  {meta.map((m, mi) => (
                    <span key={`${m}-${mi}`}>{m}</span>
                  ))}
                </div>
              ) : null}
              {item.overview ? <p className="home-hero-desc">{item.overview}</p> : null}
              <div className="home-hero-actions">
                {item.detailTo ? (
                  <>
                    <Link className="home-hero-btn home-hero-btn-primary" to={item.detailTo} tabIndex={active ? 0 : -1}>
                      <Icon name="play" size={15} /> 立即观看
                    </Link>
                    <button
                      type="button"
                      className="home-hero-btn"
                      tabIndex={active ? 0 : -1}
                      onClick={() => navigate(searchTo)}
                    >
                      <Icon name="search" size={14} /> 搜索片源
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="home-hero-btn home-hero-btn-primary"
                    tabIndex={active ? 0 : -1}
                    onClick={() => navigate(searchTo)}
                  >
                    <Icon name="search" size={15} /> 搜索片源
                  </button>
                )}
              </div>
            </div>
          </article>
        )
      })}
      <div className="home-hero-controls">
        <div className="home-hero-segments" role="tablist" aria-label="切换焦点影片">
          {items.map((item, i) => (
            <button
              key={`${item.key}-seg`}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={`第 ${i + 1} 个：${item.title}`}
              className={`home-hero-seg${i === index ? ' is-active' : ''}`}
              onClick={() => setIndex(i)}
            >
              {i === index && !paused && !hovered ? (
                <span className="home-hero-seg-fill" key={`${index}-${paused}-${hovered}`} />
              ) : null}
            </button>
          ))}
        </div>
        <span className="home-hero-count">
          {index + 1} / {total}
        </span>
        {total > 1 ? (
          <>
            <button
              type="button"
              className="home-hero-ctrl"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? '继续自动轮播' : '暂停自动轮播'}
              title={paused ? '继续自动轮播' : '暂停自动轮播'}
            >
              {paused ? <Icon name="play" size={14} /> : <span className="home-hero-pause-icon" aria-hidden="true" />}
            </button>
            <button type="button" className="home-hero-ctrl" onClick={() => go(-1)} aria-label="上一张" title="上一张">
              <span aria-hidden="true">‹</span>
            </button>
            <button type="button" className="home-hero-ctrl" onClick={() => go(1)} aria-label="下一张" title="下一张">
              <span aria-hidden="true">›</span>
            </button>
          </>
        ) : null}
      </div>
    </section>
  )
}

/** 继续观看：从本地播放历史取最近几条，横排卡片点击直接续播 */
export function ContinueWatching({ history }: { history: HistoryGroup[] }): JSX.Element | null {
  const groups = history.slice(0, 10)
  if (!groups.length) return null
  return (
    <section className="home-rail home-continue" aria-label="继续观看">
      <div className="home-rail-head">
        <h3 className="home-rail-title">继续观看</h3>
        <Link className="home-rail-more" to="/library?tab=history">
          查看全部 ›
        </Link>
      </div>
      <div className="home-rail-track home-continue-track">
        {groups.map((group) => {
          const item = group.items[0]
          if (!item) return null
          const pct =
            item.duration > 0
              ? Math.min(100, Math.max(1, Math.round((item.position / item.duration) * 100)))
              : null
          const remain =
            item.duration > 0 ? Math.max(1, Math.round((item.duration - item.position) / 60)) : null
          const playTo = `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}`
          const ep = item.epName || `第 ${item.epIndex + 1} 集`
          return (
            <Link className="home-continue-card" key={group.key} to={playTo} title={`${group.name} · ${ep}`}>
              <div className="home-continue-pic">
                <Poster src={item.pic ?? group.pic} name={group.name} />
                {pct !== null ? (
                  <span className="home-continue-progress">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                ) : null}
              </div>
              <div className="home-continue-name">{group.name}</div>
              <div className="home-continue-sub">
                看到 {ep}
                {remain !== null ? ` · 剩 ${remain} 分钟` : ''}
              </div>
            </Link>
          )
        })}
      </div>
    </section>
  )
}

/**
 * 豆瓣热播榜单轨道（热播电影 / 热播剧集 / 热播综艺 / 热门动漫 / Top250）。
 * 数据口径与修狗TV一致；卡片只承担导航：点开拿片名去已启用影视源搜索播放。
 */
export function DoubanRail({ rail }: { rail: DoubanRailData }): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null)
  const scrollBy = (dir: number): void => {
    const el = trackRef.current
    if (!el) return
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.8), behavior: 'smooth' })
  }
  return (
    <section className="home-rail home-douban-rail" aria-label={rail.name}>
      <div className="home-rail-head">
        <h3 className="home-rail-title">
          {rail.name}
          <span className="home-rail-tag">豆瓣</span>
        </h3>
      </div>
      <div className="home-rail-scroll">
        <div className="home-rail-track home-poster-track" ref={trackRef}>
          {rail.items.map((item) => (
            <div className="home-rail-card" key={`${rail.id}-${item.id}`}>
              <Link
                className="vod-card ysc-card ysc-card-overlay douban-card"
                to={`/search?wd=${encodeURIComponent(item.title)}`}
                title={`${item.title} · 点击搜索片源`}
              >
                <div className="ysc-card-poster">
                  <Poster src={item.poster} name={item.title} />
                  <span className="ysc-badge douban-badge">豆瓣</span>
                  {item.score ? <span className="ysc-score">{item.score}</span> : null}
                  <div className="ysc-card-shade" />
                  <div className="ysc-card-caption">
                    <div className="ysc-card-name">{item.title}</div>
                    {item.subtitle ? <div className="ysc-card-sub">{item.subtitle}</div> : null}
                  </div>
                </div>
              </Link>
            </div>
          ))}
        </div>
        <button type="button" className="home-rail-arrow is-prev" onClick={() => scrollBy(-1)} aria-label="向左滚动">
          ‹
        </button>
        <button type="button" className="home-rail-arrow is-next" onClick={() => scrollBy(1)} aria-label="向右滚动">
          ›
        </button>
      </div>
    </section>
  )
}

/** 榜单加载中的骨架占位 */
export function RailsSkeleton(): JSX.Element {
  return (
    <div className="home-rails-skeleton" aria-hidden="true">
      {[0, 1].map((row) => (
        <div className="home-rail" key={row}>
          <div className="home-rail-head">
            <span className="skeleton sk-line" style={{ width: 96, height: 18 }} />
          </div>
          <div className="home-rail-track">
            {Array.from({ length: 8 }, (_, i) => (
              <div className="home-rail-card" key={i}>
                <span className="skeleton sk-poster" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
