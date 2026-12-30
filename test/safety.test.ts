import assert from 'node:assert/strict';
import { test } from 'node:test';
import { userById } from '../src/core/auth.ts';
import { visibleCard } from '../src/core/people.ts';
import { like, send } from '../src/talk/match.ts';
import { expel } from '../src/talk/safety.ts';
import { jpeg, kit, WEIRD } from './kit.ts';

// S1〜S8 は docs/design.md の「もめたときの決まり」の行、M は普通のマッチング、D は「変だと思うところ」、T は脅威の番号
const RUDE = '断っても続けてくる、暴言';
type K = Awaited<ReturnType<typeof kit>>; type Q = InstanceType<K['Person']>;
/** a が b を通報する */
const tell = (a: Q, id: string, o: Record<string, string | string[]> = {}) => a.req(`/report/${id}`, { category: RUDE, ...o });
const seqs = (k: K) => k.q('SELECT seq FROM messages ORDER BY seq').map((r) => String(r.seq));

test('D1 変だと思うところは必ず1つ以上。1つにつき20文字以上200文字まで、3つまで', async () => {
  const k = await kit(), p = new k.Person('d@example.test'); await p.login(); await p.req('/start/basic', k.basic());
  const at = (weird: string | string[]) => p.req('/start/profile', { nickname: 'まゆ', job: '販売', weird }), L = (n: number) => 'あ'.repeat(n);
  for (const w of ['', '   \n ', L(19), L(201), [L(20), L(5)], ' '.repeat(40) + 'あ', '🐱'.repeat(19)]) { const r = await at(w); assert.equal(r.status, 400, String(w)); assert.match(r.text, /自分が変だと思うところ/); }
  assert.equal(k.q('SELECT * FROM profiles').length, 0); assert.equal((await p.req('/search')).to, '/home');
  assert.equal((await at([L(20), '', L(200), '🐱'.repeat(20), L(30)])).to, '/home'); assert.deepEqual(JSON.parse(k.q('SELECT weird FROM profiles')[0].weird), [L(20), L(200), '🐱'.repeat(20)]);
});
test('D2 中身は審査しない。カフェ巡りやテーマパークと書いても通る。書き直しもできる', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), form = await a.req('/me/edit'); assert.match(form.text, /カフェ巡りとテーマパークは、変わっていません。/); assert.match(form.text, /病気、住所、勤務先は書かないでください/);
  const w = 'カフェ巡りとテーマパークが好きな、ごく普通の人間です。'; assert.equal((await a.req('/me/edit', { nickname: 'あや', job: '会社員', area: '東京都', weird: w })).to, '/me'); assert.match((await a.req('/me/edit')).text, new RegExp(w));
  assert.equal((await a.req('/me/edit', { nickname: 'あや', job: '会社員', area: '東京都', weird: '' })).status, 400); assert.equal(JSON.parse(k.q('SELECT weird FROM profiles')[0].weird)[0], w);
});
test('D3 さがす画面では写真のすぐ下に、相手のページでは全部、マッチの画面では2人分、チャットでは一番上に出る', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'), two = '横断歩道の白い所だけを踏んで、20年渡り続けています。';
  await b.req('/me/edit', { nickname: 'けんた', job: '会社員', area: '東京都', weird: [WEIRD, two] }); const s = (await a.req('/search')).text; assert.match(s, new RegExp(`class="nm">.*class="quote">.*${WEIRD}.*ほかに1つ`, 's')); assert.doesNotMatch(s, new RegExp(two));
  const p = (await a.req(`/u/${b.id}`)).text; assert.ok(p.includes(WEIRD) && p.includes(two)); const id = await k.match(a, b), m = (await a.req(`/talk/${id}/new-match`)).text; assert.ok(m.includes(WEIRD) && m.includes('あやは、傘に名前をつけて'));
  const t = (await a.req(`/talk/${id}`)).text; assert.ok(t.indexOf(WEIRD) > 0 && t.indexOf(WEIRD) < t.indexOf('class="msgs"')); assert.ok(t.includes(two)); assert.match((await a.req(`/talk/${id}/profile`)).text, new RegExp(two));
});
test('M1 2人ともいいねを押すとマッチする。同時に押しても1つだけ', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'); assert.equal((await a.req(`/u/${b.id}/like`, { from: '/search' })).to, '/search'); assert.equal(k.q('SELECT * FROM matches').length, 0); assert.match((await b.req('/likes')).text, /あや/);
  const r = await Promise.all([b.req(`/u/${a.id}/like`, {}), b.req(`/u/${a.id}/like`, {})]); assert.ok(r.some((x) => /new-match$/.test(x.to!))); assert.equal(k.q('SELECT * FROM matches').length, 1); assert.equal(k.stat('matched'), 1); assert.equal(k.q('SELECT * FROM likes').length, 0);
});
test('M2 会話に期限はない。1年たっても続けられる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await a.req(`/talk/${id}`, { body: '最初の言葉' }); k.tick(365 * k.DAY); await k.cron(); a.s = {}; b.s = {}; await a.login(); await b.login();
  assert.match((await b.req(`/talk/${id}`)).text, /最初の言葉/); assert.equal((await b.req(`/talk/${id}`, { body: '久しぶり' })).status, 303);
});
test('M3 出会いたい相手が、お互いに合うときだけ見える。「どちらも」も選べる', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), f = await k.person('女性', 'ふみ', undefined, '女性'), any = await k.person('女性', 'どち', undefined, 'どちらも'), m = await k.person('男性', 'けんた'), mm = await k.person('男性', 'まさ', undefined, '男性');
  const sees = async (p: Q, o: Q) => (await p.req(`/u/${o.id}`)).status === 200;
  for (const [p, o, want] of [[a, m, true], [a, f, false], [a, any, false], [f, any, true], [any, f, true], [any, m, true], [m, any, true], [any, a, false], [f, m, false], [m, f, false], [mm, m, false], [m, mm, false], [a, mm, false], [mm, a, false]] as const) assert.equal(await sees(p, o), want, `${p.name}→${o.name}`);
  await a.req(`/u/${f.id}/like`, {}); assert.equal(k.q('SELECT * FROM likes').length, 0);
  await a.req('/search/filter', { seeking: 'どちらも', min: '18', max: '100' }); assert.equal(await sees(f, a), true); assert.equal(await sees(a, mm), false);
});
test('M4 さがす年齢を変えられる。18歳より下は選べない', async () => {
  const k = await kit(), a = await k.person('女性'), b = await k.person('男性', 'けんた'), set = (min: string, max: string) => a.req('/search/filter', { seeking: '男性', min, max }); // けんたは1996年生まれ
  for (const [x, y] of [['17', '40'], ['40', '30'], ['20', '101'], ['a', '30']]) assert.equal((await set(x!, y!)).status, 400);
  await set('20', '30'); assert.match((await a.req('/search')).text, /これで全員/); await set('31', '31'); assert.match((await a.req('/search')).text, /けんた/); assert.ok(b);
});
test('M5 新着が50通をこえても、古い方から順に漏れなく届く', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); for (let i = 0; i < 60; i++) { k.tick(3000); await b.req(`/talk/${id}`, { body: `通番${i}番` }); }
  const one = (await a.req(`/talk/${id}/new?after=0`)).text, last = [...one.matchAll(/data-seq="(\d+)"/g)].at(-1)![1]; assert.match(one, /通番0番/); assert.doesNotMatch(one, /通番59番/); const two = (await a.req(`/talk/${id}/new?after=${last}`)).text; assert.match(two, /通番50番/); assert.match(two, /通番59番/); assert.equal((await a.req(`/talk/${id}/new?after=9999`)).status, 204);
});

