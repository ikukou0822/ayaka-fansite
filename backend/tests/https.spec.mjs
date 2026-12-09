// 「只接受 https」的測試：用和正式環境一樣的設定（沒有 ENVIRONMENT=local）把兩個 Worker 跑起來，
// 在這台電腦上對它們送 http 的請求——和正式環境裡「用 http:// 連進來」走的是同一段程式。
//
//   node --test tests/https.spec.mjs
//
// 這些 Worker 和一般的測試環境共用同一個資料庫與儲存桶、同一組金鑰。所以可以拿「在一般環境裡確實有效」的登入、
// 表單編號、管理者憑證來送：程式要是照常處理了，資料庫一定會變。每一段都先記下資料庫的樣子，送完再比一次。
//
// 最後兩個測試反過來：同樣的設定改用 https（wrangler 在這台電腦上自己簽的憑證），確認原本的功能照常可用。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { seededStack, SAMPLE, fixturePath } from './helpers/seed.mjs';
import { Client, field, visitorLogin, visitorForm, adminClient, adminCsrf, accessForm } from './helpers/client.mjs';
import { ROOT, ADMIN_EMAIL, ACCESS_AUD } from './helpers/stack.mjs';
import { HTTPS_REQUIRED } from '../shared/util.js';
import { judgePlainHttp, judgePlainHttpPost, judgeAdminPlainHttp } from '../scripts/check_deployed.mjs';

let env, stack, token, session;
let plainVisitor, plainAdmin;          // 正式環境的設定，這台電腦上只能用 http 連到它們
let visitorVars, adminVars;            // 正式環境的設定：一般測試環境的變數，拿掉 ENVIRONMENT

/** 資料庫現在的樣子：每一張表的筆數，加上「被寫入就一定會變」的內容 */
async function snapshot() {
  const [row] = await stack.sql(`SELECT
    (SELECT COUNT(*) FROM sessions) AS sessions,
    (SELECT COUNT(*) FROM replies) AS replies,
    (SELECT COUNT(*) FROM photos) AS photos,
    (SELECT COUNT(*) FROM audit) AS audit,
    (SELECT COUNT(*) FROM rate_limits) AS rate_rows,
    (SELECT COALESCE(SUM(count), 0) FROM rate_limits) AS rate_total,
    (SELECT GROUP_CONCAT(key || '=' || value, '|') FROM (SELECT key, value FROM settings ORDER BY key)) AS settings,
    (SELECT GROUP_CONCAT(id || ':' || position || ':' || caption_ja, '|') FROM (SELECT id, position, caption_ja FROM photos ORDER BY id)) AS photo_rows`);
  return row;
}

before(async () => {
  env = await seededStack();
  stack = env.stack;
  const { ENVIRONMENT: v, ...restVisitor } = stack.visitorVars;
  const { ENVIRONMENT: a, ...restAdmin } = stack.adminVars;
  assert.deepEqual([v, a], ['local', 'local'], '一般的測試環境帶著本機預覽的設定');
  visitorVars = restVisitor;
  adminVars = restAdmin;
  plainVisitor = await stack.launch('visitor', { vars: visitorVars });
  plainAdmin = await stack.launch('admin', { vars: adminVars });
  token = await stack.access.sign({ lifetime: 3600 });
  // 一位在一般環境裡真的登入成功的訪客
  session = new Client(stack.visitorUrl);
  assert.equal((await visitorLogin(session, env.password)).status, 303);
  assert.equal((await session.get(`/photo/${env.photoIds[0]}/full`)).status, 200, '對照組：這個登入在一般環境看得到照片');
});

after(async () => {
  if (env) { await env.stop(); }
});

