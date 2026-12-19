export function Spinner({ label }: { label: string }) {
  return (
    <div className="center-note" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}…</span>
    </div>
  );
}
