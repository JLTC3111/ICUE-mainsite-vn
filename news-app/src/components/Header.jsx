import { lazyWithRecovery as lazy } from '../../../shared/resilience/lazyWithRecovery.jsx'
import { memo, Suspense, useState, useCallback, useEffect, useRef } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../context/AuthContext'
import { DEFAULT_AVATAR } from '../lib/defaults'
import { useMainSite } from '../hooks/useMainSite'
import LanguageSwitcher from './LanguageSwitcher'
import { DrawerMenu } from '@icue/drawer-menu'
import { canShowStaffChatrooms } from '../../../shared/main-site-nav/useStaffChatrooms.js'
import ArticleSearch from './ArticleSearch'
import DevIcon218 from './icons/DevIcon218'
import { useNewsroomSearch } from '../context/NewsroomSearchContext'
import NewsroomThemeToggle from './NewsroomThemeToggle'
import PerformanceModeToggle from './PerformanceModeToggle'
import { AnimatedShinyText } from './magicui/AnimatedShinyText'
import useMediaQuery from '../hooks/useMediaQuery'
import { isNewsroomReaderRoute } from '../lib/newsroomTheme'
import './Header.css'
import AppSwitcher from '../../../shared/app-switcher/AppSwitcher.jsx'
import { liveChatCopy } from '../../../shared/chatbot/lib/liveChatCopy.js'
import { roomChatCopy } from '../lib/roomChatCopy'

const NotificationBell = lazy(() => import('./NotificationBell'))

function DeferredNotificationBell(props) {
  return (
    <Suspense fallback={null}>
      <NotificationBell {...props} />
    </Suspense>
  )
}

function AuthorIcon({ name }) {
  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: 'icue-header__tool-icon',
    'aria-hidden': true,
  }

  if (name === 'articles') {
    return (
      <svg {...common}>
        <path d="M7 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6a2 2 0 0 1 2-2Z" />
        <path d="M9 9h6M9 13h6" />
      </svg>
    )
  }

  if (name === 'editor') {
    return (
      <svg {...common}>
        <path d="M4 20h16" />
        <path d="M7 16V8a2 2 0 0 1 2-2h2" />
        <path d="M14 4h4v4" />
        <path d="m18 4-7 7" />
      </svg>
    )
  }

  if (name === 'chat') {
    return (
      <svg {...common}>
        <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" />
      </svg>
    )
  }

  if (name === 'write') {
    return (
      <svg {...common}>
        <path d="M4 20h4L19 9a2.12 2.12 0 0 0-3-3L5 17l-1 3Z" />
        <path d="m14.5 7.5 3 3" />
      </svg>
    )
  }

  return (
    <svg {...common}>
      <circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  )
}

