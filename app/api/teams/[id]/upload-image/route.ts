import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logging/safe-logger';
import { createServerClient } from '@/lib/supabase/server';

const imageFormats = [
  { extension: 'png', type: 'image/png', matches: (bytes: Buffer) =>
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { extension: 'jpg', type: 'image/jpeg', matches: (bytes: Buffer) =>
    bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) },
  { extension: 'gif', type: 'image/gif', matches: (bytes: Buffer) =>
    ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) },
  { extension: 'webp', type: 'image/webp', matches: (bytes: Buffer) =>
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' },
  { extension: 'avif', type: 'image/avif', matches: (bytes: Buffer) =>
    bytes.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(bytes.toString('ascii', 8, 12)) },
  { extension: 'bmp', type: 'image/bmp', matches: (bytes: Buffer) =>
    bytes.length === 12 && bytes.toString('ascii', 0, 2) === 'BM' },
];

type ImageTeam = { id: string; coach_id: string; image_url: string | null };
type SessionClient = ReturnType<typeof createServerClient>;
type RouteContext = { params: Promise<{ id: string }> };

async function loadOwnedTeam(teamId: string) {
  const supabase = createServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return { failure: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const;
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles').select('role').eq('id', user.id).single();
  if (profileError || (profile?.role !== 'coach' && profile?.role !== 'admin')) {
    return { failure: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const;
  }
  const actingCoachId = profile.role === 'admin'
    ? (await cookies()).get('admin_coach_id')?.value
    : user.id;
  if (!actingCoachId) {
    return { failure: NextResponse.json({ error: 'Select a coach context to edit' }, { status: 403 }) } as const;
  }

  const { data: team, error: teamError } = await supabase
    .from('teams').select('id,coach_id,image_url').eq('id', teamId).single();
  if (teamError || !team) {
    return { failure: NextResponse.json({ error: 'Team not found' }, { status: 404 }) } as const;
  }
  if (team.coach_id !== actingCoachId) {
    return { failure: NextResponse.json({ error: 'Target not owned by selected coach' }, { status: 403 }) } as const;
  }

  return { supabase, team } as const;
}

function uploadPrefix(team: ImageTeam) {
  return '_team_uploads/' + team.coach_id + '/' + team.id + '/';
}

async function changeImagePointer(supabase: SessionClient, team: ImageTeam, next: string | null) {
  const update = supabase.from('teams').update({ image_url: next })
    .eq('id', team.id).eq('coach_id', team.coach_id);
  const matching = team.image_url === null
    ? update.is('image_url', null)
    : update.eq('image_url', team.image_url);
  return matching.select('id').maybeSingle();
}

async function removeTeamObject(supabase: SessionClient, team: ImageTeam, path: string | null) {
  if (!path) return;
  const publishedPrefix = '_team_published/' + team.coach_id + '/' + team.id;
  const prefix = uploadPrefix(team);
  const isUploaded = path.startsWith(prefix)
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|gif|webp|avif|bmp)$/.test(path.slice(prefix.length));
  if (!isUploaded && path !== publishedPrefix + '.png' && path !== publishedPrefix + '.jpg') return;

  try {
    const { error } = await supabase.storage.from('team-images').remove([path]);
    if (error) logger.error('Team image cleanup failed');
  } catch {
    logger.error('Team image cleanup failed');
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const { id: teamId } = await params;
    const context = await loadOwnedTeam(teamId);
    if (context.failure) return context.failure;
    const { supabase, team } = context;
    if (!team.image_url) return NextResponse.json({ success: true });

    const { data: changed, error } = await changeImagePointer(supabase, team, null);
    if (error) {
      logger.error('Team image unlink failed');
      return NextResponse.json({ error: 'Failed to remove team image' }, { status: 500 });
    }
    if (!changed) return NextResponse.json({ error: 'Team image changed; refresh and retry' }, { status: 409 });

    await removeTeamObject(supabase, team, team.image_url);
    return NextResponse.json({ success: true });
  } catch {
    logger.error('Team image delete failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const { id: teamId } = await params;
    const context = await loadOwnedTeam(teamId);
    if (context.failure) return context.failure;
    const { supabase, team } = context;

    const file = (await request.formData()).get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }
    const header = Buffer.from(await file.slice(0, 12).arrayBuffer());
    const format = imageFormats.find(({ matches }) => matches(header));
    if (!format || (file.type && file.type !== format.type)) {
      return NextResponse.json({ error: 'Unsupported or invalid image file' }, { status: 400 });
    }

    const filePath = uploadPrefix(team) + randomUUID() + '.' + format.extension;
    const { error: uploadError } = await supabase.storage.from('team-images')
      .upload(filePath, file, { contentType: format.type, upsert: false, cacheControl: '3600' });
    if (uploadError) {
      logger.error('Team image upload failed');
      return NextResponse.json({ error: 'Failed to upload image' }, { status: 500 });
    }

    const { data: changed, error: linkError } = await changeImagePointer(supabase, team, filePath);
    if (linkError) {
      // A definite permission failure did not write the pointer. Retain the
      // immutable object if the status of a transport failure is uncertain.
      if (linkError.code === '42501') await removeTeamObject(supabase, team, filePath);
      logger.error('Team image link failed');
      return NextResponse.json({ error: 'Failed to update team image' }, { status: 500 });
    }
    if (!changed) {
      await removeTeamObject(supabase, team, filePath);
      return NextResponse.json({ error: 'Team image changed; refresh and retry' }, { status: 409 });
    }

    await removeTeamObject(supabase, team, team.image_url);
    return NextResponse.json({ success: true, image_url: filePath });
  } catch {
    logger.error('Team image upload request failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
