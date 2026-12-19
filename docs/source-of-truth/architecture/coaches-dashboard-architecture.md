# Coaches Dashboard - Architecture & Implementation Document

## Table of Contents
1. [System Overview](#system-overview)
2. [Database Architecture](#database-architecture)
3. [Authentication & Authorization](#authentication--authorization)
4. [API Design](#api-design)
5. [Application Architecture](#application-architecture)
6. [Implementation Phases](#implementation-phases)
7. [Security & Compliance](#security--compliance)
8. [Monitoring & Maintenance](#monitoring--maintenance)

---

## System Overview

### Architecture Diagram
```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Monday.com    │────▶│  Vercel/Next.js  │────▶│    Supabase     │
│  (Coach Data)   │     │   Application    │     │   PostgreSQL    │
└─────────────────┘     └──────────────────┘     └─────────────────┘
                               │                           │
                               ▼                           ▼
                        ┌──────────────┐           ┌──────────────┐
                        │ Game Platform│           │ Adobe Sign   │
                        │     API      │           │   (Forms)    │
                        └──────────────┘           └──────────────┘
```

### Technology Stack
- **Frontend**: Next.js 15.5 (App Router), React 18.3, TypeScript (strict)
- **UI Components**: shadcn/ui, Radix UI primitives
- **Styling**: Tailwind CSS 3.4
- **Backend**: Supabase (PostgreSQL, Auth, Storage, Realtime) on `@supabase/ssr`
- **Hosting**: Vercel (Serverless Functions)
- **External Services**: Monday.com API, Zoho Sign (digital agreements), SkillBit Partner API, MetaCTF Flash CTF API, SendGrid

> Note: Earlier revisions of this doc referenced Adobe Sign for digital agreements. The application now uses Zoho Sign (`app/api/zoho/**`); the `competitors.adobe_sign_document_id` column is retained as a legacy carry-over but no Adobe Sign code remains.

---

## Database Architecture

### Supabase Schema Design

```sql
-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Enable Row Level Security
ALTER DATABASE postgres SET "app.jwt_secret" TO 'your-jwt-secret';

-- ENUMS
CREATE TYPE user_role AS ENUM ('admin', 'coach');
-- Original design sketch. Current competitor statuses are listed under
-- "Listing pages: toolbars, tooltips and density" below.
CREATE TYPE competitor_status AS ENUM ('pending', 'active', 'inactive');
CREATE TYPE team_status AS ENUM ('forming', 'active', 'archived');

-- TABLES

-- 1. Profiles Table (extends Supabase Auth)
CREATE TABLE profiles (
    id UUID REFERENCES auth.users(id) PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    role user_role NOT NULL DEFAULT 'coach',
    full_name TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    school_name TEXT NOT NULL,
    mobile_number TEXT,
    division TEXT,
    region TEXT,
    monday_coach_id TEXT UNIQUE,
    is_approved BOOLEAN DEFAULT false,
    live_scan_completed BOOLEAN DEFAULT false,
    mandated_reporter_completed BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Competitors Table
CREATE TABLE competitors (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    coach_id UUID REFERENCES profiles(id) ON DELETE CASCADE NOT NULL,
    email_personal TEXT,
    email_school TEXT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    is_18_or_over BOOLEAN DEFAULT false,
    grade TEXT,
    parent_name TEXT,
    parent_email TEXT,
    gender TEXT,
    race TEXT,
    ethnicity TEXT,
    level_of_technology TEXT,
    years_competing INTEGER,
    media_release_signed BOOLEAN DEFAULT false,
    media_release_date TIMESTAMPTZ,
    participation_agreement_signed BOOLEAN DEFAULT false,
    participation_agreement_date TIMESTAMPTZ,
    adobe_sign_document_id TEXT,
    profile_update_token TEXT UNIQUE,
    profile_update_token_expires TIMESTAMPTZ,
    game_platform_id TEXT UNIQUE,
    game_platform_synced_at TIMESTAMPTZ,
    status competitor_status DEFAULT 'pending',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Teams Table
CREATE TABLE teams (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    coach_id UUID REFERENCES profiles(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    division TEXT,
    status team_status DEFAULT 'forming',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(coach_id, name)
);

-- 4. Team Members Table (Junction)
CREATE TABLE team_members (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    team_id UUID REFERENCES teams(id) ON DELETE CASCADE NOT NULL,
    competitor_id UUID REFERENCES competitors(id) ON DELETE CASCADE NOT NULL,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    position INTEGER CHECK (position >= 1 AND position <= 6),
    UNIQUE(team_id, competitor_id),
    UNIQUE(competitor_id) -- Ensures one team per competitor
);

-- 5. Game Platform Stats Table
CREATE TABLE game_platform_stats (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    competitor_id UUID REFERENCES competitors(id) ON DELETE CASCADE NOT NULL,
    challenges_completed INTEGER DEFAULT 0,
    monthly_ctf_challenges INTEGER DEFAULT 0,
    total_score INTEGER DEFAULT 0,
    last_activity TIMESTAMPTZ,
    synced_at TIMESTAMPTZ DEFAULT NOW(),
    raw_data JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. Activity Logs Table
CREATE TABLE activity_logs (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    user_id UUID REFERENCES profiles(id),
    action TEXT NOT NULL,
    entity_type TEXT,
    entity_id UUID,
    metadata JSONB,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. System Configuration Table
CREATE TABLE system_config (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    value JSONB NOT NULL,
    description TEXT,
    updated_by UUID REFERENCES profiles(id),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- INDEXES
CREATE INDEX idx_competitors_coach_id ON competitors(coach_id);
CREATE INDEX idx_competitors_status ON competitors(status);
CREATE INDEX idx_competitors_game_platform_id ON competitors(game_platform_id);
CREATE INDEX idx_team_members_team_id ON team_members(team_id);
CREATE INDEX idx_team_members_competitor_id ON team_members(competitor_id);
CREATE INDEX idx_game_platform_stats_competitor_id ON game_platform_stats(competitor_id);
CREATE INDEX idx_activity_logs_user_id ON activity_logs(user_id);
CREATE INDEX idx_activity_logs_created_at ON activity_logs(created_at DESC);

-- ROW LEVEL SECURITY POLICIES

-- Enable RLS on all tables
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE game_platform_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_config ENABLE ROW LEVEL SECURITY;

-- Profiles Policies
CREATE POLICY "Users can view own profile" ON profiles
    FOR SELECT USING (auth.uid() = id);

CREATE POLICY "Admins can view all profiles" ON profiles
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM profiles 
            WHERE id = auth.uid() AND role = 'admin'
        )
    );

-- Competitors Policies (FERPA Compliant)
CREATE POLICY "Coaches can manage own competitors" ON competitors
    FOR ALL USING (public.roster_owner_id() = coach_id);

CREATE POLICY "Admins can view all competitors" ON competitors
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM profiles 
            WHERE id = auth.uid() AND role = 'admin'
        )
    );

-- Teams Policies
CREATE POLICY "Coaches can manage own teams" ON teams
    FOR ALL USING (public.roster_owner_id() = coach_id);

CREATE POLICY "Admins can view all teams" ON teams
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM profiles 
            WHERE id = auth.uid() AND role = 'admin'
        )
    );

-- Team Members Policies
CREATE POLICY "Coaches can manage own team members" ON team_members
    FOR ALL USING (
        EXISTS (
            SELECT 1 FROM teams 
            WHERE teams.id = team_members.team_id 
            AND teams.coach_id = public.roster_owner_id()
        )
    );

-- FUNCTIONS AND TRIGGERS

-- Updated timestamp trigger
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON profiles
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_competitors_updated_at BEFORE UPDATE ON competitors
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_teams_updated_at BEFORE UPDATE ON teams
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Team size constraint trigger
CREATE OR REPLACE FUNCTION check_team_size()
RETURNS TRIGGER AS $$
BEGIN
    IF (SELECT COUNT(*) FROM team_members WHERE team_id = NEW.team_id) >= 6 THEN
        RAISE EXCEPTION 'Team cannot have more than 6 members';
    END IF;
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER enforce_team_size BEFORE INSERT ON team_members
    FOR EACH ROW EXECUTE FUNCTION check_team_size();

-- Generate secure token for competitor profile updates
CREATE OR REPLACE FUNCTION generate_profile_update_token()
RETURNS TRIGGER AS $$
BEGIN
    NEW.profile_update_token = encode(gen_random_bytes(32), 'hex');
    NEW.profile_update_token_expires = NOW() + INTERVAL '7 days';
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER set_profile_update_token BEFORE INSERT ON competitors
    FOR EACH ROW EXECUTE FUNCTION generate_profile_update_token();
```

### Coach roster ownership

Competitors and teams retain the head coach’s ID when an active assistant works on them. The dashboard roster endpoint reports the resolved owner, display name, school and approval. The pages use the resulting scope for roster data, while the banner identifies the supported roster. A transfer changes the owner of existing roster rows. Team images retain their stored paths because access follows the team’s current owner. [Roster policies](../../../supabase/migrations/20261208100000_coach_assistants_and_roster_owner.sql) · [Acting roster endpoint](../../../app/api/coaches/acting-roster/route.ts) · [Dashboard scope](../../../lib/coaches/useActingRoster.tsx)

The admin switcher lists enabled coaches without an open assistant link as the assistant. Admin and shared analytics use the same roster coach count. Messaging continues to include assistants. The admin Assist Coach screen shows link status, verified transfer counts and recipient options. It requires typed confirmation before moving a roster to an eligible full coach and retires the outgoing coach’s assistant when an active link ends during transfer. [Admin context](../../../app/api/admin/context/route.ts) · [Roster coach count](../../../lib/coaches/roster-coach-count.ts) · [Assist Coach](../../../components/dashboard/coach-assist-tool.tsx)



---

## Authentication & Authorization

### Authentication Flow

Coaches verify their email through Supabase Auth, set a password, and finalize registration with a verified session. Finalization synchronizes the coach profile to Monday after authentication. The profile stays pending until the Monday upsert, enabled MetaCTF sync, both registration emails, and Auth metadata cleanup succeed. See the [authentication standards](./authentication-standards.md#coach-registration-and-password-reset) for the exact Auth and authorization rules.

### Authorization Middleware

```typescript
// /middleware.ts
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createMiddlewareSupabase } from '@/lib/supabase/middleware';

export async function middleware(req: NextRequest) {
  const ms = createMiddlewareSupabase(req);
  // Use getUser() — never getSession() — for authorization (auth-server-verified).
  const { data: { user } } = await ms.supabase.auth.getUser();

  // Protect dashboard routes
  if (req.nextUrl.pathname.startsWith('/dashboard')) {
    if (!user) {
      return ms.redirect(new URL('/auth/login', req.url));
    }

    const { data: profile, error } = await ms.supabase
      .from('profiles')
      .select('role, must_change_password')
      .eq('id', user.id)
      .single();
    if (error || !profile) {
      return ms.redirect(new URL('/auth/login', req.url));
    }
    if (profile.must_change_password) {
      return ms.redirect(new URL('/auth/set-password', req.url));
    }
    if (req.nextUrl.pathname.startsWith('/dashboard/admin') && profile.role !== 'admin') {
      return ms.redirect(new URL('/dashboard', req.url));
    }
  }

  // ms.response() preserves any auth cookies set during session refresh;
  // ms.redirect() copies those same cookies onto a redirect response.
  return ms.response();
}

export const config = {
  matcher: ['/dashboard/:path*']
};
```

---

## API Design

### Coach selectors and counts

The coach switcher, mailer filter, job creation dialog, Game Platform roster, school geography and analytics list enabled coaches. Admin and shared analytics coach totals also exclude disabled coaches. Sending a disabled coach ID to `POST /api/admin/context` returns HTTP 404. If `GET /api/admin/context` finds that the cookie names a coach who has since been disabled, it clears the cookie and returns no acting coach. Assist Coach continues to list disabled coaches for re-enabling. [Admin context](../../../app/api/admin/context/route.ts) · [Coach approval and disable](authentication-standards.md#coach-approval-and-disable)

### Admin activity and school geography reads

- `GET /api/admin/activity-logs` verifies the caller with `getUser()` and checks the caller's profile for the admin role. The route uses that session to read the activity page and its embedded actor profile email. It returns stored activity metadata and actor fields to authorized admins. Filters, descending timestamp order, pagination and the exact count are applied to the session query.
- The School Geo admin page verifies the caller and admin role before reading enabled coach profiles through the same session. It requests the existing school and integration fields, orders coaches by full name, and normalizes location data for the editor.
- The `admins_can_view_all_activity_logs` and `admins_can_view_all_profiles` RLS policies give these admin reads their cross-coach scope. Ordinary coaches have own-row access to activity and profiles under the applicable policies. Migration `20261201200200_admin_reference_session_select.sql` restores the activity projection's authenticated SELECT privileges on replay.

### API Routes Structure

```typescript
// /app/api/routes.ts
export const API_ROUTES = {
  // Coach endpoints
  COACH: {
    PROFILE: '/api/coach/profile',
    DASHBOARD: '/api/coach/dashboard',
  },
  
  // Competitor endpoints
  COMPETITORS: {
    LIST: '/api/competitors',
    CREATE: '/api/competitors/create',
    UPDATE: '/api/competitors/[id]/update',
    DELETE: '/api/competitors/[id]/delete',
    GENERATE_TOKEN: '/api/competitors/[id]/generate-token',
    UPDATE_PROFILE: '/api/public/competitor-profile/[token]',
  },
  
  // Team endpoints
  TEAMS: {
    LIST: '/api/teams',
    CREATE: '/api/teams/create',
    UPDATE: '/api/teams/[id]/update',
    DELETE: '/api/teams/[id]/delete',
    ADD_MEMBER: '/api/teams/[id]/members/add',
    REMOVE_MEMBER: '/api/teams/[id]/members/remove',
  },
  
  // Game Platform integration
  GAME_PLATFORM: {
    ADD_COMPETITOR: '/api/game-platform/add-competitor',
    SYNC_STATS: '/api/game-platform/sync-stats',
  },
  
  // Admin endpoints
  ADMIN: {
    COACHES: '/api/admin/coaches',
    COMPETITORS: '/api/admin/competitors',
    ANALYTICS: '/api/admin/analytics',
    REPORTS: '/api/admin/reports',
  },
  
  // External integrations
  INTEGRATIONS: {
    ZOHO_SIGN: '/api/zoho/webhook',
  }
};
```

### Sample API Implementation

```typescript
// /app/api/competitors/create/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z } from 'zod';

const CompetitorSchema = z.object({
  first_name: z.string().min(1),
  last_name: z.string().min(1),
  is_18_or_over: z.boolean(),
  grade: z.string().optional(),
  email_personal: z.string().email().optional(),
  email_school: z.string().email().optional(),
});

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerClient();

    // Verify authentication via getUser() — getSession() is lint-banned in route handlers.
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Parse and validate request body
    const body = await request.json();
    const validatedData = CompetitorSchema.parse(body);

    // Create competitor record
    const { data: competitor, error } = await supabase
      .from('competitors')
      .insert({
        ...validatedData,
        coach_id: user.id,
        status: 'pending'
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    // Log activity
    await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        action: 'competitor_created',
        entity_type: 'competitor',
        entity_id: competitor.id,
        metadata: { competitor_name: `${competitor.first_name} ${competitor.last_name}` }
      });

    return NextResponse.json({ data: { competitor }, error: null }, { status: 201 });

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 });
    }
    
    console.error('Error creating competitor:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
```

---

## Application Architecture

### Component Structure

```
/app
├── (auth)
│   ├── login
│   │   └── page.tsx
│   ├── register
│   │   └── page.tsx
│   └── layout.tsx
├── (public)
│   ├── update-profile
│   │   └── [token]
│   │       └── page.tsx
│   └── layout.tsx
├── dashboard
│   ├── (coach)
│   │   ├── competitors
│   │   │   ├── page.tsx
│   │   │   └── [id]
│   │   │       └── page.tsx
│   │   ├── teams
│   │   │   ├── page.tsx
│   │   │   └── [id]
│   │   │       └── page.tsx
│   │   ├── activity
│   │   │   └── page.tsx
│   │   └── page.tsx
│   ├── (admin)
│   │   ├── coaches
│   │   │   └── page.tsx
│   │   ├── analytics
│   │   │   └── page.tsx
│   │   ├── reports
│   │   │   └── page.tsx
│   │   └── page.tsx
│   └── layout.tsx
├── api
│   └── [...routes]
└── layout.tsx

/components
├── ui (shadcn components)
├── dashboard
│   ├── competitor-card.tsx
│   ├── competitor-form.tsx
│   ├── team-card.tsx
│   ├── team-form.tsx
│   ├── activity-chart.tsx
│   └── stats-overview.tsx
├── admin
│   ├── coaches-table.tsx
│   ├── analytics-dashboard.tsx
│   └── report-generator.tsx
└── shared
    ├── navbar.tsx
    ├── sidebar.tsx
    └── data-table.tsx

/lib
├── auth
├── api
├── integrations
│   ├── monday.ts
│   ├── adobe-sign.ts
│   └── game-platform.ts
├── utils
└── types
```

### Key Components

```typescript
// /components/dashboard/competitor-form.tsx
'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
// Toast notifications use Sonner across the codebase:
//   import { toast } from 'sonner'
// (The shadcn `useToast`/`@/components/ui/use-toast` pattern was migrated to
// Sonner; this sample is preserved for historical context only.)
import { useToast } from '@/components/ui/use-toast';
import { PlusCircle } from 'lucide-react';

const formSchema = z.object({
  first_name: z.string().min(2, 'First name must be at least 2 characters'),
  last_name: z.string().min(2, 'Last name must be at least 2 characters'),
  is_18_or_over: z.boolean(),
  grade: z.string().optional(),
  email_personal: z.string().email('Invalid email').optional().or(z.literal('')),
  email_school: z.string().email('Invalid email').optional().or(z.literal('')),
});

export function CompetitorForm({ onSuccess }: { onSuccess?: () => void }) {
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState(false);
  const { toast } = useToast();
  
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      first_name: '',
      last_name: '',
      is_18_or_over: false,
      grade: '',
      email_personal: '',
      email_school: '',
    },
  });

  async function onSubmit(values: z.infer<typeof formSchema>) {
    try {
      const response = await fetch('/api/competitors/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });

      if (!response.ok) throw new Error('Failed to create competitor');
      
      setCreated(true);

      toast({
        title: 'Competitor added successfully',
      });
      
      form.reset();
      onSuccess?.();
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to add competitor. Please try again.',
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusCircle className="mr-2 h-4 w-4" />
          Add Competitor
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Add New Competitor</DialogTitle>
          <DialogDescription>
            Enter the competitor's basic information.
          </DialogDescription>
        </DialogHeader>
        
        {created ? (
          <div className="space-y-4">
            <p>Competitor added.</p>
            <Button onClick={() => setCreated(false)} className="w-full">
              Add Another Competitor
            </Button>
            <Button onClick={() => { setCreated(false); setOpen(false); }} variant="outline">
              Close
            </Button>
          </div>
        ) : (
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="first_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                
                <FormField
                  control={form.control}
                  name="last_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="is_18_or_over"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3">
                    <div className="space-y-0.5">
                      <FormLabel>18 or Over</FormLabel>
                      <FormDescription>
                        Is the competitor 18 years or older?
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="grade"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Grade</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select grade level" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="9">9th Grade</SelectItem>
                        <SelectItem value="10">10th Grade</SelectItem>
                        <SelectItem value="11">11th Grade</SelectItem>
                        <SelectItem value="12">12th Grade</SelectItem>
                        <SelectItem value="college">College</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="email_personal"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Personal Email (Optional)</FormLabel>
                    <FormControl>
                      <Input type="email" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="email_school"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School Email (Optional)</FormLabel>
                    <FormControl>
                      <Input type="email" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex justify-end gap-3">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit">Add Competitor</Button>
              </div>
            </form>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}
```


### Listing pages: toolbars, tooltips and density

Adopted 2026-12-05. Applies to the coach dashboard listing pages (Competitors, Teams, Releases), the Coach Tools pages (Profile & Settings, Work Based Learning Hours, Bulk Import), Messages (see messaging-interface.md), the admin tools pages, and every `DataTable`.

- **Toolbar row.** Each listing page opens with one row from `components/dashboard/page-toolbar.tsx`: the title (and an optional info icon) on the left, the page's actions on the right. Competitors: Add competitor, Bulk import (shown to everyone; the import itself stays coach-only, so an admin sees it disabled), Teams, Enter the game (only here; the dashboard layout no longer carries it). Each Competitors toolbar action has a tooltip: Bulk import "Bulk import: add or update many competitors from a CSV or Excel file"; Teams "Teams: create teams and assign competitors, up to 6 per team in the same division"; Enter the game "Coach access to the game platform using your dashboard account" (Scott's wording, 2026-12-05; the student dashboard's button has no tooltip). Teams: the new-team name, division and Create team. Releases has no page actions; its actions stay on each row.
- **Count strip.** Counts sit in one row of chips (`CountStrip`), not in stat cards.
- **Competitors rows.** One row is one line. The name cell holds only the name and a division badge from `lib/utils/division-badge.ts`: MS (Middle School), HS (High School), CC (college, traditional track), ROP (college, Adult Ed/Continuing Ed track); the badge tooltip gives the full name. Game handle, email, grade, program-track pill and the admin "Coach:" line are not shown. The status pill carries the sign-in indicators: a clock dot when the student account is not set up yet (sign-in pending). The roster has no separate game sign-in badge, because **In The Game** already means the student entered SkillBit.
- **Releases rows.** The name shows the same division badge, except that every college competitor shows CC (the track does not matter for releases). Beneath the name: Adult or Minor and the signer's email. The division and grade line and the school line are not shown.
- **No explainer blocks.** Pages do not carry legends, "how to" steps or status definitions as text. Each definition is a tooltip on the element it explains.
- **Tooltip scope.** Tooltips belong only on the Coach, Competitor and Coach Tools interfaces. Admin tools pages get no tooltips; they use the toolbar row and keep needed operational notes as visible text.
- **Admin tools pages.** Each page opens with the `PageToolbar` title row (Jobs puts Playbook and Health there). No subtitle under the title and no filler card descriptions.
- **Coach Tools pages.** Profile & Settings explains the read-only school name, the Approved, Live Scan and Mandated Reporter flags, and Daily Email Alerts in tooltips. Work Based Learning Hours puts the period, division and Excel export in the toolbar and shows its totals in a count strip whose tooltips state the estimation rules. Bulk Import puts the template and update-file downloads in the toolbar; allowed values live only in the collapsed Field Reference Guide, and each mapped field shows its guide description as a tooltip. No tooltip shows an uploaded cell value.
- **Game Platform page.** Each count card's label has a tooltip that defines the count, from `GAME_PLATFORM_HINTS` in `components/game-platform/game-platform-hints.ts` (definitions match `app/api/game-platform/dashboard/route.ts`). The Flash CTF Summary panel has a how-to info icon and header tooltips; its CTFs and Total Score cover every event, not only the selected timeframe.
- **Tooltips.** Use `HintTooltip` or `InfoHint` from `components/dashboard/hint-tooltip.tsx`, built on the shadcn/Radix Tooltip in `components/ui/tooltip.tsx`; `TooltipProvider` wraps the dashboard layout. A tooltip opens on hover and on keyboard focus and uses the dark palette (slate-800 background, slate-100 text, slate-600 border), set once in `hint-tooltip.tsx`. Tooltip text is a generic definition and never contains student data. Coach and competitor pages use no native `title` tooltips; a title that only repeats visible text is dropped. Icon-only buttons carry an `aria-label`. Disabled buttons pass `childFocusable={!disabled}` so the wrapper takes focus while the button cannot. Every action tooltip names its own action. A disabled control adds the reason after a colon through `withDisabledReason` in `lib/utils/disabled-reason.ts`; in an admin's "All coaches (read-only)" view the reason is "unavailable in the All coaches view" (`ALL_COACHES_REASON`), so a tip reads, for example, "Edit competitor: unavailable in the All coaches view". The Competitors row wording lives in `COMPETITOR_ACTION_HINTS` (`lib/utils/competitor-status.ts`) and follows the Coach Library guides where they match the code: the profile link is single use, expires in 7 days and replaces the previous link; the release goes to the parent/guardian, or to the competitor if 18+; disabling keeps the records. The guides' manual "send to game" step after the release is signed no longer applies. The Game Platform pill and the game icon describe state, not an action, because onboarding is automatic: Registered means the competitor has a game platform ID; Waiting means the system adds them once the profile is complete. The one exception is the report card's activity heatmap, whose per-day cells keep native titles (hundreds of cells; data, not definitions). The Releases "Parent Email Invalid" badge shows fixed text, never the stored bounce reason, which can contain the address.
- **Central text.** Competitor status and compliance text lives in `lib/utils/competitor-status.ts` (`COMPETITOR_STATUS_HINTS`, `getComplianceHint`). Release status and release action text lives in `lib/utils/release-status.ts`. Work Based Learning Hours text lives in `components/game-platform/wbl/wbl-hints.ts` and takes its numbers from `DEFAULT_WBL_PARAMS`. Change wording there, not in pages.
- **Density.** `DataTable` defaults to `density="compact"` (36px header, 6px cell padding). Pass `density="comfortable"` for the original spacing.

Competitor statuses as derived by `calculateCompetitorStatus` and `public.derive_competitor_status`:

| Value | Label | Meaning |
|---|---|---|
| `pending` | Pending | Required profile fields are missing; waiting for the profile update. |
| `profile` (legacy `compliance`) | Onboarding | Profile complete; the student has not entered the game yet. The student joins by choosing **Enter the game**, and the next score sync links them and moves them on. Nobody adds students by hand. A student who has entered the game but stays here has not been linked; see the [failure table](../integrations/game-platform-integration.md#failures). The label was "Profile" before 2026-12-05. |
| `in_the_game_not_compliant` | In The Game NC | On the game platform; release or agreement not yet signed. |
| `complete` | In The Game | On the game platform with a signed release or agreement. |

---

## Implementation Phases

### Phase 1: Foundation (Week 1-2)
- [ ] Set up Next.js project with TypeScript
- [ ] Configure Tailwind CSS and shadcn/ui
- [ ] Set up Supabase project and database schema
- [ ] Implement authentication system
- [ ] Create basic layout and navigation

### Phase 2: Coach Portal (Week 3-4)
- [x] Synchronize finalized coach accounts to Monday.com
- [ ] Build coach registration and profile management
- [ ] Create competitor management interface
- [ ] Implement secure token generation for competitor profiles
- [ ] Build competitor listing with search and filters

### Phase 3: Team Management (Week 5)
- [ ] Create team CRUD operations
- [ ] Implement team member management
- [ ] Add validation for team size constraints
- [ ] Build team assignment interface from competitor listing

### Phase 4: External Integrations (Week 6-7)
- [x] Integrate Zoho Sign webhooks for agreement/release status (`app/api/zoho/webhook/route.ts`)
- [x] Build Game Platform API integration (SkillBit and MetaCTF Flash CTF — `lib/integrations/game-platform/`)
- [x] Implement competitor sync to Game Platform
- [x] Create stats synchronization service

### Phase 5: Admin Dashboard (Week 8)
- [ ] Build admin authentication and authorization
- [ ] Create coach management interface
- [ ] Implement system-wide analytics dashboard
- [ ] Build reporting tools for divisions and regions

### Phase 6: Activity Dashboard & Visualization (Week 9)
- [ ] Implement real-time activity tracking
- [ ] Create competitor activity charts
- [ ] Build team performance visualizations
- [ ] Add export functionality for reports

### Phase 7: Testing & Optimization (Week 10)
- [ ] Comprehensive testing (unit, integration, e2e)
- [ ] Performance optimization
- [ ] Security audit
- [ ] Documentation completion

### Phase 8: Deployment & Launch (Week 11)
- [ ] Deploy to Vercel production
- [ ] Configure production Supabase instance
- [ ] Set up monitoring and logging
- [ ] User training and onboarding

---

## Security & Compliance

### FERPA Compliance
1. **Data Segmentation**: Strict RLS policies ensure coaches only access their own students' data
2. **Audit Logging**: All data access and modifications are logged
3. **Secure Tokens**: Time-limited, cryptographically secure tokens for student profile updates
4. **No Cross-Coach Visibility**: Complete isolation of competitor data between coaches
5. **Admin Oversight**: System admins have read-only access for reporting only

### Admin certificate audits and survey access

The certificate generation route checks the caller's identity and admin role, then inserts the `certificate_generated` audit record with that verified session and user ID. Eligibility, private PDF upload, and certificate record writes continue through the existing certificate helpers. The replay migration `20261201200300` declares INSERT on the eight activity log columns used by the audit logger.

The admin survey submissions list and CSV export use the same verified session for the survey, competitor, and profile reads. Admin RLS allows cross-coach reporting and the existing coach policies limit direct session reads to the coach's own feedback and competitors. The admin list and export preserve their respondent, school, and answer fields.

### Security Best Practices
```typescript
// Security configuration
export const SECURITY_CONFIG = {
  // Token expiration times
  PROFILE_UPDATE_TOKEN_EXPIRY: '7 days',
  SESSION_MAX_AGE: '8 hours',
  
  // Rate limiting
  API_RATE_LIMIT: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // limit each IP to 100 requests per windowMs
  },
  
  // Password requirements
  PASSWORD_REQUIREMENTS: {
    minLength: 8,
    requireUppercase: true,
    requireLowercase: true,
    requireNumbers: true,
    requireSpecialChars: true,
  },
  
  // CORS settings
  CORS_ORIGINS: [
    process.env.NEXT_PUBLIC_APP_URL,
    'https://*.zohosign.com', // Zoho Sign webhooks
  ],
  
  // CSP headers
  CONTENT_SECURITY_POLICY: {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'https:'],
    'connect-src': ["'self'", '*.supabase.co'],
  },
};
```

### Data Protection
1. **Encryption at Rest**: All Supabase data encrypted using AES-256
2. **Encryption in Transit**: TLS 1.3 for all API communications
3. **PII Handling**: Minimal PII collection, secure storage, and controlled access
4. **Data Retention**: Automated cleanup of expired tokens and old activity logs
5. **Backup Strategy**: Daily automated backups with 30-day retention

### Parent Email Deliverability Validation

When a student saves their profile via the public update-profile form (`/update-profile/[token]`), the API validates any new or changed parent email address against the [Abstract API](https://www.abstractapi.com/api/email-verification-validation-api) email verification service before persisting the change.

**Flow** (in `app/api/competitors/profile/[token]/update/route.ts`):

1. Detect whether `parent_email` changed from the stored value
2. If changed and non-empty, call `checkEmailDeliverability()` from `lib/validation/email-deliverability.ts`
3. Abstract API checks MX records, SMTP mailbox, and deliverability classification
4. **Invalid email** (`UNDELIVERABLE`, missing MX, or `RISKY` + failed SMTP) → return `422` with `{ error: 'parent_email_invalid', field: 'parent_email', message: '...' }`. The client displays the error inline under the Parent/Guardian Email field via `form.setError()`
5. **Valid email** with `wasChecked: true` → set `parent_email_is_valid = true` and `parent_email_validated_at = now()` on the competitor record
6. **API unavailable** (missing key, timeout, error) → graceful degradation: save proceeds normally, `parent_email_is_valid` reset to `null` (unknown)

**Downstream guards**:
- The Zoho Send route (`app/api/zoho/send/route.ts`) blocks sending agreements to minors whose `parent_email_is_valid === false`
- A background job (`release_parent_email_verification`) sends a SendGrid probe email 4 hours after agreement creation as a secondary check; bounces set `parent_email_is_valid = false` via webhook
- The releases page shows a single red "Parent Email Invalid" badge when `parent_email_is_valid === false`

**Environment variable**: `ABSTRACT_EMAIL_API_KEY` (secret, server-side only — see Appendix)

---

## Monitoring & Maintenance

### Monitoring Setup

```typescript
// /lib/monitoring/index.ts
import * as Sentry from '@sentry/nextjs';
import { SupabaseClient } from '@supabase/supabase-js';

export class MonitoringService {
  static initializeSentry() {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV,
      tracesSampleRate: 1.0,
      beforeSend(event, hint) {
        // Remove sensitive data
        if (event.request?.cookies) {
          delete event.request.cookies;
        }
        return event;
      },
    });
  }

  static async logActivity(
    supabase: SupabaseClient,
    userId: string,
    action: string,
    metadata?: any
  ) {
    try {
      await supabase.from('activity_logs').insert({
        user_id: userId,
        action,
        metadata,
        created_at: new Date().toISOString(),
      });
    } catch (error) {
      Sentry.captureException(error);
    }
  }

  static trackPerformance(metricName: string, value: number) {
    // Send to analytics service (e.g., Google Analytics, Mixpanel)
    if (typeof window !== 'undefined' && window.gtag) {
      window.gtag('event', 'timing_complete', {
        name: metricName,
        value: Math.round(value),
      });
    }
  }
}
```

### Health Checks

```typescript
// /app/api/health/route.ts
import { NextResponse } from 'next/server';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';

export async function GET() {
  const checks = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    services: {
      database: false,
      authentication: false,
      storage: false,
    },
  };

  try {
    // Service-role admin client — cached singleton. Reads DB_SUPABASE_SECRET_KEY
    // (modern) with legacy DB_SUPABASE_SERVICE_ROLE_KEY fallback.
    const supabase = getServiceRoleSupabaseClient();

    // Check database
    const { error: dbError } = await supabase
      .from('system_config')
      .select('id')
      .limit(1);
    checks.services.database = !dbError;

    // Check auth service
    const { error: authError } = await supabase.auth.admin.listUsers({
      page: 1,
      perPage: 1,
    });
    checks.services.authentication = !authError;

    // Check storage
    const { error: storageError } = await supabase.storage.listBuckets();
    checks.services.storage = !storageError;

    // Determine overall status
    const allHealthy = Object.values(checks.services).every(v => v);
    checks.status = allHealthy ? 'healthy' : 'degraded';

    return NextResponse.json(checks, {
      status: allHealthy ? 200 : 503,
    });
  } catch (error) {
    checks.status = 'unhealthy';
    return NextResponse.json(checks, { status: 503 });
  }
}
```

### Maintenance Tasks

```typescript
// /lib/maintenance/tasks.ts
export const MAINTENANCE_TASKS = {
  // Daily tasks
  daily: [
    {
      name: 'cleanup_expired_tokens',
      schedule: '0 2 * * *', // 2 AM daily
      query: `
        UPDATE competitors 
        SET profile_update_token = NULL, 
            profile_update_token_expires = NULL 
        WHERE profile_update_token_expires < NOW()
      `,
    },
    {
      name: 'sync_game_platform_stats',
      schedule: '0 3 * * *', // 3 AM daily
      handler: 'syncGamePlatformStats',
    },
  ],
  
  // Weekly tasks
  weekly: [
    {
      name: 'cleanup_old_activity_logs',
      schedule: '0 4 * * 0', // 4 AM Sunday
      query: `
        DELETE FROM activity_logs 
        WHERE created_at < NOW() - INTERVAL '90 days'
      `,
    },
    {
      name: 'generate_weekly_reports',
      schedule: '0 6 * * 1', // 6 AM Monday
      handler: 'generateWeeklyReports',
    },
  ],
  
  // Monthly tasks
  monthly: [
    {
      name: 'archive_inactive_teams',
      schedule: '0 5 1 * *', // 5 AM, 1st of month
      query: `
        UPDATE teams 
        SET status = 'archived' 
        WHERE status = 'forming' 
        AND updated_at < NOW() - INTERVAL '60 days'
      `,
    },
  ],
};
```

---

## Appendix

### Environment Variables

**`NEXT_PUBLIC_APP_URL` is required in Vercel Production** and is set to `https://coach.cyber-guild.org` (Config type, Production only, since 2026-12-07). When it is unset, [next.config.mjs](../../../next.config.mjs) fills it with `VERCEL_URL`, a hostname without `https://`, and code that builds links from it fails or produces a link without a scheme. The value is fixed at build time, so a change needs a redeploy. Preview and Development do not set it.

**App emails do not use SendGrid click tracking.** Every sender (the [shared helper](../../../lib/integrations/sendgrid/send-email-alert.ts), Mailer announcements, and certificate and survey emails) includes [`UNTRACKED_LINKS`](../../../lib/integrations/sendgrid/tracking-settings.ts), so links arrive as written. A new sender must include it too. The account's tracking domain is a CNAME to `sendgrid.net` and has no valid HTTPS certificate of its own, so a rewritten link fails in the browser. Opens are still recorded; clicks are not, for emails sent after this change.

```bash
# .env.local
# Supabase — modern keys (preferred). Legacy JWT keys
# (NEXT_PUBLIC_DB_SUPABASE_ANON_KEY, DB_SUPABASE_SERVICE_ROLE_KEY, DB_SUPABASE_JWT_SECRET)
# were revoked 2026-05-03. The wrapper layer accepts them as legacy fallbacks
# but they're no-ops post-revoke; only the modern keys below are required.
NEXT_PUBLIC_DB_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_DB_SUPABASE_PUBLISHABLE_KEY=your_publishable_key      # sb_publishable_*
DB_SUPABASE_URL=your_supabase_url                                 # server-side (mirror of NEXT_PUBLIC_)
DB_SUPABASE_SECRET_KEY=your_secret_key                            # sb_secret_* — service-role

# Application
NEXT_PUBLIC_APP_URL=http://localhost:3000
NODE_ENV=development

# Monday.com
# The Monday token is the mondayApi credential in Supabase Vault.
MONDAY_BOARD_ID=9846525471

# Zoho Sign (digital agreements / release forms)
ZOHO_SIGN_WEBHOOK_SECRET=your_webhook_secret
ZOHO_CLIENT_ID=your_zoho_client_id
ZOHO_CLIENT_SECRET=your_zoho_client_secret
ZOHO_REFRESH_TOKEN=your_zoho_refresh_token

# Game Platform
GAME_PLATFORM_API_URL=https://api.gameplatform.com
GAME_PLATFORM_API_KEY=your_api_key

# Monitoring
SENTRY_DSN=your_sentry_dsn

# Email Deliverability Validation (Abstract API)
ABSTRACT_EMAIL_API_KEY=your_abstract_api_key

# Email (optional - for notifications)
SMTP_HOST=smtp.sendgrid.net
SMTP_PORT=587
SMTP_USER=apikey
SMTP_PASS=your_sendgrid_api_key
```

### Package Dependencies

Key runtime versions (see `package.json` for the full list — the source is the only authoritative version reference):

```json
{
  "dependencies": {
    "next": "15.5.x",
    "react": "18.3.x",
    "react-dom": "18.3.x",
    "@supabase/ssr": "^0.10.2",
    "@supabase/supabase-js": "^2.120.1",
    "@sentry/nextjs": "^8.26.0",
    "@tanstack/react-query": "^5.17.0",
    "@tanstack/react-table": "^8.11.0",
    "react-hook-form": "^7.48.0",
    "@hookform/resolvers": "^3.3.4",
    "zod": "^3.22.4",
    "sonner": "^2.0.7",
    "lucide-react": "^0.309.0",
    "recharts": "^2.10.0",
    "marked": "^15.0.0",
    "react-markdown": "^9.1.0",
    "openai": "^5.23.1",
    "tailwind-merge": "^2.2.0",
    "tailwindcss-animate": "^1.0.7"
  },
  "devDependencies": {
    "eslint-config-next": "15.5.x",
    "tailwindcss": "^3.4.1",
    "typescript": "^5.3.3",
    "vitest": "^4.0.18",
    "@playwright/test": "^1.55.0",
    "msw": "^2.11.3"
  }
}
```

> The `@supabase/auth-helpers-nextjs` package was removed in PR #96 (2026-05-03). All Supabase client construction now goes through the wrapper layer at `lib/supabase/{server,browser,middleware,client}.ts` over `@supabase/ssr`.

---

## Conclusion

This architecture document provides a comprehensive blueprint for building the Coaches Dashboard application. The design prioritizes:

1. **Security & Compliance**: FERPA-compliant data isolation with comprehensive RLS policies
2. **Scalability**: Serverless architecture with Vercel and Supabase
3. **Maintainability**: Clear separation of concerns, TypeScript for type safety
4. **User Experience**: Modern UI with shadcn/ui components and real-time updates
5. **Integration Ready**: Structured to easily integrate with Monday.com, Adobe Sign, and Game Platform APIs

The phased implementation approach ensures steady progress with regular deliverables, while the monitoring and maintenance strategies ensure long-term reliability and performance.

For questions or clarifications during implementation, refer to this document as the source of truth for architectural decisions and implementation patterns.

---

**Last verified:** 2026-12-18 for `@supabase/supabase-js` 2.120.1 (auth-js, realtime-js and postgrest-js 2.120.1), in unit tests and a local `vercel build`. 2026-12-16 for click tracking off in every app sender, in the sender request tests. 2026-12-14 for the roster status text, the removed game sign-in badge and the Game Platform page wording, in component and route tests. 2026-12-08 for transfer confirmation and assistant retirement in mocked Assist Coach tests and the disposable PostgreSQL replay. 2026-12-07 for the required Production `NEXT_PUBLIC_APP_URL` (assistant invitation sent in production after it was set) and for click tracking turned off in the shared email helper (unit test; production email check pending). 2026-12-07 for assistant dashboard scope and revocation in a synthetic browser session, admin transfer and counts in mocked tests, and roster authorization and audit transactions in disposable PostgreSQL. The disabled-coach selector, count and school geography query changes were reviewed the same day. 2026-12-06 for the create-route response and the post-create form flow. Approved coaches issue student links from the competitor row actions. 2026-12-05 (Competitors toolbar tooltips for Bulk import, Teams and Enter the game; tooltip palette, Bulk import link, action tooltips that name their action and disabled reason, action wording checked against the Coach Library guides, Game Platform count and Flash CTF tooltips, one-line Competitors rows, and the Releases division badge) for the listing-page toolbar, tooltip scope and density conventions, including the admin tools and Coach Tools pages, and the competitor status table, against the `feat/dashboard-tooltips-density` source. 2026-12-01 for the admin activity, school geography, certificate audit and survey session reads, using route tests and a local replay based on `b465acc9`. The original coach registration and Monday synchronization were verified on 2026-12-01. The v2 completion requirements were verified locally through `5b8c3cd2` on 2026-12-05. The broader component map was verified on 2026-05-03 at `1c60208a`. The Vercel and local application environment names were verified on 2026-12-01 against the cutover source. 2026-12-02: the per-route conversion was rolled back (see docs/superpowers/specs/2026-12-02-central-data-access-and-rollback-design.md).
**Notes:** Updated tech-stack versions (Next 14 → 15.5, React 18.2 → 18.3, Sentry 7 → 8). Switched Adobe Sign references to Zoho Sign across External Services, Phase 4, CORS, env vars, and the API routes table — actual integration lives at `app/api/zoho/**`. Patched the AuthService sample to import `createServerClient` from `@/lib/supabase/server` (not `@supabase/supabase-js`) and noted the `useToast` → Sonner toast migration. Verified `getServiceRoleSupabaseClient`, the wrapper layer, and the middleware sample match `middleware.ts`. Several samples (CompetitorForm, MAINTENANCE_TASKS, /api/health route, component-tree route groups) remain illustrative — they describe design intent, not literal current code.