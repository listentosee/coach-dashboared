"use client"

import { ColumnDef } from "@tanstack/react-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Edit, UserCheck, Gamepad2, Ban, Link as LinkIcon, ChevronDown, ChevronUp, ChevronsUpDown, Send, FileText, Trophy, Zap } from "lucide-react"
import { emailTemplates } from "@/components/ui/email-composer"
import { getStatusDisplayLabel, getStatusDescription, getComplianceHint, COMPETITOR_ACTION_HINTS as HINTS } from "@/lib/utils/competitor-status"
import { ALL_COACHES_REASON, withDisabledReason } from "@/lib/utils/disabled-reason"
import { HintTooltip } from "@/components/dashboard/hint-tooltip"

const DIVISION_LABELS: Record<string, string> = {
  middle_school: 'Middle School',
  high_school: 'High School',
  college: 'College',
};

const PROGRAM_TRACK_LABELS: Record<string, string> = {
  traditional: 'Traditional College',
  adult_ed: 'Adult Ed/Continuing Ed',
};

const formatDivisionLabel = (division?: string | null) => {
  if (!division) return null;
  return DIVISION_LABELS[division] ?? division.replace(/_/g, ' ');
};

export interface Competitor {
  id: string;
  first_name: string;
  last_name: string;
  email_personal?: string;
  email_school?: string;
  parent_email?: string;
  is_18_or_over?: boolean;
  grade?: string;
  division?: string | null;
  program_track?: string | null;
  status: string;
  media_release_signed: boolean;
  media_release_date?: string;
  participation_agreement_signed: boolean;
  participation_agreement_date?: string;
  game_platform_onboarding_email?: string | null;
  game_handle?: string | null;
  student_sign_in?: 'ready' | 'pending' | null;
  game_platform_id?: string;
  game_platform_synced_at?: string;
  game_platform_sync_error?: string | null;
  game_platform_status?: string | null;
  game_platform_last_login_at?: string | null;
  team_id?: string;
  team_name?: string;
  team_position?: number;
  profile_update_token?: string;
  profile_update_token_expires?: string;
  created_at: string;
  is_active: boolean;
  agreement_status?: string | null;
  agreement_mode?: string | null;
  coach_name?: string | null;
  coach_email?: string | null;
  coach_id?: string | null;
}

export const getStatusColor = (status: string) => {
  switch (status) {
    case 'complete':
      return 'bg-green-100 text-green-800';
    case 'in_the_game_not_compliant':
    case 'profile':
    case 'compliance':
      return 'bg-blue-100 text-blue-800';
    case 'pending':
      return 'bg-yellow-100 text-yellow-800';
    default:
      return 'bg-gray-100 text-gray-800';
  }
};

