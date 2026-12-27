import { DatabaseSync } from 'node:sqlite';
import { randomInt } from 'node:crypto';
import { nightsOf } from '../public/js/rules.js';

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 헷갈리는 I, L, O, 0, 1 제외
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

export class TakenError extends Error {}

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','blocked')),
      site TEXT NOT NULL, date_from TEXT NOT NULL, date_to TEXT NOT NULL,
      people INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
      car TEXT NOT NULL DEFAULT '', memo TEXT NOT NULL DEFAULT '',
      refund_rate INTEGER,
      created_at TEXT NOT NULL, cancelled_at TEXT
    );
    -- (자리, 밤)이 기본 키라서 같은 밤이 두 번 팔릴 수 없습니다.
    CREATE TABLE IF NOT EXISTS nights (
      site TEXT NOT NULL, night TEXT NOT NULL,
      booking_id INTEGER NOT NULL REFERENCES bookings(id),
      PRIMARY KEY (site, night)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
  `);

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const byId = (id) => db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);

  return {
    close: () => db.close(),

    booked(from, to) {
      const out = {};
      for (const r of db.prepare('SELECT site, night FROM nights WHERE night >= ? AND night < ?').all(from, to))
        (out[r.site] ??= []).push(r.night);
      return out;
    },

    create(b, status = 'pending') {
      return tx(() => {
        const taken = db.prepare('SELECT 1 FROM nights WHERE site = ? AND night >= ? AND night < ?').get(b.site, b.from, b.to);
        if (taken) throw new TakenError();
        const { lastInsertRowid: id } = db.prepare(`
          INSERT INTO bookings (code, status, site, date_from, date_to, people, total, name, phone, car, memo, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(newCode(), status, b.site, b.from, b.to, b.people ?? 0, b.total ?? 0, b.name ?? '',
            b.phone ?? '', b.car ?? '', b.memo ?? '', new Date().toISOString());
        const add = db.prepare('INSERT INTO nights (site, night, booking_id) VALUES (?,?,?)');
        for (const n of nightsOf(b.from, b.to)) add.run(b.site, n, id);
        return byId(id);
      });
    },

    find: (code, phone) =>
      db.prepare("SELECT * FROM bookings WHERE code = ? AND phone = ? AND status != 'blocked'").get(code, phone),
    get: byId,

    confirm(id) {
      return db.prepare("UPDATE bookings SET status = 'confirmed' WHERE id = ? AND status = 'pending'").run(id).changes > 0;
    },

    cancel(id, refundRate) {
      return tx(() => {
        const { changes } = db.prepare(`UPDATE bookings SET status = 'cancelled', refund_rate = ?, cancelled_at = ?
          WHERE id = ? AND status != 'cancelled'`).run(refundRate, new Date().toISOString(), id);
        db.prepare('DELETE FROM nights WHERE booking_id = ?').run(id);
        return changes > 0;
      });
    },

    settings: () => JSON.parse(db.prepare('SELECT json FROM settings WHERE id = 1').get()?.json ?? 'null'),
    saveSettings: (s) => db.prepare('INSERT OR REPLACE INTO settings (id, json) VALUES (1, ?)').run(JSON.stringify(s)),
    hasNights: (site, since) => !!db.prepare('SELECT 1 FROM nights WHERE site = ? AND night >= ?').get(site, since),

    list: (since) =>
      db.prepare('SELECT * FROM bookings WHERE date_to >= ? ORDER BY date_from, site').all(since),
  };
}