test('正式環境的設定（訪客端）：http 的 GET／HEAD 一律轉到同一個主機、路徑與參數的 https；帶著有效的登入也拿不到任何內容', async () => {
  const client = new Client(plainVisitor);
  const carried = { headers: { Cookie: session.cookieHeader() }, cookies: false };
  const targets = ['/', '/?lang=zh', '/session', '/robots.txt', '/lang/zh', `/photo/${env.photoIds[0]}/thumb`, `/photo/${env.photoIds[0]}/full?x=1&y=a%20b`, '/no-such-page'];
  for (const method of ['GET', 'HEAD']) {
    for (const target of targets) {
      const res = await client.request(target, { method, ...carried });
      assert.equal(res.status, 301, `${method} ${target}`);
      assert.equal(res.location, `https://localhost${target}`, '同一個主機（標準連接埠）、同一個路徑與參數');
      assert.equal(res.buffer.length, 0, '沒有內容');
      assert.equal(res.setCookie.length, 0, '不發任何 cookie');
      assert.ok(!(res.headers.get('content-type') || '').includes('image'));
    }
  }
});

test('正式環境的設定（訪客端）：用 http 送出登入——正確的合言葉也不受理；不建立登入、不計入打錯的次數', async () => {
  // 一組在一般環境裡有效的防偽造編號。兩邊用同一把金鑰：程式要是照常處理，這組編號會被接受
  const fresh = new Client(stack.visitorUrl);
  const csrf = field((await fresh.get('/')).text, 'csrf');
  assert.ok(csrf);
  const before = await snapshot();
  const client = new Client(plainVisitor);
  const carried = { headers: { Cookie: fresh.cookieHeader() }, cookies: false };

  const right = await client.post('/login', { csrf, password: env.password }, carried);
  assert.equal(right.status, 403);
  assert.equal(right.text, HTTPS_REQUIRED);
  assert.equal(right.setCookie.length, 0, '沒有登入的 cookie');
  assert.equal(right.location, null, '不轉址');
  for (let i = 0; i < 8; i++) {                                   // 打錯 8 次：照常處理的話，第 6 次起會被限速
    const wrong = await client.post('/login', { csrf, password: '0000-0000-0000-0000-0000-0000-0000-0000' }, carried);
    assert.equal(wrong.status, 403, `第 ${i + 1} 次`);
    assert.equal(wrong.text, HTTPS_REQUIRED);
  }
  assert.deepEqual(await snapshot(), before, '資料庫沒有任何變化：沒有新的登入，也沒有限速的計數');

  // 對照組：同一組編號與合言葉送到一般環境——登入成功（上面被拒絕不是因為請求本身有問題），而且沒有被限速
  const ok = await fresh.post('/login', { csrf, password: env.password });
  assert.equal(ok.status, 303);
  assert.ok(ok.setCookie.some((c) => c.startsWith('__Host-room-session=')));
});

test('正式環境的設定（訪客端）：用 http 送出回覆或登出——有效的登入與表單編號也不受理；不存回覆、不登出', async () => {
  const form = await visitorForm(session);
  assert.ok(form.csrf && form.nonce);
  const body = 'HTTP-ONLY これは保存されない';
  const before = await snapshot();
  const client = new Client(plainVisitor);
  const carried = { headers: { Cookie: session.cookieHeader(), Accept: 'application/json' }, cookies: false };

  const reply = await client.post('/reply', { csrf: form.csrf, nonce: form.nonce, body }, carried);
  assert.equal(reply.status, 403);
  assert.equal(reply.text, HTTPS_REQUIRED);
  const logout = await client.post('/logout', { csrf: form.csrf }, carried);
  assert.equal(logout.status, 403);
  assert.equal(logout.text, HTTPS_REQUIRED);
  assert.equal(logout.setCookie.length, 0, '沒有清掉登入的 cookie');
  assert.deepEqual(await snapshot(), before, '資料庫沒有任何變化：沒有新的回覆，登入也還在');

  // 對照組：同一份表單送到一般環境——回覆存進去了，而且只有一則；登入還在
  assert.equal((await session.post('/reply', { csrf: form.csrf, nonce: form.nonce, body })).status, 303);
  assert.equal(JSON.parse((await env.admin.get('/export.json')).text).replies.filter((r) => r.body === body).length, 1);
  assert.equal((await session.get(`/photo/${env.photoIds[0]}/thumb`)).status, 200);
});

