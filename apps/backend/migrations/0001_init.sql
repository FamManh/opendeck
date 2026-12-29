-- Mọi mốc thời gian là epoch mili giây (INTEGER).
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  passwordHash TEXT NOT NULL,
  displayName TEXT NOT NULL,
  avatar TEXT,
  createdAt INTEGER NOT NULL
);
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY, -- sha256 hex của token trong cookie
  userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL
);
CREATE INDEX auth_sessions_userId ON auth_sessions(userId);
CREATE TABLE password_resets (
  tokenHash TEXT PRIMARY KEY,
  userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL,
  usedAt INTEGER
);
CREATE INDEX password_resets_userId ON password_resets(userId);
CREATE TABLE guests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
-- Danh mục phòng. Trạng thái phòng nằm trong Durable Object `RoomObject`;
-- locked/requireApproval/itemsTotal/itemsDone là bản sao do object đó ghi sang.
CREATE TABLE rooms (
  slug TEXT PRIMARY KEY,
  ownerId TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  passwordHash TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  requireApproval INTEGER NOT NULL DEFAULT 0,
  itemsTotal INTEGER NOT NULL DEFAULT 0,
  itemsDone INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL
);
CREATE INDEX rooms_ownerId ON rooms(ownerId, createdAt);
-- Lần thử mật khẩu (đăng nhập, vào phòng) để chặn dò.
CREATE TABLE attempts (key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX attempts_key ON attempts(key, at);
CREATE INDEX attempts_at ON attempts(at);
