import { describe, expect, it } from 'vitest';

/** Same idea as mongo-required.test.ts: in CI a missing TEST_REDIS_URL must fail, not skip silently. */
describe('Redis tests are enabled where they are required', () => {
  it('has a Redis to test against when REQUIRE_REDIS_TESTS is set', () => {
    if (process.env.REQUIRE_REDIS_TESTS !== '1') return;
    expect(process.env.TEST_REDIS_URL, 'TEST_REDIS_URL is not set').toBeTruthy();
  });
});
