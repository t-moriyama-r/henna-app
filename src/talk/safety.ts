import { DAY, LIMITS } from '../core/config.ts';
import { randomId } from '../core/crypto.ts';
import { all, mail, one, rateLimit, run, st, tellOperator } from '../core/db.ts';
import type { Deps } from '../core/deps.ts';
import { endWhere, leave } from './match.ts';

// もめたときの決まり。docs/design.md の「安全」の表と対応する
// ---- ブロック ----
/** お互いに見えなくする。会話の前でも使える。相手には、会話が終わったことしか出ない */
export async function block(d: Deps, me: string, other: string): Promise<void> {
  await d.db.batch([
    st(d, "INSERT OR IGNORE INTO blocks (from_key,to_key,at,to_until) SELECT a.person_key,b.person_key,?3,CASE WHEN b.status='left' AND NOT EXISTS (SELECT 1 FROM users n WHERE n.person_key=b.person_key AND n.status<>'left') THEN b.left_at+?4 END FROM users a JOIN users b ON b.id=?2 WHERE a.id=?1", me, other, d.now(), LIMITS.personKeyDays * DAY),
    st(d, 'DELETE FROM likes WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1)', me, other),
    ...endWhere(d, 'blocked', 'm.a_id=MIN(?2,?3) AND m.b_id=MAX(?2,?3)', me, other),
  ]);
  const t = await one<{ k: string; n: number }>(d, 'SELECT u.person_key AS k, (SELECT COUNT(*) FROM blocks b WHERE b.to_key=u.person_key AND b.at>?2) AS n FROM users u WHERE u.id=?1', other, d.now() - LIMITS.blockAlertDays * DAY);
  // 知らせるだけで、自動では止めない。同じ人のことは30日に1回だけ知らせる
  if (t && t.n >= LIMITS.blockAlertPeople && (await rateLimit(d, 'tell:block:' + t.k, 1, LIMITS.blockAlertDays * DAY))) await tellOperator(d, `${LIMITS.blockAlertDays}日で${LIMITS.blockAlertPeople}人以上からブロックされた会員がいます。運営の画面で確かめてください。`);
}
export const muchBlocked = (d: Deps) => all<{ id: string; nickname: string; job: string; weird: string; n: number }>(d, `SELECT u.id, p.nickname, p.job, p.weird, COUNT(*) AS n FROM blocks b JOIN users u ON u.person_key=b.to_key AND u.status<>'left' JOIN profiles p ON p.user_id=u.id
  WHERE b.at>?1 GROUP BY u.id HAVING COUNT(*)>=?2 ORDER BY n DESC LIMIT 50`, d.now() - LIMITS.blockAlertDays * DAY, LIMITS.blockAlertPeople);

// ---- 通報 ----
/** skip は、このメッセージの前に、選ばれていないメッセージがいくつあるか */
export interface Evidence { list: { by: string; at: number; text: string; skip: number }[]; rest: number }
/** 会話のうち、通報した人が選んだメッセージだけを写す。選ばなかった分は、数だけを伝える */
export async function report(d: Deps, me: string, target: { id: string; name: string }, matchId: string | null, picked: number[], category: string, detail: string): Promise<boolean> {
  const id = randomId(); let ev: Evidence | null = null;
  if (matchId && picked.length) {
    const want = new Set(picked), rows = await all<{ seq: number; sender_id: string; body_enc: string; created_at: number }>(d, 'SELECT seq,sender_id,body_enc,created_at FROM messages WHERE match_id=? ORDER BY seq', matchId);
    ev = { list: [], rest: 0 };
    for (const r of rows) { if (!want.has(r.seq) || ev.list.length >= LIMITS.evidenceMessages) { ev.rest++; continue; } ev.list.push({ by: r.sender_id === me ? '通報した人' : '相手', at: r.created_at, text: await d.keys.open('msg:' + matchId, r.body_enc), skip: ev.rest }); ev.rest = 0; }
  }
  const n = await run(d, 'INSERT INTO reports (id,reporter_id,target_id,target_key,target_name,category,detail_enc,evidence_enc,created_at) SELECT ?1,?2,u.id,u.person_key,?4,?5,?6,?7,?8 FROM users u WHERE u.id=?3',
    id, me, target.id, target.name, category, detail ? await d.keys.seal('report:' + id, detail) : null, ev?.list.length ? await d.keys.seal('evidence:' + id, JSON.stringify(ev)) : null, d.now());
  if (n) await tellOperator(d, '通報が届きました。運営の画面で確かめてください。');
  return n === 1;
}

