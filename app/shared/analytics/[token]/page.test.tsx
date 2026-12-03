import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SharedAnalyticsPage from './page'

const mocks = vi.hoisted(() => ({
  redeem: vi.fn(),
  report: vi.fn(),
  redirect: vi.fn(),
}))

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/lib/analytics/share-links', () => ({ redeemAnalyticsShareLink: mocks.redeem }))
vi.mock('@/lib/analytics/shared-report', () => ({ buildSharedAnalyticsReport: mocks.report }))
vi.mock('@/components/dashboard/admin/demographic-charts', () => ({ DemographicCharts: () => null }))
vi.mock('@/components/dashboard/admin/school-distribution-map', () => ({ SchoolDistributionMap: () => null }))

const token = 'b'.repeat(48)
const request = () => SharedAnalyticsPage({ params: Promise.resolve({ token }) })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('React', React)
  mocks.redirect.mockImplementation(() => { throw new Error('redirected') })
})

afterEach(() => vi.unstubAllGlobals())

describe('shared analytics link admission', () => {
  it('redirects missing links before reading report data', async () => {
    mocks.redeem.mockResolvedValueOnce('missing')
    await expect(request()).rejects.toThrow('redirected')
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith('/404')
    expect(mocks.report).not.toHaveBeenCalled()
  })

  it.each(['revoked', 'expired', 'exhausted'])('shows %s without reading report data', async (reason) => {
    mocks.redeem.mockResolvedValueOnce(reason)
    const page = renderToStaticMarkup(await request())
    expect(page).toContain('Shared Report Unavailable')
    expect(page).toContain(reason)
    expect(mocks.report).not.toHaveBeenCalled()
  })

  it('builds the report only after the atomic redemption has succeeded', async () => {
    mocks.redeem.mockResolvedValueOnce('valid')
    const stopAfterAdmission = new Error('fixture report sentinel')
    mocks.report.mockRejectedValueOnce(stopAfterAdmission)
    await expect(request()).rejects.toBe(stopAfterAdmission)
    expect(mocks.redeem).toHaveBeenCalledExactlyOnceWith(token)
    expect(mocks.redeem.mock.invocationCallOrder[0]).toBeLessThan(mocks.report.mock.invocationCallOrder[0])
  })

  it('does not build the report if redemption itself fails', async () => {
    const failure = new Error('fixture redemption failure')
    mocks.redeem.mockRejectedValueOnce(failure)
    await expect(request()).rejects.toBe(failure)
    expect(mocks.report).not.toHaveBeenCalled()
  })
})
