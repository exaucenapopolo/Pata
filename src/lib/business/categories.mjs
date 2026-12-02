export const BUSINESS_EXPENSE_CATEGORIES = [
  ['purchases', 'Achats de marchandises', 'Goods purchases'],
  ['supplier_payment', 'Paiement fournisseur', 'Supplier payment'],
  ['stock_replenishment', 'Ravitaillement / réapprovisionnement du stock', 'Stock replenishment'],
  ['raw_materials', 'Matières premières', 'Raw materials'],
  ['subcontracting', 'Sous-traitance', 'Subcontracting'],
  ['professional_services', 'Prestations de services', 'Professional services'],
  ['rent', 'Loyer et charges locatives', 'Rent and occupancy'],
  ['salaries', 'Salaires et rémunérations', 'Payroll and wages'],
  ['commissions', 'Commissions et honoraires', 'Commissions and fees'],
  ['utilities', 'Eau, électricité et télécommunications', 'Utilities and telecoms'],
  ['transport', 'Transport, livraison et logistique', 'Transport, delivery and logistics'],
  ['marketing', 'Marketing et publicité', 'Marketing and advertising'],
  ['taxes', 'Impôts, taxes et droits', 'Taxes and duties'],
  ['bank_fees', 'Frais bancaires et Mobile Money', 'Bank and mobile money fees'],
  ['maintenance', 'Entretien, réparation et maintenance', 'Repairs and maintenance'],
  ['office_supplies', 'Fournitures et matériel de bureau', 'Office supplies and equipment'],
  ['insurance', 'Assurances', 'Insurance'],
  ['travel', 'Déplacements et missions', 'Travel and missions'],
  ['software', 'Logiciels, hébergement et abonnements', 'Software, hosting and subscriptions'],
  ['training', 'Formation professionnelle', 'Professional training'],
  ['legal_accounting', 'Frais juridiques et comptables', 'Legal and accounting fees'],
  ['equipment', 'Équipements et investissements', 'Equipment and capital expenditure'],
  ['refunds', 'Remboursements clients', 'Customer refunds'],
  ['other', 'Autres dépenses professionnelles', 'Other business expenses'],
].map(([id, fr, en]) => ({ id, name: fr, label: fr, en }));

export const BUSINESS_INCOME_CATEGORIES = [
  ['sales', 'Ventes de marchandises', 'Goods sales'],
  ['services', 'Prestations de services', 'Service revenue'],
  ['subscriptions', 'Abonnements et contrats', 'Subscriptions and contracts'],
  ['commissions', 'Commissions reçues', 'Commissions received'],
  ['rent_received', 'Loyers et revenus locatifs', 'Rental income'],
  ['interest', 'Intérêts et produits financiers', 'Interest and financial income'],
  ['grants', 'Subventions et aides', 'Grants and assistance'],
  ['capital_contribution', 'Apports des associés', 'Partner contributions'],
  ['loan_received', 'Emprunts reçus', 'Loans received'],
  ['asset_sale', 'Vente d’actifs / équipements', 'Asset sales'],
  ['other_income', 'Autres revenus professionnels', 'Other business income'],
].map(([id, fr, en]) => ({ id, name: fr, label: fr, en }));

export const BUSINESS_EXPENSE_CATEGORY_IDS = new Set(BUSINESS_EXPENSE_CATEGORIES.map((item) => item.id));
export const BUSINESS_INCOME_CATEGORY_IDS = new Set(BUSINESS_INCOME_CATEGORIES.map((item) => item.id));

export function getBusinessCategoryLabel(type, id, language = 'fr') {
  const list = type === 'income' ? BUSINESS_INCOME_CATEGORIES : BUSINESS_EXPENSE_CATEGORIES;
  const category = list.find((item) => item.id === id);
  return category ? (language === 'en' ? category.en : category.name) : '';
}
