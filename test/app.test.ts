import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMessage, checkProfile } from '../src/core/moderation.ts';
import { cleanJpeg } from '../src/core/util.ts';
import { leave } from '../src/talk/match.ts';
import { jpeg, kit, WEIRD } from './kit.ts';

test('A1 登録は首都圏の1都3県だけ。外の人は地域とアドレスだけを残せる', async () => {
  const k = await kit(), p = new k.Person('out@example.test'); await p.login();
  assert.equal((await p.req('/start/basic', k.basic({ area: '関西' }))).status, 400); assert.equal((await p.req('/start/basic', k.basic({ area: 'ほかの地域' }))).to, '/start/outside');
  assert.match((await p.req('/start/outside')).text, /東京都、神奈川県、埼玉県、千葉県/); assert.match((await p.req('/start/outside', { area: '関西' })).text, /関西で始めるときに/);
  assert.equal(k.q('SELECT * FROM users').length, 0); assert.equal(k.q('SELECT area FROM waitlist')[0].area, '関西'); assert.equal(k.q('SELECT email_enc FROM waitlist')[0].email_enc.includes('out@'), false);
  const q = new k.Person('in@example.test'); await q.login(); assert.equal((await q.req('/start/basic', k.basic({ area: '千葉県' }))).to, '/home');
});
test('A2 18歳未満、独身でない、同意がない登録は通らない', async () => {
  const k = await kit(), p = new k.Person('a@example.test'); await p.login();
  for (const o of [{ birth_year: '2010' }, { birth_year: '1800' }, { single: '' }, { adult: '' }, { terms: '' }, { keep: '' }, { gender: 'x' }, { seeking: '' }, { gender: 'constructor' }]) assert.equal((await p.req('/start/basic', k.basic(o as any))).status, 400);
});
test('A3 年齢を確かめるまで、ほかの人は見えず、見られない。確かめたら画像を消す', async () => {
  const k = await kit(), a = await k.person('男性', 'けんた'), p = new k.Person('b@example.test'); await p.login(); await p.req('/start/basic', k.basic()); await p.req('/start/profile', { nickname: 'まゆ', job: '看護師', weird: WEIRD });
  await p.req('/start/age', { doc_type: 'パスポート', image: jpeg() }); assert.equal((await p.req('/search')).to, '/home'); assert.equal((await p.req(`/u/${a.id}/like`, {})).to, '/home'); assert.doesNotMatch((await a.req('/search')).text, /まゆ/);
  assert.equal(k.files.m.size, 1); await k.approve(p); assert.equal(k.files.m.size, 0); assert.match((await a.req('/search')).text, /まゆ/);
});
test('A4 書類の年が違えば承認できず、18歳未満なら止めて情報を消す。72時間で画像を消す', async () => {
  const k = await kit(), mk = async (e: string, y: string) => { const p = new k.Person(e); await p.login(); await p.req('/start/basic', k.basic({ birth_year: y })); await p.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); await p.req('/start/age', { doc_type: '在留カード', image: jpeg() }); return p; };
  const p = await mk('c@example.test', '1996'); assert.match(decodeURIComponent((await k.approve(p, '1990-01-01')).to!), /違います/);
  const y = await mk('d@example.test', '1996'); assert.match(decodeURIComponent((await k.approve(y, '2009-02-11')).to!), /18歳未満だった/); assert.equal(k.q('SELECT status FROM users WHERE id=?', y.id)[0].status, 'active'); await k.adm(`/admin/age/${k.q("SELECT id FROM age_checks WHERE user_id=? AND status='pending'", y.id)[0].id}`, { do: 'minor' }); assert.deepEqual(Object.values(k.q('SELECT status,email_enc,birth_year FROM users WHERE id=?', y.id)[0]), ['left', null, null]); assert.match((await y.login()).text, /利用できません/);
  const z = await mk('e@example.test', '2009'); await k.approve(z, '2009-02-10'); assert.equal(k.q('SELECT age_status FROM users WHERE id=?', z.id)[0].age_status, 'approved');
  k.tick(72 * k.HOUR); await k.cron(); assert.equal(k.files.m.size, 0); assert.equal(k.q('SELECT age_status FROM users WHERE id=?', p.id)[0].age_status, 'none');
});
test('A5 画像に残った撮影場所の記録は、置く前に取り除く。こわれた画像は断る', async () => { const k = await kit(), p = await k.person('女性'); const src = new Uint8Array(await jpeg(0xe1).arrayBuffer()), has = (b: Uint8Array) => new TextDecoder('latin1').decode(b).includes('GPS:'), clean = cleanJpeg(src, 9999);
  assert.ok(has(src)); assert.ok(typeof clean !== 'string' && !has(clean) && clean.at(-1) === 0xd9); assert.ok(!has(cleanJpeg(new Uint8Array(await jpeg(0xe2).arrayBuffer()), 9999) as Uint8Array));
  assert.equal((await p.req('/me/photo', { image: jpeg(0xe1) })).status, 200); assert.equal(typeof cleanJpeg(src.slice(0, 300), 9999), 'string'); assert.equal((await p.req('/me/photo', { image: new File([new Uint8Array(500)], 'x.jpg') })).status, 400); });
