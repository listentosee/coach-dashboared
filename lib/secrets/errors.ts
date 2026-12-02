export class CredentialUnavailableError extends Error {
  constructor() {
    super('Credential unavailable')
    this.name = 'CredentialUnavailableError'
  }
}
