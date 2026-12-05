// The widget and the routes that verify it share these action names.
export const TURNSTILE_ACTIONS = Object.freeze({
  login: 'login',
  register: 'register',
  forgotPassword: 'forgot-password',
  confirmEmail: 'confirm-email',
  setPassword: 'set-password',
  changePassword: 'change-password',
  adminSetup: 'admin-setup',
  profileUpdate: 'profile-update',
  studentActivate: 'student-activate',
  sendParticipation: 'send-participation',
} as const);

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];
