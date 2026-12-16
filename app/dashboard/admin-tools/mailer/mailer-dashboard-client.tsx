"use client"

import { useState, useCallback } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CampaignStatusTable, type CampaignRow } from '@/components/dashboard/admin/campaign-status-table'
import {
  MailerComposer, type DraftOption, type MailerTemplate, type TemplateDelivery,
} from '@/components/dashboard/admin/mailer-composer'
import type { CoachPickerOption } from '@/lib/messaging/coach-announcement'
import { toast } from 'sonner'

type CoachOption = { id: string; full_name: string | null; email: string | null }

interface MailerDashboardClientProps {
  coaches: CoachOption[]
  coachOptions: CoachPickerOption[] | null
  drafts: DraftOption[]
  campaigns: CampaignRow[]
}

export function MailerDashboardClient({ coaches, coachOptions, drafts, campaigns }: MailerDashboardClientProps) {
  const [templateToLoad, setTemplateToLoad] = useState<MailerTemplate | null>(null)

  const handleUseAsTemplate = useCallback((subject: string, bodyMarkdown: string, delivery: TemplateDelivery) => {
    setTemplateToLoad({ subject, bodyMarkdown, ...delivery })
    toast.success('Campaign loaded into editor')
    // Scroll to top so user sees the composer
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const handleTemplateLoaded = useCallback(() => {
    setTemplateToLoad(null)
  }, [])

  return (
    <>
      <Card className="bg-meta-card border-meta-border">
        <CardHeader>
          <CardTitle className="text-meta-light">Compose Announcement</CardTitle>
        </CardHeader>
        <CardContent>
          <MailerComposer
            coaches={coaches}
            coachOptions={coachOptions}
            drafts={drafts}
            templateToLoad={templateToLoad}
            onTemplateLoaded={handleTemplateLoaded}
          />
        </CardContent>
      </Card>

      <Card className="bg-meta-card border-meta-border">
        <CardHeader>
          <CardTitle className="text-meta-light">Campaign History</CardTitle>
          <CardDescription className="text-meta-muted">
            Email campaigns, student dashboard posts and coach inbox posts. Total through Unconfirmed count email only, updated via SendGrid webhooks. Clicks are no longer tracked, so Clicked stays 0 for new campaigns. Dashboard counts students who had the post on screen.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CampaignStatusTable campaigns={campaigns} onUseAsTemplate={handleUseAsTemplate} />
        </CardContent>
      </Card>
    </>
  )
}
