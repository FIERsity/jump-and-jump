import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium, webkit} from 'playwright';

const site = 'https://jump.red-pandas.com/';
const old = 'https://fiersity.github.io/jump-and-jump/';
const key = name => 'jumpjump.' + name + '.v1';
const storage = (base, values) => ({
  origin: new URL(base).origin,
  localStorage: Object.entries(values).map(([k,value]) => ({name:key(k), value})),
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' 迁移旧站成绩和设置，保留更高分和新站选择', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport:{width:390,height:844},
      storageState:{cookies:[], origins:[
        storage(old, {best:'86', muted:'1', assist:'0', playerId:'测试_7', other:'ignored'}),
        storage(site, {best:'13'}),
      ]},
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // Map both HTTPS origins to the checkout. Never write to the real leaderboard.
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://mantledb.sh/') && route.request().method() === 'GET') {
        return route.fulfill({json:{entries:[]}, headers:{'access-control-allow-origin':'*'}});
      }
      const base = [old,site].find(origin => url.startsWith(origin));
      const path = base && (url.slice(base.length) || 'index.html');
      if (!path || !/^[a-z0-9./-]+$/i.test(path) || path.includes('..')) {
        errors.push('unexpected request');
        return route.abort();
      }
      const file = path === 'restore' ? 'restore.html' : path;
      return route.fulfill({path:fileURLToPath(new URL('../'+file,import.meta.url))});
    });
    const ready = async () => {
      await page.waitForURL(site);
      await page.waitForFunction(() => typeof window.render_game_to_text === 'function');
      return page.evaluate(() => JSON.parse(window.render_game_to_text()));
    };
    const read = name => page.evaluate(k => localStorage.getItem(k), key(name));
    await page.goto(old, {waitUntil:'commit'});
    const restored = await ready();
    assert.deepEqual([restored.best, restored.muted, restored.assist.mode], [86,true,'off']);
    assert.equal(await read('playerId'),'测试_7');
    assert.equal(await read('other'),null);
    assert.match(await page.locator('#restore-status').innerText(), /已合并/);
    assert.equal(await page.evaluate(() => sessionStorage.length),0);

    await page.evaluate(() => {
      localStorage.setItem('jumpjump.best.v1','145');
      localStorage.setItem('jumpjump.muted.v1','0');
      localStorage.setItem('jumpjump.assist.v1','auto');
      localStorage.setItem('jumpjump.playerId.v1','新玩家');
    });
    await page.click('#btn-board-open');
    await page.click('#restore-link');
    const again = await ready();
    assert.deepEqual([again.best, again.muted, again.assist.mode], [145,false,'auto']);
    assert.equal(await read('playerId'),'新玩家');
    const previous = (await page.context().storageState()).origins.find(v=>v.origin===new URL(old).origin);
    assert.equal(previous.localStorage.find(v=>v.name===key('best')).value,'86');

    await page.goto(site+'restore#invalid', {waitUntil:'commit'});
    assert.equal((await ready()).best,145);
    assert.match(await page.locator('#restore-status').innerText(), /失效/);
    assert.deepEqual(errors,[]);
  });
}
