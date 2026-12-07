import { resolveActingRoster } from '@/lib/coaches/acting-roster';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logging/safe-logger';

const DownloadQuery = z.object({
  agreementId: z.string().uuid(),
  file: z.enum(['signed', 'manual']),
});

type AgreementDownloadRow = {
  signed_pdf_path: string | null;
  manual_uploaded_path: string | null;
  competitors: { coach_id: string | null } | null;
};

export async function GET(request: NextRequest) {
  try {
    const session = createServerClient();
    const { data: { user }, error: authError } = await session.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = request.nextUrl;
    const query = DownloadQuery.safeParse({
      agreementId: searchParams.get('agreementId'),
      file: searchParams.get('file'),
    });
    if (!query.success) {
      return NextResponse.json({ error: 'Invalid agreement or file selection' }, { status: 400 });
    }

    const { data: profile, error: profileError } = await session
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (profileError) throw profileError;

    const supabase = getServiceRoleSupabaseClient();
    const { data: agreement, error: agreementError } = await supabase
      .from('agreements')
      .select('signed_pdf_path, manual_uploaded_path, competitors!agreements_competitor_id_fkey(coach_id)')
      .eq('id', query.data.agreementId)
      .maybeSingle<AgreementDownloadRow>();
    if (agreementError) throw agreementError;
    if (!agreement) {
      return NextResponse.json({ error: 'Agreement not found' }, { status: 404 });
    }
    if (profile?.role !== 'admin') {
      const roster = await resolveActingRoster(session, user.id, null);
      if (!roster.ok || agreement.competitors?.coach_id !== roster.ownerId) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
    }

    const filePath = query.data.file === 'manual'
      ? agreement.manual_uploaded_path
      : agreement.signed_pdf_path;
    if (!filePath) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const { data, error } = await supabase.storage.from('signatures').download(filePath);
    if (error) throw error;

    const buffer = Buffer.from(await data.arrayBuffer());
    return new NextResponse(buffer, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="document.pdf"',
        'Content-Length': buffer.length.toString(),
        'Cache-Control': 'private, no-store',
      },
    });
  } catch {
    logger.error('Agreement download failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
