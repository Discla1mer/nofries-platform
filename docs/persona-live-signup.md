# Unattended persona sign-ups (Mailosaur)

Fry's persona tests create real No Fries accounts on nofries.nz. Each sign-up sends two codes by email: the No Fries 8-digit verification code, then Microsoft's sign-in code on the "Enter code" screen. A cloud runner has no person to read those emails, so it reads them from the Mailosaur test inbox with `scripts/persona/mailosaur-code.cjs`.

The runner needs `MAILOSAUR_API_KEY` (a key restricted to the test inbox) and `MAILOSAUR_SERVER_ID` in its environment. Both are set in the Codex Cloud environment; never paste the key into a chat, a file or a pull request. Behind an HTTPS proxy, add `NODE_USE_ENV_PROXY=1`.

## Steps for each persona

1. `node scripts/persona/mailosaur-code.cjs --new-address persona-1` prints a fresh test address. Use it as the sign-up email.
2. Note the time (UTC ISO) just before choosing **Send code**, then submit the email.
3. `node scripts/persona/mailosaur-code.cjs --to <address> --since <time> --digits 8` waits up to two minutes and prints only the code. Type it into the No Fries code field.
4. On Microsoft's "Enter code" screen, note a new time, wait for that email in the same way (`--since <new time>`, no `--digits` if the length differs) and type the code.
5. Continue the persona journey as usual.

The tool accepts only addresses in the one test inbox and prints nothing but the code (diagnostics go to stderr). It is a manual tool: it is not part of CI or `npm test`, which run without secrets. `test/mailosaurCode.test.js` checks its parsing and inbox guard with no network.

If a code does not arrive, request a new one on the page rather than retrying an old code: one wrong code returns Microsoft's flow to the email step (see `docs/live-usability-test-2026-11.md`).
