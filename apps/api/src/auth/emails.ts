export function verificationEmail(name: string, link: string) {
  return {
    subject: 'Verify your TaskHive email address',
    text: [
      `Hi ${name},`,
      '',
      'Confirm your email address to finish setting up your account:',
      link,
      '',
      'This link works once and expires in 24 hours.',
      "If you didn't create a TaskHive account, you can ignore this email.",
    ].join('\n'),
  };
}

export function passwordResetEmail(name: string, link: string) {
  return {
    subject: 'Reset your TaskHive password',
    text: [
      `Hi ${name},`,
      '',
      'Use this link to choose a new password:',
      link,
      '',
      'This link works once and expires in 1 hour.',
      "If you didn't ask for this, you can ignore this email. Your password has not changed.",
    ].join('\n'),
  };
}
