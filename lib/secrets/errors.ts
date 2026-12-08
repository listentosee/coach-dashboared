export type CredentialFailureStage = 'manifest' | 'identity' | 'lookup' | 'empty' | 'timeout' | 'unknown'

export class CredentialUnavailableError extends Error {
  // A fixed stage code for diagnostics. It never carries provider or secret detail.
  readonly stage: CredentialFailureStage

  constructor(stage: CredentialFailureStage = 'unknown') {
    super('Credential unavailable')
    this.name = 'CredentialUnavailableError'
    this.stage = stage
  }
}
