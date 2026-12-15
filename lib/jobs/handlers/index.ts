import type { JobHandler, JobTaskType } from '../types';
import { handleGamePlatformSync } from './gamePlatformSync';
import { handleGamePlatformTotalsSweep } from './gamePlatformTotalsSweep';
import { handleCoachAlertDigest } from './coachAlertDigest';
import { handleAdminAlertDispatch } from './adminAlertDispatch';
import { handleReleaseParentEmailVerification } from './releaseParentEmailVerification';
import { handleMessageReadReceiptsBackfill } from './messageReadReceiptsBackfill';
import { handleCompetitorAnnouncementDispatch } from './competitorAnnouncementDispatch';
import { handleTeamImageBulkGenerate } from './teamImageBulkGenerate';
import { handleTeamImageGenerate } from './teamImageGenerate';

const handlers: Record<JobTaskType, JobHandler<any>> = {
  game_platform_sync: handleGamePlatformSync,
  game_platform_totals_sweep: handleGamePlatformTotalsSweep,
  coach_alert_digest: handleCoachAlertDigest,
  admin_alert_dispatch: handleAdminAlertDispatch,
  release_parent_email_verification: handleReleaseParentEmailVerification,
  message_read_receipts_backfill: handleMessageReadReceiptsBackfill,
  competitor_announcement_dispatch: handleCompetitorAnnouncementDispatch,
  team_image_bulk_generate: handleTeamImageBulkGenerate,
  team_image_generate: handleTeamImageGenerate,
};

export function getJobHandler<T extends JobTaskType>(taskType: T): JobHandler<T> {
  const handler = handlers[taskType] as JobHandler<T> | undefined;
  if (!handler) {
    throw new Error(`No job handler registered for task type: ${taskType}`);
  }
  return handler;
}

export const jobHandlers = handlers;
