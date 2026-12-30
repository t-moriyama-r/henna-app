import { DAY, LIMITS } from '../core/config.ts';
import { randomId } from '../core/crypto.ts';
import { all, dropFiles, dropped, one, rateLimit, run, st, willDropOf } from '../core/db.ts';
import type { Deps, User } from '../core/deps.ts';
import { keepApart, type Card } from '../core/people.ts';
import { jstDay } from '../core/util.ts';

/** 終わった会話を、通報のために残す長さ */
export const KEEP_MS = LIMITS.keepDays * DAY;
const ALIVE = 'm.ended_at IS NULL';
const MONTH = `strftime('%Y-%m', m.created_at/1000+32400, 'unixepoch')`;
/** 件数を足す文。where に当たるマッチの数を、マッチした月ごとに数える */
const count = (d: Deps, k: string, where: string, ...p: (string | number)[]) => st(d, `INSERT INTO stats (month,k,n) SELECT ${MONTH}, '${k}', COUNT(*) FROM matches m WHERE ${where} GROUP BY 1
  ON CONFLICT(month,k) DO UPDATE SET n=n+excluded.n`, ...p);

// ---- いいねとマッチ ----
export async function like(d: Deps, me: User, other: Card): Promise<{ matchId: string | null } | { error: string }> {
  const now = d.now();
  if (!other.liked) {
    // 届いたいいねに返すときは、1日の上限に数えない
    if (!other.likes_me && !(await rateLimit(d, `like:${me.id}:${jstDay(now)}`, LIMITS.likesPerDay, 2 * DAY))) return { error: `今日のいいねは${LIMITS.likesPerDay}人までです。日付が変わると、また送れます。` };
    await run(d, 'INSERT OR IGNORE INTO likes (from_id,to_id,created_at) VALUES (?,?,?)', me.id, other.id, now);
  }
  const [a, b] = me.id < other.id ? [me.id, other.id] : [other.id, me.id], id = randomId();
  // 4つをまとめて行う。同時に押されても、マッチは1つしかできない
  await d.db.batch([
    st(d, `INSERT INTO matches (id,a_id,b_id,a_name,b_name,created_at,last_at)
      SELECT ?1, a.id, b.id, pa.nickname, pb.nickname, ?4, ?4 FROM users a JOIN users b ON b.id=?3 JOIN profiles pa ON pa.user_id=a.id JOIN profiles pb ON pb.user_id=b.id
      WHERE a.id=?2 AND a.status='active' AND b.status='active'
        AND EXISTS (SELECT 1 FROM likes WHERE from_id=?2 AND to_id=?3) AND EXISTS (SELECT 1 FROM likes WHERE from_id=?3 AND to_id=?2)
        AND NOT EXISTS (SELECT 1 FROM pairs WHERE a_key=MIN(a.person_key,b.person_key) AND b_key=MAX(a.person_key,b.person_key))
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (from_key=a.person_key AND to_key=b.person_key) OR (from_key=b.person_key AND to_key=a.person_key))`, id, a, b, now),
    st(d, `INSERT INTO pairs (a_key,b_key) SELECT MIN(a.person_key,b.person_key), MAX(a.person_key,b.person_key) FROM matches m JOIN users a ON a.id=m.a_id JOIN users b ON b.id=m.b_id WHERE m.id=?`, id),
    st(d, 'DELETE FROM likes WHERE EXISTS (SELECT 1 FROM matches WHERE id=?1) AND ((from_id=?2 AND to_id=?3) OR (from_id=?3 AND to_id=?2))', id, a, b),
    count(d, 'matched', 'm.id=?', id),
  ]);
  return { matchId: (await matchFor(d, me.id, id))?.id ?? null };
}

