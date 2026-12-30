import { DAY, LIMITS } from './config.ts';
import { randomDigits, randomId } from './crypto.ts';
import { one, run, st } from './db.ts';
import type { Deps, User } from './deps.ts';
import { keepApart } from './people.ts';
const USER = 'SELECT u.*, p.nickname FROM users u LEFT JOIN profiles p ON p.user_id=u.id';
export const userById = (d: Deps, id: string) => one<User>(d, `${USER} WHERE u.id=?`, id);

/** 返す値は、コードを頼んだ画面の印。コードは画面ごとに持つので、ほかの人が頼んでも、番号を試しても、本人のコードは使える */
export async function issueCode(d: Deps, email: string): Promise<string> {
  const h = await d.keys.hash('email', email), code = randomDigits(6), ticket = randomId();
  await run(d, `INSERT INTO login_codes (email_hash,code_hash,ticket_hash,expires_at) VALUES (?,?,?,?)`, h, await d.keys.hash('code', h + code), await d.keys.hash('ticket', ticket), d.now() + LIMITS.codeMinutes * 60000);
  await d.mailer.send({ to: email, subject: '確認コードのお知らせ', text: `確認コード: ${code}\n\n${LIMITS.codeMinutes}分以内に、開いている画面へ入力してください。\n心当たりがない場合は、このメールを消してください。` });
  return ticket;
}
export async function verifyCode(d: Deps, email: string, code: string, ticket: string): Promise<User | string> {
  const h = await d.keys.hash('email', email), now = d.now();
  // 先に回数を増やしてから照合する(同時に試されても上限を超えない)
  const row = await one<{ code_hash: string }>(d, 'UPDATE login_codes SET attempts=attempts+1 WHERE email_hash=? AND ticket_hash=? AND expires_at>? AND attempts<5 RETURNING code_hash', h, await d.keys.hash('ticket', ticket), now);
  if (!row || row.code_hash !== (await d.keys.hash('code', h + code))) return 'コードが違うか、期限が切れています。5回まちがえたときは、もう一度送ってください。';
  await run(d, 'DELETE FROM login_codes WHERE email_hash=?', h);
  const person = await d.keys.hash('person', email);
  if (await one(d, 'SELECT 1 FROM banned WHERE person_key=? AND until>?', person, now)) return 'このメールアドレスでは利用できません。';
  const found = await one<User>(d, `${USER} WHERE u.email_hash=?`, h);
  if (found) { await d.db.batch(keepApart(d, person, null)); return found; } // 登録の直後に落ちていても、ここで期限を外す。 停止中の人も入れて、いつまで止まるかを見せる
  const id = randomId();
  const made = await run(d, 'INSERT OR IGNORE INTO users (id,person_key,email_hash,email_enc,created_at) SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS (SELECT 1 FROM banned WHERE person_key=?2 AND until>?5)', id, person, h, await d.keys.seal('email:' + id, email), now);
  if (made) await d.db.batch(keepApart(d, person, null)); // 期限を外すのは、登録できたときだけ
  return (await one<User>(d, `${USER} WHERE u.email_hash=?`, h)) ?? 'このメールアドレスでは利用できません。'; // 2度押しでは、先にできた方を返す
}
export async function startSession(d: Deps, userId: string): Promise<string> {
  const token = randomId(32); await run(d, 'UPDATE users SET seen_at=? WHERE id=?', d.now(), userId);
  await run(d, 'INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', await d.keys.hash('session', token), userId, d.now() + LIMITS.sessionDays * DAY);
  return token;
}
/** 停止の7日が過ぎていたら、定期処理を待たずにその場で解く */
export async function sessionUser(d: Deps, token: string | undefined): Promise<User | null> {
  const u = await userOf(d, token); if (u?.status !== 'paused' || u.paused_until! > d.now()) return u;
  await run(d, "UPDATE users SET status='active', paused_until=NULL WHERE id=? AND status='paused' AND paused_until<=?", u.id, d.now()); return userOf(d, token);
}
async function userOf(d: Deps, token: string | undefined): Promise<User | null> {
  return token ? one<User>(d, `SELECT u.*, p.nickname FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN profiles p ON p.user_id=u.id
    WHERE s.token_hash=?1 AND s.expires_at>?2 AND u.status<>'left' AND NOT EXISTS (SELECT 1 FROM banned b WHERE b.person_key=u.person_key AND b.until>?2)`, await d.keys.hash('session', token), d.now()) : null;
}
export type Stage = 'notice' | 'basic' | 'profile' | 'age' | 'waiting' | 'ready';
export const stageOf = (u: User): Stage => (u.status === 'paused' || u.warned ? 'notice' : !u.gender ? 'basic' : !u.nickname ? 'profile' : u.age_status === 'approved' ? 'ready' : u.age_status === 'pending' ? 'waiting' : 'age');
