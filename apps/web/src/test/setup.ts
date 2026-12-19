import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Testing Library cleans up after each test by itself only when test globals are on; we keep them off
afterEach(() => {
  cleanup();
});
