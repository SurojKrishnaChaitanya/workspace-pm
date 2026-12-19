import { describe, expect, it } from 'vitest';

/**
 * The MongoDB tests skip themselves when TEST_MONGODB_URI is not set, which is right on a laptop.
 * In CI that would be a silent hole: a misspelled variable and the "real database" job would pass
 * while testing nothing. CI sets REQUIRE_MONGO_TESTS=1, which turns that skip into a failure.
 */
describe('MongoDB tests are enabled where they are required', () => {
  it('has a database to test against when REQUIRE_MONGO_TESTS is set', () => {
    if (process.env.REQUIRE_MONGO_TESTS !== '1') return;

    expect(process.env.TEST_MONGODB_URI, 'TEST_MONGODB_URI is not set').toBeTruthy();
    expect(process.env.TEST_MONGODB_URI).toMatch(/test/i);
  });
});