test('正式環境的設定（管理端）：http 的請求在確認身分之前就結束——帶著簽章正確的憑證，GET／HEAD 轉到 https、寫入一律不受理，資料沒有變', async () => {
  const good = adminClient(stack, token);                           // 一般環境的管理端：這張憑證是有效的
  assert.equal((await good.get('/')).status, 200, '對照組');
  const { csrf, version } = await accessForm(good);                 // 有效的防偽造編號與密碼版本：照常處理的話會被接受
  const replyId = JSON.parse((await good.get('/export.json')).text).replies[0].id;
  const client = new Client(plainAdmin, { headers: { 'Cf-Access-Jwt-Assertion': token } });

  for (const method of ['GET', 'HEAD']) {
    for (const target of ['/', '/?page=2', '/photos', '/content', '/access', '/export.json', '/admin.css', '/admin.js', `/photo/${env.photoIds[0]}/full`]) {
      const res = await client.request(target, { method });
      assert.equal(res.status, 301, `${method} ${target}`);
      assert.equal(res.location, `https://localhost${target}`);
      assert.equal(res.buffer.length, 0);
    }
  }

  const before = await snapshot();
  const writes = [
    ['/access/generate', { csrf, version }],
    ['/access/revoke', { csrf }],
    ['/access/unlock', { csrf }],
    ['/content', { csrf, ...SAMPLE, title_ja: 'HTTP-ONLY 書き換え' }],
    [`/photos/${env.photoIds[0]}`, { csrf, alt_ja: 'x', alt_zh: 'x', caption_ja: 'HTTP-ONLY', caption_zh: 'x', taken_on: '2026-01-01', position: '9' }],
    [`/photos/${env.photoIds[1]}/delete`, { csrf }],
    [`/replies/${replyId}/delete`, { csrf }],
  ];
  for (const [target, fields] of writes) {
    const res = await client.post(target, fields);
    assert.equal(res.status, 403, target);
    assert.equal(res.text, HTTPS_REQUIRED, `${target}：是被「只接受 https」擋下的，不是走到後面才被拒絕`);
    assert.equal(res.location, null);
  }
  const upload = new FormData();
  upload.append('csrf', csrf);
  upload.append('alt_ja', 'HTTP-ONLY');
  upload.append('full', new Blob([readFileSync(fixturePath('sample-1-full.jpg'))], { type: 'image/jpeg' }), 'full.jpg');
  upload.append('thumb', new Blob([readFileSync(fixturePath('sample-1-thumb.jpg'))], { type: 'image/jpeg' }), 'thumb.jpg');
  const photo = await client.request('/photos', { method: 'POST', body: upload, headers: { Accept: 'application/json' } });
  assert.equal(photo.status, 403);
  assert.equal(photo.text, HTTPS_REQUIRED);
  assert.deepEqual(await snapshot(), before, '資料庫沒有任何變化：密碼、登入、內容、照片、回覆、管理紀錄都和送出之前一樣');

  // 訪客的合言葉沒有被換掉、登入沒有被撤銷、內容與照片都還在
  assert.equal((await visitorLogin(new Client(stack.visitorUrl), env.password)).status, 303);
  assert.equal((await session.get(`/photo/${env.photoIds[1]}/full`)).status, 200);
  assert.ok((await session.get('/')).text.includes(SAMPLE.title_ja));
});