function AuthorToolsMenu({ onNavigate }) {
  const { t, i18n } = useTranslation()
  const { isAdmin } = useAuth()
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const rootRef = useRef(null)
  const active = pathname.startsWith('/dashboard')
    || pathname.startsWith('/assist')
    || pathname.startsWith('/write')
    || pathname.startsWith('/support')
    || pathname.startsWith('/chatrooms')

  useEffect(() => {
    if (!menuOpen) return undefined
    const onDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setMenuOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const go = useCallback(() => {
    setMenuOpen(false)
    onNavigate?.()
  }, [onNavigate])

  return (
    <div className="icue-header__author-tools" ref={rootRef}>
      <div className={`icue-header__author-menu${menuOpen ? ' is-open' : ''}${active ? ' is-active' : ''}`}>
        <button
          type="button"
          className="icue-header__author-trigger"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t('nav.authorTools')}
          title={t('nav.authorTools')}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <AuthorIcon name="editor" />
          <span className="icue-header__author-label">{t('nav.assist')}</span>
          <svg className="icue-header__author-chev" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M2.5 4.5 6 7.5 9.5 4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {menuOpen && (
          <ul className="icue-header__author-dropdown" role="menu">
            {isAdmin && <li role="none"><NavLink to="/support" role="menuitem" className="icue-header__author-item" onClick={go}><AuthorIcon name="articles" /><span>{liveChatCopy(i18n.resolvedLanguage || i18n.language).inbox}</span></NavLink></li>}
            <li role="none"><NavLink to="/chatrooms" role="menuitem" className="icue-header__author-item" onClick={go}><AuthorIcon name="chat" /><span>{roomChatCopy(i18n.resolvedLanguage || i18n.language).title}</span></NavLink></li>
            <li role="none">
              <NavLink
                to="/write"
                role="menuitem"
                className="icue-header__author-item"
                onClick={go}
              >
                <AuthorIcon name="write" />
                <span>{t('nav.write')}</span>
              </NavLink>
            </li>
            <li role="none">
              <NavLink
                to="/dashboard"
                role="menuitem"
                className="icue-header__author-item"
                onClick={go}
              >
                <AuthorIcon name="articles" />
                <span>{t('nav.dashboard')}</span>
              </NavLink>
            </li>
            <li role="none">
              <NavLink
                to="/assist"
                role="menuitem"
                className="icue-header__author-item"
                onClick={go}
              >
                <AuthorIcon name="editor" />
                <span>{t('nav.assist')}</span>
              </NavLink>
            </li>
          </ul>
        )}
      </div>
    </div>
  )
}

function Header({ appearance = 'light' }) {
  const { pathname } = useLocation()
  const isReaderRoute = isNewsroomReaderRoute(pathname)
  const isAgentRoute = pathname.startsWith('/assist')
  const showThemeToggle = isReaderRoute || isAgentRoute
  const { t, i18n } = useTranslation()
  const { base, archiveLink, hashLink, peopleLink, structureLink } = useMainSite()
  const { isAuthed, profile, user, signOut, canEdit } = useAuth()
  const { query, hasQuery } = useNewsroomSearch()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const usesOverflowNav = useMediaQuery('(max-width: 860px)')
  const showExpandedSearch = useMediaQuery('(min-width: 1360px)')
  const compactSearchOpen = searchOpen && !showExpandedSearch

  const close = useCallback(() => setOpen(false), [])
  const handleSearchOpenChange = useCallback((next) => {
    setSearchOpen(next)
    if (next) setOpen(false)
  }, [])

  useEffect(() => {
    if (!open || !usesOverflowNav) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [open, usesOverflowNav])
  const handleSignOut = useCallback(async () => {
    await signOut()
    close()
    navigate('/')
  }, [signOut, close, navigate])

  return (
    <header className={`icue-header${compactSearchOpen ? ' is-search-open' : ''}`}>
      <div className="icue-header__inner icue-container">
        <DrawerMenu
          hashLink={hashLink}
          peopleLink={peopleLink}
          orgHref={structureLink()}
          staffChatrooms={canShowStaffChatrooms(user, profile?.id === user?.id ? profile?.role : null)}
          drawerClassName="nav-drawer--fade-close"
          headerAboveDrawer
        />

        <div className="icue-header__brand-box">
          {isReaderRoute && (
            <PerformanceModeToggle className="icue-header__perf-toggle" />
          )}
          <a href={base} className="icue-header__brand" onClick={close} aria-label={`${t('brand')} — icue.vn`}>
            <span className="icue-header__logo">{t('brand')}</span>
          </a>
          <NavLink
            to="/"
            end
            className="icue-header__tag"
            onClick={close}
            aria-label={t('nav.news')}
          >
            {t('brandBadge')}
          </NavLink>
          <AppSwitcher
            currentApp="website"
            locale={i18n.resolvedLanguage || i18n.language}
            appearance={appearance}
            compact
            className="icue-header__apps"
          />
        </div>

        {isReaderRoute && (
          <NewsroomThemeToggle
            showCompactLabel
            className="animated-theme-toggler--header icue-header__theme-toggle icue-header__theme-toggle--mobile"
          />
        )}

        {usesOverflowNav && (
          <div className="icue-header__responsive-actions">
            {/* Only the open overlay shows here; the More menu opens it. */}
            <ArticleSearch
              open={searchOpen}
              onOpenChange={handleSearchOpenChange}
            />
          </div>
        )}

        <button
          type="button"
          className={`icue-header__burger ${open ? 'is-open' : ''}`}
          aria-label={open ? t('drawer.close') : t('nav.more')}
          aria-expanded={open}
          aria-controls="icue-newsroom-menu"
          onClick={() => {
            setSearchOpen(false)
            setOpen((v) => !v)
          }}
        >
          <svg className="icue-header__kebab" viewBox="0 0 24 24" aria-hidden="true">
            <g className="icue-header__kebab-dot icue-header__kebab-dot--top">
              <circle cx="12" cy="5" r="1.85" />
            </g>
            <g className="icue-header__kebab-dot icue-header__kebab-dot--mid">
              <circle cx="12" cy="12" r="1.85" />
            </g>
            <g className="icue-header__kebab-dot icue-header__kebab-dot--bot">
              <circle cx="12" cy="19" r="1.85" />
            </g>
          </svg>
        </button>

        <nav
          id="icue-newsroom-menu"
          className={`icue-header__nav ${open ? 'is-open' : ''}`}
          aria-hidden={usesOverflowNav && !open ? true : undefined}
        >
          <div className="icue-header__primary-links" aria-hidden={compactSearchOpen || undefined}>
            <a href={base} className="icue-header__link" onClick={close} tabIndex={compactSearchOpen ? -1 : undefined}>
              <AnimatedShinyText className="icue-header__shiny" shimmerWidth={72} animate={false}>
                {t('nav.mainSite')}
              </AnimatedShinyText>
            </a>
            <a href={archiveLink()} className="icue-header__link" onClick={close} tabIndex={compactSearchOpen ? -1 : undefined}>
              <AnimatedShinyText className="icue-header__shiny" shimmerWidth={72} animate={false}>
                {t('nav.archive')}
              </AnimatedShinyText>
            </a>
          </div>

          {isAuthed && canEdit !== false && <AuthorToolsMenu key={pathname} onNavigate={close} />}

          <div className="icue-header__right">
            {usesOverflowNav ? (
              <button
                type="button"
                className="icue-header__menu-action"
                onClick={() => handleSearchOpenChange(true)}
              >
                <DevIcon218 className="icue-header__menu-action-icon" />
                <span>{t('search.label')}</span>
                {hasQuery && <span className="icue-header__menu-action-dot" aria-label={t('search.showing', { query: query.trim() })} />}
              </button>
            ) : (
              <ArticleSearch
                open={searchOpen}
                expanded={showExpandedSearch}
                onOpenChange={handleSearchOpenChange}
              />
            )}
            {/* Keyed by account so notification state resets on user switch. */}
            {isAuthed && canEdit !== false && <DeferredNotificationBell key={user?.id} />}
            <LanguageSwitcher />
            {isAuthed ? (
              <button className="icue-header__avatar-btn" onClick={handleSignOut} title={t('nav.logout')}>
                <img src={profile?.avatar_url || DEFAULT_AVATAR} alt="" className="icue-header__avatar" />
                <span className="icue-header__logout-label">{t('nav.logout')}</span>
              </button>
            ) : (
              <Link to="/portal" className="btn btn-sm icue-header__login-btn" onClick={close}>
                {t('nav.login')}
              </Link>
            )}
            {showThemeToggle && (
              <NewsroomThemeToggle className="animated-theme-toggler--header icue-header__theme-toggle" />
            )}
          </div>
        </nav>
      </div>
      {usesOverflowNav && (
        <button
          type="button"
          className={`icue-header__backdrop${open ? ' is-open' : ''}`}
          aria-label={t('drawer.close')}
          aria-hidden={open ? undefined : true}
          tabIndex={-1}
          onClick={close}
        />
      )}
    </header>
  )
}

export default memo(Header)
