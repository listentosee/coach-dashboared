import { withSentryConfig } from '@sentry/nextjs/config'

let userConfig = undefined

if (!process.env.NEXT_DISABLE_DEVTOOLS) {
  process.env.NEXT_DISABLE_DEVTOOLS = '1';
}
try {
  // try to import ESM first
  userConfig = await import('./v0-user-next.config.mjs')
} catch (e) {
  try {
    // fallback to CJS import
    userConfig = await import("./v0-user-next.config");
  } catch (innerError) {
    // ignore error
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL || process.env.VERCEL_URL || 'http://localhost:3000',
    NEXT_DISABLE_DEVTOOLS: process.env.NEXT_DISABLE_DEVTOOLS || '1',
  },
  experimental: {
    authInterrupts: true,
    webpackBuildWorker: true,
    parallelServerBuildTraces: true,
    parallelServerCompiles: true,
    instrumentationHook: true, // Enable instrumentation for background services
  },
  serverExternalPackages: ['playwright-core', '@sparticuz/chromium'],
  async headers() {
    return [{
      source: '/auth/confirm',
      headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
    }]
  },
}

if (userConfig) {
  // ESM imports will have a "default" property
  const config = userConfig.default || userConfig

  for (const key in config) {
    if (
      typeof nextConfig[key] === 'object' &&
      !Array.isArray(nextConfig[key])
    ) {
      nextConfig[key] = {
        ...nextConfig[key],
        ...config[key],
      }
    } else {
      nextConfig[key] = config[key]
    }
  }
}

// Source maps upload only when SENTRY_AUTH_TOKEN is set at build time.
export default withSentryConfig(nextConfig, {
  org: 'listentosee',
  project: 'coach-dashboard',
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  // On Vercel the SDK otherwise generates a public /sentry-tunnel route and a
  // rewrite to it. This app adds no public routes for monitoring.
  tunnelRoute: false,
  // The build plugin otherwise reports its own errors and timings to Sentry.
  telemetry: false,
})