test('正式環境的設定：請求裡自稱「我是 https」「我在本機」的標頭沒有用', async () => {
  const claims = {
    'X-Forwarded-Proto': 'https', 'X-Forwarded-Ssl': 'on', 'X-Forwarded-Scheme': 'https', 'X-Forwarded-Host': 'localhost', 'X-Forwarded-Port': '443',
    Forwarded: 'for=127.0.0.1;proto=https;host=localhost', 'Front-End-Https': 'on', 'X-Url-Scheme': 'https',
  };
  const before = await snapshot();
  for (const [base, extra] of [[plainVisitor, { Cookie: session.cookieHeader() }], [plainAdmin, { 'Cf-Access-Jwt-Assertion': token }]]) {
    const client = new Client(base, { headers: { ...claims, ...extra } });
    const page = await client.get('/', { cookies: false });
    assert.equal(page.status, 301, base);
    assert.equal(page.location, 'https://localhost/');
    const post = await client.post('/login', { csrf: 'x', password: env.password }, { cookies: false });
    assert.equal(post.status, 403, base);
    assert.equal(post.text, HTTPS_REQUIRED);
  }
  assert.deepEqual(await snapshot(), before);
});

test('部署之後的檢查（scripts/check_deployed.mjs）的判定和 Worker 實際的回應對得上：修正後通過；不檢查通訊協定的版本沒通過', async () => {
  // 檢查腳本對正式網址送的幾個 http 請求，原樣送到這台電腦上的 Worker，再交給同一組判定函式。
  // 正式網址沒有連接埠（http 是 80、https 是 443）；這裡的 Worker 在別的連接埠上，轉址的目的地一樣是標準連接埠的 https://localhost
  const site = 'https://localhost';
  const probePath = `/photo/${'0123456789abcdef'.repeat(2)}/thumb?check=plain-http&n=1`;
  const ask = async (base, target, init = {}) => {
    const res = await fetch(base + target, { redirect: 'manual', ...init });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    return { status: res.status, location: res.headers.get('location') || '', text, cookies: res.headers.getSetCookie().length, gate: text.includes('action="/login"') };
  };
  const post = (base) => ask(base, '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: 'csrf=plain-http-check&password=plain-http-check' });

  // 修正後、正式環境的設定
  assert.equal(judgePlainHttp(await ask(plainVisitor, '/'), site).status, 'pass');
  const deep = judgePlainHttp(await ask(plainVisitor, probePath), site, probePath);
  assert.equal(deep.status, 'pass', deep.detail);
  const posted = judgePlainHttpPost(await post(plainVisitor));
  assert.equal(posted.status, 'pass', posted.detail);
  assert.equal(judgeAdminPlainHttp(await ask(plainAdmin, '/'), site, null).status, 'pass');

  // 對照組：一般的測試環境（本機預覽的設定，不檢查通訊協定——對 http 的請求，行為和修正之前部署的版本一樣）
  const before = await snapshot();
  const oldHome = judgePlainHttp(await ask(stack.visitorUrl, '/'), site);
  assert.equal(oldHome.status, 'fail');
  assert.ok(oldHome.detail.includes('登入頁'), '就是階段 8 第一次回報的那一項');
  assert.equal(judgePlainHttp(await ask(stack.visitorUrl, probePath), site, probePath).status, 'fail');
  const oldPost = judgePlainHttpPost(await post(stack.visitorUrl));
  assert.equal(oldPost.status, 'fail', oldPost.detail);
  assert.deepEqual(await snapshot(), before, '檢查腳本送的假登入不會留下任何紀錄（不計入打錯的次數）');
});

test('已知的例外：訪客端三個公開的靜態檔由平台直接回應、不經過 Worker，用 http 也拿得到；裡面沒有私人內容', async () => {
  // 樣式、腳本、圖示是「靜態檔案」：請求的網址對得上檔案時，平台直接回應，Worker 的程式不會執行，所以「只接受 https」的檢查管不到它們。
  // 頁面本身一律在 https 上，瀏覽器載入這三個檔時用的也是 https。這個測試把現況記下來：
  // 之後如果改成每個請求都先經過 Worker（wrangler.jsonc 的 run_worker_first），這三個檔也會被轉到 https，這裡要跟著改
  const client = new Client(plainVisitor);
  const carried = { headers: { Cookie: session.cookieHeader() }, cookies: false };
  const secrets = [SAMPLE.title_ja, SAMPLE.title_zh, SAMPLE.message_ja.slice(0, 12), SAMPLE.message_zh.slice(0, 12), env.password, ...env.photoIds, stack.secrets.PEPPER, stack.secrets.SESSION_SECRET];
  for (const file of ['/room.css', '/room.js', '/favicon.svg']) {
    for (const target of [file, `${file}?v=1`]) {
      const res = await client.get(target, carried);
      assert.equal(res.status, 200, target);
      assert.equal(res.setCookie.length, 0, '不發 cookie');
      for (const secret of secrets) { assert.ok(secret && !res.text.includes(secret), `${target} 裡沒有私人內容`); }
    }
    assert.equal((await client.request(file, { method: 'HEAD', ...carried })).status, 200);
    // 對這三個檔送出表單：沒有任何程式會處理（平台回 405；如果哪天改由 Worker 接手，會是「只接受 https」的 403）
    const posted = await client.post(file, { csrf: 'x', password: env.password }, carried);
    assert.ok([403, 405].includes(posted.status), `POST ${file} → ${posted.status}`);
    assert.equal(posted.setCookie.length, 0);
    for (const secret of secrets) { assert.ok(!posted.text.includes(secret)); }
  }
  // 其餘的網址——包含長得像檔案的、資料夾裡有但不對外提供的——都會經過 Worker，一律轉到 https
  for (const target of ['/room.css/', '/ROOM.CSS', '/room', '/room.css.map', '/index.html', '/_headers', '/wrangler.jsonc', '/favicon.ico', '/robots.txt', '/admin.css', '/admin.js']) {
    const res = await client.get(target, carried);
    assert.equal(res.status, 301, target);
    assert.equal(res.location, `https://localhost${target}`);
    assert.equal(res.buffer.length, 0);
  }
});

test('正式環境的設定＋https（訪客端）：原本的功能照常可用——登入、看頁面與照片、送出回覆、登出；cookie 與標頭不變', async () => {
  const url = await stack.launch('visitor', { vars: visitorVars, protocol: 'https' });
  assert.match(url, /^https:\/\/127\.0\.0\.1:\d+$/);
  const client = new Client(url, { selfSigned: true });

  const gate = await client.get('/');
  assert.equal(gate.status, 200);
  assert.ok(gate.text.includes('action="/login"') && !gate.text.includes(SAMPLE.title_ja), '沒登入時只有登入表單');
  assert.equal(gate.headers.get('cache-control'), 'private, no-store');
  assert.match(gate.headers.get('content-security-policy'), /^default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/);
  assert.equal(gate.headers.get('strict-transport-security'), 'max-age=31536000');
  const csrfCookie = gate.setCookie.find((c) => c.startsWith('__Host-room-csrf='));
  for (const part of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict']) { assert.ok(csrfCookie.split('; ').includes(part), `防偽造 cookie：${part}`); }

  const login = await client.post('/login', { csrf: field(gate.text, 'csrf'), password: env.password });
  assert.equal(login.status, 303);
  assert.equal(login.location, '/');
  const sessionCookie = login.setCookie.find((c) => c.startsWith('__Host-room-session='));
  for (const part of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax']) { assert.ok(sessionCookie.split('; ').includes(part), `登入 cookie：${part}`); }
  assert.ok(!/Domain=/i.test(sessionCookie));

  const form = await visitorForm(client);
  assert.equal(form.page.status, 200);
  assert.ok(form.page.text.includes(SAMPLE.title_ja) && form.page.text.includes('data-reply-form'));
  assert.match(form.page.headers.get('content-security-policy'), /connect-src 'self'/);
  for (const size of ['thumb', 'full']) {
    const photo = await client.get(`/photo/${env.photoIds[0]}/${size}`);
    assert.equal(photo.status, 200, size);
    assert.equal(photo.headers.get('content-type'), 'image/jpeg');
    assert.equal(photo.headers.get('cache-control'), 'private, no-store');
    assert.ok(photo.buffer.length > 1000);
  }
  const body = 'HTTPS-OK https では届く';
  assert.equal((await client.post('/reply', { csrf: form.csrf, nonce: form.nonce, body })).status, 303);
  assert.equal((await client.post('/reply', { csrf: form.csrf, nonce: form.nonce, body })).status, 303, '同一則重送');
  assert.equal(JSON.parse((await env.admin.get('/export.json')).text).replies.filter((r) => r.body === body).length, 1, '只存一則');

  const out = await client.post('/logout', { csrf: form.csrf });
  assert.equal(out.status, 303);
  assert.equal((await client.get(`/photo/${env.photoIds[0]}/full`)).status, 401, '登出後看不到照片');
  // 沒登入、偽造的請求照樣被擋（原本的檢查都還在）
  assert.equal((await new Client(url, { selfSigned: true }).get(`/photo/${env.photoIds[0]}/full`)).status, 401);
  assert.equal((await new Client(url, { selfSigned: true }).post('/login', { csrf: 'x', password: env.password }, { origin: 'https://example.com' })).status, 403);
});

test('正式環境的設定＋https（管理端，Access 掛在 Worker 上）：原本的功能照常可用；沒有通過 Access 的請求照樣被擋', async () => {
  // 正式環境的設定不接受這台電腦上的模擬 Access（那要 ENVIRONMENT=local）。這裡用 wrangler 內建的方式模擬
  // 「平台已經驗證過這個請求」（設定檔的 access.dev，只在測試時臨時產生）
  const base = JSON.parse((await readFile(path.join(ROOT, 'admin', 'wrangler.jsonc'), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  base.main = path.join(ROOT, 'admin', 'src', 'index.js');
  base.d1_databases[0].migrations_dir = path.join(ROOT, 'migrations');
  const config = path.join(stack.dir, 'wrangler.https-admin.jsonc');
  await writeFile(config, JSON.stringify({ ...base, access: { dev: { aud: ACCESS_AUD, identity: { email: ADMIN_EMAIL, name: 'Owner' } } } }, null, 2));
  const url = await stack.launch('admin', { vars: adminVars, config, protocol: 'https' });
  const admin = new Client(url, { selfSigned: true });

  const inbox = await admin.get('/');
  assert.equal(inbox.status, 200);
  assert.ok(inbox.text.includes('收件匣') && inbox.text.includes(ADMIN_EMAIL));
  assert.equal(inbox.headers.get('cache-control'), 'private, no-store');
  assert.equal((await admin.get('/admin.css')).status, 200);
  assert.equal((await admin.get(`/photo/${env.photoIds[0]}/thumb`)).status, 200);
  const saved = await admin.post('/content', { csrf: await adminCsrf(admin, '/content'), ...SAMPLE, signature: 'HTTPS-OK' });
  assert.equal(saved.status, 303);
  assert.ok((await session.get('/')).text.includes('HTTPS-OK'), '訪客看到的頁面更新了');
  assert.equal((await admin.post('/content', { csrf: await adminCsrf(admin, '/content'), ...SAMPLE })).status, 303, '改回原樣');
  assert.equal((await admin.post('/access/unlock', { csrf: 'x'.repeat(64) })).status, 403, '防偽造編號不對：照樣被擋');

  // 同樣的設定、沒有通過 Access（沒有 access.dev）：https 的請求照原本的流程在身分驗證被拒絕
  const closed = new Client(await stack.launch('admin', { vars: adminVars, protocol: 'https' }), { selfSigned: true, headers: { 'Cf-Access-Jwt-Assertion': token } });
  const denied = await closed.get('/');
  assert.equal(denied.status, 403);
  assert.match(denied.text, /^Forbidden \(not-configured\)\n$/, '正式環境的設定不接受這台電腦上的模擬 Access');
});
