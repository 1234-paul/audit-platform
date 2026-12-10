/* nav.js — 统一各页面顶栏导航
   内容页（.header）：替换/生成 .nav
   工作台页（.topbar）：追加折叠式「导航」菜单
   按当前路径高亮 */
(function () {
  var PAGES = [
    { key: 'home',    label: '主页',   href: '/',                icon: '◈' },
    { key: 'kb',      label: '知识库', href: '/kb.html',         icon: '▤' },
    { key: 'wiki',    label: 'Wiki',   href: '/wiki.html',       icon: '✎' },
    { key: 'graph',   label: '图谱',   href: '/graph.html',      icon: '◉' },
    { key: 'flow',    label: '编排',   href: '/workflow.html',   icon: '⇄' },
    { key: 'arch',    label: '架构',   href: '/architecture.html', icon: '▦' },
    { key: 'tools',   label: '工具',   href: '/tools.html',      icon: '⚙' }
  ];

  function currentKey() {
    var p = location.pathname.replace(/\/+$/, '') || '/';
    if (p === '/' || p === '/index.html') return 'home';
    if (p.indexOf('/kb.html') === 0) return 'kb';
    if (p.indexOf('/wiki.html') === 0) return 'wiki';
    if (p.indexOf('/graph.html') === 0) return 'graph';
    if (p.indexOf('/workflow.html') === 0) return 'flow';
    if (p.indexOf('/architecture.html') === 0) return 'arch';
    if (p.indexOf('/tools.html') === 0) return 'tools';
    if (p.indexOf('/agent.html') === 0) return 'home';
    return '';
  }

  var ACTIVE = currentKey();

  function links() {
    return PAGES.map(function (p) {
      var on = p.key === ACTIVE ? ' class="on"' : '';
      return '<a href="' + p.href + '"' + on + '>' + p.label + '</a>';
    }).join('');
  }

  function buildHeader(header) {
    var nav = header.querySelector('.nav');
    if (!nav) {
      nav = document.createElement('div');
      nav.className = 'nav';
      var brand = header.querySelector('.brand');
      if (brand && brand.nextSibling) header.insertBefore(nav, brand.nextSibling);
      else header.appendChild(nav);
    }
    nav.innerHTML = links();
    /* 移除页面原有的「返回平台」等零散链接，避免重复 */
    header.querySelectorAll(':scope > a[href="/"]:not(.brand)').forEach(function (a) {
      if (!a.closest('.nav') && a.textContent.trim().length < 12) a.remove();
    });
  }

  function buildTopbar(topbar) {
    if (topbar.querySelector('.navmenu-wrap')) return;
    var wrap = document.createElement('div');
    wrap.className = 'navmenu-wrap';
    wrap.innerHTML =
      '<button class="navmenu-btn" type="button" aria-haspopup="true" aria-expanded="false">'
      + '<span class="nm-i">☰</span> 导航</button>'
      + '<div class="navmenu" role="menu">'
      + PAGES.map(function (p) {
          var on = p.key === ACTIVE ? ' class="on"' : '';
          return '<a href="' + p.href + '"' + on + ' role="menuitem"><span class="nm-ic">' + p.icon + '</span>' + p.label + '</a>';
        }).join('')
      + '</div>';
    var btn = wrap.querySelector('.navmenu-btn');
    var menu = wrap.querySelector('.navmenu');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = wrap.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', function () {
      wrap.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { wrap.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
    });
    var brand = topbar.querySelector('.brand');
    if (brand && brand.nextSibling) topbar.insertBefore(wrap, brand.nextSibling);
    else topbar.appendChild(wrap);
  }

  function run() {
    var header = document.querySelector('.header');
    if (header) { buildHeader(header); return; }
    var topbar = document.querySelector('.topbar');
    if (topbar) buildTopbar(topbar);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();