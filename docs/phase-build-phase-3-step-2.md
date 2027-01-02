## Step 2: Redis and rate limiting

**Decision made while building:** the plan said "rate limiting and caching". Rate limiting is built. **Caching is deliberately not.** The obvious thing to cache is who belongs to which workspace and with what role, and caching it would weaken a guarantee we test for: a removed or demoted member is cut off on the very next request. A cache can only keep that promise with perfect invalidation, and a failed or racing invalidation would silently keep access alive. One indexed MongoDB lookup per request is cheap, so we cache nothing until measurements show a real need.

**Built** (`apps/api/src/ratelimit/`):

- **Shared counters.** A rate limit counts in Redis, so every server behind a load balancer enforces the same limit (without that, ten servers allow ten times the limit). The counting step is a small Lua script that runs inside Redis in one piece, so a race or a crash cannot corrupt a count, and a counter that lost its expiry repairs itself instead of limiting someone for ever.
- **Redis trouble never becomes API trouble.** Commands fail at once when Redis is unreachable (no queue of waiting requests) and are cut off after one second. A "resilient store" then counts in the server's memory until Redis returns, so limits keep protecting the API during an outage instead of either failing every request or switching protection off. The outage is logged once a minute, not on every request. At startup the server waits up to three seconds for Redis so the first requests are already counted there.
- **Without `REDIS_URL`** (development) every server counts in its own memory, as before. In production a warning says so.
- **More limits, each aimed at one abuse:**

| Limit                        | Per           | Allows        | Stops                                                                             |
| ---------------------------- | ------------- | ------------- | --------------------------------------------------------------------------------- |
| Every API call               | IP address    | 600 a minute  | floods (the health check is never limited)                                        |
| Signup, login, reset, verify | IP address    | 30 per 15 min | the original protection                                                           |
| Failed logins                | email address | 10 per 15 min | password guessing spread over many IPs; successful logins never count             |
| Password-reset emails        | email address | 3 an hour     | flooding someone's inbox; answers are identical whether or not the account exists |
| "Resend verification"        | user          | 5 an hour     | email spam                                                                        |
| Invitations                  | user          | 30 an hour    | each one is an email to a stranger                                                |

A trade-off worth knowing: limiting failed logins per email means someone can lock a victim out of logging in for up to 15 minutes by failing on purpose. We accepted that against the alternative, an attacker guessing a password from thousands of IPs.

- **`TRUST_PROXY`.** Behind a load balancer every request seems to come from the balancer, so all visitors would share one limit. `TRUST_PROXY=1` tells Express to believe one proxy and read the visitor's address from `X-Forwarded-For`. With 0 the header is ignored, so it cannot be used to dodge a limit.

**Verification:** 32 tests, including the same rules against a **real Redis**, which this time could run in the build environment. They cover exact counts under 50 simultaneous hits, expiry, two connections sharing counts, the repair of a counter without expiry, an unreachable Redis not slowing requests, two whole servers sharing one login allowance, and the proxy header. Nine rules were broken on purpose; seven were caught at once, and the other two turned out to have a second layer of protection (email text is already lower-cased by validation, and the health check is protected twice), so the test was proven by removing both layers.

**Cost note for hosted Redis free plans:** about one Redis command per API request per active limiter, so a busy development session uses a few thousand commands. Check the plan's monthly limit before putting a busy site on it.
