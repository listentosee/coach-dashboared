export async function finalizeCoachRegistration() {
  try {
    const response = await fetch('/api/coaches/register', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error('Registration finalize failed')
  } catch {
    console.warn('Could not finalize coach registration')
  }
}
