import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { React, act, create, sourceModule, silenceRenderer, unmount } from '../../shared/resilience/testHarness.js'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
const locales = ['vi', 'en', 'de', 'fr', 'ja', 'ko']
const chatroomLabels = { vi: 'Phòng trò chuyện', en: 'Chatrooms' }

test('site Contact is public and the separate Chatrooms item follows the verified staff role', async t => {
  silenceRenderer(t)
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://vi.icue.vn/contact#/Contact' })
  t.after(() => dom.window.close())
  const { window } = dom
  window.matchMedia = () => Object.assign(new EventTarget(), { matches: false })

  let account = { user: null }
  const listeners = new Set(), roleReads = []
  const staff = { id: 'staff', email_confirmed_at: '2026-01-01T00:00:00Z' }
  const customer = { id: 'customer', email_confirmed_at: '2026-01-01T00:00:00Z', user_metadata: { role: 'admin' } }
  const publish = user => { account = { user }; listeners.forEach(listener => listener()) }
  let header, drawer
  const { default: Nav } = await sourceModule('shared/main-site-nav/MainSiteNav.jsx', {
    globals: { window, document: window.document },
    imports: {
      '@icue/drawer-menu/DrawerMenuPanel.jsx': { default: props => { drawer = props; return null } },
      './bridge': { registerMainSiteNavBridge: () => () => {} },
      './MainSiteHeader': { default: props => { header = props; return null } },
      '../customer-account/account.js': {
        accountToken: async () => null,
        getAccountSnapshot: () => account,
        subscribeAccount: listener => { listeners.add(listener); return () => listeners.delete(listener) },
        connectAccount: async () => ({
          from(table) {
            assert.equal(table, 'profiles')
            return { select(columns) {
              assert.equal(columns, 'role')
              return { eq(column, id) {
                assert.equal(column, 'id')
                roleReads.push(id)
                return { abortSignal: () => ({ maybeSingle: async () => ({
                  data: { role: id === staff.id ? 'member' : 'customer' },
                }) }) }
              } }
            } }
          },
        }),
      },
    },
  })
  let renderer
  t.after(async () => { if (renderer) await unmount(renderer) })
  for (const variant of ['hash', 'standalone']) {
    for (const locale of locales) {
      const props = { variant, locale, contactHref: '/about-us' }
      await act(async () => {
        if (renderer) renderer.update(React.createElement(Nav, props))
        else renderer = create(React.createElement(Nav, props))
      })
      for (const user of [null, staff, customer, null]) {
        await act(async () => publish(user))
        for (const links of [drawer.links, header.pillItems]) {
          assert.equal(links.find(link => link.page === 'Contact').href, `/contact?lang=${locale}`)
          const chatrooms = links.find(link => link.page === 'Chatrooms')
          if (user === staff) {
            assert.equal(chatrooms.href, `/newsroom/chatrooms?lang=${locale}`)
            assert.equal(chatrooms.label, chatroomLabels[locale] ?? 'Chatrooms')
          } else assert.equal(chatrooms, undefined)
        }
        assert.equal(drawer.links.find(link => link.page === 'Contact').isCurrent, true)
        assert.equal(header.contactHref, `/about-us?lang=${locale}`, 'The introduction wordmark retains its destination')
      }
    }
  }
  assert.equal(roleReads.length, locales.length * 2 * 2, 'Only signed-in accounts need one role lookup per account transition')
})

test('both main-site drawers navigate to the public Contact form', async () => {
  const calls = []
  const module = await sourceModule('shared/main-site-nav/buildDrawerNav.js', {
    globals: { window: { location: { origin: 'https://vi.icue.vn', hash: '#/Home', assign: href => calls.push(href) } } },
  })
  for (const links of [module.DRAWER_LINKS, module.STANDALONE_DRAWER_LINKS]) {
    const { navLinks } = module.buildMainSiteDrawerNav({ activePage: 'Home', links, onClose: () => calls.push('closed') })
    const contact = navLinks.find(link => link.page === 'Contact')
    assert.equal(contact.isCurrent, false)
    contact.onClick({ preventDefault: () => calls.push('prevented') })
    assert.deepEqual(calls.splice(0), ['prevented', 'closed', '/contact'])
  }
})

test('the shared subapp drawer uses separate Contact and staff Chatrooms links in English and Vietnamese', async t => {
  silenceRenderer(t)
  let panel, renderer
  const i18n = { resolvedLanguage: 'en' }
  const { default: Drawer } = await sourceModule('shared/drawer-menu/DrawerMenu.jsx', {
    imports: {
      'react-i18next': { useTranslation: () => ({ t: key => key, i18n }) },
      './DrawerMenuPanel': { default: props => { panel = props; return null } },
      '../main-site-nav/useStaffChatrooms.js': { useStaffChatrooms: known => known },
    },
  })
  t.after(async () => { if (renderer) await unmount(renderer) })
  for (const locale of ['en', 'vi']) {
    i18n.resolvedLanguage = locale
    for (const staffChatrooms of [false, true]) {
      const props = { hashLink: page => `/#/${page}`, peopleLink: page => `/people/${page}`, orgHref: '/structure', staffChatrooms }
      await act(async () => {
        if (renderer) renderer.update(React.createElement(Drawer, props))
        else renderer = create(React.createElement(Drawer, props))
      })
      assert.equal(panel.links.find(link => link.key === 'contact').href, `/contact?lang=${locale}`)
      const staff = panel.links.find(link => link.key === 'chatrooms')
      if (staffChatrooms) {
        assert.equal(staff.href, `/newsroom/chatrooms?lang=${locale}`)
        assert.equal(staff.label, chatroomLabels[locale])
      } else assert.equal(staff, undefined)
    }
  }
})

test('public footer links preserve language and the English host hands off to the contact form', async () => {
  for (const origin of ['https://vi.icue.vn', 'https://en.icue.vn']) {
    const { getFooterLinks } = await sourceModule('shared/site-footer/footerLinks.js', { globals: { window: { location: { origin } } } })
    for (const locale of locales) {
      for (const mode of ['hash', 'standalone']) {
        const links = getFooterLinks(mode, locale)
        const prefix = origin === 'https://en.icue.vn' ? 'https://vi.icue.vn' : ''
        assert.equal(links.contact, `${prefix}/contact?lang=${locale}`)
        assert.equal(links.recruitment, `/recruitment?lang=${locale}`)
        assert.equal(links.privacy, `/legal/privacy?lang=${locale}`)
      }
    }
  }
})
