import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('le support propose trois profils illustratifs avec des avatars de la même équipe', () => {
  const agents = read('src/lib/support/agents.mjs');
  assert.match(agents, /SUPPORT_AGENTS/);
  assert.match(agents, /id: 'amina'/);
  assert.match(agents, /id: 'david'/);
  assert.match(agents, /id: 'esther'/);
  assert.equal((agents.match(/images\.pexels\.com\/photos\//g) || []).length, 3);
  assert.match(agents, /getSupportAgent/);
});

test('les conversations côté utilisateur affichent le conseiller attribué et les avatars des interlocuteurs', () => {
  const page = read('src/app/support/page.js');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(page, /item\.supportAgentName \|\| getSupportAgent\(item\.id\)\.name/);
  assert.match(page, /item\.supportAgentAvatar \|\| getSupportAgent\(item\.id\)\.avatar/);
  assert.doesNotMatch(page, /ShieldCheck/);
  assert.match(thread, /const title = adminMode \?/);
  assert.match(thread, /supportAgent\.name/);
  assert.match(thread, /ChatAvatar src=\{supportAgent\.avatar\}/);
  assert.match(thread, /message\.senderPhotoURL/);
  assert.doesNotMatch(thread, /ShieldCheck/);
});

test('les trois fonds financiers sont sélectionnables et conservés par utilisateur et conversation', () => {
  const agents = read('src/lib/support/agents.mjs');
  const thread = read('src/components/support/SupportThread.jsx');
  const styles = read('src/app/theme-overrides.css');
  assert.equal((agents.match(/id: '(savings|wallet|growth)'/g) || []).length, 3);
  assert.match(thread, /wallpaperStorageKey/);
  assert.match(thread, /localStorage\.getItem\(wallpaperStorageKey\)/);
  assert.match(thread, /localStorage\.setItem\(wallpaperStorageKey, wallpaper\)/);
  assert.match(thread, /SUPPORT_WALLPAPERS\.map/);
  assert.match(thread, /data-wallpaper=\{adminMode \? \(conversation\?\.wallpaper \|\| 'savings'\) : wallpaper\}/);
  assert.match(styles, /\.pata-chat-wallpaper\[data-wallpaper="savings"\]/);
  assert.match(styles, /\.pata-chat-wallpaper\[data-wallpaper="wallet"\]/);
  assert.match(styles, /\.pata-chat-wallpaper\[data-wallpaper="growth"\]/);
});

test('les boutons flottants IA et support ont des positions distinctes sur Android et PWA', () => {
  const assistant = read('src/components/ai/AssistantButton.jsx');
  const support = read('src/components/support/SupportLauncher.jsx');
  assert.match(assistant, /right-\[5\.35rem\]/);
  assert.match(assistant, /z-\[96\]/);
  assert.match(support, /right-4/);
  assert.match(support, /z-\[95\]/);
  assert.match(support, /Support Pata/);

  const smsImport = read('src/components/SmsImportCoordinator.jsx');
  assert.match(smsImport, /bottom-\[calc\(10rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(smsImport, /lg:left-1\/2/);
  assert.match(smsImport, /z-\[46\]/);
});

test('la progression de navigation reste animée sans masquer ni bloquer les pages', () => {
  const progress = read('src/components/layout/AppNavigationProgress.jsx');
  const styles = read('src/app/theme-overrides.css');
  assert.match(progress, /pata-route-progress/);
  assert.match(progress, /<span \/>/);
  assert.doesNotMatch(progress, /pata-navigation-loading-overlay|AppLoadingScreen/);
  assert.match(styles, /\.pata-route-progress \{[^}]*pointer-events:\s*none/);
});

test('la liste du support reste séparée des conversations affichées en plein écran', () => {
  const page = read('src/app/support/page.js');
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  const thread = read('src/components/support/SupportThread.jsx');
  assert.match(page, /pata-support-page flex h-\[100dvh\]/);
  assert.match(inbox, /pata-admin-support-inbox flex h-full min-h-0 flex-col/);
  assert.match(inbox, /Nombre de conversations non lues/);
  assert.match(inbox, /!selectedId && !composeOpen/);
  assert.match(inbox, /adminFullscreen/);
  assert.ok(thread.includes("adminFullscreen ? 'min-h-0'"));
});

test('le retour et le statut de discussion sont distincts de la fermeture du module support', () => {
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  const page = read('src/app/support/page.js');
  const api = read('src/app/api/[...path]/route.js');
  assert.match(inbox, /onBack=\{backToList\}/);
  assert.match(inbox, /Fermer le support/);
  assert.match(inbox, /Clôturer/);
  assert.match(inbox, /Réouvrir/);
  assert.ok(api.includes("'support/close': { POST: handleSupportClose }"));
  assert.ok(api.includes("'support/reopen': { POST: handleSupportReopen }"));
  assert.match(page, /router\.back\(\)/);
  assert.doesNotMatch(inbox, /title="Fermer l’affichage de cette conversation"/);
  assert.doesNotMatch(inbox, /else if \(!selectedId && next\[0\]\)/);
});

test('le conseiller affiche le thème enregistré par le client sans proposer de sélecteur côté support', () => {
  const thread = read('src/components/support/SupportThread.jsx');
  const api = read('src/app/api/[...path]/route.js');
  assert.match(thread, /conversation\?\.wallpaper \|\| 'savings'/);
  assert.match(thread, /support\/wallpaper/);
  assert.match(api, /wallpaper: \['savings', 'wallet', 'growth'\]\.includes\(data\.wallpaper\)/);
  assert.match(api, /Le fond de discussion est choisi par le client/);
});

test('la reformulation locale offre un aperçu modifiable avant validation', () => {
  const thread = read('src/components/support/SupportThread.jsx');
  const helper = read('src/lib/support/localRewriter.mjs');
  assert.match(thread, /Reformuler/);
  assert.match(thread, /Aperçu modifiable avant l’envoi/);
  assert.match(thread, /Utiliser cette version/);
  assert.match(thread, /reformulateSupportMessage/);
  assert.match(helper, /SUPPORT_REWRITE_OPTIONS/);
});

test('les accusés de lecture se synchronisent même lorsque le fil ne reçoit aucun nouveau message', () => {
  const thread = read('src/components/support/SupportThread.jsx');
  const api = read('src/app/api/[...path]/route.js');
  assert.match(thread, /counterpartSeenAt/);
  assert.match(thread, /counterpartSeenMillis >= timestampMillis\(message\.createdAt\)/);
  assert.match(api, /lastSeenByAdminAt: supportTimestamp\(data\.lastSeenByAdminAt\)/);
  assert.match(api, /lastSeenByUserAt: supportTimestamp\(data\.lastSeenByUserAt\)/);
  assert.match(api, /counterpartSeenMillis >= timestampMillis\(createdAt\)/);
  assert.match(api, /\.\.\.\(role === 'admin' \? \{ lastSeenByAdminAt: now \} : \{ lastSeenByUserAt: now \}\)/);
  assert.match(api, /supportTimestamp\(data\.readAt \|\| readAtFromConversation\)/);
});


test('la liste administrateur affiche les photos de profil officielles du compte Pata', () => {
  const inbox = read('src/components/admin/AdminSupportInbox.jsx');
  const api = read('src/app/api/[...path]/route.js');
  const helper = read('src/lib/support/profilePhoto.mjs');
  assert.match(inbox, /src=\{item\.userPhotoURL\}/);
  assert.match(inbox, /referrerPolicy="no-referrer"/);
  assert.match(api, /isValidSupportProfilePhotoURL/);
  assert.match(helper, /raw\.githubusercontent\.com/);
  assert.match(helper, /isValidCloudinaryAvatarUrl/);
});
