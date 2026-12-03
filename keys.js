import crypto from 'crypto';

// Ключі генеруються криптографічним ГВЧ (crypto.randomInt), а не Math.random:
// за кількома своїми ключами неможливо вгадати чужі.
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateKey(prefix = 'ZV') {
  const seg = () => Array.from({ length: 4 }, () => CHARS[crypto.randomInt(CHARS.length)]).join('');
  return `${prefix}-${seg()}-${seg()}-${seg()}`;
}
