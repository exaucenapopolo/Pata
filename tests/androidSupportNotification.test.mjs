import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('la notification Android du support utilise RemoteInput sans remplacer le service push de manière incomplète', () => {
  const service = read('native/android/com/pata/app/PataSupportMessagingService.java');
  const plugin = read('native/android/com/pata/app/PataQuickCapturePlugin.java');
  const receiver = read('native/android/com/pata/app/PataQuickCaptureReceiver.java');
  const worker = read('native/android/com/pata/app/PataSupportReplyWorker.java');

  assert.match(service, /extends MessagingService/);
  assert.match(service, /super\.onMessageReceived\(remoteMessage\)/);
  assert.match(service, /"support_chat"/);
  assert.match(service, /supportReplyToken/);
  assert.match(plugin, /showSupportReplyNotification/);
  assert.match(plugin, /new RemoteInput\.Builder\(PataQuickCaptureReceiver\.SUPPORT_REMOTE_KEY\)/);
  assert.match(plugin, /\.addRemoteInput\(remoteInput\)/);
  assert.match(plugin, /pata_support_reply_token/);
  assert.match(plugin, /showSupportNotification\(context, title, message, conversationId, true, replyToken\)/);
  assert.equal((worker.match(/String replyToken = getInputData\(\)\.getString\("support_reply_token"\)/g) || []).length, 1);
  assert.equal((worker.match(/payload\.put\("supportReplyToken"/g) || []).length, 1);
  assert.match(receiver, /ACTION_SUPPORT_REPLY\.equals\(action\)/);
  assert.match(receiver, /PataSupportReplyWorker\.enqueue/);
  assert.match(receiver, /pata_support_reply_token/);
  assert.match(worker, /\/api\/support\/messages/);
  assert.match(worker, /"clientMessageId"/);
  assert.match(worker, /"supportReplyToken"/);
  assert.match(worker, /ExistingWorkPolicy\.APPEND_OR_REPLACE/);
});

test('la préparation Capacitor copie les workers et installe le service FCM personnalisé', () => {
  const prepare = read('native/android/prepare-android.mjs');
  assert.match(prepare, /PataSupportReplyWorker\.java/);
  assert.match(prepare, /PataSupportMessagingService\.java/);
  assert.match(prepare, /PataSupportMessagingService/);
  assert.match(prepare, /tools:node="remove"/);
  assert.match(prepare, /SUPPORT_NOTIFICATION_REPLY/);
  assert.match(prepare, /firebaseMessagingVersion\s*=\s*'24\.0\.0'/);
  assert.match(prepare, /implementation "com\.google\.firebase:firebase-messaging:\$firebaseMessagingVersion"/);
  assert.ok(
    prepare.indexOf("if (!manifest.includes('com.pata.app.SUPPORT_NOTIFICATION_REPLY'))")
      > prepare.indexOf("if (!manifest.includes('PataQuickCaptureReceiver'))"),
    'Le filtre RemoteInput doit être ajouté après la création du récepteur Android.'
  );
});

test('le manifeste Android généré déclare le service natif et le récepteur RemoteInput', () => {
  const androidProjectDir = process.env.PATA_ANDROID_PROJECT_DIR;
  if (!androidProjectDir) return;
  const manifestPath = path.join(process.cwd(), androidProjectDir, 'app/src/main/AndroidManifest.xml');
  const manifest = fs.readFileSync(manifestPath, 'utf8');
  assert.match(manifest, /com\.pata\.app\.PataSupportMessagingService/);
  assert.match(manifest, /com\.pata\.app\.SUPPORT_NOTIFICATION_REPLY/);
  assert.match(manifest, /com\.google\.firebase\.MESSAGING_EVENT/);
});

test('les jetons FCM ne passent en data-only qu’après inscription depuis la nouvelle APK Android', () => {
  const api = read('src/app/api/[...path]/route.js');
  const settings = read('src/components/NotificationSettings.jsx');
  assert.match(settings, /async function postNativeToken\(path, user, token, supportRemoteInput = false\)/);
  assert.match(settings, /supportRemoteInput \? \{ supportRemoteInput: true \} : \{\}/);
  assert.match(settings, /postNativeToken\('\/api\/notifications\/subscribe', user, value, true\)/);
  assert.match(api, /supportRemoteInputTokens: FieldValue\.arrayUnion\(token\)/);
  assert.match(api, /supportRemoteInputTokens: FieldValue\.arrayRemove\(token\)/);
  assert.match(api, /Array\.isArray\(profile\.supportRemoteInputTokens\)\s*\?\s*profile\.supportRemoteInputTokens/);
  assert.match(api, /const nativeSupportReply = Boolean\(/);
  assert.match(api, /supportConversationId\s*&&\s*supportRemoteInputTokens\.has\(token\)/);
  assert.match(api, /\.\.\.\(!nativeSupportReply \? \{\s*notification:/);
  assert.match(api, /copy\.nativeReplyTokenRequired !== true \|\| nativeReplyToken/);
  assert.match(api, /nativeReplyTokenRequired: true/);
});

test('les réponses natives utilisent le stockage Firestore et évitent les doublons en cas de reprise réseau', () => {
  const api = read('src/app/api/[...path]/route.js');
  const worker = read('native/android/com/pata/app/PataSupportReplyWorker.java');
  assert.match(worker, /"clientMessageId"/);
  assert.match(api, /body\.clientMessageId/);
  assert.match(api, /createHash\('sha256'\)\.update\(decoded\.uid \+ ':' \+ clientMessageId\)/);
  assert.match(api, /if \(conversationData\.duplicate\)/);
  assert.match(api, /support-conversation:/);
  assert.match(api, /function createSupportNotificationReplyToken/);
  assert.match(api, /function verifySupportNotificationReplyToken/);
  assert.match(api, /const notificationReplyToken = String\(body\.supportReplyToken \|\| ''\)\.trim\(\)/);
  assert.match(api, /verifySupportNotificationReplyToken\(notificationReplyToken, decoded\.uid, conversationIdInput\)/);
  assert.match(api, /if \(notificationReplyToken && !notificationReplyAuthorized\)[\s\S]*?403\)/);
  assert.match(api, /const staffContext = await getSupportStaffContext\(decoded\)/);
  assert.match(api, /if \(conversationIdInput && !adminMode && current\.userId !== decoded\.uid\)/);
  assert.match(api, /existingMessageSnap\?\.exists/);
});

test('la session native des comptes gratuits est chiffrée sans démarrer les tâches Premium', () => {
  const coordinator = read('src/components/QuickCaptureCoordinator.jsx');
  const plugin = read('native/android/com/pata/app/PataQuickCapturePlugin.java');
  const supportSession = plugin.slice(plugin.indexOf('public void setSupportAuthSession'), plugin.indexOf('public void setAuthSession'));
  assert.match(coordinator, /await PataQuickCapture\.setSupportAuthSession\(nativeSession\)/);
  assert.match(coordinator, /await PataQuickCapture\.setAuthSession\(\{ \.\.\.nativeSession, premium: true \}\)/);
  assert.match(coordinator, /if \(!premium\)\s*\{[\s\S]*?setPersistentNotification\(\{ enabled: false/);
  assert.match(supportSession, /PataQuickCaptureAuthStore\.save/);
  assert.match(supportSession, /PataQuickCaptureReceiver\.schedulePending\(getContext\(\), uid\)/);
  assert.doesNotMatch(supportSession, /schedulePendingAI|PataFinanceWidgetWorker/);
});

test('la nouvelle version Android est supérieure à la version déjà distribuée', () => {
  const version = JSON.parse(read('public/android-version.json'));
  const prepare = read('native/android/prepare-android.mjs');
  const workflow = read('.github/workflows/android-apk.yml');
  assert.equal(version.version, '1.2.7');
  assert.equal(version.versionCode, 28);
  assert.match(prepare, /versionCode 28/);
  assert.match(prepare, /versionName "1\.2\.6"/);
  assert.match(workflow, /tag_name: android-v1\.2\.6/);
  assert.match(workflow, /name: Pata Android 1\.2\.6/);
});
