// Illustrative support profiles used to make the support conversation feel personal.
// Photos are free Pexels images; the names are interface personas, not employee records.
export const SUPPORT_AGENTS = Object.freeze([
  {
    id: 'amina',
    name: 'Ella',
    role: 'Conseillère Pata',
    avatar: 'https://images.pexels.com/photos/7689684/pexels-photo-7689684.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop',
  },
  {
    id: 'david',
    name: 'Exaucé',
    role: 'Conseiller Pata',
    avatar: 'https://images.pexels.com/photos/30004312/pexels-photo-30004312.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop',
  },
  {
    id: 'esther',
    name: 'Diane',
    role: 'Conseillère Pata',
    avatar: 'https://images.pexels.com/photos/30712828/pexels-photo-30712828.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop',
  },
]);

export const SUPPORT_WALLPAPERS = Object.freeze([
  { id: 'savings', label: 'Épargne', description: 'Pièces et économies' },
  { id: 'wallet', label: 'Portefeuille', description: 'Billets et portefeuille' },
  { id: 'growth', label: 'Objectifs', description: 'Progression et projets' },
]);

export function getSupportAgent(conversationId = '') {
  const key = String(conversationId || 'new-support');
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (Math.imul(hash, 31) + key.charCodeAt(index)) | 0;
  }
  return SUPPORT_AGENTS[(hash >>> 0) % SUPPORT_AGENTS.length];
}
