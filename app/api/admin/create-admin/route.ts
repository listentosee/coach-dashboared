import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { listUsers, createUser, deleteUser } from '@/lib/supabase/auth-admin';
import { createHash } from 'crypto';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { logger } from '@/lib/logging/safe-logger';

const createAdminSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  fullName: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  schoolName: z.string().min(1),
  adminKey: z.string().refine(isBoundedProof),
});

export const POST = apiHandler(async (request: NextRequest) => {
  const invalid = rejectInvalidJsonRequest(request);
  if (invalid) return apiError('INVALID_REQUEST', (await invalid.json()).error, invalid.status);

  try {
    const body = await request.json().catch(() => null);
    const captchaToken = body?.captchaToken;
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.adminSetup,
      })) {
      return apiError('VERIFICATION_FAILED', "Verification failed. Please try again.", 403);
    }

    const { email, password, fullName, firstName, lastName, schoolName, adminKey } =
      createAdminSchema.parse(body);

    // Check admin key - hash the provided key and compare with stored hash
    const expectedHash = await readCredential('adminCreationHash', 'coach_ingress');
    if (!/^[a-f0-9]{64}$/i.test(expectedHash)) throw new CredentialUnavailableError();

    const providedKeyHash = createHash('sha256').update(adminKey).digest('hex');
    if (!matchesProof(providedKeyHash, expectedHash)) {
      return apiError('INVALID_PROOF', "Invalid admin key", 401);
    }

    // Create Supabase client with service role
    const supabase = getServiceRoleSupabaseClient();

    try {
      await assertEmailsUnique({
        supabase,
        emails: [email],
      });
    } catch (error) {
      if (error instanceof EmailConflictError) {
        return apiError('CONFLICT', "Email already in use", 409);
      }
      throw error;
    }

    // Check if user already exists
    const { data: existingUser } = await listUsers();
    if (existingUser.users.some(user => user.email === email)) {
      return apiError('CONFLICT', "User already exists", 409);
    }

    // Create the admin user with proper JWT claims
    const { data: userData, error: createError } = await createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        role: 'admin',
        name: fullName,
        first_name: firstName,
        last_name: lastName,
        school_name: schoolName
      },
      app_metadata: {
        role: 'admin' // This sets the role in JWT claims
      }
    });

    if (createError) {
      logger.error('Admin setup user creation failed');
      return apiError('INTERNAL_ERROR', "Failed to create user", 500);
    }

    // Create profile record
    const { error: profileError } = await supabase
      .from('profiles')
      .upsert({
        id: userData.user!.id,
        email: userData.user!.email!,
        role: 'admin',
        full_name: fullName,
        first_name: firstName,
        last_name: lastName,
        school_name: schoolName,
        is_approved: true,
        live_scan_completed: true,
        mandated_reporter_completed: true
      }, { onConflict: 'id' });

    if (profileError) {
      logger.error('Admin setup profile creation failed');
      // Clean up the created user
      await deleteUser(userData.user!.id);
      return apiError('INTERNAL_ERROR', "Failed to create profile", 500);
    }

    return NextResponse.json(success({
      success: true,
      message: `System administrator ${fullName} created successfully`,
      user: {
        id: userData.user!.id,
        email: userData.user!.email,
        role: 'admin'
      }
    }));

  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Service temporarily unavailable", 503);
    }
    logger.error('Admin setup failed');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
