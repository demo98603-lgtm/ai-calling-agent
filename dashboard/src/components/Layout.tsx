import { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from './ErrorBoundary';
import {
  LayoutDashboard,
  Smartphone,
  MessageSquare,
  Webhook,
  Key,
  FileText,
  ClipboardList,
  Send,
  Server,
  Puzzle,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  UserCheck,
  Sparkles,
  Bot,
  Users,
  Sliders,
  BookOpen,
  Plane,
  BarChart3,
  CalendarClock,
  Receipt,
  Briefcase,
  Megaphone,
  Settings2,
  Bell,
  Search,
  Plus,
  ChevronRight,
  ChevronDown,
  Volume2,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { useRole, type UserRole } from '../hooks/useRole';
import { resolveSupportedLanguage, rtlLanguages } from '../i18n';
import { crmApi, healthApi, type CrmTeamMember } from '../services/api';
import { WhatsAppAccountSwitcher } from './WhatsAppAccountSwitcher';
import { isComposingKey } from '../utils/composition';
import {
  playAgentAlertSound,
  showDesktopAlert,
  flashTabTitle,
  requestNotificationPermission,
} from '../utils/soundAlert';
import './Layout.css';

interface LayoutProps {
  onLogout: () => void;
  userRole: UserRole | null;
}

// unscopedOnly: every route behind the page refuses a key restricted to selected sessions, whatever its role.
const allNavItems = [
  { to: '/crm', icon: Plane, key: 'crmDashboard' as const, label: 'Dashboard', group: 'MAIN MENU', adminOnly: false },
  { to: '/crm/inbox', icon: MessageSquare, key: 'crmInbox' as const, label: 'WhatsApp Inbox', group: 'MAIN MENU', adminOnly: false },
  { to: '/crm/contacts', icon: Users, key: 'crmContacts' as const, label: 'Contacts', group: 'MAIN MENU', adminOnly: false },
  { to: '/crm/packages', icon: Briefcase, key: 'crmPackages' as const, label: 'Packages', group: 'MAIN MENU', adminOnly: false },
  { to: '/crm/voice-calling', icon: Briefcase, key: 'crmVoiceCalling' as const, label: 'AI Voice Calling', group: 'MAIN MENU', adminOnly: false },
  { to: '/crm/analytics', icon: BarChart3, key: 'crmAnalytics' as const, label: 'Analytics', group: 'MAIN MENU', adminOnly: false },

  { to: '/crm/follow-ups', icon: CalendarClock, key: 'crmFollowUps' as const, label: 'Follow-ups', group: 'OPERATIONS', adminOnly: false },
  { to: '/crm/bookings', icon: Receipt, key: 'crmBookings' as const, label: 'Bookings', group: 'OPERATIONS', adminOnly: false },
  { to: '/crm/ad-forms', icon: Megaphone, key: 'crmAdForms' as const, label: 'Ads Form Links', group: 'OPERATIONS', adminOnly: false },
  { to: '/crm/quotations', icon: FileText, key: 'crmQuotations' as const, label: 'Quotations', group: 'OPERATIONS', adminOnly: false },

  { to: '/crm/team', icon: UserCheck, key: 'crmTeam' as const, label: 'Team Members', group: 'MANAGEMENT', adminOnly: false },
  { to: '/gateway-dashboard', icon: LayoutDashboard, key: 'dashboard' as const, label: 'Gateway Overview', group: 'MANAGEMENT', adminOnly: false },

  { to: '/ai-overview', icon: Sparkles, key: 'aiOverview' as const, label: 'AI & Automation', group: 'SYSTEM', adminOnly: false },
  { to: '/ai-conversations', icon: Bot, key: 'aiConversations' as const, label: 'AI Conversations', group: 'SYSTEM', adminOnly: false },
  { to: '/ai-contacts', icon: Users, key: 'aiContacts' as const, label: 'AI Contacts', group: 'SYSTEM', adminOnly: false },
  { to: '/ai-personality', icon: Sliders, key: 'aiPersonality' as const, label: 'AI Personality', group: 'SYSTEM', adminOnly: false },
  { to: '/knowledge-base', icon: BookOpen, key: 'knowledgeBase' as const, label: 'Knowledge Base', group: 'SYSTEM', adminOnly: false },
  { to: '/ai-settings', icon: Server, key: 'aiSettings' as const, label: 'AI Settings', group: 'SYSTEM', adminOnly: false },
  { to: '/ai-logs', icon: FileText, key: 'aiLogs' as const, label: 'AI Reply Logs', group: 'SYSTEM', adminOnly: false },
  { to: '/crm/whatsapp-accounts', icon: Smartphone, key: 'crmWhatsAppAccounts' as const, label: 'WhatsApp Numbers', group: 'SYSTEM', adminOnly: false },
  { to: '/crm/settings', icon: Settings2, key: 'crmSettings' as const, label: 'Integrations & Settings', group: 'SYSTEM', adminOnly: false },
  { to: '/sessions', icon: Smartphone, key: 'sessions' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/chats', icon: MessageSquare, key: 'chats' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/number-checker', icon: UserCheck, key: 'numberChecker' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/webhooks', icon: Webhook, key: 'webhooks' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/templates', icon: ClipboardList, key: 'templates' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/api-keys', icon: Key, key: 'apiKeys' as const, group: 'SYSTEM', adminOnly: true, unscopedOnly: true },
  { to: '/message-tester', icon: Send, key: 'messageTester' as const, group: 'SYSTEM', adminOnly: false },
  { to: '/infrastructure', icon: Server, key: 'infrastructure' as const, group: 'SYSTEM', adminOnly: true, unscopedOnly: true },
  { to: '/plugins', icon: Puzzle, key: 'plugins' as const, group: 'SYSTEM', adminOnly: true, unscopedOnly: true },
  { to: '/logs', icon: FileText, key: 'logs' as const, group: 'SYSTEM', adminOnly: true },
];

const themeIcons = { light: Sun, dark: Moon, system: Monitor };

// The phone layout switches on the query the phone styles in Layout.css sit under. A width test in script disagreed
// with them at a fractional width: at 110% zoom the window width rounds 767.3 CSS px to 767, which the query does
// not match, so the desktop sidebar was drawn and made inert.
const MOBILE_QUERY = '(max-width: 767px)';

export function Layout({ onLogout: _onLogout, userRole }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any | null>(null);
  const [showNotifs, setShowNotifs] = useState(false);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const topActionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showNotifs && !showQuickAdd && !searchResults) return;
    const handleOutside = (e: MouseEvent) => {
      if (!topActionsRef.current?.contains(e.target as Node)) {
        setShowNotifs(false);
        setShowQuickAdd(false);
        setSearchResults(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showNotifs, showQuickAdd, searchResults]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    'MAIN MENU': true,
    OPERATIONS: true,
    MANAGEMENT: true,
    SYSTEM: true,
  });
  const toggleGroup = (group: string) => setOpenGroups(prev => ({ ...prev, [group]: !prev[group] }));
  const [notifs, setNotifs] = useState<{ items: any[]; unreadCount: number }>({ items: [], unreadCount: 0 });
  const [pendingAgentRequests, setPendingAgentRequests] = useState<any[]>([]);
  const [showAgentAlertBanner, setShowAgentAlertBanner] = useState(false);
  const knownNotifIdsRef = useRef<Set<string>>(new Set());
  const isInitialFetchRef = useRef(true);

  // Resume AudioContext & ask notification permissions on first user gesture
  useEffect(() => {
    const handleGesture = () => {
      requestNotificationPermission().catch(() => undefined);
      window.removeEventListener('click', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
    window.addEventListener('click', handleGesture, { once: true });
    window.addEventListener('keydown', handleGesture, { once: true });
    return () => {
      window.removeEventListener('click', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
  }, []);

  const handleIncomingNotifications = (res: { items: any[]; unreadCount: number }) => {
    setNotifs(res);

    // Identify pending agent requests (human agent requested, handover, complaint, urgent)
    const unreadAgentRequests = (res.items || []).filter(
      (n: any) =>
        !n.isRead &&
        (n.type === 'agent_requested' ||
          n.type === 'ai' ||
          n.title?.toLowerCase().includes('agent') ||
          n.title?.toLowerCase().includes('handover') ||
          n.title?.toLowerCase().includes('complaint'))
    );

    if (isInitialFetchRef.current) {
      isInitialFetchRef.current = false;
      // Populate known set with all current IDs
      (res.items || []).forEach((n: any) => knownNotifIdsRef.current.add(n.id));

      // CASE: Next-Day / Office-Closed Catch-up!
      // If user opens dashboard and there are pending unread agent requests from overnight:
      if (unreadAgentRequests.length > 0) {
        setPendingAgentRequests(unreadAgentRequests);
        setShowAgentAlertBanner(true);
        // Play urgent alert chime
        playAgentAlertSound('urgent');
        flashTabTitle(`(${unreadAgentRequests.length}) 🔔 Agent Requested!`, 12);
        showDesktopAlert(
          `🔔 Jainam CRM: ${unreadAgentRequests.length} Pending Agent Request(s)`,
          `Customers requested to speak with an agent while offline. Click to open chats.`,
          () => navigate('/crm/inbox')
        );
      }
    } else {
      // CASE: Real-time incoming agent request while dashboard is open or running in background
      const newRequests = unreadAgentRequests.filter((n: any) => !knownNotifIdsRef.current.has(n.id));
      if (newRequests.length > 0) {
        newRequests.forEach((n: any) => knownNotifIdsRef.current.add(n.id));
        setPendingAgentRequests(prev => [...newRequests, ...prev]);
        setShowAgentAlertBanner(true);
        playAgentAlertSound('urgent');
        flashTabTitle(`🔔 ${newRequests[0].title || 'Agent Requested!'}`, 10);
        showDesktopAlert(
          `🔔 Jainam CRM: ${newRequests[0].title || 'Agent Requested'}`,
          newRequests[0].message || 'A customer is requesting to speak with an agent.',
          () => navigate('/crm/inbox')
        );
      }
    }
  };

  useEffect(() => {
    let active = true;
    crmApi
      .listNotifications()
      .then(res => {
        if (active && res) handleIncomingNotifications(res);
      })
      .catch(() => undefined);

    const id = setInterval(() => {
      crmApi
        .listNotifications()
        .then(res => {
          if (active && res) handleIncomingNotifications(res);
        })
        .catch(() => undefined);
    }, 15_000); // 15-second fast polling for timely alerts

    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const q = globalQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      crmApi
        .globalSearch(q)
        .then(setSearchResults)
        .catch(() => undefined);
    }, 220);
    return () => clearTimeout(timer);
  }, [globalQuery]);
  const ThemeIcon = themeIcons[theme];
  const themeLabel = t(`theme.${theme}`);
  // toggleTheme cycles light, dark, system. The button's name starts with the mode it shows, the words a voice user
  // says to press it, then names the mode a click selects.
  const themeButtonName = t('common.joinedName', {
    first: themeLabel,
    second: t('theme.toggleTo', {
      value: t(`theme.${theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light'}`),
    }),
  });

  const { scoped } = useRole();
  const [myProfile, setMyProfile] = useState<CrmTeamMember | null>(null);

  useEffect(() => {
    let active = true;
    const loadProfile = () => {
      crmApi
        .getMyProfile()
        .then(p => {
          if (active) setMyProfile(p);
        })
        .catch(() => {});
    };
    loadProfile();
    window.addEventListener('openwa-profile-updated', loadProfile);
    return () => {
      active = false;
      window.removeEventListener('openwa-profile-updated', loadProfile);
    };
  }, []);

  const allowedPages = myProfile?.allowedPages;
  const hasWildcardAccess = !allowedPages || allowedPages.length === 0 || allowedPages.includes('*');

  const navItems = allNavItems.filter(
    item =>
      (!item.adminOnly || userRole === 'admin') &&
      (!item.unscopedOnly || !scoped) &&
      (hasWildcardAccess || allowedPages.includes(item.key)),
  );

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  // Collapsing is a desktop preference: the phone drawer has no collapse control, so it never renders collapsed,
  // and the flag stays as it was for when the window widens again.
  const collapsed = isCollapsed && !isMobile;
  // Show the build-time version immediately, then replace it with the live running version from the
  // backend so a stale-built bundle can't display the wrong number. Falls back silently on error.
  const [version, setVersion] = useState(__APP_VERSION__);
  const [isLanguageMenuOpen, setIsLanguageMenuOpen] = useState(false);
  const languageMenuRef = useRef<HTMLDivElement>(null);
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const phone = window.matchMedia(MOBILE_QUERY);
    const handleChange = () => {
      setIsMobile(phone.matches);
      if (!phone.matches) setIsMobileOpen(false);
    };
    phone.addEventListener('change', handleChange);
    return () => phone.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    let active = true;
    healthApi
      .check()
      .then(info => {
        if (active && info?.version) setVersion(info.version);
      })
      .catch(() => {
        /* keep the build-time fallback */
      });
    return () => {
      active = false;
    };
  }, []);

  const handleNavClick = () => {
    if (isMobile) setIsMobileOpen(false);
  };

  useEffect(() => {
    if (!isMobileOpen || !mainRef.current) return;
    const main = mainRef.current;
    const closeForDialog = () => {
      if (!main.querySelector('[role="dialog"]')) return;
      setIsMobileOpen(false);
      mobileMenuButtonRef.current?.focus();
    };
    const observer = new MutationObserver(closeForDialog);
    observer.observe(main, { childList: true, subtree: true });
    closeForDialog();
    return () => observer.disconnect();
  }, [isMobileOpen]);

  // Escape dismisses the innermost overlay: while the language menu is open it takes the key, then the drawer does.
  // The drawer covers the page, so it takes the key before the page's own Escape handlers (on window, in the capture
  // phase) and keeps it from them: one press closed the drawer and the chat open behind it. A dialog renders above
  // the drawer and keeps its own Escape, and so does a composition being committed by an IME.
  useEffect(() => {
    if (!isMobileOpen || isLanguageMenuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      setIsMobileOpen(false);
      // The focused link is about to slide off screen, so hand focus back to the control that opened the drawer.
      mobileMenuButtonRef.current?.focus();
    };

    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [isMobileOpen, isLanguageMenuOpen]);

  useEffect(() => {
    if (!isLanguageMenuOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!languageMenuRef.current?.contains(event.target as Node)) {
        setIsLanguageMenuOpen(false);
      }
    };
    // Taken on window in the capture phase and marked handled, like the session picker's: the page's own Escape
    // handlers (the open chat, the emoji picker) skip a handled key, so one press closes only this list. A dialog
    // above the list keeps its own Escape.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setIsLanguageMenuOpen(false);
      // The focused item goes with the menu, so focus returns to the button that opened it.
      if (languageMenuRef.current?.contains(document.activeElement)) languageButtonRef.current?.focus();
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [isLanguageMenuOpen]);

  const toggleCollapse = () => setIsCollapsed(!isCollapsed);
  const toggleMobile = () => setIsMobileOpen(!isMobileOpen);

  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const isRtl = rtlLanguages.includes(currentLang);

  return (
    <div className="layout">
      {isMobile && (
        <header className="mobile-header">
          <button
            ref={mobileMenuButtonRef}
            className="mobile-menu-btn"
            onClick={toggleMobile}
            aria-label={isMobileOpen ? t('common.close') : t('common.expand')}
            aria-expanded={isMobileOpen}
          >
            {isMobileOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
          <div className="mobile-brand">
            <img
              src="/jainam-logo.png"
              alt="Jainam Tours and Travels"
              className="sidebar-logo"
              style={{ width: 'auto', height: 34, objectFit: 'contain' }}
            />
          </div>
          <div style={{ width: 40 }} />
        </header>
      )}

      {isMobile && isMobileOpen && <div className="sidebar-overlay" onClick={() => setIsMobileOpen(false)} />}

      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${isMobile ? 'mobile' : ''} ${isMobileOpen ? 'open' : ''}`}
        // Off screen is not out of reach: keep the closed drawer's links out of the tab order and the reading order.
        inert={isMobile && !isMobileOpen}
      >
        <div className="sidebar-header" style={{ padding: collapsed ? '0.75rem 0.5rem' : '0.6rem 16px' }}>
          <img
            src={collapsed ? '/jainam-logo-small.png' : '/jainam-logo.png'}
            alt="Jainam Tours and Travels"
            title={`Jainam Tours and Travels — One Travela (v${version})`}
            className="sidebar-logo"
            style={{
              width: collapsed ? 48 : '100%',
              maxWidth: collapsed ? 48 : 196,
              height: collapsed ? 48 : 74,
              objectFit: 'contain',
            }}
          />
          {/* At the end of the header row, or under the logo on the collapsed rail. The icon is picked for the
              reading direction, so the panel side follows the mirrored layout. */}
          {!isMobile && (
            <button
              className="collapse-toggle"
              onClick={toggleCollapse}
              title={isCollapsed ? t('common.expand') : t('common.collapse')}
              aria-label={isCollapsed ? t('common.expand') : t('common.collapse')}
            >
              {isCollapsed ? (
                isRtl ? (
                  <PanelRightOpen size={20} />
                ) : (
                  <PanelLeftOpen size={20} />
                )
              ) : isRtl ? (
                <PanelRightClose size={20} />
              ) : (
                <PanelLeftClose size={20} />
              )}
            </button>
          )}
        </div>

        <nav className="sidebar-nav">
          {(['MAIN MENU', 'OPERATIONS', 'MANAGEMENT', 'SYSTEM'] as const).map(group => {
            const groupItems = navItems.filter((item: any) => item.group === group);
            if (groupItems.length === 0) return null;
            const isOpen = openGroups[group] !== false;
            return (
              <div key={group} style={{ display: 'flex', flexDirection: 'column' }}>
                <button
                  type="button"
                  className="sidebar-group-btn"
                  onClick={() => toggleGroup(group)}
                  aria-expanded={isOpen}
                >
                  <span>{group}</span>
                  <ChevronDown size={13} className={`sidebar-group-chevron ${isOpen ? 'open' : ''}`} />
                </button>
                <div className={`sidebar-group-items ${isOpen ? 'open' : ''}`}>
                  <div className="sidebar-group-items-inner">
                    {groupItems.map(({ to, icon: Icon, key, label: customLabel }: any) => {
                      const label = t(`nav.${key}`, { defaultValue: customLabel || key });
                      return (
                        <NavLink
                          key={to}
                          to={to}
                          className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                          end={to === '/' || to === '/crm'}
                          onClick={handleNavClick}
                          title={label}
                        >
                          <Icon size={18} />
                          {!collapsed && <span>{label}</span>}
                        </NavLink>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <NavLink
            to="/settings"
            className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            onClick={handleNavClick}
            title="Profile & Settings"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: collapsed ? '8px' : '10px 12px',
              borderRadius: 10,
              width: '100%',
              justifyContent: collapsed ? 'center' : 'flex-start',
            }}
          >
            {myProfile?.avatarUrl ? (
              <img
                src={myProfile.avatarUrl}
                alt={myProfile.name}
                style={{ width: 30, height: 30, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: '50%',
                  background: 'linear-gradient(135deg, #b8892a, #d4a843)',
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: '0.78rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {(myProfile?.name || 'AD')
                  .split(/\s+/)
                  .slice(0, 2)
                  .map(p => p[0]?.toUpperCase() || '')
                  .join('') || 'A'}
              </div>
            )}
            {!collapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                <span style={{ fontWeight: 600, fontSize: '0.84rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {myProfile?.name || 'Settings'}
                </span>
                <span style={{ fontSize: '0.7rem', color: '#64748b', textTransform: 'capitalize' }}>
                  Profile &amp; Settings
                </span>
              </div>
            )}
            {!collapsed && <Settings2 size={16} style={{ opacity: 0.7, flexShrink: 0 }} />}
          </NavLink>
        </div>
      </aside>

      {/* The open drawer covers the page, so the page leaves the tab and reading order until it closes. */}
      <main
        ref={mainRef}
        className={`main-content ${collapsed ? 'expanded' : ''} ${isMobile ? 'mobile' : ''}`}
        inert={isMobile && isMobileOpen}
      >
        <header className="top-navbar">
          <div className="top-navbar-breadcrumb">
            <span>ONE TRAVELA</span>
            <ChevronRight size={14} />
            <strong>
              {((navItems.find((n: any) => n.to === pathname) as any)?.label ||
                (pathname === '/' ? 'Gateway Overview' : pathname.replace(/^\//, '').replace(/\//g, ' / ')))}
            </strong>
          </div>

          <div className="top-navbar-actions" ref={topActionsRef}>
            <WhatsAppAccountSwitcher />
            <div className="top-search-wrap">
              <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: '#667085' }} />
              <input
                className="top-search-input"
                placeholder="Search contacts, packages, bookings..."
                value={globalQuery}
                onChange={e => setGlobalQuery(e.target.value)}
              />
              {searchResults && (
                <div className="top-search-dropdown">
                  {['contacts', 'packages', 'quotations', 'bookings'].map(sec => {
                    const list = searchResults[sec] || [];
                    if (list.length === 0) return null;
                    return (
                      <div key={sec} style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', color: '#667085', padding: '4px 8px' }}>
                          {sec}
                        </div>
                        {list.map((item: any) => (
                          <button
                            key={item.id}
                            className="language-menu-item"
                            onClick={() => {
                              setGlobalQuery('');
                              setSearchResults(null);
                              navigate(sec === 'packages' ? `/crm/packages/${item.id}` : `/crm/${sec}`);
                            }}
                          >
                            {item.name || item.quotationNumber || item.bookingNumber}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div style={{ position: 'relative' }}>
              <button
                className="top-icon-btn"
                title="Quick Add"
                onClick={() => {
                  setShowQuickAdd(v => !v);
                  setShowNotifs(false);
                }}
              >
                <Plus size={16} />
              </button>
              {showQuickAdd && (
                <div className="top-popover-menu" style={{ width: 200 }}>
                  {[
                    ['New Contact', '/crm/contacts'],
                    ['New Package', '/crm/packages'],
                    ['New Quotation', '/crm/quotations'],
                    ['New Booking', '/crm/bookings'],
                  ].map(([lbl, path]) => (
                    <button
                      key={path}
                      className="language-menu-item"
                      onClick={() => {
                        setShowQuickAdd(false);
                        navigate(path);
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ position: 'relative' }}>
              <button
                className="top-icon-btn"
                title="Notifications"
                onClick={() => {
                  setShowNotifs(v => !v);
                  setShowQuickAdd(false);
                }}
              >
                <Bell size={16} />
                {notifs.unreadCount > 0 && <span className="top-notif-badge">{notifs.unreadCount}</span>}
              </button>
              {showNotifs && (
                <div className="top-popover-menu">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px 8px', borderBottom: '1px solid var(--border)' }}>
                    <strong style={{ fontSize: '0.84rem' }}>Notifications</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => {
                          playAgentAlertSound('urgent');
                          requestNotificationPermission();
                        }}
                        style={{
                          background: 'rgba(200, 155, 60, 0.12)',
                          border: '1px solid #C89B3C',
                          color: '#C89B3C',
                          fontSize: '0.72rem',
                          borderRadius: 4,
                          cursor: 'pointer',
                          padding: '2px 6px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontWeight: 600,
                        }}
                        title="Test Agent Alert Sound"
                      >
                        <Volume2 size={12} /> Test Sound
                      </button>
                      <button
                        style={{ background: 'none', border: 'none', color: '#C89B3C', fontSize: '0.75rem', cursor: 'pointer', padding: 0 }}
                        onClick={() => {
                          crmApi.markAllNotificationsRead().then(() => {
                            setNotifs(n => ({ ...n, unreadCount: 0 }));
                            setShowAgentAlertBanner(false);
                            setPendingAgentRequests([]);
                          });
                        }}
                      >
                        Mark all read
                      </button>
                    </div>
                  </div>
                  {(notifs.items || []).length === 0 ? (
                    <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.82rem', color: '#667085' }}>
                      No notifications yet
                    </div>
                  ) : (
                    (notifs.items || []).slice(0, 8).map((n: any) => (
                      <div key={n.id} style={{ padding: '8px', borderBottom: '1px solid var(--border)', fontSize: '0.8rem' }}>
                        <strong>{n.title}</strong>
                        <div style={{ color: '#667085' }}>{n.message}</div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <button className="top-icon-btn" onClick={toggleTheme} title={themeButtonName}>
              <ThemeIcon size={16} />
            </button>

            <span className="crm-badge blue" style={{ textTransform: 'uppercase' }}>
              {userRole || 'admin'}
            </span>
          </div>
        </header>

        {showAgentAlertBanner && pendingAgentRequests.length > 0 && (
          <div
            style={{
              background: 'linear-gradient(90deg, #991b1b, #dc2626)',
              color: '#ffffff',
              padding: '10px 20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              boxShadow: '0 4px 14px rgba(185, 28, 28, 0.35)',
              position: 'sticky',
              top: 0,
              zIndex: 90,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.88rem' }}>
              <span style={{ fontSize: '1.25rem' }}>🔔</span>
              <div>
                <strong>Customer Requested Human Agent:</strong>{' '}
                {pendingAgentRequests.length} customer(s) requested to speak directly with an agent!
                {pendingAgentRequests[0]?.message ? (
                  <span style={{ opacity: 0.9, marginLeft: 6 }}>
                    ({pendingAgentRequests[0].message.length > 80
                      ? `${pendingAgentRequests[0].message.slice(0, 80)}...`
                      : pendingAgentRequests[0].message})
                  </span>
                ) : null}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => {
                  navigate('/crm/inbox');
                  setShowAgentAlertBanner(false);
                }}
                style={{
                  background: '#ffffff',
                  color: '#991b1b',
                  border: 'none',
                  padding: '6px 16px',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  boxShadow: '0 2px 4px rgba(0,0,0,0.15)',
                }}
              >
                Open Inbox
              </button>
              <button
                type="button"
                onClick={() => setShowAgentAlertBanner(false)}
                style={{
                  background: 'rgba(255, 255, 255, 0.2)',
                  color: '#ffffff',
                  border: 'none',
                  padding: '6px 12px',
                  borderRadius: 6,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <ErrorBoundary resetKey={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
