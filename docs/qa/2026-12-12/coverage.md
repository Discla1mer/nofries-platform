# No Fries page review · 12 December 2026

The [findings and screenshots](https://github.com/Discla1mer/nofries-platform/issues/1625) cover 60 public paths and variants, eight demo views and 47 signed-in page and account combinations. Each row below has a phone recording at 390 × 844 and a desktop recording at 1280 × 900. Durations are in seconds. The 230 short clips stay outside the public repository.

## What was checked

- Chromium used touch on the phone viewport and keyboard or mouse on desktop. Each check measured the CSS viewport and document width. The recordings show excerpts. Individual controls and transient states can still obscure text even when document width is correct.
- The read-only public pass combined the 19 sitemap URLs, navigation, 31 root HTML files and known entry routes. Across both widths 118 page requests returned HTTP 200. The two signed-out email entry requests returned HTTP 401. The first public pass started on release `1f4d93a`. Findings were checked again on [56f9bd2](https://github.com/Discla1mer/nofries-platform/commit/56f9bd2bbdd630ba178a0c2e7b44e8ab5303dd6b).
- The demo used the local fictional workspace. Keyboard skip reached main content. At both widths I completed all 16 questions, saved, submitted, reloaded, reopened the saved result and reset the demo. Overview and the result did not offer comparison in this state, so comparison was not tested.
- The local dashboard used fictional test identities, authorised organisation selection, seeded assessment records and a disposable database. It covered all 14 registered dashboard routes across the available accounts, Settings, Organisations and Work queue. Paid framework pickers share the All checks route.
- Supplementary checks opened saved NIST, ISO and Health results and started, saved and resumed drafts at both widths. The submitted records were seeded. I did not answer every paid question manually. I also checked all eight Essential Eight strategies, the NZ question links and the four AU sections.
- The 390 px Settings captures used the direct page after the open menu was obstructed. The fix was checked through Account → Settings at both widths for the free company, paid company and adviser. The free company desktop Overview uses the first settled recording because a second visit timed out.
- Entry shells cover signed-out presentation only. Account setup, sign-in, staff pages, real integrations, protected support content, live data, production submissions, purchases and legal interpretation were excluded. Device data and third-party connections were unavailable in the local fixture. Empty-state checks cover the five pages listed.

## Coverage by page

### Public

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/` | Sitemap | 12.72 s | 11.36 s |
| `/pricing` | Sitemap | 11.48 s | 9.32 s |
| `/managed-it.html` | Sitemap | 8.64 s | 9.4 s |
| `/roadmap.html` | Sitemap | 11.76 s | 13.16 s |
| `/changelog.html` | Sitemap | 8.6 s | 5.12 s |
| `/sample-result.html` | Sitemap | 11.28 s | 10.56 s |
| `/contact.html` | Sitemap | 5.32 s | 5.32 s |
| `/terms.html` | Sitemap | 4.8 s | 4.8 s |
| `/about.html` | Sitemap | 4.64 s | 5.28 s |
| `/security.html` | Sitemap | 6.36 s | 5.2 s |
| `/faq.html` | Sitemap | 7.28 s | 6.08 s |
| `/help.html` | Sitemap | 13.76 s | 10.2 s |
| `/insurance.html` | Sitemap | 3.44 s | 4.8 s |
| `/supplier-questionnaire.html` | Sitemap | 5.28 s | 4.56 s |
| `/board.html` | Sitemap | 4.6 s | 4.16 s |
| `/invoice-scams.html` | Sitemap | 4.56 s | 3.96 s |
| `/for/law-firms` | Sitemap | 4.16 s | 4.16 s |
| `/for/accountants` | Sitemap | 3.64 s | 4.64 s |
| `/for/health` | Sitemap | 4.4 s | 4.4 s |
| `/login` | Signed-out entry only | 5.8 s | 5.36 s |
| `/report.html` | Public path | 4.0 s | 4.04 s |
| `/scope.html` | Entry shell only · protected data unavailable | 3.04 s | 1.8 s |
| `/privacy.html` | Public path | 7.52 s | 6.32 s |
| `/account-help.html` | Signed-out entry only | 4.8 s | 3.88 s |
| `/fictional-iso-example.html` | Public path | 4.36 s | 3.92 s |
| `/health-profiles.html` | Public path | 5.84 s | 5.56 s |
| `/supplier-review.html` | Public path | 10.08 s | 10.92 s |
| `/health-records-review.html` | Public path | 3.56 s | 5.08 s |
| `/fictional-nist-example.html` | Public path | 4.52 s | 4.24 s |
| `/404.html` | Public path | 9.6 s | 9.16 s |
| `/error.html` | Public path | 9.16 s | 9.28 s |
| `/try` | Fictional demo start | 4.84 s | 5.12 s |
| `/signup` | Entry shell only · protected data unavailable | 3.52 s | 4.92 s |
| `/scoping` | Entry shell only · protected data unavailable | 2.48 s | 3.4 s |
| `/portal` | Entry shell only · protected data unavailable | 2.56 s | 3.24 s |
| `/support` | Entry shell only · protected data unavailable | 4.52 s | 3.36 s |
| `/account/email` | Signed-out gate · HTTP 401 | 3.64 s | 2.52 s |

### Variants

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/?utm_campaign=insurance` | Campaign or contact option | 13.16 s | 10.2 s |
| `/?utm_campaign=supplier` | Campaign or contact option | 10.8 s | 10.24 s |
| `/?utm_campaign=board` | Campaign or contact option | 10.76 s | 10.36 s |
| `/?utm_campaign=scam` | Campaign or contact option | 10.76 s | 10.56 s |
| `/for/law-firms?utm_campaign=law` | Campaign or contact option | 3.52 s | 3.84 s |
| `/for/accountants?utm_campaign=accountants` | Campaign or contact option | 4.04 s | 4.76 s |
| `/contact.html?service=endpoint_security` | Campaign or contact option | 4.76 s | 4.24 s |
| `/contact.html?service=managed_endpoint` | Campaign or contact option | 4.6 s | 4.88 s |
| `/contact.html?service=managed_it` | Campaign or contact option | 4.56 s | 4.12 s |
| `/contact.html?service=managed_it_full` | Campaign or contact option | 4.68 s | 4.4 s |
| `/contact.html?service=managed_it_self` | Campaign or contact option | 4.52 s | 4.28 s |
| `/contact.html?service=tier1_support` | Campaign or contact option | 4.08 s | 5.04 s |
| `/contact.html?service=work_file_backup` | Campaign or contact option | 4.16 s | 4.52 s |
| `/pricing.html` | Alias | 10.84 s | 8.8 s |
| `/health.html` | Alias | 4.56 s | 4.8 s |
| `/accountants.html` | Alias | 3.64 s | 4.4 s |
| `/law-firms.html` | Alias | 4.32 s | 3.96 s |
| `/invoice-scams` | Alias | 4.76 s | 4.04 s |
| `/about` | Alias | 4.48 s | 5.68 s |
| `/security` | Alias | 6.52 s | 6.76 s |
| `/faq` | Alias | 7.92 s | 8.76 s |
| `/help` | Alias | 11.12 s | 10.16 s |
| `/login.html` | Signed-out entry only | 11.16 s | 2.0 s |

### Demo

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/try#overview` | Fictional example | 8.16 s | 7.92 s |
| `/try#cyber-security` | Fictional example | 9.6 s | 10.52 s |
| `/try#improvement-plan` | Fictional example | 7.92 s | 6.64 s |
| `/try#evidence` | Fictional example | 7.68 s | 6.32 s |
| `/try#board-reports` | Fictional example | 8.2 s | 8.24 s |
| `/try#ai-governance` | Fictional example | 9.84 s | 8.32 s |
| `/try#it-optimisation` | Fictional example | 6.48 s | 6.44 s |
| `/try#services` | Fictional example | 7.56 s | 6.92 s |

### Paid company

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/dashboard#overview` | Dashboard entry | 11.24 s | 10.12 s |
| `/dashboard#cyber-security` | All checks and saved NCSC result | 13.52 s | 11.28 s |
| `/dashboard#improvement-plan` | Menu | 12.52 s | 12.92 s |
| `/dashboard#evidence` | Menu · device data unavailable | 11.08 s | 12.52 s |
| `/dashboard#board-reports` | Menu | 9.48 s | 13.48 s |
| `/dashboard#essential-eight-ml1` | Menu | 11.36 s | 11.28 s |
| `/dashboard#nz-privacy` | Menu | 10.92 s | 12.12 s |
| `/dashboard#au-privacy` | Menu | 11.56 s | 11.72 s |
| `/dashboard#ai-governance` | Menu | 12.24 s | 10.84 s |
| `/dashboard#it-optimisation` | Menu | 10.12 s | 9.84 s |
| `/dashboard#settings` | Direct route on phone, Account menu on desktop | 11.88 s | 12.96 s |
| `/dashboard#supplier-review` | Menu | 12.64 s | 12.12 s |
| `/dashboard#your-requirements` | Menu | 11.88 s | 11.24 s |
| `/dashboard#privacy-registers` | Menu | 11.24 s | 12.56 s |
| `/dashboard#services` | Menu | 9.56 s | 12.12 s |
| `/dashboard#cyber-security · NIST` | Paid assessment picker | 9.16 s | 9.28 s |
| `/dashboard#cyber-security · ISO` | Paid assessment picker | 12.32 s | 12.28 s |
| `/dashboard#cyber-security · Health` | Paid assessment picker | 11.4 s | 11.32 s |

### Free company

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/dashboard#overview` | Dashboard entry, first settled desktop visit | 12.12 s | 7.88 s |
| `/dashboard#cyber-security` | All checks and saved NCSC result | 9.68 s | 9.52 s |
| `/dashboard#improvement-plan` | Menu | 12.52 s | 9.84 s |
| `/dashboard#evidence` | Menu | 13.68 s | 9.24 s |
| `/dashboard#board-reports` | Menu | 13.28 s | 10.08 s |
| `/dashboard#essential-eight-ml1` | Menu | 11.6 s | 12.0 s |
| `/dashboard#nz-privacy` | Menu | 11.2 s | 13.28 s |
| `/dashboard#au-privacy` | Menu | 10.92 s | 9.56 s |
| `/dashboard#ai-governance` | Menu | 11.16 s | 9.32 s |
| `/dashboard#it-optimisation` | Menu | 13.6 s | 13.12 s |
| `/dashboard#settings` | Direct route on phone, Account menu on desktop | 10.32 s | 10.76 s |

### Adviser

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/dashboard#overview` | Authorised client · Dashboard entry | 13.88 s | 10.72 s |
| `/dashboard#cyber-security` | Authorised client · All checks and saved NCSC result | 13.04 s | 11.44 s |
| `/dashboard#improvement-plan` | Authorised client · Menu | 12.8 s | 11.44 s |
| `/dashboard#evidence` | Authorised client · Menu | 12.24 s | 12.0 s |
| `/dashboard#board-reports` | Authorised client · Menu | 13.24 s | 12.6 s |
| `/dashboard#essential-eight-ml1` | Authorised client · Menu | 12.48 s | 12.36 s |
| `/dashboard#nz-privacy` | Authorised client · Menu | 9.04 s | 14.04 s |
| `/dashboard#au-privacy` | Authorised client · Menu | 11.56 s | 11.68 s |
| `/dashboard#ai-governance` | Authorised client · Menu | 10.0 s | 9.28 s |
| `/dashboard#it-optimisation` | Authorised client · Menu | 9.36 s | 9.68 s |
| `/dashboard#settings` | Authorised client · Direct route on phone, Account menu on desktop | 13.44 s | 11.24 s |
| `/dashboard#organisations` | Consultant directory | 10.96 s | 11.32 s |
| `/dashboard#work-queue` | Consultant queue | 13.48 s | 11.48 s |

### Empty company

| Page | Scope | 390 px | 1280 px |
| --- | --- | ---: | ---: |
| `/dashboard#overview` | Dashboard entry | 9.76 s | 13.6 s |
| `/dashboard#cyber-security` | Menu | 9.76 s | 12.28 s |
| `/dashboard#improvement-plan` | Menu | 13.24 s | 11.56 s |
| `/dashboard#evidence` | Menu | 9.04 s | 10.36 s |
| `/dashboard#board-reports` | Menu | 11.52 s | 13.96 s |

## Additional redirects

These 20 entry aliases were checked by GET for their redirect status and destination. They have no separate viewport recordings.

| Entry | HTTP | Destination |
| --- | ---: | --- |
| `/index.html` | 301 | `/` |
| `/offer` | 301 | `/managed-it.html` |
| `/offer.html` | 301 | `/managed-it.html` |
| `/scams` | 301 | `/invoice-scams` |
| `/scam` | 301 | `/invoice-scams` |
| `/scam.html` | 301 | `/invoice-scams` |
| `/scams.html` | 301 | `/invoice-scams` |
| `/forgot-password` | 302 | `/account-help.html` |
| `/service-desk` | 302 | `/support` |
| `/mssp` | 302 | `/scoping` |
| `/workspace` | 302 | `/scoping` |
| `/app` | 302 | `/scoping` |
| `/app/mssp.html` | 302 | `/scoping` |
| `/legacy-cyber-check` | 302 | `/scoping` |
| `/free-check` | 302 | `/scoping` |
| `/sample-report.html` | 302 | `/` |
| `/founder` | 302 | `/scoping` |
| `/founder.html` | 302 | `/scoping` |
| `/CloudPC.html` | 301 | `/scoping` |
| `/NoFries.html` | 301 | `/scoping` |

## Reading the findings

The phone tab strip intentionally scrolls sideways. At 390 px part of the next inactive label fades at the edge. The selected client name and All pages control remained readable with the fictional adviser. See #677 L30. The “Why this matters” buttons on the signed-in checks had no triangle marker, consistent with #677 L138. The fictional demo still showed browser triangles in its follow-ups.
