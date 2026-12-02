import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { createHash } from 'crypto';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile';
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions';
import { logger } from '@/lib/logging/safe-logger';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const captchaToken = body?.captchaToken;
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.adminSetup,
      })) {
      return NextResponse.json({ error: 'Verification failed. Please try again.' }, { status: 403 });
    }

    const { email, password, fullName, firstName, lastName, schoolName, adminKey } = body;
    
    // Validate required fields
    if (!email || !password || !fullName || !firstName || !lastName || !schoolName || !adminKey) {
      return NextResponse.json({ error: 'All fields are required' }, { status: 400 });
    }

    // Check admin key - hash the provided key and compare with stored hash
    const expectedHash = process.env.ADMIN_CREATION_KEY_HASH;
    if (!expectedHash) {
      return NextResponse.json({ error: 'Admin creation not configured' }, { status: 500 });
    }

    const providedKeyHash = createHash('sha256').update(adminKey).digest('hex');
    if (providedKeyHash !== expectedHash) {
      return NextResponse.json({ error: 'Invalid admin key' }, { status: 401 });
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
        return NextResponse.json({ error: 'Email already in use' }, { status: 409 });
      }
      throw error;
    }

    // Check if user already exists
    const { data: existingUser } = await supabase.auth.admin.listUsers();
    if (existingUser.users.some(user => user.email === email)) {
      return NextResponse.json({ error: 'User already exists' }, { status: 409 });
    }

    // Create the admin user with proper JWT claims
    const { data: userData, error: createError } = await supabase.auth.admin.createUser({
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
      return NextResponse.json({ error: 'Failed to create user' }, { status: 500 });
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
      await supabase.auth.admin.deleteUser(userData.user!.id);
      return NextResponse.json({ error: 'Failed to create profile' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: `System administrator ${fullName} created successfully`,
      user: {
        id: userData.user!.id,
        email: userData.user!.email,
        role: 'admin'
      }
    });

  } catch {
    logger.error('Admin setup failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
