import './onboarding.css';

/** A quiet ground: light from above and a fine grid. Decorative, and nothing in it moves. */
export function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div className="ob-light absolute inset-0" />
      <div className="ob-grid absolute inset-0" />
    </div>
  );
}
