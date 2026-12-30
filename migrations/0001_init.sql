-- 時刻はすべてUTCのミリ秒。氏名、住所、電話番号、書類の番号、生まれた月日、位置情報は、どの表にも持たない。

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  person_key TEXT NOT NULL,            -- メールアドレスから作る照合用の値。元のアドレスには戻せない
  email_hash TEXT UNIQUE,              -- ログイン用。退会すると NULL
  email_enc TEXT,                      -- 送信用(暗号化)。退会すると NULL
  gender TEXT CHECK (gender IN ('f','m')),
  seeking TEXT CHECK (seeking IN ('f','m','any')), -- 出会いたい相手の性別。お互いに合うときだけ見える
  want_min INTEGER NOT NULL DEFAULT 18, want_max INTEGER NOT NULL DEFAULT 100, -- さがすときの年齢。本人の画面だけで使う
  birth_year INTEGER,
  area TEXT,                           -- 登録した都道府県。位置情報は使わない
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','left')), -- paused: 1回目の迷惑行為で7日間止まっている
  age_status TEXT NOT NULL DEFAULT 'none' CHECK (age_status IN ('none','pending','approved','rejected')),
  likes_seen_at INTEGER NOT NULL DEFAULT 0,
  agreed_at INTEGER,                   -- 規約と、終わった会話を30日残すことへの同意
  created_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL DEFAULT 0,  -- 最後にログインしたか、年齢確認が動いた時刻。登録の途中で止まった人を消すために使う
  paused_until INTEGER,                -- 停止が終わる時刻
  warned INTEGER NOT NULL DEFAULT 0,   -- 1: 警告をまだ読んでいない
  left_at INTEGER
);
CREATE INDEX users_person ON users (person_key);
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL, job TEXT NOT NULL,
  weird TEXT NOT NULL CHECK (json_array_length(weird) BETWEEN 1 AND 3) -- 自分が変だと思うところ。1〜3つの文の並び(JSON)
);
CREATE TABLE photos (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at INTEGER NOT NULL
);
CREATE TABLE age_checks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_type TEXT,                       -- 確かめ終わると NULL
  file_key TEXT,                       -- 確かめ終わると NULL
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  reason TEXT,
  submitted_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX age_one_open ON age_checks (user_id) WHERE status='pending';
CREATE TABLE file_drafts (k TEXT PRIMARY KEY, at INTEGER NOT NULL); -- 置く前に書く控え。途中で落ちたら、これを見て消す

CREATE TABLE login_codes (
  ticket_hash TEXT PRIMARY KEY, email_hash TEXT NOT NULL, code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX login_codes_email ON login_codes (email_hash);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE rate_limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE banned (person_key TEXT PRIMARY KEY, until INTEGER NOT NULL);
-- 迷惑行為の記録。1つの通報につき1行まで。退会して登録し直しても引き継ぐ。until は退会した人の期限
CREATE TABLE strikes (report_id TEXT PRIMARY KEY, person_key TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER);
CREATE INDEX strikes_person ON strikes (person_key);

CREATE TABLE likes (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX likes_to ON likes (to_id, created_at);
CREATE TABLE passes (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (from_id, to_id)
);
CREATE TABLE blocks (from_key TEXT NOT NULL, to_key TEXT NOT NULL, at INTEGER NOT NULL, from_until INTEGER, to_until INTEGER, PRIMARY KEY (from_key, to_key));
CREATE INDEX blocks_to ON blocks (to_key, at);

CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  a_name TEXT NOT NULL, b_name TEXT NOT NULL,  -- 終わったあとの一覧に出す名前
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT CHECK (end_reason IN ('ended','blocked','left')), -- 理由は相手に見せない
  a_read_at INTEGER NOT NULL DEFAULT 0, b_read_at INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL, last_sender TEXT,
  talked INTEGER NOT NULL DEFAULT 0,   -- 1: aが送った 2: bが送った 3: 2人とも送った
  CHECK (a_id < b_id)
);
CREATE INDEX matches_a ON matches (a_id);
CREATE INDEX matches_b ON matches (b_id);
CREATE TABLE pairs (                   -- 一度マッチした2人。お互いに二度と出さないために使う
  a_key TEXT NOT NULL, b_key TEXT NOT NULL, a_until INTEGER, b_until INTEGER, -- 退会した側の期限
  PRIMARY KEY (a_key, b_key), CHECK (a_key < b_key)
);
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL, body_enc TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX messages_match ON messages (match_id, seq);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_key TEXT NOT NULL, target_name TEXT NOT NULL,
  category TEXT NOT NULL, detail_enc TEXT,
  evidence_enc TEXT,                   -- 通報した人が選んだメッセージだけ
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')), action TEXT,
  created_at INTEGER NOT NULL, closed_at INTEGER
);
-- 首都圏の外の人。開いたときに知らせるためだけに持つ
CREATE TABLE waitlist (email_hash TEXT PRIMARY KEY, email_enc TEXT NOT NULL, area TEXT NOT NULL, created_at INTEGER NOT NULL);
-- 件数だけ。だれのことかは残さない。month はマッチした月(日本時間)
CREATE TABLE stats (month TEXT NOT NULL, k TEXT NOT NULL CHECK (k IN ('matched','talked','ended')), n INTEGER NOT NULL, PRIMARY KEY (month, k));
CREATE TABLE audit_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, at INTEGER NOT NULL);
