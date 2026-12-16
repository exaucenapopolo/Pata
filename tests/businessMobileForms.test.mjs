import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const businessPage = fs.readFileSync('src/app/(app)/businesses/[businessId]/page.jsx', 'utf8');
const teamPage = fs.readFileSync('src/app/(app)/businesses/[businessId]/team/page.jsx', 'utf8');
const styles = fs.readFileSync('src/app/globals.css', 'utf8');
const modal = fs.readFileSync('src/components/ui/Modal.jsx', 'utf8');
const modalCount = (source) => source.split('<Modal open={Boolean(').length - 1;

test('les espaces entreprise conservent une largeur fluide et évitent les débordements des champs', () => {
  assert.match(businessPage, /business-workspace mx-auto w-full min-w-0 max-w-6xl/);
  assert.match(teamPage, /business-workspace mx-auto w-full min-w-0 max-w-4xl/);
  assert.match(styles, /\.business-workspace form input:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\)/);
  assert.match(styles, /max-width: 100%;\s*min-width: 0;/);
});

test('les formulaires entreprise passent en une colonne sur les petits écrans', () => {
  assert.match(styles, /@media \(max-width: 479px\)[\s\S]*?\.business-workspace form \.grid-cols-2,[\s\S]*?grid-template-columns: minmax\(0, 1fr\) !important/);
  assert.match(styles, /\.business-workspace form \.grid-cols-3/);
});

test('les formulaires professionnels utilisent le Modal partagé dans Entreprise et Équipe', () => {
  assert.ok(businessPage.includes("import { Modal } from '@/components/ui/Modal';"));
  assert.ok(teamPage.includes("import {Modal} from '@/components/ui/Modal';"));
  assert.equal(modalCount(businessPage), 8);
  assert.equal(modalCount(teamPage), 3);
  assert.ok(styles.includes('.business-modal-body'));
  assert.ok(styles.includes('.pata-modal-footer'));
  assert.match(modal, /footer \? <div className="pata-modal-footer/);
});

test('les fenêtres professionnelles gardent leurs actions visibles sur mobile et ordinateur', () => {
  assert.equal((businessPage.split('footer={').length - 1), 8);
  assert.equal((teamPage.split('footer={').length - 1), 3);
  assert.ok(businessPage.includes('form="business-profile-form"'));
  assert.ok(businessPage.includes('form="business-transaction-form"'));
  assert.ok(teamPage.includes('form="business-person-form"'));
  assert.ok(teamPage.includes('Supprimer'));
  assert.match(styles, /\.business-modal-body\s*\{[\s\S]*?flex: 1 1 auto;[\s\S]*?min-height: 0;[\s\S]*?overflow-y: auto;/);
  assert.match(styles, /\.pata-modal-footer\s*\{/);
});

test('les boutons Fermer des modales entreprise déclenchent bien la fermeture', () => {
  assert.ok(!businessPage.includes("onClose={() => { () => setPaymentTarget(null); }}"));
  assert.ok(!businessPage.includes("onClose={() => { () => { setSelectedPaymentLink"));
  assert.ok(!businessPage.includes("onClose={() => { () => { setDeletePaymentLinkTarget"));
});
