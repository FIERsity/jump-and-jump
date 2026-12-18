// The old origin must remain readable by existing bookmarks.
(() => {
  const game = 'https://jump.red-pandas.com';
  if (location.origin === 'https://fiersity.github.io' && location.pathname.startsWith('/jump-and-jump/')) {
    let hasSave = false;
    try {
      hasSave = ['best', 'muted', 'assist', 'playerId'].some(name =>
        localStorage.getItem('jumpjump.' + name + '.v1') !== null);
    } catch { /* Storage disabled. The new game still works. */ }
    location.replace(game + (hasSave ? '/restore' : '/'));
    return;
  }
  if (location.origin !== game) return;

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('restore-link').hidden = false;
    const messages = {
      restored: '旧记录已合并，已保留更高分和当前设置',
      empty: '没有找到旧记录，请用以前玩游戏的浏览器重试',
      blocked: '无法读取或保存记录，请允许网站存储后重试',
      expired: '恢复已失效，请从排行榜重新恢复',
    };
    try {
      const status = sessionStorage.getItem('jumpjump.transferStatus');
      sessionStorage.removeItem('jumpjump.transferStatus');
      if (!Object.hasOwn(messages, status)) return;
      const notice = document.getElementById('restore-status');
      notice.textContent = messages[status];
      setTimeout(() => { notice.textContent = ''; }, 5200);
    } catch { /* Storage disabled. */ }
  }, {once:true});
})();
