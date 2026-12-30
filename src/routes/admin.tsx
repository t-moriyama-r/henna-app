import { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { sessionUser, stageOf, userById } from '../core/auth.ts';
import { AGE_REJECT, DAY, LIMITS, SEVERE } from '../core/config.ts';
import { all, audit, dropFiles, mail, one, readFile, run, st, willDrop } from '../core/db.ts';
import type { AppEnv, Deps } from '../core/deps.ts';
import { dayLabel, isAdult, pick, timeLabel, validDate } from '../core/util.ts';
import { points } from '../core/people.ts';
import { expel, judge, muchBlocked, strikesOf, type Evidence, type Judge } from '../talk/safety.ts';
import { Empty, Flash, Options, Page } from '../views/ui.tsx';

export const admin = new Hono<AppEnv>();
admin.use('*', async (c, next) => { const who = await c.get('deps').admin(c); if (who) { c.set('admin', who); return next(); }
  // 運営でない人には、ないページと同じ返し方をする
  const d = c.get('deps'), u = await sessionUser(d, d.session.read(c)); return !u ? c.redirect('/login', 303) : stageOf(u) === 'ready' ? c.notFound() : c.redirect('/home', 303); });
const Adm = ({ title, on, children }: { title: string; on: string; children?: Child }) => <Page title={title} wide cls="adm"><header class="admhead"><b>運営</b><nav>{[['/admin', 'はじめ'], ['/admin/age', '年齢確認'], ['/admin/photos', '写真'], ['/admin/reports', '通報'], ['/admin/blocks', 'ブロック']].map(([h, t]) => <a href={h} class={h === on ? 'on' : ''}>{t}</a>)}</nav></header><main class="pad"><h1>{title}</h1>{children}</main></Page>;
const at = (ms: number) => `${dayLabel(ms)} ${timeLabel(ms)}`;
admin.get('/', async (c) => {
  const d = c.get('deps'), blocked = (await muchBlocked(d)).length, n = await one<{ age: number; photo: number; report: number; f: number; m: number; wait: number }>(d, `SELECT (SELECT COUNT(*) FROM age_checks WHERE status='pending') AS age, (SELECT COUNT(*) FROM photos WHERE status='pending') AS photo, (SELECT COUNT(*) FROM reports WHERE status='open') AS report,
    (SELECT COUNT(*) FROM users WHERE status='active' AND age_status='approved' AND gender='f') AS f, (SELECT COUNT(*) FROM users WHERE status='active' AND age_status='approved' AND gender='m') AS m, (SELECT COUNT(*) FROM waitlist) AS wait`);
  const rows = new Map<string, Record<string, number>>(); for (const r of await all<{ month: string; k: string; n: number }>(d, 'SELECT * FROM stats ORDER BY month DESC')) rows.set(r.month, { ...rows.get(r.month), [r.k]: r.n });
  return c.html(<Adm title="はじめ" on="/admin"><div class="todo">{([['/admin/age', n!.age, '年齢確認', '72時間で画像が消えます'], ['/admin/photos', n!.photo, '写真', ''], ['/admin/reports', n!.report, '通報', ''], ['/admin/blocks', blocked, 'ブロックが多い会員', `${LIMITS.blockAlertDays}日で${LIMITS.blockAlertPeople}人以上`]] as const).map(([h, k, t, s]) => <a href={h} class={k ? 'has' : ''}><b>{k}</b><span>{t}<small>{s}</small></span></a>)}</div>
    <p>年齢確認を終えた会員は、女性{n!.f}人、男性{n!.m}人です。首都圏の外で待っている人は{n!.wait}人です。</p>
    <h2>マッチの数</h2><p class="note">件数だけを、マッチした月ごとに数えています。だれのことかは記録していません。</p>
    <div class="scroll"><table><thead><tr><th>月</th><th>マッチ</th><th>2人とも送信</th><th>会話を終えた</th></tr></thead><tbody>{[...rows].map(([m, r]) => <tr><td>{m}</td><td>{r.matched ?? 0}</td><td>{r.talked ?? 0}</td><td>{r.ended ?? 0}</td></tr>)}</tbody></table></div></Adm>);
});
admin.get('/age', async (c) => {
  const d = c.get('deps'), list = await all<{ id: string; doc_type: string; submitted_at: number; birth_year: number }>(d, "SELECT a.id,a.doc_type,a.submitted_at,u.birth_year FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.status='pending' ORDER BY a.submitted_at LIMIT 10");
  return c.html(<Adm title="年齢確認" on="/admin/age"><Flash text={c.req.query('e')} bad />{list.length ? list.map((a) => <article class="case"><img src={`/admin/age/${a.id}/image`} alt="送られた書類の画像" /><div><p>{a.doc_type}、{at(a.submitted_at)}に受付</p><p>申告した生まれた年: {a.birth_year}年</p>
    <form class="form" method="post" action={`/admin/age/${a.id}`}><label>書類の生年月日<input type="date" name="birth" required /></label><button class="btn" name="do" value="ok">確認できた</button></form>
    <form class="form" method="post" action={`/admin/age/${a.id}`}><Options name="reason" all={AGE_REJECT} empty="理由を選ぶ" /><button class="btn line" name="do" value="no">送り直してもらう</button></form>
    <form class="form" method="post" action={`/admin/age/${a.id}`} data-confirm="書類の生年月日が18歳未満でしたか。退会にして、情報を消します。元に戻せません。"><input type="hidden" name="do" value="minor" /><button class="btn line">18歳未満だった: 退会にする</button></form></div></article>) : <Empty title="待っている人はいません" />}</Adm>);
});
admin.get('/age/:id/image', async (c) => { const d = c.get('deps'), a = await one<{ file_key: string }>(d, "SELECT file_key FROM age_checks WHERE id=? AND status='pending'", c.req.param('id')), b = a && (await readFile(d, a.file_key)); if (!b) return c.notFound(); await audit(d, c.get('admin'), 'age_image', c.req.param('id')); return c.body(b, 200, { 'Content-Type': 'image/jpeg' }); });
admin.post('/age/:id', async (c) => {
  const d = c.get('deps'), id = c.req.param('id'), f = await c.req.parseBody(), a = await one<{ user_id: string; person_key: string; file_key: string; birth_year: number }>(d, "SELECT a.user_id,u.person_key,a.file_key,u.birth_year FROM age_checks a JOIN users u ON u.id=a.user_id WHERE a.id=? AND a.status='pending'", id), back = (e: string) => c.redirect('/admin/age?e=' + encodeURIComponent(e), 303);
  if (!a) return back('ほかの人が先に処理しました。');
  const birth = String(f.birth ?? ''); let reason: string | null = null;
  if (f.do === 'minor') { await expel(d, a.person_key); await audit(d, c.get('admin'), 'age_minor', a.user_id); return back('18歳未満のため退会にして、情報を消しました。'); }
  if (f.do === 'ok') {
    if (!validDate(birth)) return back('生年月日を入れてください。');
    if (!(await d.files.get(a.file_key))) return back('画像がまだ読めません。1分ほど待って、もう一度お試しください。');
    if (!isAdult(birth, d.now())) return back('その生年月日は18歳未満です。入力が合っていれば「18歳未満だった」を選んでください。');
    if (Number(birth.slice(0, 4)) !== a.birth_year) return back('申告した年と違います。違うときは「送り直してもらう」を選んでください。');
  } else if (!(reason = pick(AGE_REJECT, f.reason))) return back('理由を選んでください。');
  const ok = f.do === 'ok', done = ok ? 'approved' : 'rejected';
  const res = await d.db.batch([st(d, "UPDATE age_checks SET status=?, reason=?, file_key=NULL, doc_type=NULL WHERE id=? AND status='pending'", done, reason, id), st(d, 'UPDATE users SET age_status=?1, seen_at=?2 WHERE id=?3 AND EXISTS (SELECT 1 FROM age_checks WHERE id=?4 AND status=?1)', done, d.now(), a.user_id, id), ...willDrop(d, [a.file_key])]);
  if (!res[0]!.meta.changes) return back('ほかの人が先に処理しました。');
  await dropFiles(d, [a.file_key]); await audit(d, c.get('admin'), 'age_' + done, a.user_id);
  const u = await userById(d, a.user_id); if (u) await mail(d, u, 'お知らせがあります', ok ? '年齢の確認が終わりました。ログインしてご利用ください。' : '年齢を確認できませんでした。ログインして、理由をご確認ください。');
  return c.redirect('/admin/age', 303);
});
admin.get('/photos', async (c) => { const list = await all<{ user_id: string; file_key: string; nickname: string }>(c.get('deps'), "SELECT f.user_id,f.file_key,p.nickname FROM photos f JOIN profiles p ON p.user_id=f.user_id WHERE f.status='pending' ORDER BY f.created_at LIMIT 20");
  return c.html(<Adm title="写真" on="/admin/photos">{list.length ? <div class="photos">{list.map((p) => <form class="form case col" method="post" action={`/admin/photos/${p.user_id}`}><img src={`/admin/photos/${p.user_id}`} alt={`${p.nickname}さんの写真`} /><b>{p.nickname}</b><input type="hidden" name="seen" value={p.file_key} /><button class="btn" name="do" value="ok">公開する</button><button class="btn line" name="do" value="no">公開しない</button></form>)}</div> : <Empty title="待っている写真はありません" />}</Adm>); });
admin.get('/photos/:id', async (c) => { const d = c.get('deps'), p = await one<{ file_key: string }>(d, 'SELECT file_key FROM photos WHERE user_id=?', c.req.param('id')), b = p && (await readFile(d, p.file_key)); return b ? c.body(b, 200, { 'Content-Type': 'image/jpeg' }) : c.notFound(); });
// 見ていた写真だけを公開する。確かめる間に差し替わったら何もしない
admin.post('/photos/:id', async (c) => { const d = c.get('deps'), f = await c.req.parseBody(); await run(d, "UPDATE photos SET status=? WHERE user_id=? AND file_key=? AND status='pending'", f.do === 'ok' ? 'approved' : 'rejected', c.req.param('id'), String(f.seen ?? '')); await audit(d, c.get('admin'), 'photo_' + f.do, c.req.param('id')); return c.redirect('/admin/photos', 303); });
interface Rep { id: string; target_key: string; target_name: string; category: string; detail_enc: string | null; evidence_enc: string | null; status: string; action: string | null; created_at: number; state: string | null; banned: number }
// banned は、退会にした人だけ。7日間の停止の途中で退会した人は、まだ処置を選べる
const REP = "SELECT r.*, (SELECT u.status FROM users u WHERE u.person_key=r.target_key AND u.status<>'left') AS state, EXISTS (SELECT 1 FROM banned b WHERE b.person_key=r.target_key AND b.until>?1) AS banned FROM reports r";
admin.get('/reports', async (c) => { const list = await all<Rep>(c.get('deps'), `${REP} ORDER BY r.status DESC, r.created_at DESC LIMIT 50`, longBan(c.get('deps')));
  return c.html(<Adm title="通報" on="/admin/reports">{list.length ? <ul class="plain">{list.map((r) => <li><div><b>{r.target_name}さんについて</b><small>{r.category}、{at(r.created_at)}</small></div><a class="btn line small" href={`/admin/reports/${r.id}`}>{r.status === 'open' ? '確かめる' : r.action}</a></li>)}</ul> : <Empty title="通報はありません" />}</Adm>); });
const longBan = (d: Deps) => d.now() + (LIMITS.pauseDays + 1) * DAY;
const Skip = ({ n }: { n: number }) => (n ? <li class="skip">選ばれていないメッセージが{n}件あります</li> : null);
admin.get('/reports/:id', async (c) => {
  const d = c.get('deps'), r = await one<Rep>(d, `${REP} WHERE r.id=?2`, longBan(d), c.req.param('id')); if (!r) return c.notFound(); await audit(d, c.get('admin'), 'report_open', r.id);
  const ev = r.evidence_enc ? (JSON.parse(await d.keys.open('evidence:' + r.id, r.evidence_enc)) as Evidence) : null, s = await strikesOf(d, r.target_key), severe = (SEVERE as readonly string[]).includes(r.category), over = r.state === null && r.banned;
  const Do = ({ v, cls, ask, children }: { v: string; cls: string; ask?: string; children: Child }) => <form method="post" action={`/admin/reports/${r.id}`} data-confirm={ask}><input type="hidden" name="n" value={String(s.n)} /><input type="hidden" name="do" value={v} /><button class={`btn ${cls}`}>{children}</button></form>;
  return c.html(<Adm title={`${r.target_name}さんへの通報`} on="/admin/reports"><Flash text={c.req.query('e') ? '開いている間に、別の処置が済みました。いまの回数を見て、もう一度選んでください。' : null} bad /><p>{r.category}、{at(r.created_at)}</p>{r.detail_enc ? <p class="box">{await d.keys.open('report:' + r.id, r.detail_enc)}</p> : null}
    <h2>選んで送られた会話</h2>{ev ? <ul class="evidence">{ev.list.map((m) => <><Skip n={m.skip} /><li class={m.by === '相手' ? 'target' : ''}><small>{m.by === '相手' ? `${r.target_name}さん` : m.by} {at(m.at)}</small><p>{m.text}</p></li></>)}<Skip n={ev.rest} /></ul> : <p class="note">会話は送られていません。</p>}
    <h2>処置</h2>{r.status !== 'open' ? <p>処理済み: {r.action}</p> : over ? <><p class="note">この相手はもう退会していて、登録し直しも止めています。</p><div class="actions"><Do v="done" cls="line">確認済みにする</Do></div></> : <>
      <p>これまでの迷惑行為: {s.n}回{s.n ? `(${at(s.at!)}に警告${r.state === 'paused' ? '、いまは停止中' : ''})` : ''}</p>
      {s.at && r.created_at < s.at ? <p class="flash">この通報は、前の警告より先に届いています。同じ出来事なら、「確認済みにする」を選んでください。</p> : null}
      {severe ? <p class="flash bad">選ばれた理由は「{r.category}」です。会話で確かめられたら、1回目でも退会にする決まりです。</p> : null}
      <p class="note">変わった人かどうかでは決めません。相手が断ったあとも続けたかどうかで見ます。</p>
      <div class="actions"><Do v="none" cls="line">問題なし</Do>{s.n ? <Do v="done" cls="line">確認済みにする</Do> : null}
        {s.n ? <Do v="strike" cls="danger" ask={`${r.target_name}さんの迷惑行為を2回目と数えて、退会にしますか。元に戻せません。`}>2回目の迷惑行為: 退会にする</Do> : <Do v="strike" cls="" ask={`${r.target_name}さんに警告し、${LIMITS.pauseDays}日間止めますか。`}>1回目の迷惑行為: 警告と{LIMITS.pauseDays}日間の停止</Do>}
        {s.n ? null : <Do v="expel" cls="danger" ask={`${r.target_name}さんを1回目で退会にしますか。脅し、性的な嫌がらせ、個人情報をさらす、お金や勧誘の話のときに選びます。元に戻せません。`}>脅しなど: すぐ退会にする</Do>}
        <Do v="minor" cls="line" ask={`${r.target_name}さんを18歳未満として退会にし、情報を消しますか。元に戻せません。`}>18歳未満: 退会にする</Do></div></>}</Adm>);
});
admin.post('/reports/:id', async (c) => {
  const d = c.get('deps'), f = await c.req.parseBody(), id = c.req.param('id'), what = String(f.do), r = await one<{ target_key: string }>(d, "SELECT target_key FROM reports WHERE id=? AND status='open'", id); if (!r) return c.redirect('/admin/reports', 303);
  if (!['none', 'done', 'strike', 'expel', 'minor'].includes(what)) return c.redirect(`/admin/reports/${id}`, 303);
  // 見ていた回数と違えば止まる。1回目のつもりで押して、退会になるのを防ぐ
  if (!(await judge(d, id, r.target_key, what as Judge, Number(f.n)))) return c.redirect(`/admin/reports/${id}?e=1`, 303);
  await audit(d, c.get('admin'), 'report_' + what, id);
  return c.redirect('/admin/reports', 303);
});
admin.get('/blocks', async (c) => { const list = await muchBlocked(c.get('deps'));
  return c.html(<Adm title="ブロックが多い会員" on="/admin/blocks"><p class="note">{LIMITS.blockAlertDays}日で{LIMITS.blockAlertPeople}人以上からブロックされた会員です。自動では止めません。会話は、通報で送られた部分だけを読めます。</p>
    {list.length ? <ul class="plain">{list.map((x) => <li><div><b>{x.nickname}</b><small>{x.job}、{x.n}人からブロック</small>{points(x.weird).map((w) => <p>{w}</p>)}</div></li>)}</ul> : <Empty title="いまはいません" />}</Adm>); });
