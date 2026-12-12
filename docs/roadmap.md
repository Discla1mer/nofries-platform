# Product roadmap — source of truth

Part of #547. Edit the JSON below, then run `node scripts/generate-roadmap.js`.
`test/publicRoadmap.test.js` requires exact generated parity with `roadmap.html`.
The source controls the customer-facing lanes, introduction and lane meanings;
shared navigation and the existing legal limitation remain in the page shell.
Set `lastUpdated` to the date of the latest customer-facing source change; the
generator renders it as the page's “Last updated” line.

Planned work (Now, Next and Later) is published in undated lanes with no
quarter, month or date. Only Done items carry a `period`, a plain month range of
the release that made them available.

## Evidence and interpretation

Snapshot: NZ FY27 Q2 (Oct–Dec 2026). At the paid-feature activation checkpoint, the verified
live release was `62a970280592b55fba08a8ffe8f041a034d61e21`, per the
[`62a9702` release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7077287283).
The [activation receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099)
records `NOFRIES_PAID_FRAMEWORKS_ENABLED=true` and
`NOFRIES_DEFER_STARTER_DETAILS=true` on production at `62a9702`, with live health
ok and the adviser status route answering 401 instead of 404. That receipt is the
release proof for the three Done items it activates:

- **Paid readiness self-assessments** (#501, #518, #528, #530, #538, #546):
  available, with access enabled by staff after a manual invoice. The public
  price and terms match the dashboard terms from #538 exactly. ISO 27001 stays a
  readiness self-assessment; certification comes only from an accredited
  certification body.
- **Paid assessment status for advisers** (#527, #555): status only for the
  client organisations an adviser is authorised to manage, without answers or
  results content. #555 was released in `12592b4` behind the same flag.
- **Simpler sign-up** (#531, #539): with deferred details on, new organisation
  setup asks for account type, organisation name and the authority confirmation
  only (`signupJourney.js` skips the name, role, address and NZBN fields; the
  server stores no contact details). The dashboard details gate returns
  `result_required` until the first result, then asks for name, role and
  business address before a board or insurer summary, a service request or a
  questionnaire copy. #424 (interrupted sign-up return) moved to Done on
  5 December 2026; see that review below.

The two earlier information items from `942ea19` are superseded: the
"Information about planned assessments" item is removed because the paid item
now describes the capability itself, and the fictional examples item no longer
says the assessments are unavailable. The fictional examples remain unlisted and
noindex. Scoring v2 (`NOFRIES_NCSC_PROFILE_V2`) was switched on in production on
27 November 2026 with release `8377e3c`
([receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7204359198)),
so "Updated NCSC questions" is Done. If that flag is ever turned off, move the
item back and change the 16-question copy on the homepage and sample result.

The service note follows #543’s published responsibility distinction: the 90-day
service does not include hands-on implementation unless it is separately agreed
in scope. #543 merged as `35ff8729975c46af6f3d614ddd704b34982e59fc`
and is included in the current release. No agreement or signed-in service copy changes.

Release receipts and source PRs below are review evidence only. The generator
never emits these references into customer HTML. Keep the per-item source PR
mapping in the PR description as well as this source of truth.

Each item records source PRs. For planned work these are proposal/copy provenance,
not a claim that the feature ships. Lane placement is a proposed order for review,
not a date stated by those PRs, and planned lanes carry no dates. No earlier Done
periods are inferred from repository age. Done items have merged source PRs and a release
receipt whose deployed commit contains those changes. Availability remains bounded
by the description and the public feature-status registry.

| Done source PR | Verified merge commit | Release inclusion |
| --- | --- | --- |
| [#454](https://github.com/Discla1mer/nofries-platform/pull/454) | `81a45170fc5ae6b8120756f04f5a5b5df3f9ab72` | [Activation receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878): contact-request route; released in `0975d63`, switched on per the receipt. |
| [#461](https://github.com/Discla1mer/nofries-platform/pull/461) | `c4a070cd891ae3046c6221d008e31fecf17f25cc` | Dashboard button and consent text; released as `c4a070c`. |
| [#460](https://github.com/Discla1mer/nofries-platform/pull/460) | `3fd7d0c63bd78f8e4e6c7a3d7cebbb07e09bfaff` | Staff email; released in `c4a070c`. |
| [#463](https://github.com/Discla1mer/nofries-platform/pull/463) | `8a6d98bb01cb7cf62bd984d67d2e980678f20464` | One staff email per organisation per day; released in `c4a070c`. |
| [#466](https://github.com/Discla1mer/nofries-platform/pull/466) | `8eb57ff92f9ab6ff94c6b1df491e2b104e3c2f40` | Staff list; released in `356e15d`. |
| [#467](https://github.com/Discla1mer/nofries-platform/pull/467) | `356e15dedbae5e080259ded7e1ff220e3cba4ac3` | 24-month retention purge; released as `356e15d`. |
| [#428](https://github.com/Discla1mer/nofries-platform/pull/428) | `872526bbd83c27e9940dbc00519c44233dcccde6` | Migration 0026, applied in production 18 Nov. |
| [#892](https://github.com/Discla1mer/nofries-platform/pull/892) | `a97d74ff1e48f755f3ec64163802cdc4d4331f48` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7367922996): Returning to an unfinished sign-up; released in `3014e23`, no flag; retest passed on `cecde0d`. |
| [#777](https://github.com/Discla1mer/nofries-platform/pull/777) | `aaa48b3ba316af5c5d7f5ac19323895bddc9b153` | Ancestor of `3014e23`; its recovery only ran on production once #892 shipped. |
| [#424](https://github.com/Discla1mer/nofries-platform/pull/424) | `4d6964dc0aedc03bc597593fb888be0aec810925` | Ancestor of `3014e23`; first part of the interrupted sign-up return. |
| [#910](https://github.com/Discla1mer/nofries-platform/pull/910) | `a9700ef9960f453622418499d7eee67cf338b88a` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7370664567): Ask for a copy or deletion of your information; released as `a9700ef`. |
| [#909](https://github.com/Discla1mer/nofries-platform/pull/909) | `6dda31dd43cb736bfba9c857d981e6b591c8a997` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7370664567): migration 0040, applied in production before the release of `a9700ef`. |
| [#911](https://github.com/Discla1mer/nofries-platform/pull/911) | `fb615caaa8c34360bf655d0ee066c45eeb9faeb1` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7371380732): See your own recent activity; released as `fb615ca`, then switched on. |
| [#912](https://github.com/Discla1mer/nofries-platform/pull/912) | `1b08c2ef8fbfa15ab4b64eab69c55364b69c6883` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7372241359): A No Fries consultant for your company; released as `1b08c2e`, then switched on. |
| [#868](https://github.com/Discla1mer/nofries-platform/pull/868) | `38139bb1c3cbf21b7a36d72902ca7a87a1753310` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7372241359): assigned consultant in Settings; released in `6227793`, switched on after `1b08c2e`. |
| [#855](https://github.com/Discla1mer/nofries-platform/pull/855) | `9978317990dac6edba39eaf687086dff29a6740c` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7341027507): Draft insurer and supplier answers. |
| [#837](https://github.com/Discla1mer/nofries-platform/pull/837) | `fd97f3b13bd83874dd443968260f3a1a83c69f90` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7290859971): Share a read-only result summary. |
| [#827](https://github.com/Discla1mer/nofries-platform/pull/827) | `a30a492ac2ba12369339e1b5bd061871bece09a4` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265865105): Correct submitted answers. |
| [#829](https://github.com/Discla1mer/nofries-platform/pull/829) | `07fe5bc7b9847b53dbc0f2578a241b8dc1b6bf3b` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7267320706): Sign out of other sessions. |
| [#826](https://github.com/Discla1mer/nofries-platform/pull/826) | `f45987fb90231ab652728cb19228a693e21d765d` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265408523): More active clients for consultants. |
| [#825](https://github.com/Discla1mer/nofries-platform/pull/825) | `0743b2cf8d0086e7e08fa38ccf6a97dc75015fed` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7263736465): Check how quickly you patch. |
| [#805](https://github.com/Discla1mer/nofries-platform/pull/805) | `6ee181ab9c7fc8871bfe665ac29b7a653c52b3dc` | [Release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7252254956): Guidance for law firms and accountants. |
| [#567](https://github.com/Discla1mer/nofries-platform/pull/567) | `d2b63739c47092192b0be0cf395e4cc2342c3a82` | [24 November release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7122999986): consultant landing fix for #561. |
| [#563](https://github.com/Discla1mer/nofries-platform/pull/563) | `8f7443f1302e89be1767f5b8a6df2f375e53f0ed` | [24 November release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7122999986): included in `64aed4c`; #564 adds tests only. |
| [#681](https://github.com/Discla1mer/nofries-platform/pull/681) | `8377e3c54e7a6d943c6ea550bb8db8daec69609b` | [27 November release receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7204359198): released as `8377e3c`; activated by `NOFRIES_NCSC_PROFILE_V2`. |
| [#249](https://github.com/Discla1mer/nofries-platform/pull/249) | `82a4bf4df2f040a75102b949cd70bbc9b6f786fc` | Ancestor of `9977199`. |
| [#300](https://github.com/Discla1mer/nofries-platform/pull/300) | `70bad3bb4e742688e0f36f51fe5a20ec364fce0b` | Ancestor of `9977199`. |
| [#397](https://github.com/Discla1mer/nofries-platform/pull/397) | `dbe81b8dbc2649bb9c8bf8674e57a5d4dee9c286` | Ancestor of `9977199`. |
| [#254](https://github.com/Discla1mer/nofries-platform/pull/254) | `5cc761d959708a97285ec2f033804cd7ca6388fd` | Ancestor of `9977199`. |
| [#355](https://github.com/Discla1mer/nofries-platform/pull/355) | `448cb59d393b53116757d865c9db60be9e3d76fc` | Ancestor of `9977199`. |
| [#440](https://github.com/Discla1mer/nofries-platform/pull/440) | `4e16dc198c3abee63099cadf524db158f414ad66` | Ancestor of `9977199`. |
| [#408](https://github.com/Discla1mer/nofries-platform/pull/408) | `5d4c43716a249938caaa66079730f35210d70a46` | Ancestor of `9977199`. |
| [#261](https://github.com/Discla1mer/nofries-platform/pull/261) | `587cbc32a953a8df0ee80654e071f1b36f50950f` | Ancestor of `9977199`. |
| [#501](https://github.com/Discla1mer/nofries-platform/pull/501) | `942ea196c1bbfe8151ea0ad7971eff60cfee45ba` | Released in `942ea19`; ancestor of `9977199`. |
| [#529](https://github.com/Discla1mer/nofries-platform/pull/529) | `771cadf39267d2e2adb73e44068ae82bc97316a9` | Merged into the follow-on chain, included by #501's `942ea19` squash; the receipt explicitly confirms both fictional pages. |
| [#518](https://github.com/Discla1mer/nofries-platform/pull/518) | `164efaf6083b639058e9ac6ed65d8751bc9edf71` | Ancestor of `62a9702`; activated by the paid flag. |
| [#528](https://github.com/Discla1mer/nofries-platform/pull/528) | `5abb8588b38143d333abbd7728d1b466c9a4ffcd` | Ancestor of `62a9702`; activated by the paid flag. |
| [#530](https://github.com/Discla1mer/nofries-platform/pull/530) | `9741f16733477d94b3ccbd08fe5b7af2cfa55b02` | Ancestor of `62a9702`; activated by the paid flag. |
| [#538](https://github.com/Discla1mer/nofries-platform/pull/538) | `3d70f398f45204519bbd7f40b5e6854d387ffc52` | Ancestor of `62a9702`; activated by the paid flag. |
| [#546](https://github.com/Discla1mer/nofries-platform/pull/546) | `28b434f50305e9775efcb4b70eeba52d8ef5e5ab` | Released in `79239e9`; activated by the paid flag. |
| [#527](https://github.com/Discla1mer/nofries-platform/pull/527) | `ccb6db2f9328fd655aec982e2793c1a4e4fcbeeb` | Ancestor of `62a9702`; design and hold superseded by #555. |
| [#555](https://github.com/Discla1mer/nofries-platform/pull/555) | `12592b46d855cf9de072eb39ff73a1cc35a5fe1c` | Released in `12592b4`; activated by the paid flag. |
| [#531](https://github.com/Discla1mer/nofries-platform/pull/531) | `0227f0a6f50653076ec8fff3e3fa7cdd6f14425a` | Ancestor of `62a9702`; activated by the deferred-details flag. |
| [#957](https://github.com/Discla1mer/nofries-platform/pull/957) | `9e5d88047a0d3e4eb8e19b632acbcecf513f583a` | Migration 0041; released as `9e5d880`. Live assessment, switched on per the 5 December receipt. |
| [#958](https://github.com/Discla1mer/nofries-platform/pull/958) | `0c0c22fa5e289156dd4d2c877e4741d4315d4ac6` | NCSC category grid; released as `0c0c22f`. |
| [#959](https://github.com/Discla1mer/nofries-platform/pull/959) | `0414e84537157630047b045005450796ccccfb3c` | NCSC category answer panel; released in `006085d`. |
| [#963](https://github.com/Discla1mer/nofries-platform/pull/963) | `e09f0b1c1e6af70ceca3bb6a8255858e68b636c7` | Live current and history reads; released in `d31529f`. |
| [#964](https://github.com/Discla1mer/nofries-platform/pull/964) | `3947b1cf3442a2c26613b1f49d926cd3cdec9678` | NIST and ISO amend and live view; released in `d31529f`. |
| [#975](https://github.com/Discla1mer/nofries-platform/pull/975) | `006085d117eb382de6af14de28c36cb71a84f68a` | Paid category editing; released as `006085d`. |
| [#981](https://github.com/Discla1mer/nofries-platform/pull/981) | `746a033d8a8cafc1aac6b442afe369d2a1f7cd34` | Answer age and Still true; released in `652f0e2` with migration 0042 applied. |
| [#984](https://github.com/Discla1mer/nofries-platform/pull/984) | `5750f0d9b330b5d1a90d3a5a57f241eae60381bb` | Overview score trend and Still true; released in `652f0e2`. |
| [#985](https://github.com/Discla1mer/nofries-platform/pull/985) | `b1b4e8b25126712b4f1f41bb833c850e5c2f392e` | Paid grid answer age; released in `652f0e2`. |
| [#988](https://github.com/Discla1mer/nofries-platform/pull/988) | `d65a60195d7330c4e82889e12e81e2613fc5168c` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878): Services request panel; released in `3957ab1`, no flag. |
| [#989](https://github.com/Discla1mer/nofries-platform/pull/989) | `9b01669dcfdb732a3a37790b5b56a3d91232729a` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878): Managed IT page section; released in `3957ab1`, no flag. |
| [#1010](https://github.com/Discla1mer/nofries-platform/pull/1010) | `53285c9fc4001709b85c93c86963250ec34811b2` | Evidence upload screens; released in `ecda5a9`, switched on per the 5 December receipt. |
| [#1013](https://github.com/Discla1mer/nofries-platform/pull/1013) | `af2eb577a134c9ba59e618490825da94e7d827d6` | Evidence content checks; released in `ecda5a9`. |
| [#1014](https://github.com/Discla1mer/nofries-platform/pull/1014) | `b9cdbba01bad8bb811f55d64fb877cb065d786b0` | Evidence upload and download routes; released in `ecda5a9`. |
| [#1016](https://github.com/Discla1mer/nofries-platform/pull/1016) | `dd734a3dbbf41c66c249a87e658eacaedf4fc071` | Wipe and reset delete evidence files; released in `ecda5a9`. |
| [#1022](https://github.com/Discla1mer/nofries-platform/pull/1022) | `195e09a43472af7f368d695a1466e5b0cb00d1b8` | Consultant service overview; no flag, released in `ecda5a9`. |
| [#1035](https://github.com/Discla1mer/nofries-platform/pull/1035) | `80b9c610b45def89da71fd0125433cff229cb9a0` | Results redesign; released in `d7a4efc`. |
| [#1036](https://github.com/Discla1mer/nofries-platform/pull/1036) | `d7a4efc846bc3de50cd83133790144bcb41c40e2` | Improvement Plan redesign; released as `d7a4efc`. |
| [#1011](https://github.com/Discla1mer/nofries-platform/pull/1011) | `f075e41002be74957078fa183358cb3f0c9241f9` | N/A review storage; migration 0044 applied, released in `b1d3f67`. |
| [#1039](https://github.com/Discla1mer/nofries-platform/pull/1039) | `114eb2bbc09870725eb6b88f627e31b0e4d8f0fa` | N/A review panel; released in `f9a4106`, switched on per the 21:15 NZ receipt. |
| [#1040](https://github.com/Discla1mer/nofries-platform/pull/1040) | `f11a8cf87ab1e02da7ad7095dc25da0e4dd1a754` | N/A approvals change the score; released in `f9a4106`. |
| [#1017](https://github.com/Discla1mer/nofries-platform/pull/1017) | `618931606b17d0a571f755219469109d8b2b2e0d` | Monthly status email; migration 0043 applied, released in `ecda5a9`. |
| [#1024](https://github.com/Discla1mer/nofries-platform/pull/1024) | `3918b97e5255423c8970a32917dabd399f844d34` | Nudge and reassessment reminders; released in `b1d3f67`. |
| [#1048](https://github.com/Discla1mer/nofries-platform/pull/1048) | `1bc7d9e2288dc78804a10378f353bdddda32688f` | Expire stale reminders; released in `f9a4106`, reminders switched on per the 21:15 NZ receipt. |
| [#1042](https://github.com/Discla1mer/nofries-platform/pull/1042) | `65235e351a701537f8fe90ecf918d94c385aeead` | Report download route; released in `f9a4106`. |
| [#1044](https://github.com/Discla1mer/nofries-platform/pull/1044) | `269811c109345ea8230235d2008ed2de4980041c` | Download report button; released in `f9a4106`, switched on per the 21:15 NZ receipt. |
| [#1053](https://github.com/Discla1mer/nofries-platform/pull/1053) | `9b1ed6ab780843dd4196706f026fdb026e5c4edf` | Evidence reviews; released in `f9a4106`. |
| [#1057](https://github.com/Discla1mer/nofries-platform/pull/1057) | `d5bb9128ba517f58d366aaa3fa3585c47c4faf21` | Record review screens; released in `f9a4106`, switched on per the 21:15 NZ receipt. |
| [#1085](https://github.com/Discla1mer/nofries-platform/pull/1085) | `6dcb80cc46307b4f2047a74d658d0d0dd8e0e844` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Evidence and Board Reports switch; ancestor of `132dc70`, `NOFRIES_MORE_TOOLS_PAGES_ENABLED` switched on per the 9 December receipt. |
| [#1086](https://github.com/Discla1mer/nofries-platform/pull/1086) | `c4ce39a64823daee887ed81435aa8730a2c6fa3a` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Evidence register page; ancestor of `132dc70`. |
| [#1087](https://github.com/Discla1mer/nofries-platform/pull/1087) | `fea4fc8c4ab32afffd036a1bf28529ec9e37bd9a` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Board Reports page; ancestor of `132dc70`. |
| [#1091](https://github.com/Discla1mer/nofries-platform/pull/1091) | `092cbc5cda054501bfeb2c4759a371bf2fff8bab` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Opens both pages in the dashboard; ancestor of `132dc70`. |
| [#1147](https://github.com/Discla1mer/nofries-platform/pull/1147) | `1fba3a7b4d2b246532b50020996f82f3ac61271f` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Both pages on every plan, uploads stay paid; released in `132dc70` per the 9 December receipt. |
| [#1090](https://github.com/Discla1mer/nofries-platform/pull/1090) | `8ede98463bf730b4b27b82c18d7bac82c6144deb` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): AI use check and tool register; ancestor of `fc087d7`. |
| [#1089](https://github.com/Discla1mer/nofries-platform/pull/1089) | `8870e9d420647d3813e701c5c4996e758cc2b82b` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): IT review; ancestor of `fc087d7`. |
| [#1110](https://github.com/Discla1mer/nofries-platform/pull/1110) | `e2198e28911a719173f7d57cd52235d97d853f7f` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Save and read service for both checks; ancestor of `fc087d7`, migration 0047 applied. |
| [#1126](https://github.com/Discla1mer/nofries-platform/pull/1126) | `b45cd184c3ac84289844a966065d9bdc4d8df3c9` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Routes for both checks; ancestor of `fc087d7`. |
| [#1153](https://github.com/Discla1mer/nofries-platform/pull/1153) | `bccb5beac5ceb13d3c709a3d5b08d921a17817f6` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Both checks free on every plan; released as `bccb5be`. |
| [#1156](https://github.com/Discla1mer/nofries-platform/pull/1156) | `7dda9378eb9384fa3160691987744d65116a7f2b` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807): Opens both checks in the dashboard; ancestor of `fc087d7`, `NOFRIES_AI_GOVERNANCE_ENABLED` and `NOFRIES_IT_OPTIMISATION_ENABLED` switched on per the 9 December receipt. |
| [#1023](https://github.com/Discla1mer/nofries-platform/pull/1023) | `b13459ecadcb38320f1fcf202addd511b07d8f92` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Initial requirements register, included in `66bfd41`. |
| [#1047](https://github.com/Discla1mer/nofries-platform/pull/1047) | `47604ecf162debacc1c2aeab43bffbd30aa2f310` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Pasted requirements review, included in `66bfd41`. |
| [#1050](https://github.com/Discla1mer/nofries-platform/pull/1050) | `80c68570b828f0a30c47b74da720496c2bfdff32` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Separate results, included in `66bfd41`. |
| [#1054](https://github.com/Discla1mer/nofries-platform/pull/1054) | `74c4143c5227becb603bee7d1b764f9d31554894` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Requirements storage (0046), included in `66bfd41`. |
| [#1394](https://github.com/Discla1mer/nofries-platform/pull/1394) | `10d1456a3e3894679938504999f0ea8ebff2176e` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Paid requirements API, included in `66bfd41`. |
| [#1395](https://github.com/Discla1mer/nofries-platform/pull/1395) | `6f14a1e7b7825fcc750f7eab511754bb51d996c0` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116) Paid Your requirements page, included in `66bfd41`. |
| [#1238](https://github.com/Discla1mer/nofries-platform/pull/1238) | `d9f09971d304b38f632a9780bc9211b56bf39b1d` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) NZ Privacy check, included in `2cb0102`. |
| [#1240](https://github.com/Discla1mer/nofries-platform/pull/1240) | `663116182de53d5022bc8690bdf1301ce5a7e44b` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) Essential Eight ML1 check, included in `2cb0102`. |
| [#1241](https://github.com/Discla1mer/nofries-platform/pull/1241) | `b8fc8c1025fcaafcf48f03a8e011da2eb55a48c5` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) AU Privacy check, included in `2cb0102`. |
| [#1242](https://github.com/Discla1mer/nofries-platform/pull/1242) | `1578ee1204f5e89b9a6ca8f492f6e5609fa557d9` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) Storage for all three checks, included in `2cb0102`. |
| [#1243](https://github.com/Discla1mer/nofries-platform/pull/1243) | `e7c52be1752525d3f43db598bb43428eaa70f5ff` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) Answer routes for all three checks, included in `2cb0102`. |
| [#1256](https://github.com/Discla1mer/nofries-platform/pull/1256) | `269325db2c3a760593a179eb4676a152b7ccc0d0` | [Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807) Dashboard access to all three checks, included in `2cb0102`. |
| [#539](https://github.com/Discla1mer/nofries-platform/pull/539) | `ac21ee80ac7e78bc01fb219978d6589ff61c1dda` | Released in `9977199`; activated by the deferred-details flag. |

The [942ea19 receipt](https://github.com/Discla1mer/nofries-platform/issues/500#issuecomment-7074327704)
remains the proof for the fictional examples item. The
[activation receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099)
is the proof for the paid, adviser status and sign-up items. The editorial
changelog records the same customer distinction separately from
release-engineering evidence.

## 4 December 2026 review (#952)

Checked every lane against public main `65a848e` and the release receipts on #151
up to `0659938`.

- **New Done items**, each released and switched on per its receipt: privacy
  requests (#909, #910, `a9700ef`), own recent activity (#911, `fb615ca`,
  activity log on) and the assigned consultant (#868, #912, `1b08c2e`, both
  assignment settings on).
- **Evidence and board reporting moves from Next to Now.** The scan-verdict
  domain and store (#913, `cecde0d`) are released but dormant, and the storage
  container and scanning are in place; the upload route is not built, so nothing
  is available to customers and the copy still says so.
- **Returning to an unfinished sign-up stays in Now.** #892 (`3014e23`) moved
  "Finish setting up" onto the site's own pages; #653 is still open.
- **Ask No Fries to contact you stays in Now.** No receipt records the
  contact-request setting being switched on (moved to Done on 5 December, below).
- Next and Later are unchanged: the Essential Eight, AI and questionnaire
  result views merged since 28 November are unwired, so they are not available.

## 5 December 2026 review (#653)

- **Returning to an unfinished sign-up moves to Done.** #892 is released in
  `3014e23` ([receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7367922996));
  it needs no flag. Mere's r23 retest on production `cecde0d`
  ([comment](https://github.com/Discla1mer/nofries-platform/issues/653#issuecomment-7389856577))
  passed the abandoned set-up path on both the home page and `/dashboard`:
  "Finish setting up your account" with "Finish setting up" and "Use a
  different email", returning to set-up with the same email. Sam's r20 run
  passed the post-setup Microsoft hop.

## 5 December 2026 review: contact requests

- **Ask No Fries to contact you moves to Done.** All parts are released (route
  #454 in `0975d63`; button, staff email and daily limit #460, #461, #463 in
  `c4a070c`; staff list and retention #466, #467 in `356e15d`; migrations 0026
  and 0027 applied). The [activation receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878) records
  `NOFRIES_CONTACT_REQUESTS_ENABLED`, `NOFRIES_CONTACT_REQUEST_EMAIL_ENABLED`,
  `NOFRIES_OPERATOR_CONTACT_REQUESTS_ENABLED`,
  `NOFRIES_CONTACT_REQUEST_RETENTION_ENABLED` and
  `NOFRIES_ENQUIRY_DELIVERY_VERIFIED` as on in production. The roadmap text
  repeats the dashboard's own consent line.

## 5 December 2026 review: build progress

Checked against public main `114eb2b`, the release receipts on #151 and the
[5 December receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434025060).

- **Moved to Done:** Keep your assessment up to date (live assessment switched
  on, with answer age from #980–#985), Request MDR, patching, backups or remote
  help (#988, #989 in `3957ab1`, no flag), plus three new Done items: evidence
  uploads on improvement actions (#1010, #1013, #1014, #1016 in `ecda5a9`,
  switched on), a client's services for consultants (#1022) and the clearer
  Results and Improvement Plan (#1035, #1036 in `d7a4efc`).
- **Moved to Now:** Review of not applicable answers (#1011 and migration 0044
  applied; #1039, #1040 merged behind `NOFRIES_NA_REVIEW_ENABLED`), Email
  reminders (#1017, #1024 merged; #1048 open), Assess against your own
  requirements (#1023 merged unwired; #1047, #1050 open) and the cross-client
  service overview (Astra building).
- **Evidence and board reporting stays in Now:** uploads are Done separately;
  the report download (#1042, #1044) is open; owners and reviews are not built.
- **Separate assessment types moves to Next.** The assessment-type guide (#1021)
  and the Essential Eight results component are merged but unwired, so they are
  not listed as available.

## 6 December 2026 review: dashboard More tools (#1080–#1084)

- **Evidence and Board Reports pages** added to Now. The features are Done separately (uploads, reviews, report download); this card is the two pages that bring them together. Switch: `NOFRIES_MORE_TOOLS_PAGES_ENABLED`, default off (#1085).
- **AI governance and IT optimisation** split. The AI use check and AI tool register (#1082) move to Now; the IT savings and risk review (#1083) moves to Next. Joel decided on 6 December that both are free.

## 5 December 2026 review: evening releases and board layout

[Receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434811946) for `f9a4106`: the assessment report download, evidence reviews,
the N/A review and email reminders are switched on.

- **Moved to Done:** Review of not applicable answers (#1011, #1039, #1040),
  Email reminders (#1017, #1024, #1048), and two new items: Download your
  assessment report (#1042, #1044) and Regular reviews of completed actions
  (#1053, #1057).
- **Evidence and board reporting is removed from Now.** Its parts are now Done
  items of their own: evidence uploads, reviews and the report download.
- **Assess against your own requirements stays in Now.** #1047 and #1050 are
  merged default-off; storage (#1054, migration 0046) is still in progress.
- **Layout:** Joel asked for a more readable page and found the zig-zag route
  map meaningless. The page now reads as a board: Now, Next and Later as three
  columns of paper cards, then Done as one grid. Each card names its line of
  work, and the Check, Fix, Prove and Run buttons filter every column.

## 11 December 2026 review (#1551, #1494)

Checked against public main `0201ee8` and the [9 December receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807),
which records `NOFRIES_MORE_TOOLS_PAGES_ENABLED`, `NOFRIES_AI_GOVERNANCE_ENABLED`
and `NOFRIES_IT_OPTIMISATION_ENABLED` switched on, the Evidence and Board Reports
pages free on every account from `132dc70`, and migration 0047 applied.

- **Moved to Done:** Evidence and Board Reports pages (#1085, #1086, #1087,
  #1091, #1147), Check how your business uses AI and Find IT savings and risks
  (#1089, #1090, #1110, #1126, #1153, #1156). `entitlementDomain.js` gives all
  four modules free on every plan (`FREE_TOOL_SOURCES`, `FREE_CHECKS`), and the
  free card on `pricing.html` lists them.
- **#1494, Done cards that need a paid plan now name it:** evidence uploads need
  current NIST or ISO access (`paidEvidenceUploads` in
  `dashboardRequestDatabase.js`, #1104; the starter plan grants
  `evidenceBytes: 0`), and live editing of NIST and ISO answers needs the paid
  readiness assessments. The report download, N/A review, evidence reviews and
  reminders are flag-gated only, are switched on per the 5 December receipts and
  have no plan check, so they stay in Done unchanged. `pricing.html` no longer
  says file exports are excluded from the free plan.

## 12 December 2026 review (#673)

- **Your requirements.** The [9 December receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807)
  records migration 0046. The API and page are ancestors of `66bfd41`
  ([confirmed live](https://github.com/Discla1mer/nofries-platform/issues/1551#issuecomment-7638951053)).
  [Paid account testing](https://github.com/Discla1mer/nofries-platform/issues/1453)
  and [the latest triage](https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116)
  confirm access. In `dashboardRequestDatabase.js`, the organisation needs both
  NIST and ISO grants and can have this workflow disabled. Editing requires write access.
- **Essential Eight ML1, NZ Privacy and AU Privacy.** The 9 December receipt
  names all three live checks. Each has its own route in `dashboardRegistry.js`
  and uses the existing assessment permissions on the free plan. The paid
  privacy registers and the separate planned ASD Essentials work are distinct.
  The card and framework key name ML1 per the [12 December review](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7645043539).
- **Consultant clients.** The [#826 receipt](https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265408523)
  confirms removal of the active-client plan limit. `starterAccountAllocation.js`
  still stops at 25 stored records including drafts and discarded drafts.
  [#1564](https://github.com/Discla1mer/nofries-platform/pull/1564) updated the remaining count message and kept the same limit.
- **Microsoft 365.** [#1386](https://github.com/Discla1mer/nofries-platform/pull/1386)
  is in `1f4d93a`, confirmed deployed in the same review. The Evidence card
  requires a paid company editor or admin
  and configured Microsoft access. `microsoft365Connection.js` can return
  `not_available` and `microsoft365Card.js` then hides the card. No production
  activation receipt was found. The roadmap makes no availability claim for
  this connector. Continuous checks remain planned.

## Published timeline data

```json
{
  "title": "Where the No Fries dashboard is heading",
  "lastUpdated": "2026-12-12",
  "lead": "What we are building now, what comes next and everything you can already use. Choose a line of work to follow just that thread.",
  "notice": "Planned work has no fixed dates and may change.",
  "serviceNote": "Managed IT is a separate service from the dashboard.",
  "laneLabels": {"In progress": "Now"},
  "lanes": {"Done": "Released and available for the accounts described.", "In progress": "Planned work being built or checked; not available yet.", "Next": "Planned work for the next planning window.", "Later": "Planned longer-term work."},
  "items": [
    {"id": "privacy-requests", "lane": "Done", "theme": "run", "short": "Privacy requests", "period": "Oct–Dec 2026", "title": "Ask for a copy or deletion of your information", "text": "In Settings, open Data and privacy to ask for a copy of your information or to have it deleted. We record the request and reply within 20 working days. Nothing is exported or deleted automatically.", "prs": [909, 910], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7370664567"},
    {"id": "recent-activity", "lane": "Done", "theme": "run", "short": "Your activity", "period": "Oct–Dec 2026", "title": "See your own recent activity", "text": "Settings shows your own changes in this organisation over the last 90 days, such as assessments you started or submitted and changes to your plan, settings and contact details.", "prs": [911], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7371380732"},
    {"id": "assigned-consultant", "lane": "Done", "theme": "fix", "short": "Your consultant", "period": "Oct–Dec 2026", "title": "A No Fries consultant for your company", "text": "No Fries can assign a consultant to work with your company. Their name shows in Settings, and an administrator there can remove them.", "prs": [868, 912], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7372241359"},
    {"id": "answer-packs", "lane": "Done", "theme": "prove", "short": "Answer pack", "period": "Oct–Dec 2026", "title": "Draft insurer and supplier answers", "text": "On Results, review draft answers based on your assessment. Follow the gaps before you copy or export the answers to a questionnaire.", "prs": [855], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7341027507"},
    {"id": "share-results", "lane": "Done", "theme": "prove", "short": "Share results", "period": "Oct–Dec 2026", "title": "Share a read-only result summary", "text": "Choose an expiry date for a link to your result summary. Anyone with the link can read that summary, not your dashboard. You can revoke the link in Settings.", "prs": [837], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7290859971"},
    {"id": "update-answers", "lane": "Done", "theme": "check", "short": "Correct answers", "period": "Oct–Dec 2026", "title": "Correct submitted answers", "text": "Choose Correct answers to start a new assessment with the same scope and answers filled in. The original stays read-only.", "prs": [827], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265865105"},
    {"id": "other-sessions", "lane": "Done", "theme": "run", "short": "Other sessions", "period": "Oct–Dec 2026", "title": "Sign out of other sessions", "text": "In Settings, open Security to review recent sign-ins or sign out your other sessions. This browser stays signed in.", "prs": [829], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7267320706"},
    {"id": "consultant-client-limit", "lane": "Done", "theme": "run", "short": "Client limits", "period": "Oct–Dec 2026", "title": "Consultant client records", "text": "There is no plan limit on active clients. Each account can store up to 25 client records, including drafts and discarded drafts.", "prs": [826], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7265408523"},
    {"id": "patching-guidance", "lane": "Done", "theme": "fix", "short": "Patch timing", "period": "Oct–Dec 2026", "title": "Check how quickly you patch", "text": "The patching question now uses NCSC New Zealand timeframes. In the updated check, answers marked Not applicable are left out of the score, except on the five critical questions, including patching, where they count as not confirmed.", "prs": [825], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7263736465"},
    {"id": "sector-guides", "lane": "Done", "theme": "check", "short": "Sector guides", "period": "Oct–Dec 2026", "title": "Guidance for law firms and accountants", "text": "The public site now has separate guides for law firms and accounting practices, each with examples relevant to that sector.", "prs": [805], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7252254956"},
    {"id": "free-dashboard", "lane": "Done", "theme": "check", "short": "NCSC check", "period": "Oct–Dec 2026", "title": "Free cyber check dashboard", "text": "Create a Company account, save and resume the 16-question cyber check, and compare submitted results over time. Free dashboard; it doesn’t expire. Existing agreed offers and their terms remain unchanged.", "prs": [249, 300], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928"},
    {"id": "top-gaps", "lane": "Done", "theme": "fix", "short": "Top gaps", "period": "Oct–Dec 2026", "title": "Results with your top five gaps", "text": "See gaps in your saved answers, with reasons and next steps. Gaps are ranked by how much each question counts and how far your answer is from in place. Copy or print a summary to share.", "prs": [249, 397], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928", "link": {"href": "/sample-result.html", "label": "See a fictional result"}},
    {"id": "improvement-actions", "lane": "Done", "theme": "fix", "short": "Actions", "period": "Oct–Dec 2026", "title": "Improvement actions", "text": "Give assessment gaps an owner, due date and status. Carry those into the next assessment’s plan. A completed task does not prove that a control works.", "prs": [254, 355], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928"},
    {"id": "demo", "lane": "Done", "theme": "check", "short": "Demo", "period": "Oct–Dec 2026", "title": "Try the demo", "text": "Explore a fictional business before creating an account. Entries stay in your browser on this device until you choose Reset demo; they are not sent to No Fries.", "prs": [440], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928", "link": {"href": "/try", "label": "Try the demo"}},
    {"id": "service-enquiries", "lane": "Done", "theme": "fix", "short": "Ask about a service", "period": "Oct–Dec 2026", "title": "Ask about a service", "text": "Open the contact form from a service in the dashboard, with that service already named.", "prs": [408], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928"},
    {"id": "emails", "lane": "Done", "theme": "run", "short": "Emails", "period": "Oct–Dec 2026", "title": "Welcome and result emails", "text": "Receive a welcome email when you create an account and a link to your result when you submit an assessment.", "prs": [261], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7074953928"},
    {"id": "fictional-readiness-examples", "lane": "Done", "theme": "prove", "short": "Examples", "period": "Oct–Dec 2026", "title": "Fictional readiness examples", "text": "Two fictional readiness examples show what results for the paid assessments could look like. They use made-up information.", "prs": [501, 529], "release": "https://github.com/Discla1mer/nofries-platform/issues/500#issuecomment-7074327704"},
    {"id": "paid-assessments", "lane": "Done", "theme": "check", "short": "NIST & ISO", "period": "Oct–Dec 2026", "title": "Paid readiness self-assessments", "text": "NIST CSF 2.0 and ISO 27001 readiness self-assessments are available as a paid add-on. The ISO 27001 readiness self-assessment is not certification. For accredited certification, use an accredited certification body.", "prs": [501, 518, 528, 530, 538, 546], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099", "link": {"href": "/pricing.html#pricing-checks", "label": "See pricing and how to get access"}},
    {"id": "adviser-paid-status", "lane": "Done", "theme": "prove", "short": "Adviser status", "period": "Oct–Dec 2026", "title": "Paid assessment status for advisers", "text": "Advisers can see paid assessment status for the client organisations they are authorised to manage. They see status only, not answers or results.", "prs": [527, 555], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099"},
    {"id": "simpler-signin", "lane": "Done", "theme": "check", "short": "Simpler sign-up", "period": "Oct–Dec 2026", "title": "Simpler sign-up", "text": "Set up your organisation with its name and a confirmation that you are authorised to set it up. We ask for your name, role and business address after your first result, before you share a board or insurer summary or request a service.", "prs": [531, 539], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7084596099"},
    {"id": "consultant-dashboard", "lane": "Done", "theme": "run", "short": "Consultant fix", "period": "Oct–Dec 2026", "title": "Consultant dashboard after sign-in", "text": "Fixed an issue that could stop consultants opening their dashboard after signing in, while it was checking paid assessment status.", "prs": [567], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7122999986"},
    {"id": "dashboard-support-reference", "lane": "Done", "theme": "run", "short": "Support ref", "period": "Oct–Dec 2026", "title": "A reference for dashboard support", "text": "Some temporary problems loading your dashboard now show a support reference. If you see one, give it to No Fries when you ask for help.", "prs": [563], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7122999986"},
    {"id": "signup-return", "lane": "Done", "theme": "run", "short": "Finish sign-up", "period": "Oct–Dec 2026", "title": "Returning to an unfinished sign-up", "text": "If you stop part-way through creating an account, sign in again from the home page or the dashboard. Choose Finish setting up to carry on with the same email, or Use a different email to start again.", "prs": [424, 777, 892], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7367922996"},
    {"id": "contact-request", "lane": "Done", "theme": "fix", "short": "Ask us to call", "period": "Oct–Dec 2026", "title": "Ask No Fries to contact you", "text": "Choose Ask No Fries to contact me on Results or a Services card. Before you send, it says what staff will see: your organisation name, your sign-in email and a summary of your results. We reply by email.", "prs": [428, 454, 460, 461, 463, 466, 467], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878"},
    {"id": "weighted-assessment", "lane": "Done", "theme": "check", "short": "16 questions", "period": "Oct–Dec 2026", "title": "Updated NCSC questions", "text": "New sign-ups and new client organisations get the 16-question assessment with weighted scoring. Results submitted on the earlier 14 questions keep their original scoring.", "prs": [440, 681], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7204359198"},
    {"id": "live-assessment", "lane": "Done", "theme": "check", "short": "Live assessment", "title": "Keep your assessment up to date", "text": "Your assessment stays open. Overview shows every category, and you can change an answer as you fix a gap, without starting a new assessment. Each answer shows how long ago it was confirmed, and a change history shows who changed what. This works for the NCSC check and for the paid NIST CSF 2.0 and ISO 27001 readiness assessments.", "prs": [957, 958, 959, 963, 964, 975, 981, 984, 985], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434025060"},
    {"id": "managed-it-requests", "lane": "Done", "theme": "fix", "short": "Request help", "title": "Request MDR, patching, backups or remote help", "text": "Ask No Fries to run only the services you need, from Services in the dashboard or the Managed IT page. No Fries confirms the scope and price with you before anything is installed.", "prs": [988, 989], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7431517878"},
    {"id": "evidence-uploads", "lane": "Done", "theme": "prove", "short": "Evidence files", "period": "Oct–Dec 2026", "title": "Attach evidence to improvement actions", "text": "With paid NIST or ISO access, attach a file such as a PDF, picture or spreadsheet, up to 10 MB, when you complete an improvement action. Each file is checked for malware before it can be downloaded. An attached file does not independently verify a control.", "prs": [1010, 1013, 1014, 1016], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434025060"},
    {"id": "client-service-view", "lane": "Done", "theme": "fix", "short": "Client services", "period": "Oct–Dec 2026", "title": "A client’s services for consultants", "text": "A consultant opening a client’s Services tab sees that client’s dashboard plan and included services first. The view is read-only.", "prs": [1022], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434025060"},
    {"id": "clearer-results-plan", "lane": "Done", "theme": "fix", "short": "Clearer results", "period": "Oct–Dec 2026", "title": "Clearer Results and Improvement Plan", "text": "Results open with one score card and a bar for each NCSC function, then your top gaps as numbered cards. The Improvement Plan opens with a progress strip, and each action has one Details and history section.", "prs": [1035, 1036], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434025060"},
    {"id": "review-not-applicable", "lane": "Done", "theme": "check", "short": "Review N/A", "title": "Review of not applicable answers", "text": "Overview lists each answer marked Not applicable with its reason, so someone who can edit the assessment can confirm it or mark that it needs an answer. Confirmed answers stay out of your score; an answer marked as needing one counts as I don’t know. Patching, MFA, backups, restore tests and payment checks can’t be confirmed as not applicable.", "prs": [1011, 1039, 1040], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434811946"},
    {"id": "reminders", "lane": "Done", "theme": "fix", "short": "Reminders", "title": "Email reminders", "text": "Receive a reminder to finish an unfinished assessment, a reminder when it is time to reassess and a monthly status email. You can turn them off in Settings, and each email has an unsubscribe link.", "prs": [1017, 1024, 1048], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434811946"},
    {"id": "assessment-report", "lane": "Done", "theme": "prove", "short": "Download report", "period": "Oct–Dec 2026", "title": "Download your assessment report", "text": "On Overview, download a submitted cyber check as a report file to keep or share. The report says it is a self-assessment that has not been independently verified.", "prs": [1042, 1044], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434811946"},
    {"id": "evidence-reviews", "lane": "Done", "theme": "prove", "short": "Reviews", "period": "Oct–Dec 2026", "title": "Regular reviews of completed actions", "text": "Record a review on a completed improvement action: a note, where the proof is kept and when to review it next. Cards show when a review is due or overdue. A completed review does not independently verify a control.", "prs": [1053, 1057], "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7434811946"},
    {"id": "evidence-board-pages", "lane": "Done", "theme": "prove", "short": "Evidence & board", "title": "Evidence and Board Reports pages", "text": "Evidence lists the proof noted on your completed improvement actions and when each is due for review. Board Reports gives a board summary of your latest cyber check to print or download, with your past reports. Both are free on every account.", "prs": [1085, 1086, 1087, 1091, 1147], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"},
    {"id": "client-requirements", "lane": "Done", "theme": "prove", "short": "Your requirements", "title": "Your requirements", "text": "On the paid NIST and ISO plan, paste requirements from a contract or questionnaire. Track each source, owner and status separately from your check scores.", "prs": [1023, 1047, 1050, 1054, 1394, 1395], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/673#issuecomment-7642172116"},
    {"id": "essential-eight", "lane": "Done", "theme": "check", "short": "Essential Eight ML1", "title": "Essential Eight ML1 self-check", "text": "Use the free self-check to see which Maturity Level 1 practices to work on first.", "prs": [1240, 1242, 1243, 1256], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"},
    {"id": "nz-privacy", "lane": "Done", "theme": "check", "short": "NZ Privacy", "title": "NZ Privacy check", "text": "A free self-check on how you collect, use and share personal information under New Zealand’s privacy principles.", "prs": [1238, 1242, 1243, 1256], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"},
    {"id": "au-privacy", "lane": "Done", "theme": "check", "short": "AU Privacy", "title": "AU Privacy check", "text": "A free self-check on the Australian Privacy Principles and how you would respond to a data breach.", "prs": [1241, 1242, 1243, 1256], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"},
    {"id": "consultant-services", "lane": "In progress", "theme": "fix", "short": "Client overview", "title": "Client and service overview", "text": "Planned status views for agreed No Fries services across all the client organisations a consultant is authorised to manage.", "prs": [527, 1022]},
    {"id": "assessment-types", "lane": "Next", "theme": "check", "short": "More frameworks", "title": "Separate assessment types", "text": "Planned CIS and ASD Essentials checks, a guide to choosing a check and a map of your answers to SMB1001. A mapping is not certification.", "prs": [3, 440, 1021]},
    {"id": "connected-evidence", "lane": "Later", "theme": "prove", "short": "Continuous checks", "title": "Connected evidence and continuous checks", "text": "See what each connected system covers, when it was last checked and which evidence is missing.", "prs": [3, 440]},
    {"id": "controls-reviews", "lane": "Later", "theme": "prove", "short": "Controls", "title": "Controls, evidence and review workflows", "text": "Planned reusable controls, traceable evidence, risk exceptions, policies and approvals. Longer-term work covers assets, access, suppliers, people, recovery and technical reviews. Claims, technical checks and independent assurance would remain distinct.", "prs": [3, 440]},
    {"id": "questionnaires-privacy", "lane": "Later", "theme": "prove", "short": "Questionnaires", "title": "Questionnaires and privacy responsibilities", "text": "Planned reuse of reviewed answers for customer questionnaires and preparation for independent SOC 2 assessment. Track data handling, retention and deletion responsibilities. Legal decisions stay separate from technical evidence; No Fries does not issue an independent assurance opinion.", "prs": [3, 440]},
    {"id": "ai-governance", "lane": "Done", "theme": "fix", "short": "AI use", "title": "Check how your business uses AI", "text": "A free 12-question check on which AI tools staff use, what information goes into them and who reviews the output, with a register of your AI tools. Results suggest next steps.", "prs": [1090, 1110, 1126, 1153, 1156], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"},
    {"id": "it-optimisation", "lane": "Done", "theme": "fix", "short": "IT costs", "title": "Find IT savings and risks", "text": "A free review of your devices, licences and subscriptions that lists possible savings and risks, such as unused seats or computers past support. You enter the numbers.", "prs": [1089, 1110, 1126, 1153, 1156], "period": "Oct–Dec 2026", "release": "https://github.com/Discla1mer/nofries-platform/issues/151#issuecomment-7529815807"}
  ]
}
```

Public page inventory and conflict decisions: [Stream H review](review/stream-h/inventory.md).
