import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('les imports SMS proposent le compte personnel par défaut et les comptes entreprise modifiables', () => {
  const component = read('src/components/SmsImportCoordinator.jsx');
  assert.match(component, /scope: 'personal'/);
  assert.match(component, /Compte personnel/);
  assert.match(component, /Entreprise/);
  assert.match(component, /Caisse ou compte de l’entreprise/);
  assert.match(component, /useCustomCategories\('expense'\)/);
  assert.match(component, /useCustomCategories\('income'\)/);
  assert.match(component, /allExpenseCategories\.filter/);
  assert.match(component, /allIncomeCategories\.filter/);
});

test('les entrées et sorties SMS ordinaires sont enregistrées dans le registre entreprise', () => {
  const route = read('src/app/api/sms-import/route.js');
  assert.match(route, /const scope = body\.scope === 'business' \? 'business' : 'personal'/);
  assert.match(route, /createBusinessTransaction\(uid, effectiveBusinessId/);
  assert.match(route, /accountId: effectiveBusinessAccountId/);
  assert.match(route, /requestId: 'sms_' \+ ref\.id/);
  assert.match(route, /business: true/);
  assert.match(route, /target = effectiveScope === 'business'/);
  assert.match(route, /encodeURIComponent\(effectiveBusinessId\)/);
  assert.match(route, /isAllowedBusinessCategory\(categoryId, operationType\)/);
});

test('les retraits, factures et remboursements gardent leur traitement personnel spécifique', () => {
  const component = read('src/components/SmsImportCoordinator.jsx');
  const route = read('src/app/api/sms-import/route.js');
  assert.match(component, /item\.eventType !== 'withdrawal' && item\.billPayment !== true/);
  assert.match(component, /Un retrait Mobile Money est un transfert vers les espèces/);
  assert.match(route, /item\.eventType === 'withdrawal'.*reste dans le parcours personnel/);
  assert.match(route, /recordBill \|\| item\.billPayment === true \|\| repaymentDebtId/);
  assert.match(route, /categoryId === 'debt_repayment'/);
});

test('le choix entreprise d’un import reste stable lors d’une nouvelle tentative', () => {
  const route = read('src/app/api/sms-import/route.js');
  assert.match(route, /const effectiveScope = item\.scope === 'business' \? 'business' : scope/);
  assert.match(route, /const effectiveBusinessId = item\.scope === 'business' \? String\(item\.businessId \|\| ''\) : businessId/);
  assert.match(route, /const effectiveBusinessAccountId = item\.scope === 'business' \? String\(item\.businessAccountId \|\| ''\) : businessAccountId/);
});


test('les catégories professionnelles sont indépendantes des catégories personnelles', () => {
  const catalog = read('src/lib/business/categories.mjs');
  const sms = read('src/components/SmsImportCoordinator.jsx');
  const manual = read('src/app/(app)/businesses/[businessId]/page.jsx');
  const server = read('src/lib/business/server.js');
  assert.match(catalog, /stock_replenishment/);
  assert.match(catalog, /supplier_payment/);
  assert.match(catalog, /professional_services/);
  assert.match(catalog, /BUSINESS_INCOME_CATEGORIES/);
  assert.match(sms, /choice\.scope === 'business'[\s\S]{0,180}BUSINESS_EXPENSE_CATEGORIES/);
  assert.match(sms, /scope === 'business'[\s\S]{0,120}BUSINESS_INCOME_CATEGORIES/);
  assert.match(manual, /transactionForm\.type==='expense'\?BUSINESS_EXPENSE_CATEGORIES:BUSINESS_INCOME_CATEGORIES/);
  assert.match(server, /allowedCategoryIds\.has\(category\.categoryId\)/);
});

test('le bouton du support est une icône de message seule, accessible et sans libellé redondant', () => {
  const launcher = read('src/components/support/SupportLauncher.jsx');
  assert.match(launcher, /MessageCircle/);
  assert.match(launcher, /aria-label=.*Contacter le service client Pata/);
  assert.match(launcher, /h-14 w-14/);
  assert.doesNotMatch(launcher, /Besoin d’aide|Écrire au service client|<Headset/);
});