test('S1 会話を終えると、その場で2人とも話せなくなり、二度と出ない。相手には「この会話は終わりました」とだけ出る', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await b.req('/me/photo', { image: jpeg() }); await k.adm(`/admin/photos/${b.id}`, { do: 'ok', seen: k.q('SELECT file_key FROM photos')[0].file_key }); assert.equal((await a.req(`/photo/${b.id}`)).status, 200);
  await a.req(`/talk/${id}`, { body: '最初の言葉' }); await a.req(`/talk/${id}/end`, {});
  for (const p of [a, b]) { const r = await p.req(`/talk/${id}`); assert.match(r.text, /この会話は終わりました/); assert.doesNotMatch(r.text, /最初の言葉/); assert.equal((await p.req(`/talk/${id}/new`)).status, 410); assert.match((await p.req(`/talk/${id}`, { body: '遅かった' })).text, /送られていません/); assert.doesNotMatch((await p.req('/talk')).text, /最初の言葉/); }
  assert.equal(await send(k.deps, b.id, id, 'すべりこみ'), false); assert.equal(k.q('SELECT * FROM messages').length, 1);
  for (const d of [0, 10 * k.DAY, 400 * k.DAY]) { k.tick(d); await k.cron(); a.s = {}; b.s = {}; await a.login(); await b.login(); for (const [p, o] of [[a, b], [b, a]] as const) { assert.match((await p.req('/search')).text, /これで全員/); assert.equal((await p.req(`/u/${o.id}`)).status, 404); await p.req(`/u/${o.id}/like`, {}); } assert.equal((await a.req(`/photo/${b.id}`)).status, 404); }
  assert.equal(k.q('SELECT * FROM likes').length, 0); assert.equal(k.stat('ended'), 1);
});
test('S2 ブロックは会話の前でも使え、お互いに見えなくなる。届いていたいいねも消える', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'); await b.req(`/u/${a.id}/like`, {}); assert.match((await a.req(`/u/${b.id}/menu`)).text, /ブロックする/); await a.req(`/u/${b.id}/block`, {});
  for (const [p, o] of [[a, b], [b, a]] as const) { assert.match((await p.req('/search')).text, /これで全員/); for (const u of ['', '/menu', '/report']) assert.equal((await p.req(`/u/${o.id}${u}`)).status, 404); await p.req(`/u/${o.id}/like`, {}); } assert.doesNotMatch((await a.req('/likes')).text, /けんた/); assert.equal(k.q('SELECT * FROM matches').length, 0);
});
test('S2 会話の途中でブロックしても、相手の画面は、会話を終えたときとまったく同じになる', async () => {
  const see = async (how: string) => { const k = await kit(), { a, b, id } = await k.couple(); k.mails.length = 0; await a.req(`/talk/${id}/${how}`, {}); const out = []; for (const p of [`/talk/${id}`, '/talk', '/ended', '/search', `/u/${a.id}`]) { const r = await b.req(p); out.push(r.status, r.text.replaceAll(id, 'ID').replaceAll(a.id, 'A')); } return { out, mails: k.mails.length }; };
  const e = await see('end'), x = await see('block'); assert.deepEqual(x, e); assert.equal(x.mails, 0); assert.doesNotMatch(JSON.stringify(x.out), /ブロックされ|ブロックしました/);
});
test('S3 運営が読めるのは、選んで送られたメッセージだけ。選ばれていない数は分かる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); for (const [p, t] of [[a, '見せない話その1'], [b, 'しつこい言葉その1'], [a, '断る言葉'], [b, '見せない話その2'], [b, 'しつこい言葉その2']] as const) await p.req(`/talk/${id}`, { body: t });
  assert.match((await a.req(`/report/${id}`)).text, /見せる会話を選ぶ/); const s = seqs(k); await tell(a, id, { msg: [s[1]!, s[2]!, s[4]!], detail: '困っています' });
  const r = k.q('SELECT * FROM reports')[0]; assert.doesNotMatch(r.evidence_enc + r.detail_enc, /しつこい|困って/); const page = (await k.adm(`/admin/reports/${r.id}`)).text; assert.match(page, /しつこい言葉その1.*断る言葉.*しつこい言葉その2/s); assert.match(page, /困っています/); assert.doesNotMatch(page, /見せない話/); assert.equal(page.match(/選ばれていないメッセージが1件/g)!.length, 2);
  for (const p of ['/admin', '/admin/reports', '/admin/blocks']) assert.doesNotMatch((await k.adm(p)).text, /見せない話|しつこい言葉/); assert.equal(k.q("SELECT * FROM audit_log WHERE action='report_open'").length, 1);
});
test('S3 何も選ばない通報では、運営は会話を読めない。別の会話の番号を混ぜても入らない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'), other = await k.match(c, b); await c.req(`/talk/${other}`, { body: 'よその会話' }); await b.req(`/talk/${id}`, { body: '読まれたくない話' });
  await tell(a, id); assert.equal(k.q('SELECT evidence_enc FROM reports')[0].evidence_enc, null); await tell(a, id, { msg: [...seqs(k), 'x', '-1'] }); const rs = k.q('SELECT id FROM reports'); const all = (await Promise.all(rs.map((r) => k.adm(`/admin/reports/${r.id}`)))).map((x) => x.text).join(''); assert.match(all, /読まれたくない話/); assert.doesNotMatch(all, /よその会話/);
});
test('S3 終わってから30日までは、会話を選んで通報できる。30日で会話は消え、送った分は残る', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await b.req(`/talk/${id}`, { body: 'お金の話を断られた' }); await b.req(`/talk/${id}/end`, {}); const t = k.clock.t; k.clock.t = t + 30 * k.DAY - 60_000; a.s = {}; await a.login(); k.clock.t = t + 30 * k.DAY - 1; await k.cron();
  assert.match((await a.req('/ended')).text, /けんた/); assert.match((await a.req(`/report/${id}`)).text, /お金の話を断られた/); await tell(a, id, { msg: seqs(k) }); assert.equal(k.q('SELECT * FROM messages').length, 1); k.tick(1); await k.cron(); assert.equal(k.q('SELECT * FROM messages').length, 0); assert.equal((await a.req(`/report/${id}`)).status, 404); assert.match((await k.adm(`/admin/reports/${k.rid()}`)).text, /お金の話を断られた/);
});
test('S4 1回目は警告と7日間の停止。その間はどこにも出ず、使えない。7日で戻り、警告を読むと再開する', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'); await b.req(`/u/${c.id}/like`, {}); await tell(a, id); k.mails.length = 0; const p = (await k.adm(`/admin/reports/${k.rid()}`)).text; assert.match(p, /警告と7日間の停止/); await k.act('strike'); const t = k.clock.t;
  assert.deepEqual(k.mails.map((m) => m.to), [b.email]); assert.doesNotMatch(k.mails[0]!.text, /あや|けんた|通報/); assert.equal(k.q('SELECT action FROM reports')[0].action, '警告と7日間の停止');
  const n = await b.req('/notice'); assert.match(n.text, /利用を止めています/); assert.match(n.text, /2月17日/); assert.doesNotMatch(n.text, /あや/); for (const u of ['/search', '/talk', `/talk/${id}`, '/me']) assert.equal((await b.req(u)).to, '/home'); await b.req(`/talk/${id}`, { body: '止まっている間の言葉' }); await b.req('/notice', {}); assert.equal(k.q('SELECT * FROM messages').length, 0);
  assert.equal((await b.login()).to, '/home'); assert.equal((await b.req('/home')).to, '/notice'); assert.doesNotMatch((await c.req('/search')).text + (await c.req('/likes')).text, /けんた/);
  k.clock.t = t + 7 * k.DAY - 1; await k.cron(); assert.equal((await b.req('/search')).to, '/home'); k.tick(1); /* 定期処理を待たない */ assert.match((await b.req('/notice')).text, /読みました/); assert.equal((await b.req('/search')).to, '/home'); assert.equal((await b.req('/notice', {})).to, '/home'); assert.match((await b.req('/search')).text, /これで全員|なつ/); assert.match((await b.req(`/talk/${id}`)).text, /変だと思うところ/); assert.match((await c.req('/search')).text, /けんた/);
});
test('S4 本人が開かなくても、定期処理で7日後に停止が解ける', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'); await tell(a, id); await k.act('strike'); k.tick(7 * k.DAY); await k.cron(); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'active'); assert.match((await c.req('/search')).text, /けんた/);
});
test('S5 2回目は退会にする。情報はすぐ消える', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'), id2 = await k.match(c, b); await b.req('/me/photo', { image: jpeg() }); await tell(a, id); await k.act('strike'); k.tick(8 * k.DAY); await k.cron(); await tell(c, id2); assert.match((await k.adm(`/admin/reports/${k.rid()}`)).text, /2回目の迷惑行為: 退会にする/); await k.act('strike');
  const u = k.q('SELECT * FROM users WHERE id=?', b.id)[0]; assert.deepEqual([u.status, u.email_enc, u.email_hash, u.birth_year, u.gender, u.seeking], ['left', null, null, null, null, null]); assert.equal(k.q('SELECT * FROM profiles WHERE user_id=?', b.id).length, 0); assert.equal(k.files.m.size, 0); assert.equal((await b.req('/home')).to, '/login'); assert.match((await b.login()).text, /利用できません/); assert.match((await c.req(`/talk/${id2}`)).text, /この会話は終わりました/);
});
test('S5 退会して登録し直しても、回数と停止は引き継ぐ', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id); await k.act('strike'); await b.req('/me/leave', {}); assert.match((await b.login()).text, /利用できません/);
  k.tick(7 * k.DAY); await k.cron(); const b2 = await k.person('男性', '別の名前', b.email), c = await k.person('女性', 'なつ'), id2 = await k.match(c, b2); k.tick(400 * k.DAY); await k.cron(); c.s = {}; await c.login(); await tell(c, id2); await k.act('strike'); assert.match((await b2.login()).text, /利用できません/);
});
test('S5 先に退会した人への処置も、登録し直しに効く', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id); await b.req('/me/leave', {}); await k.act('strike'); assert.match((await b.login()).text, /利用できません/); k.tick(7 * k.DAY); await k.cron(); assert.equal((await b.login()).to, '/home'); assert.equal(k.q('SELECT COUNT(*) AS n FROM strikes')[0].n, 1);
});
test('S5 古い画面や2度押しで、1回目のつもりが退会になることはない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'), id2 = await k.match(c, b); await tell(a, id); await tell(c, id2); const [r1, r2] = k.q('SELECT id FROM reports ORDER BY rowid').map((r) => r.id as string), go = (r: string, n: string) => k.adm(`/admin/reports/${r}`, { do: 'strike', n });
  await Promise.all([go(r1!, '0'), go(r1!, '0')]); assert.match((await go(r2!, '0')).to!, /e=1/); await go(r1!, '1'); assert.equal(k.q('SELECT COUNT(*) AS n FROM strikes')[0].n, 1); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'paused');
  k.tick(k.HOUR); assert.match((await k.adm(`/admin/reports/${r2}`)).text, /確認済みにする/); await k.act('done', r2!); assert.equal(k.q('SELECT COUNT(*) AS n FROM strikes')[0].n, 1);
});
test('S6 脅し、性的な嫌がらせ、個人情報、お金や勧誘は、1回目で退会にできる', async () => {
  for (const cat of ['脅された', '性的な嫌がらせ', '個人情報をさらされた、さらすと言われた', 'お金、勧誘、営業、投資の話']) { const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id, { category: cat }); assert.match((await k.adm(`/admin/reports/${k.rid()}`)).text, /1回目でも退会にする決まり/); await k.act('expel'); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'left'); assert.match((await b.login()).text, /利用できません/); }
});
test('S6 18歳未満と分かった人も、すぐに退会にして情報を消す', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id, { category: '18歳未満と思われる' }); await k.adm(`/admin/reports/${k.rid()}`, { do: 'x' }); assert.equal(k.q('SELECT status FROM reports')[0].status, 'open'); await k.act('minor'); assert.equal(k.q('SELECT email_enc FROM users WHERE id=?', b.id)[0].email_enc, null); assert.match((await b.login()).text, /利用できません/);
});
test('S7 30日で3人からブロックされたら運営に1回だけ知らせる。自動では止めない', async () => {
  const k = await kit(), b = await k.person('男性', 'けんた'), w: Q[] = []; for (let i = 0; i < 5; i++) w.push(await k.person('女性', `女${i}`)); k.mails.length = 0; const blk = async (i: number) => { w[i]!.s = {}; await w[i]!.login(); await w[i]!.req(`/u/${b.id}/block`, {}); }, told = () => k.own().filter((m) => /3人以上からブロック/.test(m.text));
  await blk(0); await blk(0); await blk(1); assert.equal(told().length, 0); k.tick(31 * k.DAY); await blk(2); await blk(3); assert.equal(told().length, 0); assert.match((await k.adm('/admin/blocks')).text, /いまはいません/); await blk(4); assert.equal(told().length, 1); assert.doesNotMatch(told()[0]!.text, /けんた|女/);
  assert.match((await k.adm('/admin/blocks')).text, /けんた.*3人からブロック/s); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'active'); const x = await k.person('女性', '女6'); await x.req(`/u/${b.id}/block`, {}); assert.equal(told().length, 1);
});
test('S8 退会にした人は、同じアドレスでは1年間登録できない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id); await k.act('expel'); const t = k.clock.t; k.clock.t = t + 365 * k.DAY - 60_000; await k.cron(); assert.match((await b.login()).text, /利用できません/); k.clock.t = t + 365 * k.DAY; await k.cron(); assert.equal((await b.login()).to, '/home'); assert.equal(k.q('SELECT * FROM banned').length, 0);
});

