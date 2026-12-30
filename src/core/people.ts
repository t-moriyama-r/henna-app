import { one, st } from './db.ts';
import type { Deps } from './deps.ts';
import { jstDay } from './util.ts';
/** SQL: 見る人 ?1 から u が見えてよいか。さがす、いいね、プロフィール、写真のすべてで同じ条件を使う。
 *  照合用の値で比べるので、退会して同じアドレスで登録し直しても、終わった相手とブロックした相手には出ない。
 *  停止中の人は status が active でないので、どこにも出ない */
export const VISIBLE = `u.status='active' AND u.age_status='approved' AND p.user_id IS NOT NULL AND u.id<>?1
  AND EXISTS (SELECT 1 FROM users me WHERE me.id=?1 AND me.seeking IN (u.gender,'any') AND u.seeking IN (me.gender,'any'))
  AND NOT EXISTS (SELECT 1 FROM pairs x JOIN users me ON me.id=?1 WHERE x.a_key=MIN(me.person_key,u.person_key) AND x.b_key=MAX(me.person_key,u.person_key))
  AND NOT EXISTS (SELECT 1 FROM blocks b JOIN users me ON me.id=?1 WHERE (b.from_key=me.person_key AND b.to_key=u.person_key) OR (b.from_key=u.person_key AND b.to_key=me.person_key))`;
/** 二度と出さない印と、迷惑行為の回数の、この人の側の期限。使っている間は期限なし、退会したら1年 */
export const keepApart = (d: Deps, personKey: string, until: number | null) => [
  st(d, 'UPDATE strikes SET until=?2 WHERE person_key=?1', personKey, until),
  st(d, 'UPDATE pairs SET a_until=CASE WHEN a_key=?1 THEN ?2 ELSE a_until END, b_until=CASE WHEN b_key=?1 THEN ?2 ELSE b_until END WHERE a_key=?1 OR b_key=?1', personKey, until),
  st(d, 'UPDATE blocks SET from_until=CASE WHEN from_key=?1 THEN ?2 ELSE from_until END, to_until=CASE WHEN to_key=?1 THEN ?2 ELSE to_until END WHERE from_key=?1 OR to_key=?1', personKey, until)];
export const FROM = 'FROM users u LEFT JOIN profiles p ON p.user_id=u.id';
export interface Card { id: string; nickname: string; birth_year: number; area: string; job: string; weird: string; photo: number; liked: number; likes_me: number }
export const CARD = `u.id, p.nickname, u.birth_year, u.area, p.job, p.weird,
  EXISTS (SELECT 1 FROM photos f WHERE f.user_id=u.id AND f.status='approved') AS photo,
  EXISTS (SELECT 1 FROM likes l WHERE l.from_id=?1 AND l.to_id=u.id) AS liked,
  EXISTS (SELECT 1 FROM likes l WHERE l.from_id=u.id AND l.to_id=?1) AS likes_me`;
export const visibleCard = (d: Deps, me: string, other: string) => one<Card>(d, `SELECT ${CARD} ${FROM} WHERE ${VISIBLE} AND u.id=?2`, me, other);
/** 相手のページ。マッチしている相手は VISIBLE から外れるので、呼ぶ側でマッチを確かめてから使う */
export const anyCard = (d: Deps, me: string, other: string) => one<Card>(d, `SELECT ${CARD} ${FROM} WHERE u.id=?2 AND p.user_id IS NOT NULL`, me, other);
/** ブロックと通報の宛先。画面を開いたあとに見えなくなった相手でも、退会した相手でも書けるように、いるかどうかだけを見る。
 *  見えない相手かどうかを返事から読み取られないように、呼ぶ側は、これの結果で画面を変えない */
export const target = (d: Deps, me: string, other: string) => one<{ id: string; nickname: string }>(d, "SELECT u.id, COALESCE(p.nickname,'退会した会員') AS nickname FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE u.id=?1 AND u.id<>?2 AND (u.status='left' OR u.age_status='approved')", other, me);
/** 自分が変だと思うところ。1〜3つ */
export const points = (weird: string | null) => (weird ? (JSON.parse(weird) as string[]) : []);
/** 次に見せる1人。いいねをくれた人を先に出す */
export const nextCard = (d: Deps, me: string) => one<Card>(d, `SELECT ${CARD} ${FROM} WHERE ${VISIBLE}
  AND NOT EXISTS (SELECT 1 FROM likes l WHERE l.from_id=?1 AND l.to_id=u.id) AND NOT EXISTS (SELECT 1 FROM passes l WHERE l.from_id=?1 AND l.to_id=u.id)
  AND EXISTS (SELECT 1 FROM users me WHERE me.id=?1 AND ?2-u.birth_year BETWEEN me.want_min AND me.want_max)
  ORDER BY likes_me DESC, u.created_at DESC, u.id LIMIT 1`, me, Number(jstDay(d.now()).slice(0, 4)));
