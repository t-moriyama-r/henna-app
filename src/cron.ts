import { DAY, HOUR, LIMITS } from './core/config.ts';
import { userById } from './core/auth.ts';
import { all, dropFiles, mail, one, rateLimit, run, st, tellOperator, willDrop } from './core/db.ts';
import type { Deps } from './core/deps.ts';
import { leave, purge } from './talk/match.ts';
import { sweep, unpause } from './talk/safety.ts';

/** 数分ごとに動かす。止まった人が開いたときは、これを待たずに停止が解ける */
export async function housekeeping(d: Deps): Promise<void> {
  const now = d.now(), failed: string[] = [];
  // 1つが失敗しても、ほかの消す処理は続ける
  const step = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { failed.push(name); console.error(`housekeeping ${name} ${(e as Error).name}`); } };
  await step('unpause', () => unpause(d));
  await step('sweep', () => sweep(d));
  await step('purge', () => purge(d));
  await step('expire', () => d.db.batch([
    ...['sessions', 'login_codes', 'rate_limits'].map((t) => st(d, `DELETE FROM ${t} WHERE expires_at<=?`, now)),
    st(d, "DELETE FROM reports WHERE status='closed' AND closed_at<=?", now - LIMITS.reportDays * DAY),
    st(d, 'DELETE FROM audit_log WHERE at<=?', now - 365 * DAY),
  ]));
  await step('age', async () => {
    // 72時間たっても確かめていない書類の画像は消して、送り直してもらう
    for (const a of await all<{ id: string; user_id: string; file_key: string }>(d, "SELECT id,user_id,file_key FROM age_checks WHERE status='pending' AND submitted_at<=? LIMIT 2", now - LIMITS.ageImageHours * HOUR)) {
      const r = await d.db.batch([st(d, "UPDATE age_checks SET status='expired', file_key=NULL, doc_type=NULL WHERE id=? AND status='pending'", a.id), st(d, "UPDATE users SET age_status='none', seen_at=?2 WHERE id=?1 AND age_status='pending' AND EXISTS (SELECT 1 FROM age_checks WHERE id=?3 AND status='expired')", a.user_id, now, a.id), ...willDrop(d, [a.file_key])]); if (!r[0]!.meta.changes) continue; // 運営が先に確かめた
      await dropFiles(d, [a.file_key]);
      const u = await userById(d, a.user_id); if (u) await mail(d, u, 'お手続きのお願い', '年齢確認が間に合いませんでした。お手数ですが、もう一度画像を送ってください。');
    }
  });
  await step('files', async () => {
    for (const f of await all<{ k: string }>(d, 'SELECT k FROM file_drafts WHERE at<? LIMIT 5', now - HOUR)) {
      if (!(await all(d, 'SELECT 1 FROM photos WHERE file_key=?1 UNION SELECT 1 FROM age_checks WHERE file_key=?1', f.k)).length) await dropFiles(d, [f.k]); else await run(d, 'DELETE FROM file_drafts WHERE k=?', f.k);
    }
  });
  await step('people', async () => {
    // 1回の処理で使える問い合わせの数に上限があるので、少しずつ進める
    // 登録の途中で30日たった人の情報を消す
    for (const u of await all<{ id: string }>(d, "SELECT id FROM users WHERE status='active' AND age_status IN ('none','rejected') AND seen_at<=?1 AND created_at<=?1 LIMIT 1", now - LIMITS.abandonedDays * DAY)) await leave(d, u.id, false);
  });
  await step('remind', async () => {
    // 見落としを防ぐため、残っている間は半日ごとに運営へ知らせる
    const wait = (await one<{ age: number; rep: number }>(d, "SELECT (SELECT COUNT(*) FROM age_checks WHERE status='pending' AND submitted_at<=?1) AS age, (SELECT COUNT(*) FROM reports WHERE status='open' AND created_at<=?1) AS rep", now - 6 * HOUR))!;
    if ((wait.age || wait.rep) && (await rateLimit(d, 'tell:rest', 1, 12 * HOUR))) await tellOperator(d, `確かめていないものが残っています。年齢確認${wait.age}件、通報${wait.rep}件です。`);
  });
  if (failed.length) {
    if (await rateLimit(d, 'tell:failed', 1, 12 * HOUR).catch(() => true)) await tellOperator(d, `定期の片付けの一部が失敗しました(${failed.join('、')})。記録を確かめてください。`);
    throw new Error('housekeeping failed: ' + failed.join(','));
  }
}
