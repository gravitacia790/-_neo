import { renderAdminPanel } from './admin/main.js';
import { API } from './api.js';
import { renderDirectors } from './directors.js';
import { renderEvents } from './events.js';
import { renderCalendar, renderGL, renderInternship } from './extras.js';
import { updateProfileRatingDisplay } from './profile-ui.js';
import { isAdmin } from './utils.js';
import { renderExpertView } from './views-expert.js';
import { renderDevelopmentView } from './views-development.js';
import { scrollDirectorsToTop, syncDirectorsScrollButton } from './directors-scroll.js';
let switchTabRef = null;
export function switchAppTab(tabId, options) {
  if (typeof switchTabRef === 'function') return switchTabRef(tabId, options);
}

export function initTabs() {
  var scrollMemory = {};
  var tabRegistry = [
    { id: 'profile', navGroup: 'more', render: updateProfileRatingDisplay },
    { id: 'development', navGroup: 'more', render: renderDevelopmentView },
    { id: 'school', navGroup: 'more' },
    { id: 'events', navGroup: 'more', render: renderEvents },
    { id: 'directors', navGroup: 'primary', render: renderDirectors },
    { id: 'expert', navGroup: 'primary', render: renderExpertView },
    { id: 'gl', navGroup: 'primary', render: renderGL },
    { id: 'internship', navGroup: 'more', render: renderInternship },
    { id: 'calendar', navGroup: 'primary', render: renderCalendar },
    { id: 'admin', navGroup: 'more', adminOnly: true, render: renderAdminPanel },
  ];
  var allTabs = tabRegistry.map(function (tab) { return tab.id; });
  var moreTabs = tabRegistry.filter(function (tab) { return tab.navGroup === 'more'; }).map(function (tab) { return tab.id; });
  var tabMap = Object.create(null);
  tabRegistry.forEach(function (tab) { tabMap[tab.id] = tab; });

  var navBtns = document.querySelectorAll('#topNav button');
  var mobileNavBtns = document.querySelectorAll('#mobileBottomNav button');
  var moreBtn = document.getElementById('moreNavBtn');
  var mobileMoreBtn = document.getElementById('mobileMoreBtn');
  var moreRow = document.getElementById('moreRow');
  var moreSheet = document.getElementById('moreSheet');
  var moreSheetBackdrop = document.getElementById('moreSheetBackdrop');
  var moreSheetClose = document.getElementById('moreSheetClose');
  var sheetBtns = moreSheet ? moreSheet.querySelectorAll('[data-tab]') : [];
  var mainContent = document.getElementById('mainContent');
  var sheetTouchStartY = 0;
  var sheetTouchCurrentY = 0;
  var sheetDragging = false;
  var activeTabId = null;
  var navHistory = [];
  var swipeTrack = null;
  var swipeSettleTimer = null;

  function setSheetDragProgress(delta) {
    if (!moreSheet || !moreSheetBackdrop) return;
    var maxDelta = Math.min(Math.max(delta, 0), 180);
    var progress = maxDelta / 180;
    moreSheet.style.transform = 'translateY(' + maxDelta + 'px)';
    moreSheetBackdrop.style.opacity = String(1 - progress);
  }

  function isMobileNav() {
    var mobileNav = document.getElementById('mobileBottomNav');
    if (!mobileNav) return window.matchMedia('(max-width: 767px)').matches;
    return window.getComputedStyle(mobileNav).display !== 'none';
  }

  function closeMoreMenus() {
    if (moreRow) moreRow.classList.remove('visible');
    if (moreSheet) {
      moreSheet.classList.remove('visible');
      moreSheet.setAttribute('aria-hidden', 'true');
      moreSheet.hidden = true;
    }
    if (moreSheetBackdrop) {
      moreSheetBackdrop.classList.remove('visible');
      moreSheetBackdrop.hidden = true;
    }
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
    if (mobileMoreBtn) mobileMoreBtn.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('nav-sheet-open');
  }

  function openMoreMenus() {
    if (isMobileNav()) {
      if (moreSheet) {
        moreSheet.hidden = false;
        moreSheet.setAttribute('aria-hidden', 'false');
        moreSheet.classList.add('visible');
      }
      if (moreSheetBackdrop) {
        moreSheetBackdrop.hidden = false;
        moreSheetBackdrop.classList.add('visible');
      }
      document.body.classList.add('nav-sheet-open');
    } else if (moreRow) {
      moreRow.classList.add('visible');
    }
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');
    if (mobileMoreBtn) mobileMoreBtn.setAttribute('aria-expanded', 'true');
  }

  function isMoreTab(tabId) {
    return moreTabs.indexOf(tabId) !== -1;
  }

  function canGoBackInHistory() {
    return navHistory.length > 0;
  }

  function popHistoryTarget() {
    if (!canGoBackInHistory()) return null;
    return navHistory.pop();
  }

  function pushHistory(fromTab) {
    if (!fromTab) return;
    if (navHistory[navHistory.length - 1] === fromTab) return;
    navHistory.push(fromTab);
    if (navHistory.length > 30) navHistory.shift();
  }

  function playSwipeBackSettle() {
    if (!mainContent) return;
    if (swipeSettleTimer) {
      window.clearTimeout(swipeSettleTimer);
      swipeSettleTimer = null;
    }
    mainContent.classList.remove('swipe-back-settle');
    // Force reflow so repeated quick swipes still replay the animation.
    void mainContent.offsetWidth;
    mainContent.classList.add('swipe-back-settle');
    swipeSettleTimer = window.setTimeout(function () {
      mainContent.classList.remove('swipe-back-settle');
      swipeSettleTimer = null;
    }, 220);
  }

  function openMoreSheetOnly() {
    if (!isMobileNav()) return;
    if (moreSheet) {
      moreSheet.hidden = false;
      moreSheet.setAttribute('aria-hidden', 'false');
      moreSheet.classList.add('visible');
    }
    if (moreSheetBackdrop) {
      moreSheetBackdrop.hidden = false;
      moreSheetBackdrop.classList.add('visible');
    }
    if (mobileMoreBtn) mobileMoreBtn.setAttribute('aria-expanded', 'true');
    document.body.classList.add('nav-sheet-open');
  }

  function bindMobileSwipeBack() {
    if (!mainContent) return;

    mainContent.addEventListener('touchstart', function (e) {
      if (!isMobileNav() || !e.touches || !e.touches.length) return;
      if (document.body.classList.contains('nav-sheet-open')) {
        swipeTrack = null;
        return;
      }
      var t = e.touches[0];
      swipeTrack = {
        x: t.clientX,
        y: t.clientY,
        startedAt: Date.now(),
        edgeStart: t.clientX <= 28,
      };
    }, { passive: true });

    mainContent.addEventListener('touchend', function (e) {
      if (!swipeTrack || !e.changedTouches || !e.changedTouches.length) return;
      var t = e.changedTouches[0];
      var deltaX = t.clientX - swipeTrack.x;
      var deltaY = t.clientY - swipeTrack.y;
      var elapsed = Date.now() - swipeTrack.startedAt;
      var isValidSwipe =
        swipeTrack.edgeStart &&
        deltaX > 88 &&
        deltaX > Math.abs(deltaY) * 1.4 &&
        Math.abs(deltaY) < 72 &&
        elapsed < 1000;

      swipeTrack = null;
      if (!isValidSwipe) return;

      if (isMoreTab(activeTabId)) {
        openMoreSheetOnly();
        playSwipeBackSettle();
        return;
      }

      if (canGoBackInHistory()) {
        var prevTab = popHistoryTarget();
        if (prevTab) {
          switchTab(prevTab, { trackHistory: false });
          playSwipeBackSettle();
        }
      }
    }, { passive: true });

    mainContent.addEventListener('touchcancel', function () {
      swipeTrack = null;
    }, { passive: true });
  }

  function syncMobileNavState(tabId) {
    Array.prototype.forEach.call(sheetBtns, function (btn) {
      if (btn.getAttribute('data-tab') === tabId) btn.classList.add('active');
      else btn.classList.remove('active');
    });
  }

  function syncShellState(tabId) {
    if (!mainContent) return;
    mainContent.setAttribute('data-active-tab', tabId);
    syncDirectorsScrollButton();
  }

  function renderTabContent(tabId) {
    var tab = tabMap[tabId];
    if (tab && typeof tab.render === 'function') tab.render();
  }

  function switchTab(tabId, opts) {
    var tab = tabMap[tabId];
    if (!tab || (tab.adminOnly && !isAdmin())) return;
    opts = opts || {};
    var trackHistory = opts.trackHistory !== false;
    if (activeTabId === tabId) {
      closeMoreMenus();
      if (tabId === 'directors' && opts.scrollToTop) scrollDirectorsToTop();
      if (opts.forceRender) renderTabContent(tabId);
      return;
    }
    if (trackHistory && activeTabId) pushHistory(activeTabId);

    allTabs.forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.classList.contains('active')) {
        scrollMemory[id] = document.getElementById('mainContent').scrollTop;
      }
    });
    allTabs.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.remove('active');
    });
    var activeTab = document.getElementById(tabId);
    if (activeTab) activeTab.classList.add('active');
    activeTabId = tabId;
    API.trackEvent('tab_view', tabId);
    navBtns.forEach(function (btn) {
      if (btn.getAttribute('data-tab') === tabId) btn.classList.add('active');
      else btn.classList.remove('active');
    });
    mobileNavBtns.forEach(function (btn) {
      if (btn.getAttribute('data-tab') === tabId) btn.classList.add('active');
      else btn.classList.remove('active');
    });
    syncMobileNavState(tabId);
    syncShellState(tabId);
    closeMoreMenus();

    renderTabContent(tabId);

    document.getElementById('mainContent').scrollTop = scrollMemory[tabId] || 0;
  }

  switchTabRef = switchTab;

  navBtns.forEach(function (btn) {
    var tabId = btn.getAttribute('data-tab');
    if (tabId) {
      btn.addEventListener('click', function () {
        switchTab(tabId, { scrollToTop: true });
      });
    }
  });

  if (moreBtn) {
    moreBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var expanded = moreBtn.getAttribute('aria-expanded') === 'true';
      if (expanded) closeMoreMenus();
      else openMoreMenus();
    });
  }

  mobileNavBtns.forEach(function (btn) {
    var tabId = btn.getAttribute('data-tab');
    if (tabId) {
      btn.addEventListener('click', function () {
        switchTab(tabId, { scrollToTop: true });
      });
    }
  });

  if (mobileMoreBtn) {
    mobileMoreBtn.addEventListener('click', function () {
      var expanded = mobileMoreBtn.getAttribute('aria-expanded') === 'true';
      if (expanded) closeMoreMenus();
      else openMoreMenus();
    });
  }

  Array.prototype.forEach.call(sheetBtns, function (btn) {
    btn.addEventListener('click', function () {
      switchTab(btn.getAttribute('data-tab'));
    });
  });

  if (moreSheetClose) moreSheetClose.addEventListener('click', closeMoreMenus);
  if (moreSheetBackdrop) moreSheetBackdrop.addEventListener('click', closeMoreMenus);
  if (moreSheet) {
    moreSheet.addEventListener('touchstart', function (e) {
      if (!isMobileNav() || !e.touches.length) return;
      sheetTouchStartY = e.touches[0].clientY;
      sheetTouchCurrentY = sheetTouchStartY;
      sheetDragging = true;
      moreSheet.style.transition = 'none';
    }, { passive: true });

    moreSheet.addEventListener('touchmove', function (e) {
      if (!sheetDragging || !e.touches.length) return;
      sheetTouchCurrentY = e.touches[0].clientY;
      var delta = Math.max(0, sheetTouchCurrentY - sheetTouchStartY);
      setSheetDragProgress(delta);
    }, { passive: true });

    moreSheet.addEventListener('touchend', function () {
      if (!sheetDragging) return;
      var delta = Math.max(0, sheetTouchCurrentY - sheetTouchStartY);
      sheetDragging = false;
      moreSheet.style.transition = '';
      moreSheet.style.transform = '';
      if (moreSheetBackdrop) moreSheetBackdrop.style.opacity = '';
      if (delta > 90) closeMoreMenus();
    });
  }

  document.addEventListener('click', function (e) {
    if (!moreBtn) return;
    if (!moreBtn.contains(e.target) && moreRow && moreRow.classList.contains('visible')) {
      moreRow.classList.remove('visible');
      moreBtn.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMoreMenus();
  });

  window.addEventListener('resize', function () {
    closeMoreMenus();
  });

  bindMobileSwipeBack();
  switchTab('directors', { trackHistory: false });
}

export function initPWA() {
  if ('serviceWorker' in navigator) {
    var swCode =
      "self.addEventListener('install', function(e) { self.skipWaiting(); });" +
      "self.addEventListener('activate', function(e) { self.clients.claim(); });" +
      "self.addEventListener('fetch', function(e) {});";
    var blob = new Blob([swCode], { type: 'application/javascript' });
    navigator.serviceWorker.register(URL.createObjectURL(blob)).catch(function (err) {
      console.log('SW setup failed:', err);
    });
  }
}
