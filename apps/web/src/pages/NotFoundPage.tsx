import { Link } from 'react-router-dom';
import { AuthCard } from '../components/AuthCard';

export function NotFoundPage() {
  return (
    <AuthCard title="Page not found" footer={<Link to="/">Go home</Link>}>
      <p className="muted">There is nothing at this address.</p>
    </AuthCard>
  );
}
