export function invitationEmail(input: {
  inviterName: string;
  workspaceName: string;
  role: string;
  link: string;
  expiresInDays: number;
}) {
  return {
    subject: `${input.inviterName} invited you to ${input.workspaceName} on TaskHive`,
    text: [
      'Hi,',
      '',
      `${input.inviterName} invited you to join "${input.workspaceName}" on TaskHive as ${input.role}.`,
      '',
      'Accept the invitation:',
      input.link,
      '',
      `Sign in or create an account using THIS email address. The link works once and expires in ${input.expiresInDays} days.`,
      "If you weren't expecting this, you can ignore this email.",
    ].join('\n'),
  };
}
