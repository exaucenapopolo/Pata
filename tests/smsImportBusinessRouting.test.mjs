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

test('les retraits Mobile Money peuvent être transférés entre deux comptes de la même entreprise', () => {
  const component = read('src/components/SmsImportCoordinator.jsx');
  const route = read('src/app/api/sms-import/route.js');
  const server = read('src/lib/business/server.js');
  assert.match(component, /businessScopeAllowed = item\.billPayment !== true && !choice\.recordBill/);
  assert.match(component, /Compte qui reçoit les fonds/);
  assert.match(component, /businessDestinationAccountId/);
  assert.match(route, /recordBusinessCashWithdrawal\(uid, effectiveBusinessId/);
  assert.match(route, /effectiveBusinessDestinationAccountId/);
  assert.match(server, /export async function recordBusinessCashWithdrawal/);
  assert.match(server, /if \(sourceBalance < totalDebit\)/);
  assert.match(server, /feeTransactionRef/);
  assert.match(server, /cashBalance: FieldValue\.increment\(-feeAmount\)/);
  assert.match(server, /cashWithdrawals: FieldValue\.increment\(amount\)/);
  assert.doesNotMatch(route, /Un retrait Mobile Money est un transfert vers les espèces et reste dans le parcours personnel/);
  assert.match(route, /recordBill \|\| item\.billPayment === true \|\| repaymentDebtId/);
  assert.match(route, /categoryId === 'debt_repayment'/);
});

test('le choix entreprise d’un import reste stable lors d’une nouvelle tentative', () => {
  const component = read('src/components/SmsImportCoordinator.jsx');
  const route = read('src/app/api/sms-import/route.js');
  assert.match(route, /const effectiveScope = item\.scope === 'business' \? 'business' : item\.scope === 'personal' \? 'personal' : scope/);
  const categoryDeclaration = component.indexOf('const selectedCategoryId = recordBill');
  const supplierCategoryCheck = component.indexOf('const isSupplierCategory = scope');
  assert.ok(categoryDeclaration >= 0 && supplierCategoryCheck > categoryDeclaration,
    'la catégorie doit être déterminée avant de vérifier le rattachement fournisseur');
  assert.match(route, /const effectiveBusinessId = item\.scope === 'business' \? String\(item\.businessId \|\| ''\) : businessId/);
  assert.match(route, /const effectiveBusinessAccountId = effectiveScope === 'business'/);
  assert.match(route, /item\.scope === 'personal' \? 'personal' : scope/);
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
  assert.match(launcher, /aria-label=.*Ouvrir le support Pata/);
  assert.match(launcher, /h-14 w-14/);
  assert.doesNotMatch(launcher, /Besoin d’aide|Écrire au service client|<Headset/);
});


test('Quick Capture utilise les catégories professionnelles et rattache les pièces déjà enregistrées', () => {
  const component = read('src/components/QuickCaptureCoordinator.jsx');
  const route = read('src/app/api/quick-capture/route.js');
  const server = read('src/lib/business/server.js');
  const options = read('src/app/api/businesses/[businessId]/capture-options/route.js');
  assert.match(component, /BUSINESS_EXPENSE_CATEGORIES, BUSINESS_INCOME_CATEGORIES/);
  assert.match(component, /loadBusinessResources/);
  assert.match(component, /Fournisseur associé/);
  assert.match(component, /Membre de l’équipe à rémunérer/);
  assert.match(component, /Partenaire concerné/);
  assert.match(component, /Obligation existante à régler/);
  assert.match(component, /Facture client réglée/);
  assert.match(route, /BUSINESS_EXPENSE_CATEGORY_IDS\.has\(categoryId\)/);
  assert.match(route, /supplierId, personId, partnerId, clientId, investmentName/);
  assert.match(route, /recordBusinessDocumentPayment\(uid, businessId, 'obligations'/);
  assert.match(route, /recordBusinessDocumentPayment\(uid, businessId, 'invoices'/);
  assert.match(server, /SUPPLIER_REQUIRED/);
  assert.match(server, /PERSON_REQUIRED/);
  assert.match(server, /PARTNER_REQUIRED/);
  assert.match(server, /investmentName/);
  assert.match(server, /salary: 'salaries'/);
  assert.match(server, /commission: 'commissions'/);
  assert.match(server, /paymentMethod/);
  assert.match(options, /getBusinessCaptureOptions\(decoded\.uid, businessId\)/);
  assert.match(server, /export async function getBusinessCaptureOptions/);
  assert.match(server, /one access-context read for all the business records/i);
});

test('les imports SMS conservent les tiers choisis et les réutilisent lors d’une nouvelle tentative', () => {
  const component = read('src/components/SmsImportCoordinator.jsx');
  const route = read('src/app/api/sms-import/route.js');
  assert.match(component, /persistedBusinessChoice/);
  assert.match(component, /pendingBusinessIds/);
  assert.match(component, /loadBusinessResources\(id\)/);
  assert.match(component, /Fournisseur associé/);
  assert.match(component, /Partenaire concerné/);
  assert.match(component, /Obligation existante à régler/);
  assert.match(route, /effectiveSupplierId/);
  assert.match(route, /effectivePartnerId/);
  assert.match(route, /businessInvoiceId: effectiveBusinessInvoiceId/);
  assert.match(route, /recordBusinessDocumentPayment\(uid, effectiveBusinessId, 'invoices'/);
});


test('les frais SMS professionnels sont comptabilisés à part sans gonfler les règlements de factures ou obligations', () => {
  const route = read('src/app/api/sms-import/route.js');
  const server = read('src/lib/business/server.js');
  assert.match(route, /amount: accounting\.principalAmount/);
  assert.match(route, /categoryId: 'bank_fees'/);
  assert.match(route, /smsFeeRecord: true/);
  assert.match(server, /smsFeeAmount/);
  assert.match(server, /feeTransactionRef/);
});