export const createCompetitorColumns = (
  onEdit: (id: string) => void,
  onRegenerateLink: (id: string) => Promise<string | null>,
  onRegister: (id: string) => void,
  registeringId: string | null,
  onDisable: (id: string) => void,
  onTeamChange: (competitorId: string, teamId: string | undefined) => void,
  teams: Array<{id: string, name: string, memberCount?: number}>,
  openDropdown: string | null,
  setOpenDropdown: (id: string | null) => void,
  onProfileLinkPrepared: (payload: {
    competitor: Competitor
    profileUrl: string
    recipients: string[]
    template: { subject: string; body: string }
    coachEmail?: string | null
    coachName?: string | null
  }) => void,
  coachEmail?: string | null,
  coachName?: string | null,
  coachDirectory?: Record<string, { name?: string | null; email?: string | null }>,
  showCoachContextHint?: boolean,
  disableEdits?: boolean,
  disableTooltip?: string,
  onViewReportCard?: (id: string) => void
): ColumnDef<Competitor>[] => [
  {
    accessorKey: "first_name",
    header: ({ column }) => (
      <Button
        variant="ghost"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
        className="h-auto p-0 font-medium text-left hover:bg-transparent"
      >
        Name
        {column.getIsSorted() === "asc" ? (
          <ChevronUp className="ml-2 h-4 w-4" />
        ) : column.getIsSorted() === "desc" ? (
          <ChevronDown className="ml-2 h-4 w-4" />
        ) : (
          <ChevronsUpDown className="ml-2 h-4 w-4" />
        )}
      </Button>
    ),
    cell: ({ row }) => {
      const competitor = row.original;
      const directoryEntry = competitor.coach_id ? coachDirectory?.[competitor.coach_id] : undefined
      const idFallback = competitor.coach_id ? `${competitor.coach_id.slice(0, 8)}…` : 'Unknown coach';
      const coachLabel = directoryEntry?.name || competitor.coach_name || directoryEntry?.email || competitor.coach_email || idFallback;
      const showCoachHint = !!showCoachContextHint && coachLabel;
      const isOnboarded = Boolean(competitor.game_platform_id || competitor.game_platform_status);
      const onboardedEmail = isOnboarded ? (competitor.game_platform_onboarding_email || competitor.email_personal || competitor.email_school) : null;
      return (
        <div>
          <div className="font-medium text-meta-light">
            {competitor.first_name} {competitor.last_name}
          </div>
          {competitor.game_handle && <div className="text-xs text-meta-muted">{competitor.game_handle}</div>}
          {competitor.student_sign_in === 'pending' && (
            <Badge variant="outline" className="mt-1">Sign-in pending</Badge>
          )}
          {onboardedEmail && (
            <div className="text-xs text-meta-muted">
              {onboardedEmail}
            </div>
          )}
          {(() => {
            const divisionLabel = formatDivisionLabel(competitor.division);
            const gradeLabel = competitor.grade ? `G ${competitor.grade}` : null;
            const badge = [divisionLabel, gradeLabel].filter(Boolean).join(' • ');
            return badge ? (
              <div className="text-sm text-meta-muted">
                {badge}
              </div>
            ) : null;
          })()}
          {competitor.division === 'college' && (
            <div className="mt-1">
              <Badge className="bg-amber-600 text-white">
                {PROGRAM_TRACK_LABELS[competitor.program_track ?? 'traditional'] || 'College Track'}
              </Badge>
            </div>
          )}
          {showCoachHint && (
            <div className="text-xs text-meta-muted mt-1">
              Coach: {coachLabel}
            </div>
          )}
        </div>
      );
    },
  },
  {
    accessorKey: "status",
    header: ({ column }) => (
      <Button
        variant="ghost"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
        className="h-auto p-0 font-medium text-left hover:bg-transparent"
      >
        Status
        {column.getIsSorted() === "asc" ? (
          <ChevronUp className="ml-2 h-4 w-4" />
        ) : column.getIsSorted() === "desc" ? (
          <ChevronDown className="ml-2 h-4 w-4" />
        ) : (
          <ChevronsUpDown className="ml-2 h-4 w-4" />
        )}
      </Button>
    ),
    cell: ({ row }) => {
      const status = row.getValue("status") as string;
      const displayLabel = getStatusDisplayLabel(status);
      const competitor = row.original;
      const hasActivated = Boolean(competitor.game_platform_last_login_at);
      return (
        <div className="text-center">
          <div className="relative inline-flex items-center">
            <HintTooltip content={getStatusDescription(status)}>
              <Badge className={getStatusColor(status)}>
                {displayLabel}
              </Badge>
            </HintTooltip>
            {hasActivated && (
              <HintTooltip content="Has signed in to MetaCTF" className="absolute -top-1 -right-1">
                <span
                  className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-amber-950 shadow-sm"
                  aria-label="Has signed in to MetaCTF"
                >
                  <Zap className="h-2.5 w-2.5" />
                </span>
              </HintTooltip>
            )}
          </div>
        </div>
      );
    },
  },
  {
    accessorKey: "compliance",
    header: "Compliance",
    cell: ({ row }) => {
      const competitor = row.original;
      // 18+ only needs the participation agreement; under 18 needs the media release
      const isAdult = Boolean(competitor.is_18_or_over);
      const signed = Boolean(isAdult ? competitor.participation_agreement_date : competitor.media_release_date);
      return (
        <div className="text-center">
          <HintTooltip content={getComplianceHint(isAdult, signed)} className="rounded">
            <span className={`px-2 py-0.5 text-xs font-medium rounded ${signed ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
              {isAdult ? 'Agreement' : 'Release'}
            </span>
          </HintTooltip>
        </div>
      );
    },
  },
  {
    accessorKey: "game_platform_id",
    header: ({ column }) => (
      <Button
        variant="ghost"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
        className="h-auto p-0 font-medium text-left hover:bg-transparent"
      >
        Game Platform
        {column.getIsSorted() === "asc" ? (
          <ChevronUp className="ml-2 h-4 w-4" />
        ) : column.getIsSorted() === "desc" ? (
          <ChevronDown className="ml-2 h-4 w-4" />
        ) : (
          <ChevronsUpDown className="ml-2 h-4 w-4" />
        )}
      </Button>
    ),
    cell: ({ row }) => {
      const competitor = row.original;
      const isRegistered = Boolean(competitor.game_platform_id);
      return (
        <div className="text-center">
          <HintTooltip content={isRegistered ? HINTS.gameRegistered : HINTS.gameWaiting}>
            <div className={`px-2 py-1 text-xs font-medium rounded ${isRegistered ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>
              {isRegistered ? 'Registered' : 'Waiting'}
            </div>
          </HintTooltip>
        </div>
      );
    },
  },
  {
    accessorKey: "team_name",
    header: ({ column }) => (
      <Button
        variant="ghost"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
        className="h-auto p-0 font-medium text-left hover:bg-transparent"
      >
        Team
        {column.getIsSorted() === "asc" ? (
          <ChevronUp className="ml-2 h-4 w-4" />
        ) : column.getIsSorted() === "desc" ? (
          <ChevronDown className="ml-2 h-4 w-4" />
        ) : (
          <ChevronsUpDown className="ml-2 h-4 w-4" />
        )}
      </Button>
    ),
    cell: ({ row }) => {
      const competitor = row.original;
      const isDisabled = !competitor.is_active;
      const globalDisabled = !!disableEdits;
      const teamReason = globalDisabled ? (disableTooltip || ALL_COACHES_REASON) : isDisabled ? HINTS.inactive : null;
      const title = teamReason ? withDisabledReason(HINTS.assignTeam, teamReason) : undefined;

      return (
        <div className="relative">
          <HintTooltip content={title} childFocusable={!title}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => !(isDisabled || globalDisabled) && setOpenDropdown(openDropdown === competitor.id ? null : competitor.id)}
              className={`${(isDisabled || globalDisabled) ? 'bg-meta-muted text-meta-muted cursor-not-allowed' : 'bg-meta-accent text-white hover:bg-blue-600'}`}
              disabled={isDisabled || globalDisabled}
            >
              <span>{competitor.team_name || 'No Team'}</span>
              <ChevronDown className="ml-2 h-3 w-3" />
            </Button>
          </HintTooltip>
          
          {openDropdown === competitor.id && !(isDisabled || globalDisabled) && (
            <div className="absolute top-full left-0 mt-1 bg-meta-card border border-meta-border rounded-lg shadow-lg z-10 min-w-32">
              <div className="py-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onTeamChange(competitor.id, undefined)}
                  className="w-full justify-start"
                >
                  No Team
                </Button>
                {teams
                  .filter(team => (team.memberCount || 0) < 6)
                  .map((team) => (
                    <Button
                      key={team.id}
                      variant="ghost"
                      size="sm"
                      onClick={() => onTeamChange(competitor.id, team.id)}
                      className="w-full justify-start"
                    >
                      {team.name} ({6 - (team.memberCount || 0)} seats)
                    </Button>
                  ))}
              </div>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) => {
      const competitor = row.original;
      const isDisabled = !competitor.is_active;
      const globalDisabled = !!disableEdits;
      const mergedDisabled = isDisabled || globalDisabled;
      const isRegistering = registeringId === competitor.id;
      const registerDisabled = true;
      // Game platform onboarding is automatic, so this icon only shows state.
      const registerTooltip = competitor.game_platform_id ? HINTS.gameRegistered : HINTS.gameWaiting;
      const readOnlyReason = globalDisabled ? (disableTooltip || ALL_COACHES_REASON) : null;
      const actionReason = readOnlyReason ?? (isDisabled ? HINTS.inactive : null);
      const statusOk = ['profile', 'in_the_game_not_compliant', 'complete', 'compliance'].includes((competitor.status || '').toLowerCase())
      const emailRegex = /.+@.+\..+/;
      const adultRecipient = (competitor.email_personal && emailRegex.test(competitor.email_personal)) || (competitor.email_school && emailRegex.test(competitor.email_school))
      const minorRecipient = competitor.parent_email && emailRegex.test(competitor.parent_email)
      const hasLegacySigned = competitor.is_18_or_over ? !!competitor.participation_agreement_date : !!competitor.media_release_date
      const hasAgreement = !!competitor.agreement_status // any agreement row exists
      const canSend = !mergedDisabled && competitor.is_active && statusOk && !hasLegacySigned && !hasAgreement && (
        competitor.is_18_or_over ? adultRecipient : minorRecipient
      )
      
      const handleSend = async () => {
        try {
          const res = await fetch('/api/zoho/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ competitorId: competitor.id, mode: 'email' })
          })
          if (!res.ok) {
            let msg = 'Failed to send release'
            try { const { error } = await res.json(); if (error?.message) msg = error.message } catch {}
            throw new Error(msg)
          }
          alert('Release sent for digital signature.')
        } catch (e: any) {
          alert(e?.message || 'Failed to send release')
        }
      }

      const showTrophy = Boolean(competitor.game_platform_id)

      return (
        <div className="flex items-center justify-end space-x-1 w-full">
          {competitor.game_platform_synced_at && onViewReportCard && (
            <HintTooltip content={HINTS.viewReportCard} childFocusable>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onViewReportCard(competitor.id)}
                aria-label={HINTS.viewReportCard}
                className="p-1 text-meta-light hover:text-meta-accent"
              >
                <FileText className="h-4 w-4" />
              </Button>
            </HintTooltip>
          )}
          {canSend && (
            <HintTooltip content={withDisabledReason(HINTS.sendRelease, actionReason)} childFocusable={!mergedDisabled}>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleSend}
                aria-label="Send release for digital signature"
                className={`p-1 ${mergedDisabled ? 'text-meta-muted cursor-not-allowed' : 'text-meta-light hover:text-meta-accent'}`}
                disabled={mergedDisabled}
                aria-disabled={mergedDisabled}
              >
                <Send className="h-4 w-4" />
              </Button>
            </HintTooltip>
          )}
          <HintTooltip content={withDisabledReason(HINTS.edit, actionReason)} childFocusable={!mergedDisabled}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onEdit(competitor.id)}
              aria-label="Edit competitor"
              className={`p-1 ${mergedDisabled ? 'text-meta-muted cursor-not-allowed' : 'text-meta-light hover:text-meta-accent'}`}
              disabled={mergedDisabled}
            >
              <Edit className="h-4 w-4" />
            </Button>
          </HintTooltip>
          <HintTooltip content={withDisabledReason(HINTS.profileLink, actionReason)} childFocusable={!mergedDisabled}>
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                const newProfileUrl = await onRegenerateLink(competitor.id);
                if (newProfileUrl) {
                  const emailRegex = /.+@.+\..+/;
                  // Always use competitor's own email (school or personal), never parent
                  const recipients = [competitor.email_school, competitor.email_personal].filter((value): value is string => !!value && emailRegex.test(value))

                  if (!recipients.length) {
                    alert(`No valid email found for ${competitor.first_name} ${competitor.last_name}. Please add a school or personal email before sharing the profile link.`);
                    return;
                  }

                  const template = emailTemplates.profileUpdate(
                    competitor.first_name,
                    newProfileUrl,
                    coachName || 'Coach'
                  );

                  onProfileLinkPrepared({
                    competitor,
                    profileUrl: newProfileUrl,
                    recipients,
                    template,
                    coachEmail,
                    coachName,
                  });
                }
              }}
              aria-label="Make a new profile link and email it"
              className={`p-1 ${mergedDisabled ? 'text-meta-muted cursor-not-allowed' : 'text-meta-light hover:text-meta-accent'}`}
              disabled={mergedDisabled}
              aria-disabled={mergedDisabled}
            >
              <LinkIcon className="h-4 w-4" />
            </Button>
          </HintTooltip>
          <HintTooltip content={registerTooltip} childFocusable={!registerDisabled}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => !registerDisabled && onRegister(competitor.id)}
              aria-label={registerTooltip}
              className={`p-1 ${registerDisabled ? 'text-meta-muted cursor-not-allowed' : 'text-meta-light hover:text-meta-accent'} ${isRegistering ? 'animate-pulse' : ''}`}
              disabled={registerDisabled}
              aria-disabled={registerDisabled}
            >
              {showTrophy ? (
                <Trophy className="h-4 w-4" />
              ) : (
                <Gamepad2 className="h-4 w-4" />
              )}
            </Button>
          </HintTooltip>
          <HintTooltip content={withDisabledReason(competitor.is_active ? HINTS.disable : HINTS.enable, readOnlyReason)} childFocusable={!globalDisabled}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onDisable(competitor.id)}
              aria-label={competitor.is_active ? 'Disable competitor' : 'Enable competitor'}
              className={`p-1 ${globalDisabled ? 'text-meta-muted cursor-not-allowed' : (competitor.is_active ? 'text-meta-light hover:text-meta-accent' : 'text-red-500 hover:text-red-600')}`}
              disabled={globalDisabled}
              aria-disabled={globalDisabled}
            >
              {competitor.is_active ? <Ban className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
            </Button>
          </HintTooltip>
        </div>
      );
    },
  },
];
