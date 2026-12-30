import { startSession, userById } from '../src/core/auth.ts';
import { DAY, HOUR } from '../src/core/config.ts';
import { randomId, unb64 } from '../src/core/crypto.ts';
import { all, run } from '../src/core/db.ts';
import type { Deps } from '../src/core/deps.ts';
import { visibleCard } from '../src/core/people.ts';
import { end, like, send } from '../src/talk/match.ts';
import { block, report } from '../src/talk/safety.ts';

export interface Pics { people: Record<string, string>; card: string; masked: string }
type P = [key: string, name: string, year: number, area: string, job: string, weird: string[], pic: string, seeking?: 'any'];
// 登場する人はすべて架空
const F: P[] = [
  ['misaki', 'みさき', 1997, '東京都', '会社員', ['冷蔵庫の卵に、1個ずつ名字をつけています。', '横断歩道の白い所だけを踏んで渡ります。もう20年になります。', '寝る前に、その日いちばん感じのよかった信号機を決めます。'], 'w1'],
  ['yui', 'ゆい', 1999, '神奈川県', '看護師', ['カレーを食べるたびに、じゃがいもの角の数を数えて手帳につけています。'], 'w2', 'any'],
  ['aya', 'あや', 1994, '埼玉県', '事務', ['旅行に行くと、名所より先に、その町のいちばん古い自動販売機を探します。', '傘に名前をつけています。いまのは3代目の「しずく」です。'], 'w3'],
  ['natsu', 'なつ', 1996, '東京都', 'デザイナー', ['猫に毎朝、その日の会議の予定を読み上げています。猫は聞いていません。'], 'cat'],
  ['riko', 'りこ', 1998, '千葉県', '保育士', ['海で拾った石に、拾った順の番号を書いて並べています。いま412番です。'], 'sea'],
  ['mayu', 'まゆ', 1993, '東京都', '販売', ['コーヒーを飲む前に、カップへ「今日もよろしく」と言わないと落ち着きません。'], 'cup'],
];
const M: P[] = [
  ['kenta', 'けんた', 1995, '東京都', 'エンジニア', ['エレベーターに乗ると、ほかの人が降りる階を予想しています。', '駅の発車メロディーに、勝手に歌詞をつけて覚えています。'], 'm1'],
  ['takuya', 'たくや', 1993, '神奈川県', '営業', ['定食屋では、店主がいちばん作り慣れていそうな物を推理して頼みます。'], 'm2'],
  ['hiro', 'ひろ', 1990, '東京都', '料理人', ['玉ねぎを切るとき、泣かずに何個いけるか、10年間記録をつけています。'], 'm3'],
  ['shinji', 'しんじ', 1996, '埼玉県', '公務員', ['山に登ると、頂上ではなく、いちばん座り心地のよい岩を探して帰ります。'], 'hill'],
  ['daiki', 'だいき', 1994, '千葉県', '会社員', ['犬の散歩では、道を選ぶ権利を犬にゆずっています。先週は隣の市まで行きました。'], 'dog', 'any'],
  ['ryo', 'りょう', 1992, '東京都', '編集者', ['本は最後の1行を先に読み、そこへどうやってたどり着くのかを楽しみます。'], 'book'],
];
export async function seed(d: Deps, pics: Pics): Promise<{ sessions: Record<string, string>; main: string }> {
  const real = d.now, t0 = real(), ids: Record<string, string> = {};
  const user = async (key: string, g: 'f' | 'm', seeking: string, year: number, area: string, age: string) => {
    const id = randomId(), email = `${key}@example.com`; ids[key] = id;
    await run(d, 'INSERT INTO users (id,person_key,email_hash,email_enc,gender,seeking,birth_year,area,age_status,agreed_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, await d.keys.hash('person', email), await d.keys.hash('email', email), await d.keys.seal('email:' + id, email), g, seeking, year, area, age, t0 - 60 * DAY, t0 - 60 * DAY - Object.keys(ids).length);
  };
  const profile = (key: string, name: string, job: string, weird: string[]) => run(d, 'INSERT INTO profiles (user_id,nickname,job,weird) VALUES (?,?,?,?)', ids[key]!, name, job, JSON.stringify(weird));
  const photo = async (key: string, pic: string, status: string) => { const k = 'photo/' + randomId(); await d.files.put(k, await d.keys.sealBytes(k, unb64(pics.people[pic]!))); await run(d, 'INSERT INTO photos (user_id,file_key,status,created_at) VALUES (?,?,?,?)', ids[key]!, k, status, t0 - DAY); };
  for (const [g, list] of [['f', F], ['m', M]] as const) for (const [key, name, year, area, job, weird, pic, seeking] of list) {
    await user(key, g, seeking ?? (g === 'f' ? 'm' : 'f'), year, area, 'approved'); await profile(key, name, job, weird); await photo(key, pic, key === 'riko' ? 'pending' : 'approved');
  }
  // 年齢確認を待っている人。生まれた年は見本の書類に合わせる
  await user('wait', 'm', 'f', 1991, '千葉県', 'pending'); await profile('wait', 'そうた', '会社員', ['靴ひもの結び目が左右で同じ形になるまで、玄関から出られません。']);
  const k = 'age/' + randomId(); await d.files.put(k, await d.keys.sealBytes(k, unb64(pics.masked)), 72 * 3600); await run(d, "INSERT INTO age_checks (id,user_id,doc_type,file_key,submitted_at) VALUES (?,?,'運転免許証',?,?)", k.slice(4), ids.wait!, k, t0 - 3 * HOUR);

  const at = async <T>(ago: number, fn: () => Promise<T>) => { d.now = () => t0 - ago; try { return await fn(); } finally { d.now = real; } };
  const likes = async (a: string, b: string) => { const c = await visibleCard(d, ids[a]!, ids[b]!), r = await like(d, (await userById(d, ids[a]!))!, c!); return 'matchId' in r ? r.matchId : null; };
  const pair = (ago: number, a: string, b: string) => at(ago, async () => { await likes(a, b); return (await likes(b, a))!; });
  const talk = async (id: string, list: [ago: number, who: string, text: string][]) => { for (const [ago, who, text] of list) await at(ago, () => send(d, ids[who]!, id, text)); };
  /** 会話の最後の n 通を選んで通報する */
  const tell = async (ago: number, me: string, who: string, name: string, id: string, n: number, category: string, detail: string) => { const rows = await all<{ seq: number }>(d, 'SELECT seq FROM messages WHERE match_id=? ORDER BY seq', id); await at(ago, () => report(d, ids[me]!, { id: ids[who]!, name }, id, rows.slice(-n).map((r) => r.seq), category, detail)); };

  const main = await pair(3 * DAY, 'misaki', 'kenta');
  await talk(main, [[2 * DAY + 20 * HOUR, 'kenta', 'はじめまして。今日の卵の名字は何ですか?'], [2 * DAY + 19 * HOUR, 'misaki', '佐藤です。昨日の吉田はオムライスになりました。'], [2 * DAY + 18 * HOUR, 'kenta', '吉田さん、おいしかったですか?'], [5 * HOUR, 'misaki', 'おいしかったです。エレベーターの予想は当たりますか?'], [2 * HOUR, 'kenta', '7割くらいです。犬を連れた人は、だいたい1階で降ります。']]);
  const s = await pair(6 * DAY, 'misaki', 'shinji'); await talk(s, [[5 * DAY, 'shinji', 'はじめまして。いい岩の写真があるのですが、見た目では伝わりません。'], [4 * DAY, 'misaki', '座ってみないと分からないんですね。']]);
  await pair(22 * HOUR, 'misaki', 'daiki');
  const y = await pair(30 * HOUR, 'yui', 'kenta'); await talk(y, [[20 * HOUR, 'yui', 'はじめまして。昨日のじゃがいもは11角でした。']]);
  const old = await pair(9 * DAY, 'misaki', 'ryo'); await talk(old, [[8 * DAY, 'ryo', 'はじめまして。最後の1行から話してもいいですか?']]); await at(7 * DAY, () => end(d, ids.ryo!, old));
  await at(5 * HOUR, () => likes('takuya', 'misaki')); await at(4 * HOUR, () => likes('aya', 'kenta'));
  // 1回目の通報
  const bad = await pair(2 * DAY, 'natsu', 'takuya'); await talk(bad, [[41 * HOUR, 'natsu', 'はじめまして。得意な推理は何ですか?'], [40 * HOUR, 'takuya', 'いま会社の近くにいますか?'], [39 * HOUR, 'natsu', '場所は言いたくないです。'], [38 * HOUR, 'takuya', '近くまで来ています。返事をください。'], [37 * HOUR, 'takuya', 'なんで無視するんですか?']]);
  await tell(30 * HOUR, 'natsu', 'takuya', 'たくや', bad, 4, '断っても続けてくる、暴言', '場所を言いたくないと伝えたあとも続きました。'); await at(30 * HOUR, () => block(d, ids.natsu!, ids.takuya!));
  // 2回目の通報。40日前に警告を受け、いまは再開している
  await run(d, "INSERT INTO strikes (report_id,person_key,at) SELECT 'mihon',person_key,?2 FROM users WHERE id=?1", ids.hiro!, t0 - 40 * DAY);
  const again = await pair(3 * DAY, 'mayu', 'hiro'); await talk(again, [[60 * HOUR, 'hiro', '今夜会えますか?'], [59 * HOUR, 'mayu', 'まだ会うのは早いので、もう少し話したいです。'], [58 * HOUR, 'hiro', '変な人なんだから、いきなり会うくらい普通でしょう。来ないなら怒ります。']]);
  await tell(20 * HOUR, 'mayu', 'hiro', 'ひろ', again, 3, '断っても続けてくる、暴言', '');
  // 3人からブロックされた人
  for (const x of ['yui', 'aya', 'mayu']) await at(6 * DAY, () => block(d, ids[x]!, ids.ryo!));
  const sessions: Record<string, string> = {}; for (const a of ['misaki', 'kenta']) sessions[a] = await startSession(d, ids[a]!);
  return { sessions, main };
}
