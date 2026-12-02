import { NextResponse } from 'next/server';
import { adminAuth } from '@/lib/firebase/admin';
import { getBusinessCaptureOptions } from '@/lib/business/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, context) {
  try {
    const authorization = request.headers.get('authorization') || '';
    if (!authorization.startsWith('Bearer ')) {
      return NextResponse.json({ success: false, error: 'Session expirée. Reconnecte-toi puis réessaie.' }, { status: 401 });
    }
    const decoded = await adminAuth.verifyIdToken(authorization.slice(7));
    const businessId = String(context?.params?.businessId || '').trim();
    if (!businessId || businessId.includes('/')) {
      return NextResponse.json({ success: false, error: 'Entreprise invalide.' }, { status: 400 });
    }
    const businessResources = await getBusinessCaptureOptions(decoded.uid, businessId);
    return NextResponse.json({ success: true, businessResources });
  } catch (error) {
    const status = Number(error?.status) || (/token|session|auth/i.test(String(error?.message || '')) ? 401 : 500);
    if (status >= 500) console.error('[PATA BUSINESS CAPTURE OPTIONS]', error?.message || error);
    return NextResponse.json({
      success: false,
      code: error?.code || 'BUSINESS_CAPTURE_OPTIONS_ERROR',
      error: error?.message || 'Impossible de charger les fiches de cette entreprise.',
    }, { status });
  }
}