// ---- 続いている会話 ----
export interface Match { id: string; other: string; name: string; weird: string | null; read_at: number; last_at: number; last_sender: string | null; photo: number }
const side = (a: string, b: string) => `CASE WHEN m.a_id=?1 THEN ${a} ELSE ${b} END`, OTHER = side('m.b_id', 'm.a_id');
const MATCH = `SELECT m.id, ${OTHER} AS other, COALESCE((SELECT nickname FROM profiles WHERE user_id=${OTHER}), ${side('m.b_name', 'm.a_name')}) AS name, (SELECT weird FROM profiles WHERE user_id=${OTHER}) AS weird,
  ${side('m.a_read_at', 'm.b_read_at')} AS read_at, m.last_at, m.last_sender, EXISTS (SELECT 1 FROM photos f WHERE f.user_id=${OTHER} AND f.status='approved') AS photo
  FROM matches m WHERE (m.a_id=?1 OR m.b_id=?1) AND ${ALIVE}`;
export const matchFor = (d: Deps, me: string, id: string) => one<Match>(d, `${MATCH} AND m.id=?2`, me, id);
export const myMatches = (d: Deps, me: string) => all<Match>(d, `${MATCH} ORDER BY m.last_at DESC`, me);
export const matchWith = (d: Deps, me: string, other: string) => one<Match>(d, `${MATCH} AND (m.a_id=?2 OR m.b_id=?2)`, me, other);
export const unread = async (d: Deps, me: string) => (await one<{ n: number }>(d, `SELECT COUNT(*) AS n FROM matches m WHERE (m.a_id=?1 OR m.b_id=?1) AND ${ALIVE}
  AND m.last_sender<>?1 AND m.last_at>${side('m.a_read_at', 'm.b_read_at')}`, me))!.n;

export interface Msg { seq: number; mine: boolean; text: string; at: number }
export async function messages(d: Deps, me: string, matchId: string, after: number | undefined = undefined, before = Number.MAX_SAFE_INTEGER, limit = LIMITS.messagesPerPage): Promise<Msg[]> {
  const rows = await all<{ seq: number; sender_id: string; body_enc: string; created_at: number }>(d, `SELECT * FROM (SELECT * FROM messages WHERE match_id=? AND seq>? AND seq<? ORDER BY ${after === undefined ? 'seq DESC' : 'seq'} LIMIT ?) ORDER BY seq`, matchId, after ?? 0, before, limit);
  return Promise.all(rows.map(async (r) => ({ seq: r.seq, mine: r.sender_id === me, text: await d.keys.open('msg:' + matchId, r.body_enc), at: r.created_at })));
}
/** 続いているかを、書き込む文の中で確かめる。終わるのと同時に送っても入らない */
export async function send(d: Deps, me: string, matchId: string, text: string): Promise<boolean> {
  const now = d.now(), body = await d.keys.seal('msg:' + matchId, text), mine = `m.id=?1 AND (m.a_id=?2 OR m.b_id=?2) AND ${ALIVE}`;
  const r = await d.db.batch([
    st(d, `INSERT INTO messages (match_id,sender_id,body_enc,created_at) SELECT m.id,?2,?4,?3 FROM matches m WHERE ${mine}`, matchId, me, now, body),
    count(d, 'talked', `${mine} AND (m.talked | CASE WHEN m.a_id=?2 THEN 1 ELSE 2 END)=3 AND m.talked<>3`, matchId, me), // 2人とも1通は送ったマッチ
    st(d, `UPDATE matches AS m SET last_at=?3, last_sender=?2, talked=m.talked | CASE WHEN m.a_id=?2 THEN 1 ELSE 2 END WHERE ${mine}`, matchId, me, now),
  ]);
  return r[0]!.meta.changes === 1;
}
export const markRead = (d: Deps, me: string, id: string, upTo: number) => run(d, 'UPDATE matches SET a_read_at=CASE WHEN a_id=?1 THEN ?2 ELSE a_read_at END, b_read_at=CASE WHEN b_id=?1 THEN ?2 ELSE b_read_at END WHERE id=?3 AND (a_id=?1 OR b_id=?1)', me, upTo, id);

