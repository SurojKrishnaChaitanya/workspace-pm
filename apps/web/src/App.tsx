import { ROLES } from '@app/shared';

// Placeholder screen: proves React, Vite and the shared package are wired together.
// Routing, login and signup pages arrive in Step 8.
export function App() {
  return (
    <main className="app">
      <h1>TaskHive</h1>
      <p>Frontend is running. Roles from the shared package: {ROLES.join(', ')}.</p>
    </main>
  );
}
