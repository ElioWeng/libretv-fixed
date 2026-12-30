'use client';

import Link from 'next/link';
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ThemeToggle } from './theme';
import { SourceManagerDrawer } from './source-manager';
import { HistoryPanel } from './history-panel';
import { requestShowDownloadManager } from './download-manager';
import { Icon, type IconName } from './icon';
import { SearchHistoryDropdown, useSearchHistory } from './search-history';
import { cn } from '@/lib/utils';

/** 顶部导航：Logo、搜索框（首页外）、历史、设置；首页另加手机底部导航 */
export function Header({
  showSearch = false,
  bottomNav = false,
  onSearchFocus,
}: {
  showSearch?: boolean;
  /** 手机底部导航（首页/搜索/收藏/我的），仅首页开启，避免压播放器 */
  bottomNav?: boolean;
  onSearchFocus?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** 移动端（<sm）折叠菜单：窄屏放不下 5 个导航项 + 3 个图标按钮 */
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  /** 底部导航伸缩标签的展开项：点哪个展开哪个，同一时间只展开一个 */
  const [bottomTab, setBottomTab] = useState<BottomTab>('home');
  // 与首页搜索框共用同一套「最近搜索」下拉逻辑
  const searchHistory = useSearchHistory(query);

  const closeMenu = () => setMenuOpen(false);

  const submitSearch = (text: string) => {
    const q = text.trim().slice(0, 100);
    if (!q) return;
    searchHistory.close();
    closeMenu();
    router.push(`/?s=${encodeURIComponent(q)}`, { scroll: false });
    // 顶栏搜索一并写入最近搜索（此前只有首页会记录）
    searchHistory.record(q);
  };

  const pickHistory = (text: string) => {
    setQuery(text);
    submitSearch(text);
  };

  return (
    <>
      <header className="sticky top-0 z-40 glass border-x-0 border-t-0 animate-glass-in">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center gap-2 sm:gap-3">
          <Link href="/" aria-label="LibreTV 首页" className="flex items-center shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/icon-512.png" alt="LibreTV" className="w-7 h-7 rounded-lg" />
          </Link>

          {showSearch && (
            <form
              className="flex-1 max-w-xl hidden sm:block"
              onSubmit={(e) => {
                e.preventDefault();
                submitSearch(query);
              }}
            >
              <div ref={searchHistory.containerRef} className="relative">
                <input
                  className={cn(
                    'input w-full h-9',
                    // 展开时：上圆角与外框沿用聚焦样式，底边改为内部分隔线，与下拉拼成同一面板
                    searchHistory.visible &&
                      'rounded-b-none border-accent border-b-line bg-surface-raised focus-visible:ring-0'
                  )}
                  aria-label="搜索影片"
                  placeholder="搜索影片..."
                  value={query}
                  maxLength={100}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={searchHistory.onFocus}
                  onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                  role="combobox"
                  aria-expanded={searchHistory.visible}
                  aria-controls="header-search-history"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `header-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                {searchHistory.visible && (
                  <SearchHistoryDropdown
                    id="header-search-history"
                    matches={searchHistory.matches}
                    activeIndex={searchHistory.activeIndex}
                    onPick={pickHistory}
                    onRemove={searchHistory.remove}
                    onClearAll={searchHistory.clearAll}
                  />
                )}
              </div>
            </form>
          )}

          {/* 窄屏占位：把导航推到右侧（桌面搜索框已用 flex-1 占位，这里只为 <sm 留白） */}
          <div className="flex-1 sm:hidden" />

          {/* 桌面 / 平板：完整导航 */}
          <nav className="hidden sm:flex items-center gap-1 ml-auto">
            <HeaderLink href="/about" active={pathname === '/about'}>
              关于
            </HeaderLink>
            <ThemeToggle />
            <IconButton label="观看历史" onClick={() => setHistoryOpen(true)}>
              <Icon name="clock" />
            </IconButton>
            <IconButton label="离线库" onClick={requestShowDownloadManager}>
              <Icon name="download" />
            </IconButton>
            <IconButton label="设置" onClick={() => setSettingsOpen(true)}>
              <Icon name="gear" />
            </IconButton>
          </nav>

          {/* 手机：设置直接露出（最常用），其余收进汉堡菜单 */}
          <div className="sm:hidden flex items-center gap-1 shrink-0">
            {/* 离线库直接露出：断网时也要能一键进，不埋汉堡菜单 */}
            <IconButton
              label="离线库"
              onClick={() => {
                closeMenu();
                requestShowDownloadManager();
              }}
            >
              <Icon name="download" />
            </IconButton>
            {/* 与菜单项一致：打开抽屉前先收起菜单，否则关掉设置后汉堡菜单还摊在那儿 */}
            <IconButton
              label="设置"
              onClick={() => {
                closeMenu();
                setSettingsOpen(true);
              }}
            >
              <Icon name="gear" />
            </IconButton>
            <IconButton
              label={menuOpen ? '关闭菜单' : '打开菜单'}
              expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </IconButton>
          </div>
        </div>

        {/* 手机折叠菜单：链接 + 次要操作；点任一项后自动收起 */}
        {menuOpen && (
          <nav
            aria-label="主菜单"
            className="sm:hidden glass border-x-0 border-b-0 px-3 py-2 pb-[calc(0.5rem_+_env(safe-area-inset-bottom))] animate-fade-in"
          >
            {/* 直播页顶栏有搜索框（<sm 隐藏）：这里补一个入口，进了直播页再搜频道 */}
            <div className="grid grid-cols-2 gap-1.5">
              <MenuRow href="/about" active={pathname === '/about'} icon="alert" onNavigate={closeMenu}>
                关于
              </MenuRow>
              <MenuAction
                icon="clock"
                onClick={() => {
                  closeMenu();
                  setHistoryOpen(true);
                }}
              >
                观看历史
              </MenuAction>
              <MenuAction
                icon="download"
                onClick={() => {
                  closeMenu();
                  requestShowDownloadManager();
                }}
              >
                离线库
              </MenuAction>
            </div>
            <div className="mt-1.5 flex items-center justify-between rounded-lg glass-card px-3 py-2">
              <span className="text-xs text-muted">外观主题</span>
              <ThemeToggle />
            </div>
          </nav>
        )}
      </header>

      {bottomNav && (
        <BottomNav
          active={bottomTab}
          onPreview={setBottomTab}
          onActivate={(tab) => {
            setBottomTab(tab);
            if (tab === 'home') {
              router.push('/', { scroll: false });
              window.scrollTo({ top: 0, behavior: 'smooth' });
            } else if (tab === 'search') {
              onSearchFocus?.();
            } else if (tab === 'fav') {
              requestShowDownloadManager();
            } else {
              setSettingsOpen(true);
            }
          }}
        />
      )}

      <SourceManagerDrawer
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          // 设置抽屉关掉后底部导航展开项回首页（从顶栏进设置时不影响）
          setBottomTab((t) => (t === 'mine' ? 'home' : t));
        }}
      />
      <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  );
}

function HeaderLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={cn(
        'px-2.5 py-1.5 rounded-md text-sm transition-colors',
        active ? 'text-content bg-hover' : 'text-muted hover:text-content'
      )}
    >
      {children}
    </Link>
  );
}

function IconButton({
  label,
  onClick,
  expanded,
  children,
}: {
  label: string;
  onClick: () => void;
  /** 展开态按钮（汉堡菜单）需要 aria-expanded 告知辅助技术 */
  expanded?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      className="p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 手机折叠菜单里的导航项（整行可点，40px 高） */
function MenuRow({
  href,
  active,
  icon,
  onNavigate,
  children,
}: {
  href: string;
  active: boolean;
  icon: IconName;
  onNavigate: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className={cn(
        'flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm transition-colors',
        active ? 'bg-hover text-content' : 'text-muted hover:bg-hover hover:text-content'
      )}
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </Link>
  );
}

/** 手机折叠菜单里的动作项（打开抽屉，不是跳转） */
function MenuAction({
  icon,
  onClick,
  children,
}: {
  icon: IconName;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm text-muted hover:bg-hover hover:text-content transition-colors text-left"
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </button>
  );
}


type BottomTab = 'home' | 'search' | 'fav' | 'mine';

const BOTTOM_TABS: { key: BottomTab; icon: IconName; label: string }[] = [
  { key: 'home', icon: 'home', label: '首页' },
  { key: 'search', icon: 'search', label: '搜索' },
  { key: 'fav', icon: 'star', label: '收藏' },
  { key: 'mine', icon: 'user', label: '我的' },
];

/**
 * 手机底部导航：伸缩标签 + 滑动选择。
 * 点按走原 click；按下横向滑动时展开胶囊跟随手指在四项间切换（只预览不触发），
 * 松手才触发最终项一次；滑出导航范围松手或 pointercancel 则恢复滑动前选中项、不触发。
 */
function BottomNav({
  active,
  onPreview,
  onActivate,
}: {
  active: BottomTab;
  /** 滑动预览：只改展开项，不触发动作 */
  onPreview: (tab: BottomTab) => void;
  /** 点按或滑动松手：展开并触发动作 */
  onActivate: (tab: BottomTab) => void;
}) {
  const itemRefs = useRef(new Map<BottomTab, HTMLButtonElement>());
  const gestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTab: BottomTab;
    pressedTab: BottomTab;
    previewTab: BottomTab;
    sliding: boolean;
    out: boolean;
  } | null>(null);
  /** 滑动松手后紧随的 click 要吞掉，避免动作触发两次 */
  const suppressClickUntilRef = useRef(0);
  const [sliding, setSliding] = useState(false);

  /** 手指 x 最近的项（按各按钮当前中心点；带 3px 迟滞防边界抖动） */
  const candidateAt = (x: number, current: BottomTab): BottomTab => {
    let nearest: BottomTab = current;
    let nearestCenter = 0;
    let nearestDist = Infinity;
    let currentCenter = 0;
    for (const { key } of BOTTOM_TABS) {
      const el = itemRefs.current.get(key);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      if (key === current) currentCenter = center;
      const dist = Math.abs(x - center);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = key;
        nearestCenter = center;
      }
    }
    if (nearest === current) return current;
    const mid = (currentCenter + nearestCenter) / 2;
    if (nearestCenter > currentCenter && x < mid + 3) return current;
    if (nearestCenter < currentCenter && x > mid - 3) return current;
    return nearest;
  };

  const tabFromEvent = (e: ReactPointerEvent): BottomTab | undefined =>
    (e.target as HTMLElement).closest<HTMLElement>('[data-bottom-tab]')?.dataset.bottomTab as
      | BottomTab
      | undefined;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (gestureRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // 上一次滑动的 click 已在松手后同步派发完，新一次按下可以解除吞 click
    suppressClickUntilRef.current = 0;
    const pressedTab = tabFromEvent(e) ?? candidateAt(e.clientX, active);
    gestureRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTab: active,
      pressedTab,
      previewTab: pressedTab,
      sliding: false,
      out: false,
    };
    // 按下即预览展开，跟手更灵敏；点按的动作仍等 click 触发
    if (pressedTab !== active) onPreview(pressedTab);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId) return;
    if (!g.sliding) {
      if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 8) return;
      g.sliding = true;
      setSliding(true);
      // 捕获后手指滑出导航也能收到 move/up（触摸本有隐式捕获，这里统一）
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* 捕获失败不影响滑动判定 */
      }
    }
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const out =
      e.clientX < rect.left - 20 ||
      e.clientX > rect.right + 20 ||
      e.clientY < rect.top - 36 ||
      e.clientY > rect.bottom + 20;
    if (out) {
      g.out = true;
      if (g.previewTab !== g.startTab) {
        g.previewTab = g.startTab;
        onPreview(g.startTab);
      }
      return;
    }
    g.out = false;
    const candidate = candidateAt(e.clientX, g.previewTab);
    if (candidate !== g.previewTab) {
      g.previewTab = candidate;
      onPreview(candidate);
      // iOS Safari 无 vibrate，静默跳过
      navigator.vibrate?.(10);
    }
  };

  const endGesture = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || e.pointerId !== g.pointerId) return;
    gestureRef.current = null;
    setSliding(false);
    if (cancelled) {
      suppressClickUntilRef.current = Date.now() + 600;
      if (g.previewTab !== g.startTab) onPreview(g.startTab);
      return;
    }
    if (g.sliding) {
      suppressClickUntilRef.current = Date.now() + 600;
      if (g.out) {
        if (g.previewTab !== g.startTab) onPreview(g.startTab);
      } else {
        onActivate(g.previewTab);
      }
      return;
    }
    // 点按：释放点不在按下项上（鼠标滑开）则恢复且不触发；在按下项上则等 click 触发
    if (tabFromEvent(e) !== g.pressedTab) {
      suppressClickUntilRef.current = Date.now() + 600;
      if (g.previewTab !== g.startTab) onPreview(g.startTab);
    }
  };

  return (
    <nav
      aria-label="底部导航"
      className="fixed inset-x-0 bottom-0 z-40 lg:hidden glass border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)]"
    >
      <div
        className="flex touch-none select-none items-center justify-center gap-1.5 px-3 py-2 [-webkit-touch-callout:none]"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endGesture(e, false)}
        onPointerCancel={(e) => endGesture(e, true)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {BOTTOM_TABS.map(({ key, icon, label }) => (
          <BottomNavItem
            key={key}
            tabKey={key}
            icon={icon}
            label={label}
            active={active === key}
            sliding={sliding}
            buttonRef={(el) => {
              if (el) itemRefs.current.set(key, el);
              else itemRefs.current.delete(key);
            }}
            onClick={() => {
              if (Date.now() < suppressClickUntilRef.current) return;
              onActivate(key);
            }}
          />
        ))}
      </div>
    </nav>
  );
}

/**
 * 底部导航伸缩标签：未选中只露图标收成小圆，选中横向展开成胶囊（图标+文字、浅蓝底）。
 * 展开靠标签 max-width/opacity 过渡带动按钮宽度平滑伸缩，约 300ms；滑动跟手时缩短到
 * 150ms 更跟手；减弱动态时无动画。
 */
function BottomNavItem({
  tabKey,
  icon,
  label,
  active = false,
  sliding = false,
  buttonRef,
  onClick,
}: {
  tabKey: BottomTab;
  icon: IconName;
  label: string;
  active?: boolean;
  sliding?: boolean;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      ref={buttonRef}
      data-bottom-tab={tabKey}
      onClick={onClick}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-[52px] items-center justify-center rounded-full text-sm',
        'transition-[background-color,color,padding,transform] [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
        sliding ? 'duration-150' : 'duration-[450ms]',
        active
          ? 'bottom-tab-active px-5 font-semibold text-accent scale-105'
          : 'w-[52px] px-0 text-muted hover:text-content'
      )}
    >
      <Icon name={icon} className="h-6 w-6 shrink-0" />
      <span
        aria-hidden={!active}
        className={cn(
          'overflow-hidden whitespace-nowrap transition-all [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
          sliding ? 'duration-150' : 'duration-[450ms]',
          active ? 'ml-1.5 max-w-[3em] opacity-100' : 'ml-0 max-w-0 opacity-0'
        )}
      >
        {label}
      </span>
    </button>
  );
}