test('T1 退会して同じアドレスで登録し直しても、終わった相手とブロックした相手には出ない', async () => {
  const k = await kit(), { a, b } = await k.couple(), x = await k.person('女性', 'なつ'); await x.req(`/u/${b.id}/block`, {}); await b.req('/me/leave', {}); k.tick(40 * k.DAY); await k.cron(); const b2 = await k.person('男性', '別の名前', b.email); assert.notEqual(b2.id, b.id); k.tick(400 * k.DAY); await k.cron();
  for (const p of [a, x, b2]) { p.s = {}; await p.login(); } for (const p of [a, x]) assert.doesNotMatch((await p.req('/search')).text, /別の名前/); assert.doesNotMatch((await b2.req('/search')).text, /あや|なつ/);
});
test('T2 退会すると、本人の情報はすぐ消え、相手の会話も終わる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await b.req('/me/photo', { image: jpeg() }); await b.req('/me/leave', {}); assert.match((await a.req(`/talk/${id}`)).text, /この会話は終わりました/); assert.equal((await b.req('/home')).to, '/login');
  const u = k.q('SELECT * FROM users WHERE id=?', b.id)[0]; assert.deepEqual([u.email_enc, u.email_hash, u.gender, u.seeking, u.birth_year, u.area], [null, null, null, null, null, null]); assert.equal(k.q('SELECT * FROM profiles WHERE user_id=?', b.id).length, 0); assert.equal(k.files.m.size, 0); assert.match((await a.req('/ended')).text, /けんた/);
});
test('T3 退会した人の行と会話は30日で、照合用の値は1年で消える', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await a.req(`/talk/${id}`, { body: '消える話' }); await b.req('/me/leave', {}); k.tick(30 * k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM users WHERE id=?', b.id).length, 0); assert.equal(k.q('SELECT * FROM messages').length, 0); assert.equal(k.q('SELECT * FROM matches').length, 0); assert.equal(k.q('SELECT * FROM pairs').length, 1);
  k.tick(335 * k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM pairs').length, 0);
});
test('T4 年齢確認の前の人や、停止中の人のページは、番号を知っていても開けない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), x = await k.person('女性'), p = new k.Person('n@example.test'); await p.login(); await p.req('/start/basic', k.basic({ gender: '男性', seeking: '女性' })); await p.req('/start/profile', { nickname: 'まだ', job: 'い', weird: WEIRD }); await tell(a, id); await k.act('strike'); for (const o of [p, b]) for (const u of [`/u/${o.id}`, `/u/${o.id}/menu`, `/photo/${o.id}`]) assert.equal((await x.req(u)).status, 404);
});
test('S2 画面を開いたあとに相手が停止になっても、条件を変えても、ブロックは必ず書かれる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), x = await k.person('女性', 'なつ'), y = await k.person('女性', 'ゆい'); await tell(a, id); await k.act('strike'); assert.equal((await x.req(`/u/${b.id}/block`, {})).to, '/search?blocked=1'); assert.match((await y.req(`/u/${b.id}/report`, { category: RUDE, block: '1' })).text, /通報を受け付けました/); assert.equal(k.q('SELECT * FROM blocks').length, 2); assert.equal(k.q('SELECT * FROM reports').length, 2);
  k.tick(7 * k.DAY); await k.cron(); await b.req('/notice', {}); for (const p of [x, y]) assert.doesNotMatch((await p.req('/search')).text, /けんた/); for (const o of ['naihito', x.id]) await x.req(`/u/${o}/block`, {}); assert.equal(k.q('SELECT * FROM blocks').length, 2);
});
test('S2 見えない相手への返事は、ブロックされた、停止、条件の変更、退会のどれでも同じ。名前も出ない', async () => {
  const see = async (how: string) => { const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'); if (how === 'block') await a.req(`/u/${b.id}/block`, {}); else if (how === 'pause') { await b.req(`/u/${a.id}/report`, { category: RUDE }); await k.act('strike'); } else if (how === 'seek') await a.req('/search/filter', { seeking: '女性', min: '18', max: '100' }); else if (how === 'leave') await a.req('/me/leave', {});
    const out = []; for (const [u, f] of [['', null], ['/menu', null], ['/report', null], ['/report', { category: RUDE, more: '300' }], ['/report', { category: 'x' }], ['/report', { category: RUDE, block: '1' }], ['/block', {}]] as const) { const r = await b.req(`/u/${a.id}${u}`, f ? { ...f } : undefined); out.push([r.status, r.to, r.text.replaceAll(a.id, 'A')]); assert.doesNotMatch(r.text, /あや/); } assert.ok(k.q('SELECT * FROM blocks b JOIN users u ON u.person_key=b.from_key WHERE u.id=?', b.id).length); return out; };
  const w = await see('block'); for (const how of ['pause', 'seek', 'leave']) assert.deepEqual(await see(how), w, how);
});
test('S2 退会した直後の人をブロックしても、登録し直しに効く。1年で消える', async () => {
  const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'); await b.req('/me/leave', {}); await a.req(`/u/${b.id}/block`, {}); const b2 = await k.person('男性', '別の名前', b.email); assert.equal((await a.req(`/u/${b2.id}`)).status, 404); await b2.req('/me/leave', {}); k.tick(365 * k.DAY); await k.cron(); assert.equal(k.q('SELECT * FROM blocks').length, 0);
});
test('S8 1年の拒否は、あとの短い停止で短くならない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id); const t = k.clock.t; await b.req('/me/leave', {}); await expel(k.deps, k.q('SELECT person_key FROM users WHERE id=?', b.id)[0].person_key); await k.act('strike'); assert.equal(k.q('SELECT until FROM banned')[0].until, t + 365 * k.DAY);
});
test('S3 通報と一緒にブロックもできる。理由をまちがえても、選んだ会話は残る。30日を過ぎたら通報できない', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); for (let i = 0; i < 130; i++) { k.tick(3000); await b.req(`/talk/${id}`, { body: `通番${i}番` }); } const s = seqs(k), f = await a.req(`/report/${id}`); assert.doesNotMatch(f.text, /通番29番/); assert.match(f.text, /通番30番/);
  const m = await a.req(`/report/${id}`, { category: RUDE, detail: '書きかけ', msg: [s[129]!], shown: '100', more: '300' }); assert.match(m.text, /通番0番/); assert.match(m.text, /書きかけ/); assert.match(m.text, new RegExp(`value="${s[129]}" checked`)); assert.equal(k.q('SELECT * FROM reports').length, 0); assert.match((await a.req(`/report/${id}`, { category: 'x', msg: [s[0]!], shown: '300' })).text, new RegExp(`value="${s[0]}" checked`));
  await tell(a, id, { msg: [s[0]!, s[129]!], block: '1' }); assert.equal(k.q('SELECT * FROM blocks').length, 1); assert.match((await b.req(`/talk/${id}`)).text, /この会話は終わりました/); assert.match((await k.adm(`/admin/reports/${k.rid()}`)).text, /選ばれていないメッセージが128件/); k.tick(30 * k.DAY); a.s = {}; await a.login(); /* 定期処理が遅れても */ assert.doesNotMatch((await a.req('/ended')).text, /けんた/); assert.equal((await a.req(`/report/${id}`)).status, 404);
});
test('S5 2つの通報を同時に処置しても、1回と数える', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'), id2 = await k.match(c, b); await tell(a, id); await tell(c, id2); await Promise.all(k.q('SELECT id FROM reports').map((r) => k.adm(`/admin/reports/${r.id}`, { do: 'strike', n: '0' }))); assert.equal(k.q('SELECT COUNT(*) AS n FROM strikes')[0].n, 1); assert.equal(k.q("SELECT * FROM reports WHERE status='open'").length, 1); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'paused');
});
test('S5 処置の途中で失敗したら、何も書かれず、もう一度押せる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(); await tell(a, id); const real = k.deps.db.prepare.bind(k.deps.db), broken = (part: string) => { (k.deps.db as any).prepare = (q: string) => real(q.includes(part) ? 'INSERT INTO naihyou VALUES (1)' + (q.match(/\?\d/g) ?? []).map((x) => `, ${x}`).join('').replace(/^/, ' /*') + '*/' : q); };
  broken("SET status='paused'"); assert.equal((await k.act('strike')).status, 500); (k.deps.db as any).prepare = real; assert.equal(k.q('SELECT * FROM strikes').length, 0); assert.equal(k.q('SELECT status FROM reports')[0].status, 'open'); await k.act('strike'); assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'paused');
});
test('S6 退会の途中で失敗しても、もう使えない。定期処理が続きを消す', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), x = await k.person('女性'); await tell(a, id); const real = k.deps.db.prepare.bind(k.deps.db); (k.deps.db as any).prepare = (q: string) => { if (q.includes('DELETE FROM profiles')) throw new Error('こわれた'); return real(q); }; k.mails.length = 0; await k.act('expel'); (k.deps.db as any).prepare = real;
  assert.equal(k.q('SELECT status FROM users WHERE id=?', b.id)[0].status, 'paused'); assert.equal((await b.req('/home')).to, '/login'); assert.doesNotMatch((await x.req('/search')).text, /けんた/); await k.cron(); assert.equal(k.q('SELECT email_enc FROM users WHERE id=?', b.id)[0].email_enc, null); assert.equal(k.mails.filter((m) => m.to === b.email).length, 1);
});
test('S6 停止の途中で退会した人にも、2回目や1回目での退会を選べる', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性', 'なつ'), id2 = await k.match(c, b); await tell(a, id); await k.act('strike'); await tell(c, id2, { category: '脅された' }); await b.req('/me/leave', {}); assert.match((await k.adm(`/admin/reports/${k.rid()}`)).text, /2回目の迷惑行為: 退会にする/); await k.act('strike'); k.tick(8 * k.DAY); await k.cron(); assert.match((await b.login()).text, /利用できません/);
});
test('S8 登録の途中で退会が決まっても、すり抜けない', async () => {
  const k = await kit(), { b } = await k.couple(), key = k.q('SELECT person_key FROM users WHERE id=?', b.id)[0].person_key; await b.req('/me/leave', {}); const real = k.deps.db.prepare.bind(k.deps.db); let done = false; (k.deps.db as any).prepare = (q: string) => { const s = real(q); if (!done && q.includes('SELECT 1 FROM banned WHERE person_key=? AND until>?') && !q.includes('INSERT')) { done = true; return { bind: (...p: any[]) => ({ first: async () => { const r = await (s.bind(...p) as any).first(); await expel(k.deps, key); return r; } }) }; } return s; };
  const r = await b.login(); assert.ok(done); assert.equal(r.status, 400); assert.equal(k.q("SELECT * FROM users WHERE person_key=? AND status<>'left'", key).length, 0); assert.ok(k.q('SELECT a_until, b_until FROM pairs').every((x) => x.a_until || x.b_until));
});
test('T1 古い画面からいいねが届いても、ブロック、終わった相手、停止中の人とはマッチしない', async () => {
  for (const how of ['block', 'end', 'strike'] as const) { const k = await kit(), a = await k.person('女性', 'あや'), b = await k.person('男性', 'けんた'); await b.req(`/u/${a.id}/like`, {}); const card = (await visibleCard(k.deps, a.id, b.id))!, me = (await userById(k.deps, a.id))!;
    if (how === 'block') await b.req(`/u/${a.id}/block`, {}); else if (how === 'end') { const id = await k.match(a, b).catch(() => k.q('SELECT id FROM matches')[0].id); await a.req(`/talk/${id}/end`, {}); } else { await a.req(`/u/${b.id}/report`, { category: RUDE }); await k.act('strike'); }
    k.deps.db.prepare('INSERT OR IGNORE INTO likes (from_id,to_id,created_at) VALUES (?,?,1)').bind(b.id, a.id).run(); const n = k.q('SELECT * FROM matches').length; const r = await like(k.deps, me, card); assert.equal('matchId' in r && r.matchId, null, how); assert.equal(k.q('SELECT * FROM matches').length, n); }
});
test('T3 照合用の値は、ブロックも迷惑行為の回数も、退会から1年で消える', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('女性'); await c.req(`/u/${b.id}/block`, {}); await tell(a, id); await k.act('strike'); k.tick(8 * k.DAY); await k.cron(); await b.login(); await b.req('/notice', {}); await b.req('/me/leave', {}); const n = () => ['pairs', 'blocks', 'strikes'].map((t) => k.q(`SELECT * FROM ${t}`).length); k.tick(364 * k.DAY); await k.cron(); assert.deepEqual(n(), [1, 1, 1]); k.tick(k.DAY); await k.cron(); assert.deepEqual(n(), [0, 0, 0]);
});
test('T2 退会すると、いいね、見送り、確認コードも残らない', async () => {
  const k = await kit(), a = await k.person('女性'), b = await k.person('男性'), c = await k.person('男性'); await a.req(`/u/${b.id}/like`, {}); await c.req(`/u/${a.id}/like`, {}); await a.req(`/u/${c.id}/pass`, {}); k.tick(31_000); await new k.Person(a.email).req('/login', { email: a.email }); await a.req('/me/leave', {}); for (const t of ['likes', 'passes', 'login_codes']) assert.equal(k.q(`SELECT * FROM ${t}`).length, 0, t);
});
test('M1 印の数は、見える相手のいいねと、相手から届いた会話だけを数える', async () => {
  const k = await kit(), { a, b, id } = await k.couple(), c = await k.person('男性'), badge = async (p: Q) => [...(await p.req('/me')).text.matchAll(/class="badge">(\d+)/g)].map((m) => m[1]); await a.req(`/talk/${id}`, { body: 'こんにちは' }); assert.deepEqual(await badge(a), []); assert.deepEqual(await badge(b), ['1']); await c.req(`/u/${a.id}/like`, {}); assert.deepEqual(await badge(a), ['1']); await c.req('/search/filter', { seeking: '男性', min: '18', max: '100' }); assert.deepEqual(await badge(a), []);
});
