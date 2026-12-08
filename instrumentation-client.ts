import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from '@/lib/monitoring/sentry-options';

// Errors only: no Session Replay, no feedback widget, no tracing.
Sentry.init(sentryOptions());
