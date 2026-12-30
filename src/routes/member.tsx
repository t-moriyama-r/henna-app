import { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { sessionUser, stageOf } from '../core/auth.ts';
import { ageOf, cleanJpeg, count, dayLabel, jstDay, pick, timeLabel } from '../core/util.ts';
import { AGE_REJECT, config, DAY, DOC_TYPES, GENDERS, LIMITS, OPEN_AREAS, OTHER_AREAS, OUTSIDE, REPORT, SEEKING } from '../core/config.ts';
import { all, dropFiles, dropped, kept, one, putFile, rateLimit, readFile, run, st, tellOperator, willDropOf } from '../core/db.ts';
import type { AppEnv, C, Deps, User } from '../core/deps.ts';
import { checkMessage, checkProfile } from '../core/moderation.ts';
import { anyCard, CARD, FROM, keepApart, nextCard, points, target as targetOf, visibleCard, VISIBLE, type Card } from '../core/people.ts';
import { end, endedMatch, endedMatches, KEEP_MS, leave, like, markRead, matchFor, matchWith, messages, myMatches, send, unread, type Match, type Msg } from '../talk/match.ts';
import { block, report } from '../talk/safety.ts';
import { Empty, Face, Flash, Head, Icon, LinkRow, Options, Page, PersonName, Prog, Tabs, Weird } from '../views/ui.tsx';

export const member = new Hono<AppEnv>();
const go = (c: C, to: string) => c.redirect(to, 303);
const text = (v: unknown, max: number) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const gone = (c: C, title = '見つかりません', body = '表示できない相手か、表示できる期間が過ぎています。') => c.html(<Page title={title}><Head title={title} back="/talk" /><main class="pad"><Empty title={title}><p>{body}</p><a class="btn line" href="/talk">チャットの一覧へ</a></Empty></main></Page>, 404);
member.use('*', async (c, next) => {
  const u = await sessionUser(c.get('deps'), c.get('deps').session.read(c));
  if (!u) return go(c, '/login');
  c.set('user', u);
  const stage = stageOf(u), path = c.req.path;
  // 止まっている間は、お知らせと退会だけ。年齢の確認が済むまでは、登録の続きと退会だけを使える
  if (stage === 'notice' ? !/^\/(home|logout|notice$|me\/leave$)/.test(path) : stage !== 'ready' && !/^\/(home|logout|start\/|me\/leave$)/.test(path)) return go(c, '/home');
  return next();
});
const HOME = { notice: '/notice', basic: '/start/basic', profile: '/start/profile', age: '/start/age', waiting: '/start/status', ready: '/search' } as const;
member.get('/home', (c) => go(c, HOME[stageOf(c.get('user'))]));
member.post('/logout', async (c) => { const d = c.get('deps'); await run(d, 'DELETE FROM sessions WHERE token_hash=?', await d.keys.hash('session', d.session.read(c)!)); d.session.clear(c); return go(c, '/'); });
async function badges(d: Deps, u: User) {
  const likes = (await one<{ n: number }>(d, `SELECT COUNT(*) AS n ${FROM} JOIN likes k ON k.from_id=u.id AND k.to_id=?1 WHERE ${VISIBLE} AND k.created_at>?2 AND NOT EXISTS (SELECT 1 FROM passes x WHERE x.from_id=?1 AND x.to_id=u.id)`, u.id, u.likes_seen_at))!.n;
  return { likes, talk: await unread(d, u.id) };
}

// ---- 運営からの警告 ----
member.get('/notice', (c) => {
  const u = c.get('user'); if (stageOf(u) !== 'notice') return go(c, '/home');
  const till = u.status === 'paused' ? u.paused_until! : null;
  return c.html(<Page title="運営からのお知らせ"><Head title="運営からのお知らせ" /><main class="pad"><p class="flash bad"><strong>{till ? '利用を止めています' : '警告を受けています'}</strong></p>
    <p>ほかの会員への迷惑行為を確認したため、{LIMITS.pauseDays}日間の停止にしました。もう一度確認したときは、退会の手続きをします。</p>
    <p>相手が断ったあとも続けることは、冗談のつもりでも迷惑行為になります。</p>
    {till ? <><dl class="facts"><dt>停止が終わる日時</dt><dd>{dayLabel(till)} {timeLabel(till)}</dd></dl><form method="post" action="/logout"><button class="btn line wide">ログアウト</button></form></> : <form method="post" action="/notice"><button class="btn wide">読みました。利用を再開する</button></form>}
    <a class="later" href="/me/leave">退会する</a></main></Page>);
});
member.post('/notice', async (c) => { await run(c.get('deps'), "UPDATE users SET warned=0 WHERE id=? AND status='active'", c.get('user').id); return go(c, '/home'); });

// ---- 登録 ----
const Quit = () => <div class="quit"><form method="post" action="/logout"><button class="linkbtn">ログアウト</button></form><a href="/me/leave">登録をやめて退会する</a></div>;
const WRONG_YEAR = AGE_REJECT[4];
const Pills = ({ name, legend, all, value }: { name: string; legend: string; all: readonly string[]; value?: string }) => <fieldset><legend>{legend}</legend><div class="pills">{all.map((x) => <label><input type="radio" name={name} value={x} checked={x === value} required /><span>{x}</span></label>)}</div></fieldset>;
const codeOf = <T extends string>(all: Record<string, T>, v: unknown): T | null => (typeof v === 'string' && Object.hasOwn(all, v) ? all[v]! : null);
const Basic = (c: C, error?: string) => c.html(<Page title="基本の情報"><Head title="基本の情報" /><main class="pad"><Prog on={0} /><Flash text={error} bad />
  <form class="form" method="post" action="/start/basic">
    <Pills name="gender" legend="性別" all={Object.keys(GENDERS)} /><Pills name="seeking" legend="出会いたい相手" all={Object.keys(SEEKING)} />
    <label for="birth_year">生まれた年(西暦)</label><input id="birth_year" name="birth_year" inputmode="numeric" pattern="\d{4}" maxlength={4} required />
    <label for="area">住んでいる地域</label><Options name="area" all={[...OPEN_AREAS, OUTSIDE]} /><p class="note">会いやすいように、いまは首都圏だけで始めています。</p>
    <label class="agree"><input type="checkbox" name="single" value="1" required /><span>独身です。</span></label>
    <label class="agree"><input type="checkbox" name="adult" value="1" required /><span>18歳以上です。</span></label>
    <label class="agree"><input type="checkbox" name="terms" value="1" required /><span><a href="/terms">利用規約</a>と<a href="/privacy">プライバシーポリシー</a>に同意します。</span></label>
    <label class="agree"><input type="checkbox" name="keep" value="1" required /><span>終わった会話を、通報に備えて{LIMITS.keepDays}日残すことに同意します。</span></label>
    <button class="btn wide">次へ</button></form><Quit /></main></Page>, error ? 400 : 200);
member.get('/start/basic', (c) => (stageOf(c.get('user')) === 'basic' ? Basic(c) : go(c, '/home')));
member.post('/start/basic', async (c) => {
  const d = c.get('deps'), u = c.get('user'), f = await c.req.parseBody(); if (stageOf(u) !== 'basic') return go(c, '/home');
  const g = codeOf(GENDERS, f.gender), s = codeOf(SEEKING, f.seeking), y = Number(f.birth_year), age = ageOf(y, d.now());
  if (f.area === OUTSIDE) return go(c, '/start/outside');
  if (!g || !s || !Number.isInteger(y) || !pick(OPEN_AREAS, f.area)) return Basic(c, '入力していないところがあります。');
  if (age < 18) return Basic(c, '18歳未満の方はこのサイトを利用できません。');
  if (age > 100) return Basic(c, '生まれた年を確かめてください。');
  if (f.single !== '1' || f.adult !== '1' || f.terms !== '1' || f.keep !== '1') return Basic(c, '4つの確認にチェックを入れてください。');
  await run(d, 'UPDATE users SET gender=?, seeking=?, birth_year=?, area=?, agreed_at=? WHERE id=? AND gender IS NULL', g, s, y, String(f.area), d.now(), u.id);
  await run(d, 'DELETE FROM waitlist WHERE email_hash=?', u.email_hash); // 登録できたので、知らせる必要がなくなった
  return go(c, '/home');
});
member.get('/start/outside', (c) => (stageOf(c.get('user')) !== 'basic' ? go(c, '/home') : c.html(<Page title="首都圏から始めています"><Head title="首都圏から始めています" back="/start/basic" /><main class="pad">
  <p>マッチしても会いに行けないことを減らすため、いまは{OPEN_AREAS.join('、')}だけで登録できます。</p>
  <form class="form" method="post" action="/start/outside"><label for="area">住んでいる地域</label><Options name="area" all={OTHER_AREAS} /><p class="note">開いたときに1回だけメールで知らせます。地域とメールアドレスだけを残し、いまの登録は消します。</p><button class="btn wide">開いたら知らせてもらう</button></form></main></Page>)));
member.post('/start/outside', async (c) => {
  const d = c.get('deps'), u = c.get('user'), area = pick(OTHER_AREAS, (await c.req.parseBody()).area); if (stageOf(u) !== 'basic') return go(c, '/home');
  if (!area) return go(c, '/start/outside');
  const email = await d.keys.open('email:' + u.id, u.email_enc!);
  await d.db.batch([st(d, 'INSERT OR REPLACE INTO waitlist (email_hash,email_enc,area,created_at) VALUES (?,?,?,?)', u.email_hash!, await d.keys.seal('wait:' + u.email_hash, email), area, d.now()), ...keepApart(d, u.person_key, d.now() + LIMITS.personKeyDays * DAY), st(d, 'DELETE FROM users WHERE id=?', u.id)]);
  d.session.clear(c);
  return c.html(<Page title="受け付けました"><Head title="受け付けました" /><main class="pad"><Empty title="受け付けました"><p>{area}で始めるときに、メールで知らせます。</p><a class="btn line" href="/">最初の画面へ</a></Empty></main></Page>);
});
interface Profile { nickname: string; job: string; weird: string[] }
const ProfileFields = ({ v }: { v: Partial<Profile> }) => <>
  <label for="nickname">ニックネーム(10文字まで)</label><input id="nickname" name="nickname" maxlength={10} value={v.nickname ?? ''} required />
  <label for="job">仕事(12文字まで)</label><input id="job" name="job" maxlength={12} value={v.job ?? ''} placeholder="会社員" required />
  <fieldset class="weird"><legend>自分が変だと思うところ</legend>
    {Array.from({ length: LIMITS.weirdCount }, (_, i) => <div data-extra={i ? '1' : undefined}><textarea name="weird" rows={3} data-min={LIMITS.weirdMin} data-max={LIMITS.weirdMax} aria-label={`自分が変だと思うところ ${i + 1}つ目`} placeholder={i ? '' : 'エレベーターに乗ると、ほかの人が降りる階を予想しています。'} required={!i}>{v.weird?.[i] ?? ''}</textarea><p class="ct">{LIMITS.weirdMin}文字以上、{LIMITS.weirdMax}文字まで</p></div>)}
    <p>カフェ巡りとテーマパークは、変わっていません。</p>
    <button type="button" class="btn line wide" data-more hidden>もう1つ書く({LIMITS.weirdCount}つまで)</button>
    <p class="note">会員全員が読めます。病気、住所、勤務先は書かないでください。</p></fieldset></>;
const plain = (s: string) => s.normalize('NFKC').replace(/[\s\p{Cf}\p{P}\p{S}\u115f\u1160\u3164]/gu, '');
async function saveProfile(c: C): Promise<{ error: string; v: Profile } | null> {
  const f = await c.req.parseBody({ all: true }), v = { nickname: text(f.nickname, 10), job: text(f.job, 12), weird: [f.weird].flat().map((x) => text(x, 1000).replace(/\s+/g, ' ')).filter(Boolean).slice(0, LIMITS.weirdCount) };
  if (!v.nickname || !v.job) return { error: '入力していないところがあります。', v };
  if (!plain(v.nickname)) return { error: 'ニックネームには、文字か数字を入れてください。', v };
  if (/運営|事務局|管理人|(?<!非)公式(?!戦)/.test(plain(v.nickname)) || /^(?:運営|事務局|公式)/.test(plain(v.job)) || plain(v.nickname) === config.serviceName) return { error: '運営とまちがえられるニックネームと仕事の名前は使えません。', v };
  // 中身が変わっているかは見ない。長さだけを確かめる
  if (!v.weird.length) return { error: '「自分が変だと思うところ」を1つ以上書いてください。', v };
  if (v.weird.some((x) => count(x) < LIMITS.weirdMin || count(x) > LIMITS.weirdMax)) return { error: `「自分が変だと思うところ」は、1つにつき${LIMITS.weirdMin}文字以上、${LIMITS.weirdMax}文字までで書いてください。`, v };
  const error = checkProfile([v.nickname, v.job, ...v.weird].join('\n')); if (error) return { error, v };
  await run(c.get('deps'), 'INSERT INTO profiles (user_id,nickname,job,weird) VALUES (?1,?2,?3,?4) ON CONFLICT(user_id) DO UPDATE SET nickname=?2, job=?3, weird=?4', c.get('user').id, v.nickname, v.job, JSON.stringify(v.weird));
  return null;
}
const StartProfile = (c: C, v: Partial<Profile>, error?: string) => c.html(<Page title="プロフィール"><Head title="プロフィール" /><main class="pad"><Prog on={1} /><Flash text={error} bad /><form class="form" method="post" action="/start/profile"><ProfileFields v={v} /><button class="btn wide">次へ</button></form><Quit /></main></Page>, error ? 400 : 200);
member.get('/start/profile', (c) => (stageOf(c.get('user')) === 'profile' ? StartProfile(c, {}) : go(c, '/home')));
member.post('/start/profile', async (c) => { if (stageOf(c.get('user')) !== 'profile') return go(c, '/home'); const r = await saveProfile(c); return r ? StartProfile(c, r.v, r.error) : go(c, '/home'); });
member.get('/start/age', async (c) => {
  if (stageOf(c.get('user')) !== 'age') return go(c, '/home');
  const last = await one<{ status: string; reason: string | null; told: string | null }>(c.get('deps'), 'SELECT status,reason,(SELECT reason FROM age_checks WHERE user_id=?1 AND reason IS NOT NULL ORDER BY submitted_at DESC LIMIT 1) AS told FROM age_checks WHERE user_id=?1 ORDER BY submitted_at DESC LIMIT 1', c.get('user').id);
  return c.html(<Page title="年齢確認"><Head title="年齢確認" /><main class="pad"><Prog on={2} />
    <Flash text={last?.status === 'rejected' ? `確認できませんでした。${last.reason}。もう一度送ってください。` : last?.status === 'expired' ? '時間内に確認できませんでした。もう一度送ってください。' : null} bad />
    <p>18歳以上であることを、運営が書類の画像で確かめます。</p>
    <div class="docguide"><div><h3>見えるようにする</h3><ul><li>生年月日</li><li>書類の名前</li><li>発行元</li></ul></div><div><h3>黒く塗る</h3><ul><li>氏名、住所</li><li>顔写真</li><li>番号</li></ul></div></div>
    <form class="form" data-mask="/start/age">{last?.told === WRONG_YEAR ? <><label for="birth_year">生まれた年(西暦)</label><input id="birth_year" name="birth_year" inputmode="numeric" pattern="\d{4}" maxlength={4} value={String(c.get('user').birth_year)} required /><p class="note">まちがえて登録していたら、ここで直してください。</p></> : null}<label for="doc_type">書類の種類</label><Options name="doc_type" all={DOC_TYPES} />
      <label class="btn line filebtn" for="doc_file"><Icon n="camera" />画像を選ぶ<input type="file" id="doc_file" name="doc_file" accept="image/jpeg,image/png,image/webp" /></label>
      <div class="maskbox" hidden><p class="note">隠すところを指でなぞると、黒く塗れます。塗る前の画像は送りません。</p><canvas></canvas><button type="button" class="btn line small" data-undo>1つ戻す</button></div>
      <p class="flash bad" data-error hidden></p><button class="btn wide" disabled>この画像を送る</button></form>
    <p class="note">画像は確かめたらすぐに消します。長くても72時間で消します。</p><Quit /></main></Page>);
});
member.post('/start/age', async (c) => {
  const d = c.get('deps'), u = c.get('user'), f = await c.req.parseBody(), type = pick(DOC_TYPES, f.doc_type), img = f.image; const no = (error: string) => c.json({ error }, 400);
  if (stageOf(u) !== 'age') return c.json({ to: '/home' });
  if (!type) return no('書類の種類を選んでください。'); if (!(img instanceof File)) return no('画像を選んでください。');
  if (!(await rateLimit(d, 'age:' + u.id, 5, 86_400_000))) return no('今日はこれ以上送れません。明日お試しください。');
  const b = cleanJpeg(new Uint8Array(await img.arrayBuffer()), LIMITS.ageImageBytes); if (typeof b === 'string') return no(b);
  if (f.birth_year !== undefined) { // 直せるのは、年が違うと言われたあとだけ
    const y = Number(f.birth_year), age = ageOf(y, d.now()), last = await one<{ reason: string | null }>(d, 'SELECT reason FROM age_checks WHERE user_id=? AND reason IS NOT NULL ORDER BY submitted_at DESC LIMIT 1', u.id);
    if (!Number.isInteger(y) || age > 100) return no('生まれた年を確かめてください。'); if (age < 18) return no('18歳未満の方はこのサイトを利用できません。');
    if (last?.reason === WRONG_YEAR) await run(d, "UPDATE users SET birth_year=? WHERE id=? AND age_status IN ('none','rejected')", y, u.id);
  }
  const ok = await putFile(d, 'age', b, LIMITS.ageImageHours * 3600, async (key) => { const r = await d.db.batch([st(d, "INSERT INTO age_checks (id,user_id,doc_type,file_key,submitted_at) SELECT ?2,id,?3,?4,?5 FROM users WHERE id=?1 AND status='active'", u.id, key.slice(4), type, key, d.now()), st(d, "UPDATE users SET age_status='pending', seen_at=?2 WHERE id=?1 AND status='active'", u.id, d.now()), kept(d, key)]); return r[0]!.meta.changes === 1; });
  if (ok && (await rateLimit(d, 'tell:age', 1, 3_600_000))) await tellOperator(d, '年齢確認の画像が届きました。72時間以内に、運営の画面で確かめてください。');
  return ok ? c.json({ to: '/home' }) : no('送れませんでした。もう一度お試しください。');
});
member.get('/start/status', (c) => (stageOf(c.get('user')) !== 'waiting' ? go(c, '/home') : c.html(<Page title="確認中"><Head title="確認中" /><main class="pad"><Empty title="年齢を確認しています"><p>終わったらメールで知らせます。確認が済むまで、ほかの人は表示されません。</p></Empty><form method="post" action="/logout"><button class="btn line wide">ログアウト</button></form><a class="later" href="/me/leave">退会する</a></main></Page>)));

// ---- さがす、いいね ----
const PersonCard = ({ c, now }: { c: Card; now: number }) => <a class="person" href={`/u/${c.id}`}><div class="card"><Face id={c.id} name={c.nickname} photo={c.photo} />{c.likes_me ? <em class="liked">いいねが届いています</em> : null}<div class="nm"><PersonName c={c} now={now} /></div></div><Weird c={c} /></a>;
const Act = ({ id, from }: { id: string; from: string }) => <div class="act"><form method="post" action={`/u/${id}/pass`}><input type="hidden" name="from" value={from} /><button class="round" aria-label="見送る"><Icon n="x" /></button></form><form method="post" action={`/u/${id}/like`}><input type="hidden" name="from" value={from} /><button class="round y" aria-label="いいねを送る"><Icon n="heart" fill /></button></form></div>;
const OVER = `今日のいいねは${LIMITS.likesPerDay}人までです。日付が変わると、また送れます。`;
member.get('/search', async (c) => {
  const d = c.get('deps'), u = c.get('user'), p = await nextCard(d, u.id), passed = p ? 0 : (await one<{ n: number }>(d, `SELECT COUNT(*) AS n ${FROM} JOIN passes x ON x.from_id=?1 AND x.to_id=u.id WHERE ${VISIBLE}`, u.id))!.n;
  return c.html(<Page title="さがす" cls="tabbed"><Head title={config.serviceName} right={<a class="iconbtn" href="/search/filter" aria-label="さがす条件"><Icon n="filter" /></a>} />
    <main class="find">{c.req.query('e') ? <Flash text={OVER} bad /> : c.req.query('blocked') ? <Flash text="ブロックしました。お互いに表示されません。" /> : null}
      {p ? <><PersonCard c={p} now={d.now()} /><Act id={p.id} from="/search" /></> : <Empty title="いまは、これで全員です"><p>新しい人が登録すると、ここに出ます。一度マッチした相手は出ません。</p>{passed ? <form method="post" action="/search/again"><button class="btn line">見送った人をもう一度見る</button></form> : null}<a class="btn line" href="/search/filter">さがす条件を変える</a></Empty>}</main>
    <Tabs on="/search" {...await badges(d, u)} /></Page>);
});
const seekingName = (u: User) => Object.entries(SEEKING).find(([, v]) => v === u.seeking)?.[0];
const Filter = (c: C, error?: string) => { const u = c.get('user'); return c.html(<Page title="さがす条件"><Head title="さがす条件" back="/search" /><main class="pad"><Flash text={error} bad /><form class="form" method="post" action="/search/filter">
  <Pills name="seeking" legend="出会いたい相手" all={Object.keys(SEEKING)} value={seekingName(u)} /><p class="note">お互いの条件が合う人だけが、お互いに表示されます。</p>
  <fieldset><legend>年齢</legend><div class="range"><input name="min" inputmode="numeric" pattern="\d{2,3}" maxlength={3} value={String(u.want_min)} aria-label="何歳から" required /><span>歳から</span><input name="max" inputmode="numeric" pattern="\d{2,3}" maxlength={3} value={String(u.want_max)} aria-label="何歳まで" required /><span>歳まで</span></div></fieldset>
  <button class="btn wide">この条件でさがす</button></form></main></Page>, error ? 400 : 200); };
member.get('/search/filter', (c) => Filter(c));
member.post('/search/filter', async (c) => {
  const f = await c.req.parseBody(), s = codeOf(SEEKING, f.seeking), min = Number(f.min), max = Number(f.max);
  if (!s || !Number.isInteger(min) || !Number.isInteger(max) || min < 18 || max > 100 || min > max) return Filter(c, '年齢は18歳から100歳までの間で、小さい方を先に入れてください。');
  await run(c.get('deps'), 'UPDATE users SET seeking=?, want_min=?, want_max=? WHERE id=?', s, min, max, c.get('user').id); return go(c, '/search');
});
member.post('/search/again', async (c) => { await run(c.get('deps'), 'DELETE FROM passes WHERE from_id=?', c.get('user').id); return go(c, '/search'); });
// ---- 相手のページ ----
const Person = (c: C, p: Card, o: { back: string; menu: string; like?: string }) => c.html(<Page title={p.nickname}><Head title={`${p.nickname} ${ageOf(p.birth_year, c.get('deps').now())}`} back={o.back} right={<a class="iconbtn" href={o.menu} aria-label="ブロック、通報"><Icon n="dots" /></a>} />
  <main class="prof"><div class="pic"><Face id={p.id} name={p.nickname} photo={p.photo} /></div><div class="pad"><h2>自分が変だと思うところ</h2><ul class="points">{points(p.weird).map((x) => <li>{x}</li>)}</ul><dl class="facts"><dt>住まい</dt><dd>{p.area}</dd><dt>仕事</dt><dd>{p.job}</dd></dl></div></main>
  {o.like ? <form class="foot2" method="post" action={o.like}><input type="hidden" name="from" value={o.back} /><button class="btn wide" disabled={!!p.liked}>{p.liked ? 'いいねを送りました' : 'いいね'}</button></form> : null}</Page>);
member.get('/u/:id', async (c) => { const p = await visibleCard(c.get('deps'), c.get('user').id, c.req.param('id')); return p ? Person(c, p, { back: p.likes_me ? '/likes' : '/search', menu: `/u/${p.id}/menu`, like: `/u/${p.id}/like` }) : hidden(c); });
/** 見えない相手。退会、停止、条件の変更、ブロックのどれでも同じ画面にする。読んでいる途中で見えなくなっても、ブロックはできる */
const hidden = (c: C) => c.html(<Page title="見つかりません"><Head title="見つかりません" back="/search" /><main class="pad"><Empty title="表示できない相手です"><a class="btn line" href="/search">さがす画面へ</a><form method="post" action={`/u/${encodeURIComponent(c.req.param('id')!)}/block`}><button class="linkbtn">この相手をブロックしておく</button></form></Empty></main></Page>, 404);
/** 下から出る、困ったときのメニュー。会話を終える、ブロックする、通報する */
const Sheet = ({ back, rows }: { back: string; rows: Child[] }) => <div class="shade"><div class="sheet" role="dialog" aria-label="困ったとき">{rows}<a class="cancel" href={back}>やめる</a></div></div>;
const SheetForm = ({ action, ask, title, note }: { action: string; ask: string; title: string; note: string }) => <form method="post" action={action} data-confirm={ask}><button class="rowbtn"><b>{title}</b><span>{note}</span></button></form>;
const BlockRow = ({ action, name }: { action: string; name: string }) => <SheetForm action={action} ask={`${name}さんをブロックしますか。お互いに表示されなくなり、元に戻せません。`} title="ブロックする" note="相手には伝わりません" />;
const ReportRow = ({ href, note }: { href: string; note: string }) => <a class="rowbtn" href={href}><b class="bad">通報する</b><span>{note}</span></a>;
member.get('/u/:id/menu', async (c) => {
  const p = await visibleCard(c.get('deps'), c.get('user').id, c.req.param('id')); if (!p) return hidden(c);
  return c.html(<Page title={p.nickname} cls="sheetpage"><Head title={p.nickname} back={`/u/${p.id}`} /><main class="prof"><div class="pic"><Face id={p.id} name={p.nickname} photo={p.photo} /></div></main>
    <Sheet back={`/u/${p.id}`} rows={[<BlockRow action={`/u/${p.id}/block`} name={p.nickname} />, <ReportRow href={`/u/${p.id}/report`} note="プロフィールや写真のことを運営に送ります" />]} /></Page>);
});
member.post('/u/:id/block', async (c) => { const d = c.get('deps'), u = c.get('user'), p = await targetOf(d, u.id, c.req.param('id')); if (p) await block(d, u.id, p.id); return go(c, '/search?blocked=1'); });
const from = (v: unknown) => (v === '/likes' ? '/likes' : '/search');
member.post('/u/:id/like', async (c) => {
  const d = c.get('deps'), u = c.get('user'), p = await visibleCard(d, u.id, c.req.param('id')), to = from((await c.req.parseBody()).from); if (!p) return go(c, to);
  const r = await like(d, u, p); if ('error' in r) return go(c, '/search?e=1');
  return go(c, r.matchId ? `/talk/${r.matchId}/new-match` : to);
});
member.post('/u/:id/pass', async (c) => {
  const d = c.get('deps'), u = c.get('user'), p = await visibleCard(d, u.id, c.req.param('id'));
  if (p) await run(d, 'INSERT OR IGNORE INTO passes (from_id,to_id) VALUES (?,?)', u.id, p.id);
  return go(c, from((await c.req.parseBody()).from));
});
member.get('/likes', async (c) => {
  const d = c.get('deps'), u = c.get('user');
  const list = await all<Card>(d, `SELECT ${CARD} ${FROM} JOIN likes k ON k.from_id=u.id AND k.to_id=?1 WHERE ${VISIBLE} AND NOT EXISTS (SELECT 1 FROM passes x WHERE x.from_id=?1 AND x.to_id=u.id) ORDER BY k.created_at DESC LIMIT 50`, u.id);
  await run(d, 'UPDATE users SET likes_seen_at=? WHERE id=?', d.now(), u.id);
  return c.html(<Page title="いいね" cls="tabbed"><Head title="届いたいいね" /><main>{list.length ? <ul class="likes">{list.map((p) => <li><PersonCard c={p} now={d.now()} /><Act id={p.id} from="/likes" /></li>)}</ul> : <Empty title="届いたいいねはありません"><p>「さがす」でいいねを送って、待ってみてください。</p></Empty>}</main>
    <Tabs on="/likes" likes={0} talk={await unread(d, u.id)} /></Page>);
});
member.get('/photo/:id', async (c) => {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id');
  const ok = id === u.id || (await visibleCard(d, u.id, id)) || (await matchWith(d, u.id, id));
  const f = ok ? await one<{ file_key: string }>(d, `SELECT file_key FROM photos WHERE user_id=?1${id === u.id ? '' : " AND status='approved'"}`, id) : null, b = f && (await readFile(d, f.file_key));
  return b ? c.body(b, 200, { 'Content-Type': 'image/jpeg' }) : c.notFound();
});

// ---- チャット ----
member.get('/talk', async (c) => {
  const d = c.get('deps'), u = c.get('user'), list = await myMatches(d, u.id);
  const last = new Map((await all<{ match_id: string; body_enc: string }>(d, `SELECT x.match_id, x.body_enc FROM messages x JOIN matches m ON m.id=x.match_id WHERE (m.a_id=?1 OR m.b_id=?1) AND m.ended_at IS NULL AND x.seq=(SELECT MAX(seq) FROM messages y WHERE y.match_id=x.match_id)`, u.id)).map((r) => [r.match_id, r.body_enc]));
  const Row = async (m: Match) => { const body = last.get(m.id), isNew = m.last_sender !== null && m.last_sender !== u.id && m.last_at > m.read_at;
    return <li><a href={`/talk/${m.id}`} class={isNew ? 'unread' : ''}><span class="ava"><Face id={m.other} name={m.name} photo={m.photo} /></span><span class="tx"><b>{m.name}</b><span>{body ? await d.keys.open('msg:' + m.id, body) : 'マッチしました'}</span></span><em>{jstDay(m.last_at) === jstDay(d.now()) ? timeLabel(m.last_at) : dayLabel(m.last_at)}</em></a></li>; };
  return c.html(<Page title="チャット" cls="tabbed"><Head title="チャット" /><main>{c.req.query('ended') ? <Flash text="会話を終えました。同じ相手はもう表示されません。" /> : null}
    {list.length ? <ul class="talks">{await Promise.all(list.map(Row))}</ul> : <Empty title="まだ会話はありません"><p>お互いにいいねを送ると、ここに出ます。</p></Empty>}
    <LinkRow href="/ended" label="終わった会話" note={`${LIMITS.keepDays}日以内なら通報できます`} /></main>
    <Tabs on="/talk" likes={(await badges(d, u)).likes} talk={0} /></Page>);
});
member.get('/talk/:id/new-match', async (c) => {
  const d = c.get('deps'), u = c.get('user'), m = await matchFor(d, u.id, c.req.param('id')); if (!m) return go(c, '/talk');
  const mine = (await one<{ photo: number; weird: string }>(d, 'SELECT p.weird, EXISTS (SELECT 1 FROM photos f WHERE f.user_id=p.user_id) AS photo FROM profiles p WHERE p.user_id=?', u.id))!;
  return c.html(<Page title="マッチしました" cls="matched"><main><h1>マッチしました</h1><div class="two"><Face id={u.id} name={u.nickname!} photo={mine.photo} /><Face id={m.other} name={m.name} photo={m.photo} /></div>
    <ul class="both"><li><small>あなた</small>{points(mine.weird)[0]}</li><li><small>{m.name}さん</small>{points(m.weird)[0]}</li></ul><a class="btn wide" href={`/talk/${m.id}`}>メッセージを送る</a><a class="later" href="/search">あとで</a></main></Page>);
});
/** チャットの一番上に出しておく、相手の変だと思うところ。2つ目からは押すと開く */
const Pin = ({ m }: { m: Match }) => { const w = points(m.weird), top = <><small>{m.name}さんが自分を変だと思うところ</small>{w[0]}</>; return w.length > 1 ? <details class="pin"><summary>{top}<em>ほかに{w.length - 1}つ</em></summary>{w.slice(1).map((x) => <p>{x}</p>)}</details> : <div class="pin">{top}</div>; };
const MsgItem = ({ m }: { m: Msg }) => <li class={m.mine ? 'mine' : ''} data-seq={m.seq}><p>{m.text}</p><time>{timeLabel(m.at)}</time></li>;
/** 日付の区切りを混ぜる */
function lines(ms: Msg[], day = '') {
  const out = []; for (const m of ms) { const k = jstDay(m.at); if (k !== day) out.push(<li class="day" data-day={k}>{dayLabel(m.at)}</li>); day = k; out.push(<MsgItem m={m} />); } return out;
}
/** 続いていない会話を開いたとき。どちらが、どうして終えたかは言わない */
const closed = async (c: C, body = '') => ((await endedMatch(c.get('deps'), c.get('user').id, c.req.param('id')!)) ? gone(c, 'この会話は終わりました', body || `同じ相手はもう表示されません。困ったことがあれば、終わってから${LIMITS.keepDays}日以内に「終わった会話」から通報できます。`) : gone(c));
async function Room(c: C, error?: string, draft = '') {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id')!, m = await matchFor(d, u.id, id); if (!m) return closed(c);
  const before = Number(c.req.query('before')) || undefined, ms = await messages(d, u.id, id, undefined, before);
  if (!before) await markRead(d, u.id, id, ms.at(-1)?.at ?? m.last_at);
  return c.html(<Page title={m.name} cls="room"><Head title={<a href={`/talk/${id}/profile`}>{m.name}</a>} back="/talk" right={<a class="iconbtn" href={`/talk/${id}/menu`} aria-label="困ったとき"><Icon n="dots" /></a>} /><Pin m={m} />
    <main>{ms.length === LIMITS.messagesPerPage ? <a class="older" href={`/talk/${id}?before=${ms[0]!.seq}`}>前のメッセージ</a> : null}<ul class="msgs" data-chat={`/talk/${id}/new`}>{lines(ms)}</ul>{ms.length || before ? null : <p class="first">まだメッセージはありません。上の「変だと思うところ」について聞いてみませんか。</p>}</main>
    <form class="composer" method="post" action={`/talk/${id}`}><Flash text={error} bad /><textarea name="body" rows={1} maxlength={LIMITS.messageLength} placeholder="メッセージを書く" aria-label="メッセージ" required>{draft}</textarea><button class="sendbtn" aria-label="送る"><Icon n="send" fill /></button></form></Page>, error ? 400 : 200);
}
member.get('/talk/:id', (c) => Room(c));
member.get('/talk/:id/profile', async (c) => { const d = c.get('deps'), u = c.get('user'), m = await matchFor(d, u.id, c.req.param('id')), p = m && (await anyCard(d, u.id, m.other)); return p ? Person(c, p, { back: `/talk/${m.id}`, menu: `/talk/${m.id}/menu` }) : closed(c); });
member.get('/talk/:id/new', async (c) => {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id'); if (!(await matchFor(d, u.id, id))) return c.body(null, 410);
  const ms = await messages(d, u.id, id, Number(c.req.query('after')) || 0); if (!ms.length) return c.body(null, 204);
  await markRead(d, u.id, id, ms.at(-1)!.at); return c.html(<>{lines(ms, c.req.query('day'))}</>);
});
member.post('/talk/:id', async (c) => {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id'), body = text((await c.req.parseBody()).body, LIMITS.messageLength); if (!body) return go(c, `/talk/${id}`);
  const bad = checkMessage(body); if (bad) return Room(c, bad, body);
  if (!(await rateLimit(d, 'msg:' + u.id, 30, 60_000))) return Room(c, '続けて送りすぎています。少し待ってください。', body);
  return (await send(d, u.id, id, body)) ? go(c, `/talk/${id}`) : closed(c, 'メッセージは送られていません。');
});
member.get('/talk/:id/menu', async (c) => {
  const d = c.get('deps'), u = c.get('user'), m = await matchFor(d, u.id, c.req.param('id')); if (!m) return closed(c);
  return c.html(<Page title={m.name} cls="room sheetpage"><Head title={m.name} back={`/talk/${m.id}`} /><Pin m={m} /><main><ul class="msgs">{lines(await messages(d, u.id, m.id, undefined, undefined, 5))}</ul></main>
    <Sheet back={`/talk/${m.id}`} rows={[<SheetForm action={`/talk/${m.id}/end`} ask={`${m.name}さんとの会話を終えますか。もう話せなくなり、お互いに表示されません。元に戻せません。`} title="会話を終える" note="もめる前に、すぐ離れられます" />, <BlockRow action={`/talk/${m.id}/block`} name={m.name} />, <ReportRow href={`/report/${m.id}`} note="見せる会話を選んで運営に送ります" />]} /></Page>);
});
member.post('/talk/:id/end', async (c) => { await end(c.get('deps'), c.get('user').id, c.req.param('id')); return go(c, '/talk?ended=1'); });
member.post('/talk/:id/block', async (c) => { const d = c.get('deps'), u = c.get('user'), m = await matchFor(d, u.id, c.req.param('id')); if (m) await block(d, u.id, m.other); return go(c, '/talk?ended=1'); });

// ---- 終わった会話と通報 ----
member.get('/ended', async (c) => {
  const d = c.get('deps'), now = d.now(), list = await endedMatches(d, c.get('user').id);
  return c.html(<Page title="終わった会話"><Head title="終わった会話" back="/talk" /><main class="pad"><p class="note">もう話せません。困ったことがあれば、終わってから{LIMITS.keepDays}日以内に通報できます。</p>
    {list.length ? <ul class="plain">{list.map((m) => <li><div><b>{m.name}</b><small>{dayLabel(m.ended)}に終了。通報はあと{Math.ceil((m.ended + KEEP_MS - now) / DAY)}日</small></div><a class="btn line small" href={`/report/${m.id}`}>通報</a></li>)}</ul> : <Empty title="終わった会話はありません" />}</main></Page>);
});
interface RP { action: string; name: string; ended: boolean; back: string; talk: Msg[] | null; more: number; shown: number; f: { cat: string; detail: string; block: boolean; msg: Set<string> } }
const ReportForm = (c: C, p: RP, error?: string) => c.html(<Page title="通報"><Head title="通報" back={p.back} /><main class="pad"><Flash text={error} bad />
  <form class="form" method="post" action={p.action}><p>{p.name}さんのことを運営に送ります。だれが通報したかは、相手に伝えません。</p><label for="category">理由</label><Options name="category" all={REPORT} value={p.f.cat} />
    {p.talk ? <fieldset><legend>見せる会話を選ぶ</legend><input type="hidden" name="shown" value={String(p.shown)} /><p class="note">運営は、選んだメッセージだけを読めます。前後の流れが分かるように選ぶと、確かめやすくなります。</p>
      {p.talk.length ? <>{p.more ? <button class="linkbtn" name="more" value={String(p.more)} formnovalidate>もっと前の会話も出す</button> : null}<ul class="pickmsgs">{p.talk.map((m) => <li class={m.mine ? 'mine' : ''}><label><input type="checkbox" name="msg" value={String(m.seq)} checked={p.f.msg.has(String(m.seq))} /><span><small>{m.mine ? 'あなた' : p.name} {dayLabel(m.at)} {timeLabel(m.at)}</small>{m.text}</span></label></li>)}</ul></> : <p class="box">まだ会話はありません。</p>}</fieldset> : null}
    <label for="detail">くわしい内容(500文字まで、なくてもよい)</label><textarea id="detail" name="detail" rows={4} maxlength={500}>{p.f.detail}</textarea>
    {p.ended ? null : <label class="agree"><input type="checkbox" name="block" value="1" checked={p.f.block} /><span>この相手をブロックする。お互いに表示されなくなります。</span></label>}
    <button class="btn wide danger">運営に送る</button></form>
  <p class="note">いま危険を感じているときは、先に110番に電話してください。</p></main></Page>, error ? 400 : 200);
const Thanks = (c: C, blocked: boolean) => c.html(<Page title="受け付けました"><Head title="受け付けました" /><main class="pad"><Empty title="通報を受け付けました"><p>運営が確かめます。{blocked ? 'この相手はブロックしました。' : ''}</p><a class="btn line" href="/talk">チャットの一覧へ</a></Empty></main></Page>);
/** 書いている間に見えなくなった相手への通報。受け付けるが、名前もいまの様子も見せず、いつも同じ返事をする */
async function unseen(c: C, u: User, id: string) {
  const d = c.get('deps'), f = await c.req.parseBody(), cat = pick(REPORT, f.category); if (!cat || f.more) return hidden(c);
  if (!(await rateLimit(d, 'report:' + u.id, 10, DAY))) return hidden(c);
  const p = await targetOf(d, u.id, id); if (p) { await report(d, u.id, { id: p.id, name: p.nickname }, null, [], cat, text(f.detail, 500)); if (f.block === '1') await block(d, u.id, p.id); }
  return Thanks(c, f.block === '1');
}
async function reportPage(c: C, submit: boolean) {
  const d = c.get('deps'), u = c.get('user'), id = c.req.param('id')!, byMatch = c.req.path.startsWith('/report/');
  const live = byMatch ? await matchFor(d, u.id, id) : null, old = byMatch && !live ? await endedMatch(d, u.id, id) : null, card = byMatch ? null : await visibleCard(d, u.id, id);
  const target = live ?? old; if (!target && !card) return byMatch ? gone(c) : submit ? unseen(c, u, id) : hidden(c);
  const who = target ? { id: target.other, name: target.name } : { id: card!.id, name: card!.nickname };
  const f: Record<string, unknown> = submit ? await c.req.parseBody({ all: true }) : {}, cat = pick(REPORT, f.category), msg = [f.msg ?? []].flat().map(String), show = Math.min(3000, Math.max(100, Number(f.more ?? f.shown) || 100));
  const form = async (error?: string) => { const talk = target ? await messages(d, u.id, id, undefined, undefined, show) : null; return ReportForm(c, { action: c.req.path, name: who.name, ended: !!old, back: old ? '/ended' : live ? `/talk/${id}` : `/u/${id}`, talk, more: talk?.length === show ? show + 200 : 0, shown: show, f: { cat: cat ?? '', detail: text(f.detail, 500), block: !submit || f.block === '1', msg: new Set(msg) } }, error); };
  if (!submit || f.more) return form();
  if (!cat) return form('理由を選んでください。');
  if (!(await rateLimit(d, 'report:' + u.id, 10, DAY))) return form('今日はこれ以上通報できません。');
  const ok = await report(d, u.id, who, target ? id : null, target ? msg.map(Number) : [], cat, text(f.detail, 500));
  if (f.block === '1' && !old) await block(d, u.id, who.id);
  return ok ? Thanks(c, f.block === '1' && !old) : form('送れませんでした。もう一度お試しください。');
}
for (const p of ['/report/:id', '/u/:id/report'] as const) { member.get(p, (c) => reportPage(c, false)); member.post(p, (c) => reportPage(c, true)); }

// ---- マイページ ----
const myPhoto = (c: C) => one<{ status: string }>(c.get('deps'), 'SELECT status FROM photos WHERE user_id=?', c.get('user').id);
const PHOTO: Record<string, string> = { pending: '確認中', approved: '公開中', rejected: '公開できませんでした' };
member.get('/me', async (c) => {
  const d = c.get('deps'), u = c.get('user'), ph = await myPhoto(c);
  return c.html(<Page title="マイページ" cls="tabbed"><Head title="マイページ" /><main><div class="mecard"><span class="ava"><Face id={u.id} name={u.nickname!} photo={!!ph} /></span><div><b>{u.nickname} {ageOf(u.birth_year!, d.now())}</b><small>{u.area}</small></div></div>
    <div class="list"><LinkRow href="/me/edit" label="プロフィール" /><LinkRow href="/search/filter" label="さがす条件" /><LinkRow href="/me/photo" label="写真" note={ph ? PHOTO[ph.status] : '未登録'} /><LinkRow href="/ended" label="終わった会話" /></div>
    <div class="list"><LinkRow href="/terms" label="利用規約" /><LinkRow href="/privacy" label="プライバシーポリシー" /><LinkRow href="/me/leave" label="退会" /></div><form class="pad" method="post" action="/logout"><button class="btn line wide">ログアウト</button></form></main>
    <Tabs on="/me" {...await badges(d, u)} /></Page>);
});
async function Edit(c: C, v?: Partial<Profile>, error?: string) {
  const d = c.get('deps'), u = c.get('user'); if (!v) { const p = await one<{ nickname: string; job: string; weird: string }>(d, 'SELECT nickname,job,weird FROM profiles WHERE user_id=?', u.id); v = p ? { ...p, weird: points(p.weird) } : {}; }
  return c.html(<Page title="プロフィール"><Head title="プロフィール" back="/me" /><main class="pad"><Flash text={error} bad /><form class="form" method="post" action="/me/edit"><ProfileFields v={v} /><label for="area">住んでいる地域</label><Options name="area" all={OPEN_AREAS} value={u.area} /><p class="note">年齢は生まれた年から数えます。誕生日の前は1つ多く出ます。</p><button class="btn wide">保存する</button></form></main></Page>, error ? 400 : 200);
}
member.get('/me/edit', (c) => Edit(c));
member.post('/me/edit', async (c) => {
  const area = pick(OPEN_AREAS, (await c.req.parseBody()).area); if (!area) return Edit(c, undefined, '地域を選んでください。'); const r = await saveProfile(c); if (r) return Edit(c, r.v, r.error);
  await run(c.get('deps'), 'UPDATE users SET area=? WHERE id=?', area, c.get('user').id); return go(c, '/me');
});
member.get('/me/photo', async (c) => { const u = c.get('user'), ph = await myPhoto(c); return c.html(<Page title="写真"><Head title="写真" back="/me" /><main class="pad">{ph ? <div class="nowphoto"><Face id={u.id} name={u.nickname!} photo /><p>{PHOTO[ph.status]}</p><form method="post" action="/me/photo/delete" data-confirm="この写真を消しますか。"><button class="btn line small">写真を消す</button></form></div> : null}
  <form class="form" data-photo="/me/photo"><label class="btn line filebtn" for="photo_file"><Icon n="camera" />写真を選ぶ<input type="file" id="photo_file" accept="image/jpeg,image/png,image/webp" /></label><div class="maskbox" hidden><canvas></canvas></div><p class="flash bad" data-error hidden></p><button class="btn wide" disabled>この写真を送る</button></form><p class="note">運営が確かめてから公開します。撮影した場所などの記録は、送る前に取り除きます。</p></main></Page>); });
member.post('/me/photo', async (c) => {
  const d = c.get('deps'), u = c.get('user'), img = (await c.req.parseBody()).image; if (!(img instanceof File)) return c.json({ error: '写真を選んでください。' }, 400);
  if (!(await rateLimit(d, 'photo:' + u.id, 10, 86_400_000))) return c.json({ error: '今日はこれ以上送れません。' }, 400);
  const b = cleanJpeg(new Uint8Array(await img.arrayBuffer()), LIMITS.photoBytes); if (typeof b === 'string') return c.json({ error: b }, 400);
  const ok = await putFile(d, 'photo', b, undefined, async (key) => {
    const r = await d.db.batch([willDropOf(d, u.id, false), st(d, "INSERT INTO photos (user_id,file_key,created_at) SELECT id,?2,?3 FROM users WHERE id=?1 AND status='active' ON CONFLICT(user_id) DO UPDATE SET file_key=?2, status='pending', created_at=?3", u.id, key, d.now()), kept(d, key)]);
    if (r[1]!.meta.changes !== 1) return false; await dropFiles(d, dropped(r[0])); return true;
  });
  return ok ? c.json({ to: '/me/photo' }) : c.json({ error: '送れませんでした。' }, 500);
});
member.post('/me/photo/delete', async (c) => { const d = c.get('deps'), id = c.get('user').id, r = await d.db.batch([willDropOf(d, id, false), st(d, 'DELETE FROM photos WHERE user_id=?', id)]); await dropFiles(d, dropped(r[0])); return go(c, '/me/photo'); });
member.get('/me/leave', (c) => c.html(<Page title="退会"><Head title="退会" back="/home" /><main class="pad"><ul class="notes"><li>すべての会話がすぐに終わります。</li><li>プロフィール、写真、メールアドレスはすぐに消します。</li><li>会話は、通報に備えて{LIMITS.keepDays}日だけ残し、そのあと消します。通報で送られた部分は、対応が終わってから{LIMITS.reportDays}日残します。</li><li>1年以内に同じアドレスで登録し直しても、一度マッチした相手は出ません。</li></ul>
  <form method="post" action="/me/leave" data-confirm="退会しますか。元に戻せません。"><button class="btn wide danger">退会する</button></form></main></Page>));
member.post('/me/leave', async (c) => { const d = c.get('deps'); await leave(d, c.get('user').id); d.session.clear(c); return go(c, '/'); });
