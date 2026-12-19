import { useLocation } from 'react-router-dom';

/** Shows the current address in the page, so tests can check where a redirect ended up. */
export function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}