// ---- 運営の処置 ----
export const strikesOf = async (d: Deps, key: string) => (await one<{ n: number; at: number | null }>(d, 'SELECT COUNT(*) AS n, MAX(at) AS at FROM strikes WHERE person_key=?', key))!;
export type Judge = 'none' | 'done' | 'strike' | 'expel' | 'minor';
/** 通報を1件処置する。seen は、運営が見ていた回数。違っていたら何もせず null を返す。
 *  回数、停止、登録の拒否、通報の完了を1つのまとまりで書く。同時に押されても、途中で失敗しても、1回が2回にならない */
export async function judge(d: Deps, id: string, key: string, what: Judge, seen: number): Promise<string | null> {
  const now = d.now(), last = what === 'expel' || what === 'minor' || (what === 'strike' && seen > 0), days = last ? LIMITS.personKeyDays : LIMITS.pauseDays, until = now + days * DAY;
  const action = { none: '問題なし', done: '確認済み', strike: last ? '2回目で退会' : `警告と${LIMITS.pauseDays}日間の停止`, expel: '1回目で退会', minor: '18歳未満のため退会' }[what];
  // 処置の途中だけ成り立つ条件。通報がまだ開いていて、迷惑行為と数えるときは、その1行が書けていること
  const open = `EXISTS (SELECT 1 FROM reports r WHERE r.id=?1 AND r.status='open'${what === 'strike' ? ' AND EXISTS (SELECT 1 FROM strikes s WHERE s.report_id=r.id)' : ''})`, act = what !== 'none' && what !== 'done';
  const r = await d.db.batch([
    ...(what === 'strike' ? [st(d, `INSERT OR IGNORE INTO strikes (report_id,person_key,at,until) SELECT r.id, r.target_key, ?2, CASE WHEN EXISTS (SELECT 1 FROM users WHERE person_key=r.target_key AND status<>'left') THEN NULL ELSE ?3 END
      FROM reports r WHERE r.id=?1 AND r.status='open' AND (SELECT COUNT(*) FROM strikes s WHERE s.person_key=r.target_key)=?4`, id, now, now + LIMITS.personKeyDays * DAY, seen)] : []),
    ...(act ? halt(d, key, until, last, open, id) : []),
    st(d, `UPDATE reports SET status='closed', action=?2, closed_at=?3 WHERE id=?1 AND ${open}`, id, action, now),
  ]);
  if (r.at(-1)!.meta.changes !== 1) return null;
  if (act) await notify(d, key, last);
  return action;
}
/** その場で使えなくする文。last なら1年間の登録の拒否も書く。先に退会していた人には、同じ長さだけ登録を断る */
const halt = (d: Deps, key: string, until: number, last: boolean, when = '?1 IS NOT NULL', id = '-') => [
  st(d, `UPDATE users SET status='paused', paused_until=MAX(COALESCE(paused_until,0),?3), warned=1 WHERE person_key=?2 AND status<>'left' AND ${when}`, id, key, until),
  st(d, `INSERT INTO banned (person_key,until) SELECT ?2,?3 WHERE ${when}${last ? '' : " AND NOT EXISTS (SELECT 1 FROM users WHERE person_key=?2 AND status<>'left')"} ON CONFLICT(person_key) DO UPDATE SET until=MAX(until,excluded.until)`, id, key, until),
];
async function notify(d: Deps, key: string, last: boolean): Promise<void> {
  for (const u of await all<{ id: string; email_enc: string | null }>(d, "SELECT id,email_enc FROM users WHERE person_key=? AND status<>'left'", key)) await mail(d, u, '運営からのお知らせ', last ? '利用規約にもとづいて、退会の手続きをしました。同じメールアドレスでは、1年間登録できません。' : `ほかの会員への迷惑行為を確認したため、${LIMITS.pauseDays}日間、利用を止めました。\nログインして、内容をご確認ください。`);
  if (last) try { await sweep(d, key); } catch { console.error('sweep failed'); } // もう使えなくなっている。続きは定期処理が消す
}
/** 退会にする。同じアドレスでは1年間登録できない */
export async function expel(d: Deps, key: string): Promise<void> { await d.db.batch(halt(d, key, d.now() + LIMITS.personKeyDays * DAY, true)); await notify(d, key, true); }
/** 登録を断ると決めた人の情報を消す。途中で落ちても、もう使えなくなっていて、定期処理が続きを消す */
export async function sweep(d: Deps, key: string | null = null): Promise<void> {
  for (const u of await all<{ id: string }>(d, "SELECT u.id FROM users u JOIN banned b ON b.person_key=u.person_key AND b.until>?1 WHERE u.status<>'left' AND (?2 IS NULL OR u.person_key=?2) LIMIT 2", d.now(), key)) await leave(d, u.id);
}
/** 7日たった人の停止を解く */
export const unpause = (d: Deps) => run(d, "UPDATE users SET status='active', paused_until=NULL WHERE status='paused' AND paused_until<=?", d.now());
