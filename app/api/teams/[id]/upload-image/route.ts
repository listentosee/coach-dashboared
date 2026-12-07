import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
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

const teamIdSchema = z.string().uuid();
const imageFileSchema = z.instanceof(File);

async function loadOwnedTeam(id: string) {
  const supabase = createServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const cookieStore = await cookies();
  const roster = await resolveActingRoster(supabase, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
  if (!roster.ok) {
    if (roster.reason === 'admin_needs_context') {
      return apiError('FORBIDDEN', 'Select a coach context to edit', 403);
    }
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  const teamId = teamIdSchema.parse(id);
  const { data: team, error: teamError } = await supabase
    .from('teams').select('id,coach_id,image_url').eq('id', teamId).single();
  if (teamError || !team) {
    return apiError('NOT_FOUND', 'Team not found', 404);
  }
  if (team.coach_id !== roster.ownerId) {
    return apiError('FORBIDDEN', 'Target not owned by selected coach', 403);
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
  const segments = path.split('/');
  const [directory, pathCoachId, pathTeamId, filename] = segments;
  const isUploaded = segments.length === 4
    && directory === '_team_uploads'
    && teamIdSchema.safeParse(pathCoachId).success
    && pathTeamId === team.id
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|gif|webp|avif|bmp)$/.test(filename);
  if (!isUploaded && path !== publishedPrefix + '.png' && path !== publishedPrefix + '.jpg') return;

  try {
    const { error } = await supabase.storage.from('team-images').remove([path]);
    if (error) logger.error('Team image cleanup failed');
  } catch {
    logger.error('Team image cleanup failed');
  }
}

export const DELETE = apiHandler(async (_request: NextRequest, { params }: RouteContext) => {
  try {
    const { id: teamId } = await params;
    const { supabase, team } = await loadOwnedTeam(teamId);
    if (!team.image_url) return NextResponse.json(success({ success: true }));

    const { data: changed, error } = await changeImagePointer(supabase, team, null);
    if (error) {
      logger.error('Team image unlink failed');
      return apiError('INTERNAL_ERROR', 'Failed to remove team image', 500);
    }
    if (!changed) return apiError('CONFLICT', 'Team image changed; refresh and retry', 409);

    await removeTeamObject(supabase, team, team.image_url);
    return NextResponse.json(success({ success: true }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('Team image delete failed');
    return apiError('INTERNAL_ERROR', 'Internal server error', 500);
  }
});

export const POST = apiHandler(async (request: NextRequest, { params }: RouteContext) => {
  try {
    const { id: teamId } = await params;
    const { supabase, team } = await loadOwnedTeam(teamId);

    const formData = await request.formData().catch(() => null);
    const file = imageFileSchema.parse(formData?.get('file'));
    const header = Buffer.from(await file.slice(0, 12).arrayBuffer());
    const format = imageFormats.find(({ matches }) => matches(header));
    if (!format || (file.type && file.type !== format.type)) {
      return apiError('INVALID_REQUEST', 'Unsupported or invalid image file', 400);
    }

    const filePath = uploadPrefix(team) + randomUUID() + '.' + format.extension;
    const { error: uploadError } = await supabase.storage.from('team-images')
      .upload(filePath, file, { contentType: format.type, upsert: false, cacheControl: '3600' });
    if (uploadError) {
      logger.error('Team image upload failed');
      return apiError('INTERNAL_ERROR', 'Failed to upload image', 500);
    }

    const { data: changed, error: linkError } = await changeImagePointer(supabase, team, filePath);
    if (linkError) {
      // A definite permission failure did not write the pointer. Retain the
      // immutable object if the status of a transport failure is uncertain.
      if (linkError.code === '42501') await removeTeamObject(supabase, team, filePath);
      logger.error('Team image link failed');
      return apiError('INTERNAL_ERROR', 'Failed to update team image', 500);
    }
    if (!changed) {
      await removeTeamObject(supabase, team, filePath);
      return apiError('CONFLICT', 'Team image changed; refresh and retry', 409);
    }

    await removeTeamObject(supabase, team, team.image_url);
    return NextResponse.json(success({ success: true, image_url: filePath }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logger.error('Team image upload request failed');
    return apiError('INTERNAL_ERROR', 'Internal server error', 500);
  }
});
