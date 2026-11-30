# Poop Games

Three offline games: Crossword, Word Guess Daily, and Galactic Raiders, plus an AI game creator supporting HTML/CSS/JavaScript and Three.js. Apple sign-in is required for creation and cloud saves. No ads, analytics, subscriptions, or purchases. Existing crossword saves retain their original storage keys.


100% free. No ads. Just daily crosswords. A minimal native Expo iOS app. One new crossword per local day, 3,000 original bundled puzzles, automatic saves, and a simple home screen with unfinished puzzles ordered by last opened and a completed archive. The built-in games require no login or network connection.

## Run

Node 22 LTS is recommended.

```sh
npm ci
npm start
npm test
npm run typecheck
```

`npm run ios` runs a local native build with a supported Xcode. `npm run web` provides a browser preview. Production iOS builds use EAS and its current Xcode image.

## Puzzle library

The daily library contains 3,000 full-size 15×15 crosswords with 70–82 clues per puzzle. Black squares have 180-degree rotational symmetry, every white square belongs to both an Across and a Down answer, all answers are at least three letters, and every grid is connected. Pinch to enlarge the grid on iOS.

`npm run puzzles` deterministically fills six original block patterns using Python 3.10+, a C++17 compiler, and the pinned CC0 word/clue bank. Generation is reproducible with the same compiler and standard library. The generator is a development tool; puzzles ship inside the app and need no network connection. See [content provenance](data/SOURCES.md). Every grid and answer set is unique; individual words and clues recur across puzzles.

Tests independently check the entire library for size, density, symmetry, numbering, answers, duplicate answers, clue coverage, crossings, connectivity, and uniqueness. `data/legacy-puzzles.json` retains the exact old 9×9 boards so saved and completed games remain readable. New games use the newspaper edition; the daily sequence and limits are preserved.

## Saving and daily limits

A monotonic sequence assigns each puzzle only once. A local-calendar start date enforces one new puzzle per day, with rollback protection for dates already used. Opening or completing an existing puzzle does not consume a new day. After puzzle 3,000, the archive remains available and the app does not repeat puzzles.

AsyncStorage holds all game progress. A small iOS Keychain reservation is written before a new puzzle is saved. Interrupted writes recover the same puzzle, and retained Keychain data prevents starting again at puzzle 1 after reinstalling. Writes are serialized. Invalid saves show a recoverable error rather than silently deleting history.

This is an offline app: it cannot enforce a global allowance across separate devices, deliberate clock advances, or deletion of all device/Keychain data. No cross-device sync is claimed. Normal uninstall may remove saved boards; the sequence record can survive in Keychain.

## Release

```sh
npx eas-cli build -p ios --profile production
npx eas-cli submit -p ios --profile production
```

Signing and submission credentials are managed by the existing Expo account. Never commit private keys or signing certificates. Apple must approve a submission before it appears on the App Store.

Support/privacy: https://for-real-labs.github.io/poop-games/

## Create a game

Sign in with Apple, describe a 2D or 3D game, preview it, and choose **Save to games** to add it to the dashboard. Open a saved game and choose **Edit game** to request revisions. New accounts receive 10 credits; each creation or revision costs one. Failed/interrupted generations return the credit. Approved, verified emails receive unlimited credits through a private server-managed allowance. Choose Share My Email on Apple sign-in so the verified address matches the allowance; an Apple private relay address cannot be matched to a personal email automatically.

Games and drafts live in a dedicated Supabase project and are cached per account on the device. Generated games can load HTTPS libraries and assets; games with external dependencies need internet. Arbitrary game code runs inside an opaque iframe in a WebView, without Supabase tokens or native account access. There are no genre, template, 2D/3D, or game-engine restrictions. The backend makes a direct Anthropic Messages request with the existing game source for revisions; there is no Nova runtime, Docker agent, tool execution, or browser harness.

### Backend

- Railway project: https://railway.com/project/2c67b953-e4d1-4f6e-adb0-33d62cce6189
- API: https://game-api-production-1f28.up.railway.app
- Supabase project: https://supabase.com/dashboard/project/buyypwfajcaowhcggmxs
- Server: `server/`; schema and atomic credit/job functions: `supabase/migrations/`.
- `POST /generateOpenAIGame`: authenticated `{requestId, prompt, gameId?, aiProvider: "openai", paidCreditLimit?}`. Poll `GET /jobs/:id`. The request ID prevents duplicate charges. The earlier app can use `POST /generateGame` during rollout with `KEEP_LEGACY_GENERATION=true`.
- `GET /me`, `GET /games`, `PATCH /games/:id` (`{saved:true}`), `GET /jobs`, `DELETE /account`.
- Required server secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a dedicated `OPENAI_API_KEY`. Game generation uses GPT-6.2 Sol on Standard with medium reasoning. The legacy route uses its own Anthropic key during rollout.
- Existing free builds and verified unlimited access carry over. Paid builds reserve an approved maximum, settle at two credits per cent of model usage, and release the remainder. Failed jobs refund the reservation.
- Deploy: `railway up server --path-as-root --service game-api`. Jobs are claimed atomically across replicas; pending jobs survive in the database, and requests interrupted by a restart are refunded after ten minutes on the next account refresh. Generation has an eight-minute provider timeout.
- Public app connection settings are in `src/studio/config.ts`; `EXPO_PUBLIC_*` environment overrides are optional. No server secrets ship in the app.
- `npm run typecheck`, `npm test`, and `npm --prefix server test` run validation.
- Database regression tests run against a disposable PostgreSQL database: `psql -v ON_ERROR_STOP=1 -f tests/sql/game-credits.sql`. This creates test roles/schema and must never target a live database. GitHub CI uses PostgreSQL 17.
- Operators manage normalized emails in `public.game_unlimited_emails` using trusted database access. The table is private to the server; never commit recipient emails to source. Allowances apply to existing and future accounts after verified sign-in, and reconcile on account refresh or generation. Removing an allowance revokes unlimited access on the next refresh/request without changing the credit balance. Existing installed apps already display the unlimited-credit state.
- `node server/integration-check.mjs` exercises real auth rejection, credit accounting, and RLS using disposable admin-created test accounts. Set the four connection variables described in that script; `RUN_LIVE_GENERATION=1` also exercises paid Anthropic generation, saving, isolation, and revision. It does not substitute for a real Apple sign-in test.

Apple native sign-in is configured in Supabase for `com.forreallabs.dailycrossword` and in Expo via `usesAppleSignIn`. Sign in with Apple is enabled on the Apple Developer App ID. The distribution provisioning profile must be regenerated with this entitlement before a device release. A real-device Apple authorization remains a manual acceptance check. The feature is not submitted to the App Store by this change; update App Privacy disclosures before submission.


### Credit packs

The U.S. StoreKit consumables are `com.forreallabs.dailycrossword.credits.small`
($2.99 for 200 credits) and `com.forreallabs.dailycrossword.credits.large`
($9.99 for 1,000 credits). The Apple receipt is account-bound. The backend
grants the pack once and applies App Store refunds idempotently. Set the
Apple production and review sandbox notification URLs to `/apple/notifications`.
Enable `APP_STORE_PURCHASES=true` after configuring the products. Set
`APP_STORE_REVIEW_SANDBOX=true` during review and remove it after public release.
Keep the legacy generation route active only while the previous app version
is in use during the review rollout.

Apple provides the payment receipt. To also send the app's credit confirmation,
set `CREDIT_EMAIL_API_KEY` to a Resend sending-only key and
`CREDIT_EMAIL_FROM` to a verified sender registered with Apple Private Email
Relay. Confirmations are transactional and go only to the verified account email.
