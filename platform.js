/* 平台切换器：注入到页面，持久化选择，广播变更 */
(function () {
  const KEY = 'audit_platform_id';
  let PLATFORMS = [];
  let CURRENT = null;

  window.AuditPlatform = {
    get id() { return CURRENT ? CURRENT.id : 'general'; },
    get current() { return CURRENT; },
    get all() { return PLATFORMS; },
    allows(cat) {
      if (!CURRENT) return true;
      const a = CURRENT.kbCategories;
      if (!a || a === '*' || (Array.isArray(a) && a.includes('*'))) return true;
      if (!Array.isArray(a)) return true;
      return a.includes(cat);
    },
    toolAllowed() { return true; },
    onChange(fn) { document.addEventListener('platform:change', e => fn(e.detail)); },
  };

  function applyTheme(p) {
    const r = document.documentElement.style;
    r.setProperty('--primary', p.accent || '#1a3c6e');
    r.setProperty('--primary-2', p.accent2 || '#2d5aa0');
  }

  function render() {
    const bar = document.getElementById('pfBar');
    if (!bar) return;
    bar.innerHTML = PLATFORMS.map(p =>
      '<button class="pf-btn' + (CURRENT && p.id === CURRENT.id ? ' on' : '') + '" data-pf="' + p.id + '"'
      + ' style="--pf:' + (p.accent2 || '#2d5aa0') + '" title="' + escapeAttr(p.description || '') + '">'
      + '<span class="pf-ico">' + p.icon + '</span><span class="pf-nm">' + escapeHtml(p.name) + '</span>'
      + '</button>').join('');
    bar.querySelectorAll('.pf-btn').forEach(b => {
      b.onclick = () => select(b.dataset.pf);
    });
    const hint = document.getElementById('pfTagline');
    if (hint && CURRENT) hint.textContent = CURRENT.tagline || '';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function escapeAttr(s) { return escapeHtml(s).replace(/"/g, '&quot;'); }

  function select(id) {
    const p = PLATFORMS.find(x => x.id === id) || PLATFORMS[0];
    if (!p) return;
    const changed = !CURRENT || CURRENT.id !== p.id;
    CURRENT = p;
    try { localStorage.setItem(KEY, p.id); } catch (e) {}
    applyTheme(p);
    render();
    if (changed) {
      document.dispatchEvent(new CustomEvent('platform:change', { detail: p }));
    }
  }

  async function boot() {
    try {
      const r = await fetch('/api/platforms');
      const d = await r.json();
      PLATFORMS = d.platforms || [];
    } catch (e) { PLATFORMS = []; }
    if (!PLATFORMS.length) return;
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) {}
    select(saved && PLATFORMS.some(p => p.id === saved) ? saved : 'general');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();