test('A6 他人の会話は、読むことも送ることも終えることもできない', async () => {
  const k = await kit(), { a, id } = await k.couple(), x = await k.person('男性', 'よその人'); await a.req(`/talk/${id}`, { body: '2人だけの話' });
  for (const p of [`/talk/${id}`, `/talk/${id}/menu`, `/talk/${id}/profile`, `/report/${id}`]) { const r = await x.req(p); assert.equal(r.status, 404); assert.doesNotMatch(r.text, /2人だけの話/); }
  assert.equal((await x.req(`/talk/${id}/new`)).status, 410); await x.req(`/talk/${id}`, { body: '割り込み' }); for (const p of ['end', 'block']) await x.req(`/talk/${id}/${p}`, {}); await x.req(`/report/${id}`, { category: 'そのほか', msg: ['1'] });
  assert.equal(k.q('SELECT * FROM messages').length, 1); assert.equal(k.row(id).ended_at, null); assert.equal(k.q('SELECT * FROM blocks').length, 0); assert.equal(k.q('SELECT * FROM reports').length, 0);
});
test('A7 運営の画面は、運営者でなければ存在も分からない', async () => { const k = await kit(), a = await k.person('女性'); for (const p of ['/admin', '/admin/age', '/admin/photos', '/admin/reports', '/admin/blocks']) assert.equal((await a.req(p)).status, 404); });
test('A8 いいねは1日10人まで。届いたいいねに返す分は数えない', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), men = []; for (let i = 0; i < 12; i++) men.push(await k.person('男性', `男${i}`)); await men[11]!.req(`/u/${a.id}/like`, {});
  for (let i = 0; i < 10; i++) assert.equal((await a.req(`/u/${men[i]!.id}/like`, {})).to, '/search'); assert.equal((await a.req(`/u/${men[10]!.id}/like`, {})).to, '/search?e=1');
  assert.match((await a.req(`/u/${men[11]!.id}/like`, {})).to!, /new-match/); k.tick(k.DAY); assert.equal((await a.req(`/u/${men[10]!.id}/like`, {})).to, '/search');
});
test('A9 連絡先は交換できる。18歳未満、お金、勧誘は送る前に止める。プロフィールに連絡先は書けない', async () => {
  for (const t of ['LINEのIDはabc_123です', '090-1234-5678に電話して', 'https://example.com で予約しました', 'JSの勉強会に行きます', '私は高校生の先生をしています', '15歳の犬がいます', '投資の番組を見ました', '私は高校生だったころ吹奏楽部でした', '15歳の頃から好きな曲です', 'JSが好きなエンジニアです', '投資に興味ありますか', '副業を始めたばかりで忙しいです', '息子は高校生です', '子供が中学生なんです', '長女は中学生です', 'うちの子は小学生です', '上の子が小学生だよ', '甥っ子は高校生です', '生徒さんは高校生です', 'お子さんは小学生ですか', '絶対に儲からないと思う', '割り切りが早い性格です', '円光寺に行きました', '高1の娘がいます', '家賃は6万円、光熱費は1万円くらいです', '就労支援交流会に行ってきました', '福沢諭吉の本を読みました', 'いとこは高校生です', '姪っ子は今年17歳です', '娘が2人、高校生です', '塾で受け持ちは高1です', '投資のセミナーに誘われて困りました', '推しは17歳です', '主人公は17歳です', '高校生と会ってびっくりした', '電車で高校生に会って道を聞かれた', '必ず稼げると言われて断りました', '投資の本を紹介してください', '諭吉が飛んでいく', 'パパ活は苦手です', 'パパ活お断りです', 'パパ活目的の方はご遠慮ください', 'うちのインコは15歳です', '二十五歳です']) assert.equal(checkMessage(t), null, t);
  for (const t of ['17歳だけど会える?', 'お手当ありで会いたい', '副業に興味ありませんか、紹介します', 'ネットワークビジネスを紹介します', 'バイナリーのセミナーがあります', 'JKです', '私は高校生です', 'JKと会いたい', '高校生と会いたい', '中学生と会いたい', '高校生だけど会える?', 'まだ17歳なんだけど', '17才です', '高2です', '高校2年生です', '私は高校生', '割り切りで会える人', '高校生です。', '援交しませんか', '1万円、援交で', 'バイナリーのセミナーに来ませんか', '女子高生です', '女子高生と会いたい', '高二です', '高校二年です', '十七歳です', '高校生っす', '高校生でもいい?', '高校生と会ってみたい', 'パパ活しませんか']) assert.ok(checkMessage(t), t);
  const k = await kit(), { a, id } = await k.couple(); const r = await a.req(`/talk/${id}`, { body: 'ホ別でどう' }); assert.equal(r.status, 400); assert.match(r.text, /ホ別でどう/); assert.equal(k.q('SELECT * FROM messages').length, 0);
  assert.match((await a.req('/me/edit', { nickname: 'あや', job: '会社員', weird: WEIRD + ' line: aya', area: '東京都' })).text, /プロフィールに書けません/); assert.match((await a.req('/me/edit', { nickname: 'あや', job: '高校生', weird: WEIRD, area: '東京都' })).text, /18歳未満/);
});
test('A9 プロフィールの連絡先は、よくある書き方なら止め、連絡先でない文は止めない', () => {
  for (const t of ['LINEはaya1234です', 'LINE ID aya1234', 'インスタは aya_1234', 'x.com/aya1234', 'カカオ: aya1234', 'aya@example.com']) assert.ok(checkProfile(t), t); for (const t of ['カカオ95%のチョコだけで1週間過ごしたことがあります', 'deadline: 明日', 'LINEはあまり見ません', '電車のラインの色で服を決めます', 'Node.jsが好きです', 'インスタント麺を7種類まぜます', 'x.comは見ません', 'asp.netを書いています']) assert.equal(checkProfile(t), null, t);
});
test('A10 確認コードは5回まで。頼んだ画面からしか使えない', async () => {
  const k = await kit(), p = new k.Person('z@example.test'), r = await p.req('/login', { email: p.email }), ticket = r.text.match(/name="ticket" value="([^"]+)"/)![1]!, code = k.mails[0]!.text.match(/\d{6}/)![0], bad = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 6; i++) await p.req('/login/verify', { email: p.email, code, ticket: 'x' }); for (let i = 0; i < 4; i++) await p.req('/login/verify', { email: p.email, code: bad, ticket });
  assert.equal((await p.req('/login/verify', { email: p.email, code, ticket })).to, '/home');
});
test('A11 ログアウトすると入れない。画面は端末に保存させない', async () => { const k = await kit(), a = await k.person('女性'), t = a.s.token; assert.equal((await a.req('/me')).headers.get('cache-control'), 'no-store'); await a.req('/logout', {}); a.s = { token: t }; assert.equal((await a.req('/me')).to, '/login'); });
test('A12 会話とメールアドレスは暗号化して持つ。HTMLは文字として出す', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await a.req(`/talk/${id}`, { body: '<img src=x onerror=alert(1)>' }); assert.doesNotMatch(k.q('SELECT body_enc FROM messages')[0].body_enc, /img/); assert.doesNotMatch((await b.req(`/talk/${id}`)).text, /<img src=x/);
  assert.equal(JSON.stringify(k.q('SELECT * FROM users')).includes('example.test'), false);
});
test('A13 見送った人は出ず、もう一度見ることもできる', async () => { const k = await kit(), a = await k.person('女性'), b = await k.person('男性', 'けんた'); await a.req(`/u/${b.id}/pass`, { from: '/search' }); assert.match((await a.req('/search')).text, /これで全員/); await a.req('/search/again', {}); assert.match((await a.req('/search')).text, /けんた/); });
test('A14 運営は、見ていた写真だけを公開できる', async () => { const k = await kit(), a = await k.person('女性'); await a.req('/me/photo', { image: jpeg() }); const old = k.q('SELECT file_key FROM photos')[0].file_key; await a.req('/me/photo', { image: jpeg() }); await k.adm(`/admin/photos/${a.id}`, { do: 'ok', seen: old }); assert.equal(k.q('SELECT status FROM photos')[0].status, 'pending'); assert.equal(k.files.m.size, 1); });
test('A15 同じ日にマッチした分も、送ったいいねとして数える', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), men = []; for (let i = 0; i < 12; i++) men.push(await k.person('男性', `男${i}`));
  for (let i = 0; i < 3; i++) { await a.req(`/u/${men[i]!.id}/like`, {}); await men[i]!.req(`/u/${a.id}/like`, {}); } assert.equal(k.stat('matched'), 3);
  for (let i = 3; i < 10; i++) assert.equal((await a.req(`/u/${men[i]!.id}/like`, {})).to, '/search'); assert.equal((await a.req(`/u/${men[10]!.id}/like`, {})).to, '/search?e=1');
});
test('A17 首都圏の外で待っていた記録は、登録したときと退会したときに消える', async () => {
  const k = await kit(), p = new k.Person('move@example.test'); await p.login(); await p.req('/start/outside', { area: '関西' }); assert.equal(k.q('SELECT * FROM waitlist').length, 1);
  await p.login(); await p.req('/me/leave', {}); assert.equal(k.q('SELECT * FROM waitlist').length, 0);
  await p.login(); await p.req('/start/outside', { area: '関西' }); await p.login(); await p.req('/start/basic', k.basic()); assert.equal(k.q('SELECT * FROM waitlist').length, 0);
});
test('A18 画像を消すのに失敗しても退会でき、あとで必ず消える', async () => {
  const k = await kit(), a = await k.person('女性'); await a.req('/me/photo', { image: jpeg() }); const del = k.files.delete; k.files.delete = async () => { throw new Error('つながりません'); };
  assert.equal((await a.req('/me/leave', {})).to, '/'); await k.cron(); assert.equal(k.files.m.size, 1); k.files.delete = del; k.tick(2 * k.HOUR); await k.cron(); assert.equal(k.files.m.size, 0); assert.equal(k.q('SELECT * FROM file_drafts').length, 0);
});
test('A19 登録の途中の情報は30日で消える', async () => {
  const k = await kit(), p = new k.Person('half@example.test'); await p.login(); const has = () => k.q('SELECT email_enc FROM users WHERE id=?', p.id)[0]?.email_enc ?? null; k.tick(29 * k.DAY); await k.cron(); assert.ok(has()); k.tick(2 * k.DAY); await k.cron(); assert.equal(has(), null);
});
test('A20 対応が終わっていない通報は消えない。終わったら90日で消える', async () => {
  const k = await kit(), { a, id } = await k.couple(); await a.req(`/report/${id}`, { category: 'そのほか' }); k.tick(300 * k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM reports').length, 1);
  await k.act('none'); k.tick(89 * k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM reports').length, 1); k.tick(k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM reports').length, 0);
});
test('A21 ほかの人が何度もコードを頼んでも、本人は入れる', async () => {
  const k = await kit(), p = new k.Person('v@example.test'); k.client.ip = '198.51.100.9'; const x = new k.Person(p.email); for (let i = 0; i < 12; i++) { k.tick(31_000); await x.req('/login', { email: p.email }); } assert.equal((await x.req('/login', { email: p.email })).status, 429);
  k.client.ip = '192.0.2.1'; const r = await p.req('/login', { email: p.email }), ticket = r.text.match(/name="ticket" value="([^"]+)"/)![1]!, code = k.mails.at(-1)!.text.match(/\d{6}/)![0];
  k.client.ip = '198.51.100.8'; await x.req('/login', { email: p.email }); assert.equal((await p.req('/login/verify', { email: p.email, code, ticket })).to, '/home');
});
test('A22 通報と年齢確認が届いたら、運営にメールで知らせる。中身は書かない', async () => {
  const k = await kit(), { a, id } = await k.couple(), own = () => k.mails.filter((m) => m.to === 'owner@example.test'); assert.match(own()[0]!.text, /年齢確認/); const n = own().length;
  await a.req(`/report/${id}`, { category: 'そのほか', detail: '秘密の話' }); assert.equal(own().length, n + 1); assert.doesNotMatch(own().at(-1)!.text, /あや|けんた|秘密/);
});
test('A23 送り直しを頼まれた人の登録は、その時から30日残る', async () => {
  const k = await kit(), p = new k.Person('slow@example.test'); await p.login(); await p.req('/start/basic', k.basic()); await p.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); k.tick(13 * k.DAY); await p.login(); k.tick(13 * k.DAY); await p.req('/start/age', { doc_type: '在留カード', image: jpeg() });
  k.tick(5 * k.DAY); await k.cron(); await p.login(); assert.equal((await p.req('/home')).to, '/start/age'); k.tick(29 * k.DAY); await k.cron(); assert.ok(k.q('SELECT email_enc FROM users WHERE id=?', p.id)[0].email_enc); k.tick(k.DAY); await k.cron(); assert.equal(k.q('SELECT email_enc FROM users WHERE id=?', p.id)[0].email_enc, null);
});
test('A25 待っている人が、ログインしただけで放っておいても、待つ記録は残る', async () => {
  const k = await kit(), p = new k.Person('wait@example.test'); await p.login(); await p.req('/start/outside', { area: '関西' }); await p.login(); k.tick(31 * k.DAY); await k.cron(); assert.equal(k.q("SELECT * FROM users WHERE status='active'").length, 0); assert.equal(k.q('SELECT * FROM waitlist').length, 1);
});
test('A26 写真を同時に2枚送っても、退会と同時に送っても、余った画像は残らない', async () => {
  const k = await kit(), a = await k.person('女性'), up = () => a.req('/me/photo', { image: jpeg() }); await Promise.all([up(), up()]); await up(); assert.equal(k.files.m.size, 1);
  const put = k.files.put.bind(k.files); k.files.put = async (...x: Parameters<typeof put>) => { await put(...x); await leave(k.deps, a.id); }; await up(); assert.equal(k.files.m.size, 0); assert.equal(k.q('SELECT * FROM photos').length, 0);
});
test('A27 確かめていない書類が残っていれば、運営に半日ごとに知らせる', async () => {
  const k = await kit(), p = new k.Person('q@example.test'); await p.login(); await p.req('/start/basic', k.basic()); await p.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); await p.req('/start/age', { doc_type: '在留カード', image: jpeg() });
  k.mails.length = 0; for (let i = 0; i < 24; i++) { k.tick(k.HOUR); await k.cron(); } assert.equal(k.mails.filter((m) => /年齢確認1件/.test(m.text)).length, 2);
});
test('A28 片付けの1つが失敗しても、ほかは進み、運営に知らせる', async () => {
  const k = await kit(), { a } = await k.couple(); await a.req('/logout', {}); await a.login(); k.tick(20 * k.DAY); const real = k.deps.db.prepare.bind(k.deps.db); (k.deps.db as any).prepare = (q: string) => { if (q.includes('SET status=\'active\', paused_until=NULL WHERE status=')) throw new Error('こわれた'); return real(q); };
  k.mails.length = 0; await assert.rejects(k.cron(), /unpause/); await assert.rejects(k.cron(), /unpause/); assert.equal(k.q('SELECT * FROM sessions').length, 0); assert.equal(k.mails.filter((m) => /失敗/.test(m.text)).length, 1);
});
test('A10 確認コードは10分で切れ、1度しか使えない。ログインは14日で切れる', async () => {
  const k = await kit(), p = new k.Person('t@example.test'), ask = async () => { k.tick(31_000); const r = await p.req('/login', { email: p.email }); return { email: p.email, ticket: r.text.match(/name="ticket" value="([^"]+)"/)![1]!, code: k.mails.at(-1)!.text.match(/\d{6}/)![0] }; };
  const f = await ask(); k.tick(10 * 60_000); assert.equal((await p.req('/login/verify', f)).status, 400); const g = await ask(); assert.equal((await p.req('/login/verify', g)).to, '/home'); assert.equal((await p.req('/login/verify', g)).status, 400); k.tick(14 * k.DAY - 1); assert.equal((await p.req('/home')).to, '/start/basic'); k.tick(1); assert.equal((await p.req('/home')).to, '/login');
});
test('A14 公開する前の写真は、本人にだけ見える。本人は写真を消せる', async () => {
  const k = await kit(), a = await k.person('女性'), b = await k.person('男性'); await a.req('/me/photo', { image: jpeg() }); assert.equal((await a.req(`/photo/${a.id}`)).status, 200); assert.equal((await b.req(`/photo/${a.id}`)).status, 404); assert.doesNotMatch((await b.req(`/u/${a.id}`)).text, /src="\/photo/); await a.req('/me/photo/delete', {}); assert.equal(k.files.m.size, 0); assert.match((await a.req('/me')).text, /未登録/);
});
test('A29 年が違うと言われたら、生まれた年を直して送り直せる。ほかのときは直せない', async () => {
  const k = await kit(), p = new k.Person('y@example.test'); await p.login(); await p.req('/start/basic', k.basic()); await p.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); const up = (y?: string) => p.req('/start/age', { doc_type: '在留カード', image: jpeg(), ...(y ? { birth_year: y } : {}) }), year = () => k.q('SELECT birth_year FROM users WHERE id=?', p.id)[0].birth_year, no = (reason: string) => k.adm(`/admin/age/${k.q("SELECT id FROM age_checks WHERE status='pending'")[0].id}`, { do: 'no', reason });
  await up('1990'); assert.equal(year(), 1996); await no('画像が読み取れません'); assert.doesNotMatch((await p.req('/start/age')).text, /name="birth_year"/); k.tick(1000); await up('1990'); assert.equal(year(), 1996); await no('申告した生まれた年と違います'); k.tick(1000); await up(); k.tick(72 * k.HOUR); await k.cron(); /* 送り直しが間に合わなくても直せる */ await p.login(); assert.match((await p.req('/start/age')).text, /name="birth_year"/); assert.equal((await up('2015')).status, 400); k.tick(1000); assert.equal((await up('1990')).status, 200); assert.equal(year(), 1990); await k.approve(p, '1990-04-01'); assert.equal((await p.req('/home')).to, '/search');
  assert.deepEqual(k.q('SELECT DISTINCT doc_type FROM age_checks').map((r) => r.doc_type), [null]);
});
test('A30 登録の途中でも、ログアウトと退会ができる。運営を名乗るニックネームは使えない', async () => {
  const k = await kit(), p = new k.Person('q@example.test'); await p.login(); const has = async (u: string) => assert.match((await p.req(u)).text, /action="\/logout".*href="\/me\/leave"/s); await has('/start/basic'); await p.req('/start/basic', k.basic()); await has('/start/profile'); for (const [nickname, job] of [['運営からのお知らせ', 'い'], ['運 営', 'い'], ['運\u200b営', 'い'], ['へんなひと', 'い'], ['あ', '運営スタッフ'], ['運-営', 'い'], ['へんなひと。', 'い'], ['\u3164', 'い'], ['\u200b', 'い']]) assert.equal((await p.req('/start/profile', { nickname: nickname!, job: job!, weird: WEIRD })).status, 400, nickname); assert.equal((await p.req('/start/profile', { nickname: '非公式', job: 'マンション管理人', weird: WEIRD })).to, '/home'); await has('/start/age'); assert.equal((await p.req('/me/leave', {})).to, '/');
});
test('A7 運営の画面は、ログインしていない人にも、ないページと同じに見える', async () => { const k = await kit(), x = new k.Person('x@example.test'), a = await x.req('/admin'), b = await x.req('/naipage'); assert.deepEqual([a.status, a.to], [b.status, b.to]); assert.match((await x.req('/')).text, /^<!DOCTYPE html>/); });
test('A4 運営が確かめるのと、72時間の片付けや別の処理が重なっても、先の結果が残る', async () => {
  const k = await kit(), p = new k.Person('r@example.test'); await p.login(); await p.req('/start/basic', k.basic()); await p.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); await p.req('/start/age', { doc_type: '在留カード', image: jpeg() }); await p.req('/me/photo', { image: jpeg() }); const id = k.q('SELECT id FROM age_checks')[0].id, st = () => [k.q('SELECT status FROM age_checks')[0].status, k.q('SELECT age_status FROM users')[0].age_status];
  const both = await Promise.all([k.adm(`/admin/age/${id}`, { do: 'ok', birth: '1996-04-01' }), k.adm(`/admin/age/${id}`, { do: 'no', reason: '画像が読み取れません' })]); assert.equal(st()[0], st()[1]); assert.equal(both.filter((r) => /先に処理/.test(decodeURIComponent(r.to!))).length, 1);
  const k2 = await kit(), q = new k2.Person('s@example.test'); await q.login(); await q.req('/start/basic', k2.basic()); await q.req('/start/profile', { nickname: 'あ', job: 'い', weird: WEIRD }); await q.req('/start/age', { doc_type: '在留カード', image: jpeg() }); k2.tick(72 * k2.HOUR); const real = k2.deps.db.prepare.bind(k2.deps.db); let hit = false; k2.mails.length = 0;
  (k2.deps.db as any).prepare = (sql: string) => { const s = real(sql); return !sql.startsWith("SELECT id,user_id,file_key FROM age_checks WHERE status='pending'") ? s : { bind: (...a: any[]) => ({ all: async () => { const r = await (s.bind(...a) as any).all(); hit = true; k2.q("UPDATE age_checks SET status='approved', file_key=NULL"); k2.q("UPDATE users SET age_status='approved'"); return r; } }) }; }; await k2.cron(); assert.ok(hit); assert.equal(k2.q('SELECT status FROM age_checks')[0].status, 'approved'); assert.equal(k2.mails.filter((m) => m.to === q.email).length, 0);
});
test('A14 自分の写真を消しても、年齢確認の画像は残る。確認コードの2度押しでもこわれない', async () => {
  const k = await kit(), p = await k.person('女性'); await p.req('/me/photo', { image: jpeg() }); k.q("INSERT INTO age_checks (id,user_id,doc_type,file_key,submitted_at) VALUES ('x',?,'y','age/x',1)", p.id); await p.req('/me/photo/delete', {}); assert.equal(k.q('SELECT * FROM file_drafts').length, 0); assert.equal(k.q("SELECT file_key FROM age_checks WHERE id='x'")[0].file_key, 'age/x');
  const q = new k.Person('w@example.test'), r = await q.req('/login', { email: q.email }), f = { email: q.email, ticket: r.text.match(/name="ticket" value="([^"]+)"/)![1]!, code: k.mails.at(-1)!.text.match(/\d{6}/)![0] }; const two = await Promise.all([q.req('/login/verify', f), q.req('/login/verify', f)]); assert.ok(two.every((x) => x.status === 303 || x.status === 400)); assert.equal(k.q("SELECT * FROM users WHERE birth_year IS NULL").length, 1);
});
