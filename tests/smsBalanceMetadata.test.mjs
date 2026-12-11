import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('le nouveau solde traverse la chaîne native et la vérification de l’import SMS', () => {
  const jsParser = read('src/lib/sms/parseMobileMoneySms.mjs');
  const javaParser = read('native/android/com/pata/app/PataMobileMoneyParser.java');
  const receiver = read('native/android/com/pata/app/PataSmsReceiver.java');
  const worker = read('native/android/com/pata/app/PataSmsSyncWorker.java');
  const api = read('src/app/api/sms-import/route.js');
  const component = read('src/components/SmsImportCoordinator.jsx');
  assert.match(jsParser, /parseNewBalance/);
  assert.match(javaParser, /detectNewBalance/);
  assert.match(receiver, /putDouble\("newBalance"/);
  assert.match(worker, /payload\.put\("newBalance"/);
  assert.match(api, /const newBalance = body\.newBalance/);
  assert.match(api, /newBalance: newBalance == null \? null : newBalance/);
  assert.match(component, /newBalance: parsed\.newBalance/);
  assert.match(component, /Nouveau solde après opération/);
  assert.match(component, /money\.format\(item\.amount\)/);
});