// ---- 終わり ----
/** 当たるマッチをその場で終わらせる文。where では m と ?2 以降を使う */
export const endWhere = (d: Deps, reason: 'ended' | 'blocked' | 'left', where: string, ...p: string[]) => [
  st(d, `UPDATE matches AS m SET ended_at=?1, end_reason='${reason}' WHERE ${ALIVE} AND ${where}`, d.now(), ...p),
];
export const end = (d: Deps, me: string, matchId: string) => d.db.batch([count(d, 'ended', `${ALIVE} AND m.id=?1 AND (m.a_id=?2 OR m.b_id=?2)`, matchId, me), ...endWhere(d, 'ended', 'm.id=?2 AND (m.a_id=?3 OR m.b_id=?3)', matchId, me)]);
/** 退会。本人の情報はすぐ消し、行は通報に備えて30日だけ残す(中身は照合用の値だけ)。 */
export async function leave(d: Deps, id: string, waitlistToo = true): Promise<void> {
  const now = d.now(), who = await one<{ person_key: string }>(d, 'SELECT person_key FROM users WHERE id=?', id); if (!who) return;
  const r = await d.db.batch([
    willDropOf(d, id),
    ...endWhere(d, 'left', '(m.a_id=?2 OR m.b_id=?2)', id),
    ...keepApart(d, who.person_key, now + LIMITS.personKeyDays * DAY),
    // 停止の間に退会して登録し直しても、停止が終わるまでは入れない
    st(d, "INSERT INTO banned (person_key,until) SELECT person_key,paused_until FROM users WHERE id=?1 AND status='paused' AND paused_until>?2 ON CONFLICT(person_key) DO UPDATE SET until=MAX(until,excluded.until)", id, now),
    ...['profiles', 'photos', 'age_checks', 'sessions'].map((t) => st(d, `DELETE FROM ${t} WHERE user_id=?`, id)),
    st(d, 'DELETE FROM likes WHERE from_id=?1 OR to_id=?1', id), st(d, 'DELETE FROM passes WHERE from_id=?1 OR to_id=?1', id),
    ...(waitlistToo ? ['login_codes', 'waitlist'] : ['login_codes']).map((t) => st(d, `DELETE FROM ${t} WHERE email_hash=(SELECT email_hash FROM users WHERE id=?)`, id)),
    st(d, "UPDATE users SET status='left', left_at=?2, email_hash=NULL, email_enc=NULL, gender=NULL, seeking=NULL, birth_year=NULL, area=NULL, age_status='none', paused_until=NULL, warned=0 WHERE id=?1 AND status<>'left'", id, now),
  ]);
  await dropFiles(d, dropped(r[0]));
}

// ---- 終わった会話 ----
export interface Ended { id: string; other: string; name: string; ended: number }
const ENDED = `SELECT m.id, ${OTHER} AS other, ${side('m.b_name', 'm.a_name')} AS name, m.ended_at AS ended FROM matches m WHERE (m.a_id=?1 OR m.b_id=?1) AND m.ended_at>?2`;
export const endedMatches = (d: Deps, me: string) => all<Ended>(d, `${ENDED} ORDER BY ended DESC LIMIT 100`, me, d.now() - KEEP_MS);
export const endedMatch = (d: Deps, me: string, id: string) => one<Ended>(d, `${ENDED} AND m.id=?3`, me, d.now() - KEEP_MS, id);

/** 終わって30日たった会話と、退会した人の行、期限の過ぎた照合用の値を消す */
export const purge = (d: Deps) => d.db.batch([
  st(d, 'DELETE FROM matches WHERE ended_at<=?', d.now() - KEEP_MS), // 会話も一緒に消える
  st(d, "DELETE FROM users WHERE status='left' AND left_at<=?1", d.now() - KEEP_MS),
  st(d, 'DELETE FROM pairs WHERE a_until<=?1 OR b_until<=?1', d.now()), st(d, 'DELETE FROM blocks WHERE from_until<=?1 OR to_until<=?1', d.now()),
  st(d, 'DELETE FROM banned WHERE until<=?', d.now()), st(d, 'DELETE FROM strikes WHERE until<=?', d.now()),
]);
