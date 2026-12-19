import type { ReactNode } from 'react';

/** The centred card used by login, signup and the other account pages. */
export function AuthCard({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="auth-page">
      <div className="brand">TaskHive</div>
      <section className="card">
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
        {children}
      </section>
      {footer ? <p className="auth-footer">{footer}</p> : null}
    </main>
  );
}
